import test from "node:test";
import assert from "node:assert/strict";
import { createFakeSupabaseClient } from "./support/fakeSupabaseClient.ts";
import { benefitContent } from "../lib/offerRecord.ts";
import { buildOfferCsv } from "../lib/offerCsv.ts";
import { getShellForPath } from "../lib/appShells.ts";
import { connectAndFetchMerchants } from "../lib/server/connectors.ts";
import { getOffers, runManualSync } from "../lib/server/syncEngine.ts";
import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";
import type { BrowserConnector, Merchant, Offer, SavedOffer, SyncRun } from "../lib/collectionTypes.ts";
import type { StoreClient } from "../lib/server/supabaseStore.ts";
import { setRequestContextResolverForTests } from "../lib/server/requestAuth.ts";
import { setSupabaseClientForTests } from "../lib/server/dataStore.ts";
import testGuestConnector from "../pages/api/guest/connectors/[network]/test.ts";
import fetchGuestOffers from "../pages/api/guest/fetch/[network].ts";
import accountOffers from "../pages/api/offers/index.ts";
import syncAccount from "../pages/api/sync/[network].ts";
import listAccountConnectors from "../pages/api/connectors/index.ts";
import accountConnector from "../pages/api/connectors/[network].ts";
import testAccountConnector from "../pages/api/connectors/[network]/test.ts";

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
  offers: SavedOffer[];
  coupons: Offer[];
  merchants: Merchant[];
  syncRun: SyncRun;
  error: { type: string; message: string };
};

async function runHandler(handler: NextApiHandler, req: { method: string; query: NextApiRequest["query"]; body?: unknown }) {
  const response = {
    statusCode: 200,
    payload: null as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.payload = body; return this; },
  };
  await handler(req as NextApiRequest, response as unknown as NextApiResponse);
  assert.ok(response.payload);
  return { statusCode: response.statusCode, payload: response.payload as WorkflowPayload };
}

test("workspace flow connects, selects, collects, checks, recollects and exports saved data", async () => {
  bootstrapStore();
  const testConnection = await runHandler(testAccountConnector, {
    method: "POST", query: { network: "testnet" }, body: { auth: { test_token_77777: "77777", test_sid_77777: "77777" } },
  });
  assert.equal(testConnection.statusCode, 200);
  assert.equal(testConnection.payload.connector.hasCredentials, true);
  assert.equal("auth" in testConnection.payload.connector, false);

  const merchants = testConnection.payload.connector.merchants.map((merchant, index) => ({ ...merchant, selected: index === 0 }));
  const saveSelection = await runHandler(accountConnector, { method: "PUT", query: { network: "testnet" }, body: { merchants } });
  assert.equal(saveSelection.statusCode, 200);
  assert.equal(saveSelection.payload.connector.merchants.filter((merchant) => merchant.selected).length, 1);
  const reconnected = await runHandler(testAccountConnector, {
    method: "POST", query: { network: "testnet" }, body: { auth: { test_token_77777: "77777", test_sid_77777: "77777" } },
  });
  assert.equal(reconnected.statusCode, 200);
  assert.deepEqual(reconnected.payload.connector.merchants.map(({ id, selected }) => ({ id, selected })), merchants.map(({ id, selected }) => ({ id, selected })), "reconnecting must retain each advertiser choice");

  const sync = await runHandler(syncAccount, { method: "POST", query: { network: "testnet" }, body: { from: "2020-01-01", to: "2035-01-01" } });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.payload.syncRun.normalizedCount, 1);

  const offers = await runHandler(accountOffers, { method: "GET", query: {} });
  assert.equal(offers.statusCode, 200);
  assert.ok(offers.payload.offers.length > 0);
  assert.equal(offers.payload.offers[0].checked, false);
  assert.equal(offers.payload.offers[0].checkedAt, null);
  assert.ok(offers.payload.offers[0].sourceOfferId);
  assert.ok(offers.payload.offers[0].raw);

  const connectors = await runHandler(listAccountConnectors, { method: "GET", query: {} });
  assert.equal(connectors.payload.connectors[0].hasCredentials, true);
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
  const checked = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: original.id, checked: true, expected: benefitContent(original) } });
  assert.equal(checked.statusCode, 200);
  const again = await runHandler(syncAccount, { method: "POST", query: { network: "testnet" }, body: { from: "2020-01-01", to: "2035-01-01" } });
  assert.equal(again.statusCode, 200);
  const reloaded = await runHandler(offerHandler, { method: "GET", query: {} });
  assert.equal(reloaded.payload.offers.length, 1, "recollection must not duplicate the selected advertiser's offer");
  const saved = reloaded.payload.offers[0];
  assert.equal(saved.staged, true);
  assert.equal(saved.checked, true);
  assert.equal(saved.checkedAt, checked.payload.offer.checkedAt);
  assert.deepEqual(saved.raw, original.raw);
  const csv = buildOfferCsv(reloaded.payload.offers);
  assert.equal(csv.exportedCount, 1);
  assert.deepEqual(csv.failures, []);
  assert.ok(!csv.csv.includes('"checked"'));
  const unstaged = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: saved.id, staged: false } });
  assert.equal(unstaged.statusCode, 200);
  assert.deepEqual(unstaged.payload.offer, { ...saved, staged: false });
  const unchecked = await runHandler(offerHandler, { method: "PATCH", query: {}, body: { id: saved.id, checked: false, expected: benefitContent(saved) } });
  assert.equal(unchecked.statusCode, 200);
  const final = await runHandler(offerHandler, { method: "GET", query: {} });
  assert.equal(final.payload.offers[0].checked, false);
  assert.equal(final.payload.offers[0].staged, false);
  assert.equal((await runHandler(listAccountConnectors, { method: "GET", query: {} })).payload.connectors[0].merchants.filter((merchant) => merchant.selected).length, 1);
});

test("guest fetch returns coupons without writing a workspace", async () => {
  bootstrapStore();
  const response = await runHandler(fetchGuestOffers, {
    method: "POST", query: { network: "testnet" }, body: {
      auth: { test_token_77777: "77777", test_sid_77777: "77777" }, merchantIds: ["13816"], from: "2020-01-01", to: "2035-01-01",
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.coupons.length, 1);
  assert.match(response.payload.coupons[0].id, /^testnet:/);
  assert.equal(response.payload.syncRun.status, "success");
  assert.equal(response.payload.syncRun.fetchedCount, 1);
  assert.deepEqual(response.payload.syncRun.partialFailures, []);
  assert.ok(response.payload.syncRun.excluded.length >= 0);
});

test("Test Network connects and collects selected fixtures without credentials or workspace writes", async (t) => {
  const store = bootstrapStore();
  const externalFetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Test Network must use fixtures");
  });

  const query = { network: "testnet", test: "1" };
  const connection = await runHandler(testGuestConnector, { method: "POST", query, body: {} });
  assert.equal(connection.statusCode, 200);
  const merchant = connection.payload.merchants.find((candidate) => candidate.name === "24S");
  assert.ok(merchant?.selected);

  const collection = await runHandler(fetchGuestOffers, {
    method: "POST", query, body: { merchantIds: [merchant.id], from: "2026-12-22", to: "2027-01-21" },
  });
  assert.equal(collection.statusCode, 200);
  assert.equal(collection.payload.syncRun.status, "success");
  assert.deepEqual(collection.payload.coupons.map((offer) => [offer.network, offer.merchantName]), [["testnet", "24S"]]);
  assert.equal(new URL(collection.payload.coupons[0].destinationUrl).hostname, "example.com");

  const account = await runHandler(testAccountConnector, { method: "POST", query, body: {} });
  assert.equal(account.statusCode, 400);
  const realNetwork = { network: "cj", test: "1" };
  const realConnect = await runHandler(testGuestConnector, { method: "POST", query: realNetwork, body: {} });
  assert.equal(realConnect.statusCode, 400);
  const realCollection = await runHandler(fetchGuestOffers, { method: "POST", query: realNetwork, body: { merchantIds: ["unknown"] } });
  assert.equal(realCollection.statusCode, 400);
  assert.equal(externalFetch.mock.callCount(), 0);
  assert.deepEqual(store.dump().connectors, []);
  assert.deepEqual(store.dump().coupon_snapshots, []);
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

test("invalid fetch dates fail before coupons are saved", async () => {
  bootstrapStore();
  await runHandler(testAccountConnector, {
    method: "POST", query: { network: "testnet" }, body: { auth: { test_token_77777: "77777", test_sid_77777: "77777" } },
  });
  const response = await runHandler(syncAccount, {
    method: "POST", query: { network: "testnet" }, body: { from: "2026-02-31", to: "2026-03-10" },
  });
  assert.equal(response.statusCode, 400);
  const offers = await runHandler(accountOffers, { method: "GET", query: {} });
  assert.equal(offers.payload.offers.length, 0);
});

test("unauthenticated requests cannot change connector settings", async () => {
  bootstrapStore();
  setRequestContextResolverForTests(() => {
    throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  });
  const response = await runHandler(testAccountConnector, {
    method: "POST", query: { network: "testnet" }, body: { auth: { test_token_77777: "77777", test_sid_77777: "77777" } },
  });
  assert.equal(response.statusCode, 401);
});

test("dashboard is the product entry point and login is the only public shell", () => {
  assert.equal(getShellForPath("/"), "dashboard");
  assert.equal(getShellForPath("/login"), "public");
  assert.equal(getShellForPath("/coupons"), "dashboard");
});

async function seedCheckableOffer() {
  const store = bootstrapStore();
  await connectAndFetchMerchants("testnet", { test_token_77777: "77777", test_sid_77777: "77777" }, { workspaceId: "workspace_test" });
  await runManualSync("testnet", { workspaceId: "workspace_test" });
  return { store, offer: (await getOffers({ workspaceId: "workspace_test" }))[0], handler: accountOffers };
}

test("checking and unchecking through the API only change check fields and use server time", async () => {
  const { offer, handler } = await seedCheckableOffer();
  const input = { id: offer.id, checked: true, expected: benefitContent(offer), checkedAt: "2000-01-01", title: "must not replace title", workspaceId: "other" };
  const before = Date.now();
  const checked = await runHandler(handler, { method: "PATCH", query: {}, body: input });
  assert.equal(checked.statusCode, 200);
  assert.equal(checked.payload.offer.checked, true);
  assert.ok(checked.payload.offer.checkedAt && Date.parse(checked.payload.offer.checkedAt) >= before);
  assert.deepEqual({ ...checked.payload.offer, checked: false, checkedAt: null }, offer);
  const listed = await runHandler(handler, { method: "GET", query: {} });
  assert.deepEqual(listed.payload.offers.find((row) => row.id === offer.id), checked.payload.offer);
  const unchecked = await runHandler(handler, { method: "PATCH", query: {}, body: { ...input, checked: false } });
  assert.equal(unchecked.statusCode, 200);
  assert.deepEqual(unchecked.payload.offer, offer);
});

test("check requests reject malformed values, foreign IDs and unauthenticated access", async () => {
  const { offer, handler } = await seedCheckableOffer();
  const input = { id: offer.id, checked: true, expected: benefitContent(offer) };
  for (const body of [{}, { ...input, checked: "true" }, { ...input, expected: {} }, { ...input, expected: { ...input.expected, endsAt: "invalid" } }]) {
    assert.equal((await runHandler(handler, { method: "PATCH", query: {}, body })).statusCode, 400);
  }
  setRequestContextResolverForTests(() => ({ user: { id: "other_user" }, workspaceId: "someone_else" }));
  assert.equal((await runHandler(handler, { method: "PATCH", query: {}, body: input })).statusCode, 404);
  setRequestContextResolverForTests(() => { throw Object.assign(new Error("Authentication required"), { statusCode: 401 }); });
  assert.equal((await runHandler(handler, { method: "PATCH", query: {}, body: input })).statusCode, 401);
});

test("a stale check is rejected after recollection and a failed write never reports success", async () => {
  const { offer, handler, store } = await seedCheckableOffer();
  const input = { id: offer.id, checked: true, expected: benefitContent(offer) };
  await store.from("coupon_snapshots").update({ terms: "Changed terms" }).eq("id", offer.id);
  const response = await runHandler(handler, { method: "PATCH", query: {}, body: input });
  assert.equal(response.statusCode, 409);
  assert.equal(store.dump().coupon_snapshots.find((row) => row.id === offer.id)?.checked, false);
  const rpc = store.rpc;
  store.rpc = (name, args) => name === "set_offer_checked" ? Promise.resolve({ data: null, error: { message: "DB unavailable" } }) : rpc(name, args);
  assert.equal((await runHandler(handler, { method: "PATCH", query: {}, body: input })).statusCode, 500);
});
