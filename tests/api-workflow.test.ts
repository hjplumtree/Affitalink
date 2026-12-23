import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createFakeSupabaseClient } from "./support/fakeSupabaseClient.ts";
import { mockCjNetwork } from "./support/mockCjNetwork.ts";
import { buildOfferCsv } from "../lib/offerCsv.ts";
import { connectAndFetchMerchants } from "../lib/server/connectors.ts";
import { getOffers, runManualSync } from "../lib/server/syncEngine.ts";
import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import type { AdvertiserCommission, BrowserConnector, Merchant, Offer, SavedOffer, SyncRun } from "../lib/collectionTypes.ts";
import type { StoreClient } from "../lib/server/supabaseStore.ts";
import { setRequestContextResolverForTests } from "../lib/server/requestAuth.ts";
import { setSupabaseClientForTests } from "../lib/server/supabaseStore.ts";
import testGuestConnector from "../pages/api/guest/connectors/[network]/test.ts";
import fetchGuestOffers from "../pages/api/guest/fetch/[network].ts";
import accountOffers from "../pages/api/offers/index.ts";
import syncAccount from "../pages/api/sync/[network].ts";
import listAccountConnectors from "../pages/api/connectors/index.ts";
import accountConnector from "../pages/api/connectors/[network].ts";
import testAccountConnector from "../pages/api/connectors/[network]/test.ts";
import advertiserCommissions from "../pages/api/connectors/[network]/commissions.ts";

function bootstrapStore() {
  const store = createFakeSupabaseClient({ workspaces: [{ id: "workspace_test", name: "Test" }] });
  setSupabaseClientForTests(store as unknown as StoreClient);
  setRequestContextResolverForTests(() => ({ user: { id: "user_test" }, workspaceId: "workspace_test" }));
  return store;
}

type WorkflowPayload = {
  connector: BrowserConnector;
  connectors: BrowserConnector[];
  offer: SavedOffer;
  offers: (Offer & { staged?: boolean })[];
  merchants: Merchant[];
  commissions: AdvertiserCommission[];
  syncRun: SyncRun;
  matchingIds: string[];
  error: { type: string; message: string };
};

async function runHandler(handler: NextApiHandler, req: { method: string; query: NextApiRequest["query"]; body?: unknown }) {
  const response = {
    statusCode: 200,
    payload: null as unknown,
    headers: new Map<string, string>(),
    setHeader(name: string, value: string) { this.headers.set(name, value); return this; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.payload = body; return this; },
  };
  await handler(req as NextApiRequest, response as unknown as NextApiResponse);
  assert.ok(response.payload);
  return { statusCode: response.statusCode, payload: response.payload as WorkflowPayload, headers: response.headers };
}

test("CJ commission terms use the connected workspace, include conditions and omit pending or unknown advertisers", async (t) => {
  const store = bootstrapStore();
  const auth = { token: "fixture-cj", requestor_id: "publisher-1", website_id: "website-1" };
  const offsets: number[] = [];
  const contract = { advertiserId: "9", status: "ACTIVE", programTerms: { name: "Publisher terms", actionTerms: [
    { actionTracker: { name: "Online sale", type: "item_sale" }, commissions: [
      { rank: 1, rate: { type: "PERCENT", value: 5, currency: null } },
      { rank: 2, rate: { type: "FIXED_PER_ORDER", value: 10, currency: "USD" }, itemList: { name: "Shoes" }, situation: { name: "New customer" } },
    ] },
  ] } };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-cj");
    if (url.hostname === "advertiser-lookup.api.cj.com") {
      assert.equal(url.searchParams.get("advertiser-ids"), "joined");
      return new Response("<cj-api><advertisers><advertiser><advertiser-id>9</advertiser-id><advertiser-name>Sample Shop</advertiser-name></advertiser></advertisers></cj-api>");
    }
    assert.equal(url.href, "https://programs.api.cj.com/query");
    const { variables } = JSON.parse(String(init.body));
    assert.equal(variables.publisherId, auth.requestor_id);
    offsets.push(variables.offset);
    const resultList = variables.offset === 0 ? [contract] : [{ ...contract, status: "PENDING_OFFER" }, { ...contract, advertiserId: "10" }];
    return Response.json({ data: { publisher: { contracts: { totalCount: 3, resultList } } } });
  });

  const connection = await runHandler(testAccountConnector, { method: "POST", query: { network: "cj" }, body: { auth } });
  assert.equal(connection.statusCode, 200);
  const stored = store.dump();
  const request = { method: "GET", query: { network: "cj" } };
  const settings = await runHandler(accountConnector, request);
  assert.deepEqual(Object.keys(settings.payload.connector).sort(), ["id", "lastTestedAt", "merchants", "network", "status"]);
  const response = await runHandler(advertiserCommissions, request);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(response.payload.commissions, [{ advertiserId: "9", program: "Publisher terms", rules: [
    "Online sale: USD 10 per order · Shoes · New customer", "Online sale: 5%",
  ] }]);
  assert.deepEqual(offsets, [0, 1]);
  assert.deepEqual(store.dump(), stored, "Reading commissions must not change the connected workspace");

  setRequestContextResolverForTests(() => ({ user: { id: "other" }, workspaceId: "other_workspace" }));
  assert.equal((await runHandler(advertiserCommissions, request)).statusCode, 404);
  setRequestContextResolverForTests(() => { throw Object.assign(new Error("Authentication required"), { statusCode: 401 }); });
  assert.equal((await runHandler(advertiserCommissions, request)).statusCode, 401);
  assert.deepEqual(offsets, [0, 1]);
});

test("Rakuten guest commission terms page through active offers with the provider's rates and conditions", async (t) => {
  const auth = { client_id: "fixture", client_secret: "secret", sid: "site-1" };
  const pages: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.hostname, "api.linksynergy.com");
    if (url.pathname === "/token") {
      assert.equal(init.body, "scope=site-1");
      return Response.json({ access_token: "fixture-bearer" });
    }
    assert.equal(url.pathname, "/v1/offers");
    assert.equal(url.searchParams.get("offer_status"), "active");
    assert.equal(url.searchParams.get("advertiser_status"), "active");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-bearer");
    const page = Number(url.searchParams.get("page"));
    pages.push(page);
    const offer = { advertiser: { id: 9, status: "Active" }, status: "Active", name: "Footwear", offer_rules: [
      { sku_list_name: "Sneakers", commissions: [{ commission_type: "sale", description: "5% base; 8% for new customers" }] },
    ] };
    return Response.json({ _metadata: { page, limit: 1, total: 2 }, offers: [page === 1 ? offer : { ...offer, status: "Available" }] });
  });
  const response = await runHandler(advertiserCommissions, { method: "POST", query: { network: "rakuten" }, body: { auth } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.commissions, [{ advertiserId: "9", program: "Footwear", rules: ["Percentage of sale: 5% base; 8% for new customers · Sneakers"] }]);
  assert.deepEqual(pages, [1, 2]);
  const rejected = await runHandler(advertiserCommissions, { method: "POST", query: { network: "testnet" }, body: { auth } });
  assert.equal(rejected.statusCode, 404);
});

test("workspace flow connects, selects, collects, stages, recollects and exports saved data", async (t) => {
  const store = bootstrapStore();
  const fixture = { includeInvalidOffer: false };
  const auth = mockCjNetwork(t, fixture);
  const query = { network: "cj" };
  const connect = { method: "POST", query, body: { auth } };
  const testConnection = await runHandler(testAccountConnector, connect);
  assert.equal(testConnection.statusCode, 200);
  assert.equal(testConnection.payload.connector.status, "connected");
  assert.equal("auth" in testConnection.payload.connector, false);

  const merchants = testConnection.payload.connector.merchants.map((merchant, index) => ({ ...merchant, selected: index === 0 }));
  const saveSelection = await runHandler(accountConnector, { method: "PUT", query, body: { merchants } });
  assert.equal(saveSelection.statusCode, 200);
  assert.equal(saveSelection.payload.connector.merchants.filter((merchant) => merchant.selected).length, 1);
  const reconnected = await runHandler(testAccountConnector, connect);
  assert.equal(reconnected.statusCode, 200);
  assert.deepEqual(reconnected.payload.connector.merchants.map(({ id, selected }) => ({ id, selected })), merchants.map(({ id, selected }) => ({ id, selected })), "reconnecting must retain each advertiser choice");

  const sync = await runHandler(syncAccount, { method: "POST", query, body: { since: null } });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.payload.syncRun.normalizedCount, 1);
  assert.equal(sync.payload.matchingIds.length, 1);

  const offers = await runHandler(accountOffers, { method: "GET", query: {} });
  assert.equal(offers.statusCode, 200);
  assert.ok(offers.payload.offers.length > 0);
  assert.ok(offers.payload.offers[0].sourceOfferId);
  assert.ok(offers.payload.offers[0].raw);

  const connectors = await runHandler(listAccountConnectors, { method: "GET", query: {} });
  assert.equal(connectors.payload.connectors[0].status, "connected");
  assert.equal(connectors.payload.connectors[0].lastSuccessfulSyncAt, sync.payload.syncRun.completedAt);
  assert.equal("auth" in connectors.payload.connectors[0], false);

  const offerHandler = accountOffers;
  const original = offers.payload.offers[0];
  assert.equal(original.staged, false);
  const staged = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: original.id, staged: true } });
  assert.equal(staged.statusCode, 200);
  assert.deepEqual(staged.payload.offer, { ...original, staged: true });
  const malformedStage = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: original.id, staged: "true" } });
  assert.equal(malformedStage.statusCode, 400);
  setRequestContextResolverForTests(() => ({ user: { id: "other_user" }, workspaceId: "other_workspace" }));
  const foreignStage = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: original.id, staged: false } });
  assert.equal(foreignStage.statusCode, 404);
  setRequestContextResolverForTests(() => ({ user: { id: "user_test" }, workspaceId: "workspace_test" }));
  const unchanged = await runHandler(syncAccount, { method: "POST", query, body: { since: sync.payload.syncRun.completedAt } });
  assert.equal(unchanged.statusCode, 200);
  assert.deepEqual(unchanged.payload.matchingIds, []);
  fixture.includeInvalidOffer = true;
  const again = await runHandler(syncAccount, { method: "POST", query, body: { since: unchanged.payload.syncRun.completedAt } });
  assert.equal(again.statusCode, 200);
  assert.equal(again.payload.syncRun.status, "partial_failure");
  const reloaded = await runHandler(offerHandler, { method: "GET", query: {} });
  assert.equal(reloaded.payload.offers.length, 1, "recollection must not duplicate the selected advertiser's offer");
  const saved = reloaded.payload.offers[0];
  assert.equal(saved.staged, true);
  assert.deepEqual(saved.raw, original.raw);
  const csv = buildOfferCsv(reloaded.payload.offers);
  assert.equal(csv.exportedCount, 1);
  assert.deepEqual(csv.failures, []);
  assert.ok(!csv.csv.includes('"checked"'));
  const unstaged = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: saved.id, staged: false } });
  assert.equal(unstaged.statusCode, 200);
  assert.deepEqual(unstaged.payload.offer, { ...saved, staged: false });
  const final = await runHandler(offerHandler, { method: "GET", query: {} });
  assert.equal(final.payload.offers[0].staged, false);
  // A fetch that started before the successful run can save an older connector summary.
  await store.from("connectors").update({ last_successful_sync_at: null }).eq("workspace_id", "workspace_test").eq("network", query.network);
  const refreshed = await runHandler(listAccountConnectors, { method: "GET", query: {} });
  assert.equal(refreshed.payload.connectors[0].merchants.filter((merchant) => merchant.selected).length, 1);
  assert.equal(refreshed.payload.connectors[0].lastSuccessfulSyncAt, unchanged.payload.syncRun.completedAt);
});

test("guest partial collection returns good links and reports errors in the run without writing a workspace", async (t) => {
  const store = bootstrapStore();
  const auth = mockCjNetwork(t);
  const response = await runHandler(fetchGuestOffers, {
    method: "POST", query: { network: "cj" }, body: {
      auth, merchantIds: ["9"], since: null,
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.offers.length, 1);
  assert.match(response.payload.offers[0].id, /^cj:/);
  assert.equal(response.payload.syncRun.status, "partial_failure");
  assert.equal(response.payload.syncRun.fetchedCount, 2);
  assert.equal(response.payload.syncRun.partialFailures.length, 1);
  assert.equal(response.payload.syncRun.partialFailures[0].stage, "conversion");
  assert.equal("failures" in response.payload, false);
  assert.deepEqual(store.dump().sync_runs, []);
  assert.deepEqual(store.dump().offer_snapshots, []);
});

test("connector list batches advertiser pages while keeping networks and workspaces separate", async (t) => {
  const store = bootstrapStore();
  const connectors = [
    { id: "rakuten", network: "rakuten", workspace_id: "workspace_test" },
    { id: "impact", network: "impact", workspace_id: "workspace_test" },
    { id: "cj", network: "cj", workspace_id: "workspace_test" },
    { id: "foreign", network: "cj", workspace_id: "other_workspace" },
  ];
  await store.from("connectors").insert(connectors);
  const rows = Array.from({ length: 1001 }, (_, index) => {
    const connector = index % 2 === 0 ? connectors[2] : connectors[0];
    return {
      id: index, connector_id: connector.id, workspace_id: connector.workspace_id,
      advertiser_id: String(index), advertiser_name: `Shop ${String(index).padStart(4, "0")}`, selected: index % 3 === 0,
    };
  });
  await store.from("advertiser_selections").insert([
    ...[...rows].reverse(),
    { ...rows[0], id: 1001, connector_id: "foreign", workspace_id: "other_workspace" },
  ]);
  const from = t.mock.method(store, "from");

  const response = await runHandler(listAccountConnectors, { method: "GET", query: {} });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.payload.connectors.map(({ network }) => network), ["cj", "impact", "rakuten"]);
  for (const connector of response.payload.connectors) {
    assert.deepEqual(connector.merchants, rows.filter((row) => row.connector_id === connector.id)
      .map(({ advertiser_id, advertiser_name, selected }) => ({ id: advertiser_id, name: advertiser_name, selected })));
  }
  assert.equal(from.mock.calls.filter(({ arguments: [table] }) => table === "advertiser_selections").length, 2);
});

test("Test Network connects and collects selected fixtures without credentials or workspace writes", async (t) => {
  const store = bootstrapStore();
  const externalFetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Test Network must use fixtures");
  });

  await store.from("connectors").insert({ id: "legacy-test", workspace_id: "workspace_test", network: "testnet", status: "connected" });
  const before = store.dump();
  const query = { network: "testnet" };
  const connection = await runHandler(testGuestConnector, { method: "POST", query, body: {} });
  assert.equal(connection.statusCode, 200);
  const merchant = connection.payload.merchants.find((candidate) => candidate.name === "24S");
  assert.ok(merchant?.selected);

  const rates = await runHandler(advertiserCommissions, { method: "GET", query });
  assert.equal(rates.statusCode, 200);
  assert.deepEqual(rates.payload.commissions.map(({ advertiserId }) => advertiserId), connection.payload.merchants.map(({ id }) => id));
  assert.deepEqual(rates.payload.commissions.find(({ advertiserId }) => advertiserId === merchant.id)?.rules, ["8% on first orders"]);

  const collection = await runHandler(fetchGuestOffers, {
    method: "POST", query, body: { merchantIds: [merchant.id] },
  });
  assert.equal(collection.statusCode, 200);
  assert.equal(collection.payload.syncRun.status, "success");
  assert.deepEqual(collection.payload.offers.map((offer) => [offer.network, offer.merchantName]), [["testnet", "24S"]]);
  assert.equal(new URL(collection.payload.offers[0].destinationUrl).hostname, "example.com");

  const allOffers = await runHandler(fetchGuestOffers, {
    method: "POST", query, body: { merchantIds: connection.payload.merchants.map(({ id }) => id) },
  });
  assert.equal(allOffers.payload.offers.length, 7);
  const dates = allOffers.payload.offers.find(({ title }) => title === "15% Off City Stays");
  assert.ok(dates?.startsAt && dates.endsAt && dates.startsAt < dates.endsAt);

  const account = await runHandler(testAccountConnector, { method: "POST", query, body: {} });
  assert.equal(account.statusCode, 400);
  const accountSync = await runHandler(syncAccount, { method: "POST", query, body: {} });
  assert.equal(accountSync.statusCode, 400);
  assert.deepEqual(accountSync.payload.error, account.payload.error);
  const realNetwork = { network: "cj" };
  const realConnect = await runHandler(testGuestConnector, { method: "POST", query: realNetwork, body: {} });
  assert.equal(realConnect.statusCode, 400);
  const realCollection = await runHandler(fetchGuestOffers, { method: "POST", query: realNetwork, body: { merchantIds: ["unknown"] } });
  assert.equal(realCollection.statusCode, 400);
  assert.equal(externalFetch.mock.callCount(), 0);
  assert.deepEqual(store.dump(), before);
});

test("inherited object names are rejected as unsupported networks", async () => {
  bootstrapStore();
  const guestTest = testGuestConnector;
  const guestFetch = fetchGuestOffers;
  const connector = accountConnector;
  for (const network of ["toString", "constructor", "__proto__"]) {
    for (const [handler, method, body] of [
      [guestTest, "POST", { auth: {} }],
      [guestFetch, "POST", { auth: {}, merchantIds: ["9"] }],
      [connector, "GET", undefined],
      [connector, "PUT", { merchants: [] }],
    ] as const) {
      const response = await runHandler(handler, { method, query: { network }, body });
      assert.equal(response.statusCode, 400, `${method} ${network}`);
      assert.equal(response.payload.error.type, "validation");
      assert.match(response.payload.error.message, /Unsupported connector/);
    }
  }
});

test("invalid collection periods fail before offers are saved", async () => {
  const store = bootstrapStore();
  const response = await runHandler(syncAccount, {
    method: "POST", query: { network: "cj" }, body: { since: "2026-02-28T00:00:00.000Z", day: "2026-02-31", through: "2026-03-10" },
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.payload.error, { type: "validation", message: "Invalid collection period" });
  assert.deepEqual(store.dump().sync_runs, []);
  const offers = await runHandler(accountOffers, { method: "GET", query: {} });
  assert.equal(offers.payload.offers.length, 0);
});

test("unauthenticated requests cannot change connector settings", async () => {
  bootstrapStore();
  setRequestContextResolverForTests(() => {
    throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  });
  const response = await runHandler(testAccountConnector, {
    method: "POST", query: { network: "cj" },
  });
  assert.equal(response.statusCode, 401);
});

async function seedOffer(t: TestContext) {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), { workspaceId: "workspace_test" });
  await runManualSync("cj", { workspaceId: "workspace_test" });
  return { store, offer: (await getOffers({ workspaceId: "workspace_test" }))[0] };
}

test("stage requests only change selection and reject the retired review action", async (t) => {
  const { offer } = await seedOffer(t);
  const query = {};
  const method = "PATCH";
  for (const body of [{}, { id: offer.id, checked: true }, { id: offer.id, staged: "true" }]) {
    assert.equal((await runHandler(accountOffers, { method, query, body })).statusCode, 400);
  }
  const body = { id: offer.id, staged: true, title: "must not replace title", workspaceId: "other" };
  const staged = await runHandler(accountOffers, { method, query, body });
  assert.equal(staged.statusCode, 200);
  assert.deepEqual(staged.payload.offer, { ...offer, staged: true });
  const unstaged = await runHandler(accountOffers, { method, query, body: { id: offer.id, staged: false } });
  assert.deepEqual(unstaged.payload.offer, offer);
});

test("stage requests reject foreign IDs and unauthenticated access", async (t) => {
  const { offer } = await seedOffer(t);
  const request = { method: "PATCH", query: {}, body: { id: offer.id, staged: true } };
  setRequestContextResolverForTests(() => ({ user: { id: "other_user" }, workspaceId: "someone_else" }));
  assert.equal((await runHandler(accountOffers, request)).statusCode, 404);
  setRequestContextResolverForTests(() => { throw Object.assign(new Error("Authentication required"), { statusCode: 401 }); });
  assert.equal((await runHandler(accountOffers, request)).statusCode, 401);
});

test("a failed stage write does not report success or update the offer", async (t) => {
  const { offer, store } = await seedOffer(t);
  t.mock.method(store, "from", () => { throw new Error("DB unavailable"); });
  const response = await runHandler(accountOffers, { method: "PATCH", query: {}, body: { id: offer.id, staged: true } });
  assert.equal(response.statusCode, 500);
  assert.notEqual(store.dump().offer_snapshots.find((row) => row.id === offer.id)?.staged, true);
});
