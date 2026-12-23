import type { SourceOffer } from "../lib/collectionTypes.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createFakeSupabaseClient } from "./support/fakeSupabaseClient.ts";
import { mockCjNetwork } from "./support/mockCjNetwork.ts";
import { fetchNormalizedOffers, isOfferInRange, normalizeOffer, runManualSync } from "../lib/server/syncEngine.ts";
import { createId } from "../lib/server/dataStore.ts";
import { normalizeEbayDeal } from "../lib/server/networkAdapters/ebay.ts";
import { createEmptyCredentials } from "../lib/networks.ts";
import { connectAndFetchMerchants, fetchAdvertisers, saveMerchants } from "../lib/server/connectors.ts";
import { getSafeInternalPath } from "../lib/safeRedirect.ts";
import { encryptObject } from "../lib/server/crypto.ts";
import type { StoreClient } from "../lib/server/supabaseStore.ts";
import { setSupabaseClientForTests } from "../lib/server/dataStore.ts";

function offerBatch(offers: SourceOffer[]) {
  return { offers, failures: [], excluded: [], fetchedCount: offers.length };
}

const workspace = { workspaceId: "workspace_test" };

function bootstrapStore(workspaceId = workspace.workspaceId) {
  const store = createFakeSupabaseClient({ workspaces: [{ id: workspaceId, name: "Test" }] });
  setSupabaseClientForTests(store as unknown as StoreClient);
  return store;
}

test("coupon identity stays stable when the title changes", () => {
  bootstrapStore();
  const base = { sourceOfferId: "42", merchantId: "9", merchantName: "Shop", title: "First title" };
  assert.equal(normalizeOffer("cj", base).logicalKey, normalizeOffer("cj", { ...base, title: "New title" }).logicalKey);
});

test("stored object IDs keep the full UUID", () => {
  bootstrapStore();
  assert.match(createId("sync"), /^sync_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("date filtering keeps coupons active during the selected range", () => {
  bootstrapStore();
  assert.equal(isOfferInRange({ startsAt: "2026-09-10", endsAt: "2026-09-30" }, "2026-09-20", "2026-09-25"), true);
  assert.equal(isOfferInRange({ startsAt: "2026-10-01", endsAt: "2026-10-30" }, "2026-09-20", "2026-09-25"), false);
  assert.equal(isOfferInRange({ startsAt: "", endsAt: "" }, "2026-09-20", "2026-09-25"), true);
});

test("date filtering includes the entire end date and handles Unix epoch dates", () => {
  assert.equal(isOfferInRange({ startsAt: "2026-09-25T23:59:59.999Z" }, null, "2026-09-25"), true);
  assert.equal(isOfferInRange({ startsAt: "2026-09-26T00:00:00Z" }, null, "2026-09-25"), false);
  assert.equal(isOfferInRange({ endsAt: "1969-12-31T23:59:59Z" }, "1970-01-01", null), false);
  assert.equal(isOfferInRange({ endsAt: "1970-01-01T00:00:00Z" }, "1970-01-02", null), false);
  assert.equal(isOfferInRange({ startsAt: "1970-01-01T00:00:00Z" }, null, "1969-12-31"), false);
});

test("provider duplicates collapse to one coupon before saving", async () => {
  bootstrapStore();
  const coupon = { sourceOfferId: "same", merchantId: "9", merchantName: "Shop", title: "Offer" };
  const result = await fetchNormalizedOffers(
    "testnet",
    {},
    ["9"],
    { offerFetcher: async () => offerBatch([coupon, { ...coupon, title: "Latest offer" }]) }
  );
  assert.equal(result.fetchedCount, 2);
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].title, "Latest offer");
});

test("eBay deals map into the shared coupon model", () => {
  bootstrapStore();
  const coupon = normalizeEbayDeal({
    itemId: "v1|123|0",
    title: "Headphones",
    itemAffiliateWebUrl: "https://ebay.example/affiliate",
    itemWebUrl: "https://ebay.example/item",
    dealEndDate: "2026-10-01T00:00:00Z",
    price: { value: "79.99", currency: "USD" },
    marketingPrice: {
      discountPercentage: "20",
      originalPrice: { value: "99.99", currency: "USD" },
    },
  });
  assert.equal(coupon.sourceOfferId, "v1|123|0");
  assert.equal(coupon.merchantId, "ebay-deals");
  assert.equal(coupon.destinationUrl, "https://ebay.example/affiliate");
  assert.equal(coupon.endsAt, "2026-10-01T00:00:00Z");
  assert.match(coupon.description, /20% off/);
});

test("eBay credentials include practical marketplace defaults", () => {
  assert.deepEqual(createEmptyCredentials("ebay"), {
    client_id: "",
    client_secret: "",
    marketplace_id: "EBAY_US",
    delivery_country: "US",
  });
});

test("eBay connection checks Deal API access", async () => {
  const originalFetch = global.fetch;
  const calls: { url: string; options: RequestInit }[] = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/oauth2/token")) {
      return Response.json({ access_token: "access-token" });
    }
    return Response.json({ dealItems: [] });
  };

  try {
    bootstrapStore();
    const advertisers = await fetchAdvertisers("ebay", {
      client_id: "client-id",
      client_secret: "client-secret",
      marketplace_id: "EBAY_US",
      delivery_country: "US",
    });
    assert.deepEqual(advertisers, [{ id: "ebay-deals", name: "eBay Deals" }]);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /oauth2\/token/);
    assert.match(calls[1].url, /commissionable=true/);
    assert.equal(new Headers(calls[1].options.headers).get("X-EBAY-C-MARKETPLACE-ID"), "EBAY_US");
  } finally {
    global.fetch = originalFetch;
  }
});

test("eBay settings reject malformed marketplace values before a request", async () => {
  bootstrapStore();
  await assert.rejects(
    () => fetchAdvertisers("ebay", {
      client_id: "client-id",
      client_secret: "client-secret",
      marketplace_id: "US",
      delivery_country: "United States",
    }),
    /Marketplace ID must look like EBAY_US/
  );
});

test("login redirects stay inside Affitalink", () => {
  assert.equal(getSafeInternalPath("/links?network=cj"), "/links?network=cj");
  assert.equal(getSafeInternalPath("https://example.com"), "/");
  assert.equal(getSafeInternalPath("//example.com"), "/");
  assert.equal(getSafeInternalPath("/\\example.com"), "/");
});

test("connector writes reject unknown networks before storage", async () => {
  bootstrapStore();
  await assert.rejects(() => saveMerchants("unknown", [], workspace), /Unsupported connector/);
});

test("sync updates coupons without marking unseen records missing", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const coupon = { sourceOfferId: "one", merchantId: "9", merchantName: "Shop", title: "Offer", description: "", couponCode: "SAVE", destinationUrl: "", sourceUrl: "", startsAt: "", endsAt: "", raw: {} };
  await runManualSync("cj", { ...workspace, fetchOffers: async () => offerBatch([coupon]) });
  await runManualSync("cj", { ...workspace, fetchOffers: async () => offerBatch([]) });
  assert.equal(store.dump().coupon_snapshots[0].status, "active");
});

test("repeated sync updates one stable coupon row", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const coupon = { sourceOfferId: "stable", merchantId: "9", merchantName: "Shop", title: "First title", raw: {} };
  await runManualSync("cj", { ...workspace, fetchOffers: async () => offerBatch([coupon]) });
  const firstId = store.dump().coupon_snapshots[0].id;
  await runManualSync("cj", { ...workspace, fetchOffers: async () => offerBatch([{ ...coupon, title: "Updated title" }]) });
  const saved = store.dump().coupon_snapshots;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, firstId);
  assert.equal(saved[0].title, "Updated title");
});

test("sync retains good results and records the original invalid item as a partial failure", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const source = { originalDate: "invalid", other: [0, false] };
  const coupon = { sourceOfferId: "stable", merchantId: "9", merchantName: "Shop", title: "Valid", raw: { originalDate: "" } };
  const result = await runManualSync("cj", {
    ...workspace,
    fetchOffers: async () => offerBatch([coupon, { ...coupon, title: "Invalid", endsAt: "invalid", raw: source }]),
  });
  assert.equal(result.status, "partial_failure");
  assert.equal(result.fetchedCount, 2);
  assert.equal(store.dump().coupon_snapshots[0].title, "Valid");
  assert.deepEqual(result.partialFailures[0].raw, source);
});

test("sync uses the requested workspace for every stored coupon", async (t) => {
  const store = bootstrapStore("workspace_team");
  await connectAndFetchMerchants("cj", mockCjNetwork(t), { workspaceId: "workspace_team" });
  await runManualSync("cj", { workspaceId: "workspace_team" });
  assert.ok(store.dump().coupon_snapshots.every((coupon) => coupon.workspace_id === "workspace_team"));
});

test("auth provider avoids eager Supabase client creation at module load", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../components/AuthProvider.tsx"), "utf8");
  assert.equal(source.includes("const fallbackSupabase = getSupabaseBrowserClient();"), false);
  assert.match(source, /useEffect\(\(\) => \{\s+if \(typeof window === "undefined"\) return;/);
});

test("production encryption requires a stable configured secret", () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSecret = process.env.AFFITALINK_SECRET;
  try {
    Object.assign(process.env, { NODE_ENV: "production" });
    delete process.env.AFFITALINK_SECRET;
    assert.throws(() => encryptObject({ token: "secret" }), /AFFITALINK_SECRET is required/);
  } finally {
    if (previousNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.assign(process.env, { NODE_ENV: previousNodeEnv });
    if (previousSecret === undefined) delete process.env.AFFITALINK_SECRET;
    else process.env.AFFITALINK_SECRET = previousSecret;
  }
});
