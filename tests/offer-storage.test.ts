import type { CollectionExclusion, CollectionFailure, SourceOffer } from "../lib/collectionTypes.ts";
import { errorDetails } from "../lib/errorDetails.ts";
import type { OfferBatch } from "../lib/server/offerBatch.ts";
import type { RpcArgs } from "./support/fakeSupabaseClient.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readOfferRecord } from "../lib/offerRecord.ts";
import { createFakeSupabaseClient } from "./support/fakeSupabaseClient.ts";
import { mockCjNetwork } from "./support/mockCjNetwork.ts";
import { connectAndFetchMerchants, saveMerchants } from "../lib/server/connectors.ts";
import { getOffers, runManualSync } from "../lib/server/syncEngine.ts";
import type { StoreClient } from "../lib/server/supabaseStore.ts";
import { setSupabaseClientForTests } from "../lib/server/supabaseStore.ts";

function bootstrapStore(initialState = {}) {
  const store = createFakeSupabaseClient(initialState);
  setSupabaseClientForTests(store as unknown as StoreClient);
  return store;
}

const workspace = { workspaceId: "workspace_test" };
const offer = {
  sourceOfferId: "source:42", merchantId: "9", merchantName: "Shop", title: "Sale",
  description: '한글, "offer"\nsecond line', terms: "Members only", couponCode: "Save-0",
  startsAt: "2026-10-01T00:00:00.000Z", endsAt: "2026-10-31T23:59:59.000Z",
  destinationUrl: "https://example.com/?a=1&b=2", sourceUrl: "https://example.com/source",
  raw: { extra: [0, false, { $: { lang: "ko" }, _: "정보" }], terms: "Do not remap this" },
};
function batch(offers: SourceOffer[], extra: Partial<OfferBatch> = {}): OfferBatch {
  return { offers, failures: [], excluded: [], fetchedCount: offers.length, ...extra };
}

test("older rows recover the full source ID and start in Inbox", () => {
  const row = readOfferRecord({ network: "cj", merchantId: "9", logicalKey: "cj:9:group:42", raw: { list: [0, false] } });
  assert.equal(row.sourceOfferId, "group:42");
  assert.equal(row.staged, false);
  assert.deepEqual(row.raw, { list: [0, false] });
  assert.equal(readOfferRecord({ network: "cj", merchantId: "9", id: "unrelated" }).sourceOfferId, "");
});

test("account save and reread retain every common field, raw source and outcomes without reinterpreting raw terms", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const failure: CollectionFailure = { stage: "conversion", type: "validation", message: "Invalid date", raw: { date: "bad", extra: [0, false] } };
  const excluded: CollectionExclusion = { reason: "not_a_benefit", raw: { kind: "ad" } };
  await runManualSync("cj", { ...workspace, fetchOffers: async () => batch([{ ...offer, terms: "" }], { failures: [failure], excluded: [excluded], fetchedCount: 3 }) });
  const [saved] = await getOffers(workspace);
  for (const field of Object.keys(offer) as (keyof typeof offer)[]) assert.deepEqual(saved[field], field === "terms" ? "" : offer[field], field);
  assert.equal(saved.staged, false);
  assert.ok(saved.lastSeenAt);
  assert.ok(saved.createdAt);
  const [run] = store.dump().sync_runs;
  assert.equal(run.workspace_id, workspace.workspaceId);
  assert.equal(run.status, "partial_failure");
  assert.deepEqual(run.partial_failures_json, [failure]);
  assert.deepEqual(run.excluded_json, [excluded]);
});

test("recollection updates offer details without replacing a selection and keeps the last valid result", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  await runManualSync("cj", { ...workspace, fetchOffers: async () => batch([offer]) });
  const [first] = await getOffers(workspace);
  await store.from("offer_snapshots").update({ staged: true }).eq("id", first.id);
  await runManualSync("cj", { ...workspace, fetchOffers: async () => batch([{ ...offer, raw: { updated: [false, 0] } }]) });
  const [same] = await getOffers(workspace);
  assert.equal(same.staged, true);
  assert.equal(same.createdAt, first.createdAt);
  await runManualSync("cj", { ...workspace, fetchOffers: async () => batch([{ ...offer, startsAt: "bad" }]) });
  assert.deepEqual(await getOffers(workspace), [same]);
  await runManualSync("cj", { ...workspace, fetchOffers: async () => batch([{ ...offer, couponCode: "New" }]) });
  const saved = await getOffers(workspace);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, first.id);
  assert.equal(saved[0].staged, true);
  assert.equal(saved[0].couponCode, "New");
});

test("CJ Today includes an older promotion edited today and excludes an unchanged older promotion", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T12:00:00.000Z") });
  bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const dated = (day: string) => ({ ...offer, raw: { "last-updated": [day] } });
  const first = await runManualSync("cj", { ...workspace, since: null, fetchOffers: async () => batch([dated("10/20/2026")]) });
  t.mock.timers.tick(60_000);
  const options = { ...workspace, since: "2026-10-25T00:00:00.000Z", day: "2026-10-25", through: "2026-10-25" };
  const unchanged = await runManualSync("cj", { ...options, fetchOffers: async () => batch([dated("10/20/2026")]) });
  assert.deepEqual(unchanged.matchingIds, []);
  const edited = await runManualSync("cj", { ...options, fetchOffers: async () => batch([{ ...dated("10/25/2026"), couponCode: "Edited" }]) });
  assert.deepEqual(edited.matchingIds, first.matchingIds);
  assert.equal((await getOffers(workspace))[0].startsAt, offer.startsAt);
});

test("CJ rescans when selected advertisers change and resumes incremental requests afterward", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T12:00:00.000Z") });
  bootstrapStore();
  const { merchants } = await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  await saveMerchants("cj", merchants.map((merchant) => ({ ...merchant, selected: merchant.id === "9" })), workspace);
  const next = { ...offer, merchantId: "10", merchantName: "Second Shop" };
  const fetchOffers = async (_network: unknown, _auth: unknown, ids: string[], since?: string) => {
    requests.push(since);
    return batch([offer, next].filter(({ merchantId }) => ids.includes(merchantId)));
  };
  const requests: (string | undefined)[] = [];
  const first = await runManualSync("cj", { ...workspace, since: null, fetchOffers });
  t.mock.timers.tick(60_000);
  const same = await runManualSync("cj", { ...workspace, since: null, fetchOffers });
  assert.deepEqual(same.matchingIds, []);
  await saveMerchants("cj", merchants.map((merchant) => ({ ...merchant, selected: true })), workspace);
  t.mock.timers.tick(60_000);
  const expanded = await runManualSync("cj", { ...workspace, since: null, fetchOffers });
  const saved = await getOffers(workspace);
  assert.deepEqual(expanded.matchingIds, [saved.find(({ merchantId }) => merchantId === "10")?.id]);
  t.mock.timers.tick(60_000);
  const repeat = await runManualSync("cj", { ...workspace, since: null, fetchOffers });
  assert.deepEqual(repeat.matchingIds, []);
  assert.deepEqual(requests, [undefined, first.completedAt, undefined, expanded.completedAt]);
});

test("storage errors propagate once without replacing a fetched run with a false zero-item result", async (t) => {
  const store = bootstrapStore();
  await connectAndFetchMerchants("cj", mockCjNetwork(t), workspace);
  const originalRpc = store.rpc;
  const writes: RpcArgs[] = [];
  store.rpc = (name, args) => {
    if (name !== "save_sync_result") return originalRpc(name, args);
    writes.push(args);
    return Promise.resolve({ data: null, error: { message: "Storage unavailable" } });
  };
  await assert.rejects(runManualSync("cj", { ...workspace, fetchOffers: async () => batch([offer]) }), (error) => errorDetails(error).type === "storage");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].sync_run?.fetched_count, 1);
  assert.equal(store.dump().offer_snapshots.length, 0);
});

test("account reread loads beyond one Supabase page and keeps workspace boundaries", async () => {
  const rows = Array.from({ length: 2001 }, (_, index) => ({
    id: String(index).padStart(5, "0"), workspace_id: "owner", network: "cj", status: "active",
    merchant_id: "9", logical_key: `cj:9:${index}`, raw_json: { index }, updated_at: "2026-10-16",
  }));
  bootstrapStore({ offer_snapshots: [...rows, { ...rows[0], id: "other", workspace_id: "other" }] });
  const saved = await getOffers({ workspaceId: "owner" });
  assert.equal(saved.length, 2001);
  assert.equal(new Set(saved.map((row) => row.id)).size, 2001);
  assert.ok(saved.every((row) => row.workspaceId === "owner"));
});
