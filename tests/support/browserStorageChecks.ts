import type { SyncRun } from "../../lib/collectionTypes";
import { errorDetails } from "../../lib/errorDetails";

type BrowserWorkspace = typeof import("../../lib/client/browserWorkspace");

import { buildOfferCsv } from "../../lib/offerCsv.ts";

// Browser-only integration checks. The temporary test page supplies the real
// browserWorkspace module; never run this on an origin containing user data.
const MARKER = "affitalink.storage-test";
const EXPECTED = "affitalink.storage-test.expected";
const offer = {
  id: "cj:9:source:42", logicalKey: "cj:9:source:42", network: "cj",
  sourceOfferId: "source:42", merchantId: "9", merchantName: "테스트 Shop", title: "Sale",
  description: '한글, "offer"\nsecond line', terms: "Members only", couponCode: "Save-0",
  startsAt: "2026-10-01T00:00:00.000Z", endsAt: "2026-10-31T23:59:59.000Z",
  destinationUrl: "https://example.com/?a=1&b=2", sourceUrl: "https://example.com/source",
  raw: { extra: [0, false, { $: { lang: "ko" }, _: "정보" }] }, fetchedAt: "2026-10-16T10:00:00Z",
};
const run: SyncRun = {
  id: "storage-test-run", network: "cj", status: "partial_failure", fetchedCount: 3, normalizedCount: 1,
  partialFailures: [{ stage: "conversion", message: "Invalid date", raw: { date: "bad", zero: 0 } }],
  excluded: [{ reason: "not_a_benefit", raw: { values: [0, false] } }],
  createdAt: "2026-10-16T10:00:00Z", completedAt: "2026-10-16T10:01:00Z",
};

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function guard() { assert(location.hostname === "affitalink-storage.localhost", "Use the isolated test origin"); }
async function openDatabase(version?: number) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = version ? indexedDB.open("affitalink", version) : indexedDB.open("affitalink");
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("coupons", { keyPath: "id" });
      store.createIndex("network", "network");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function writeRows(rows: object[], version?: number) {
  const db = await openDatabase(version);
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction("coupons", "readwrite");
    rows.forEach((row) => tx.objectStore("coupons").put(row));
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export async function readStoredSyncRuns() {
  guard();
  const db = await openDatabase();
  try {
    const request = db.transaction("syncRuns", "readonly").objectStore("syncRuns").getAll();
    return await new Promise<SyncRun[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function runBrowserStorageChecks(workspace: BrowserWorkspace) {
  guard();
  assert(!(await indexedDB.databases()).some((db) => db.name === "affitalink"), "Existing database: do not overwrite");
  assert(!localStorage.getItem("affitalink.browser.workspace.v1"), "Existing settings: do not overwrite");
  localStorage.setItem(MARKER, "owned");
  const passed = [];
  const { sourceOfferId: _sourceOfferId, ...legacy } = offer;
  await writeRows([legacy], 1);
  let [saved] = await workspace.listBrowserOffers();
  assert(saved.sourceOfferId === "source:42" && !saved.staged, "Legacy defaults / identity");
  assert(JSON.stringify(saved.raw) === JSON.stringify(offer.raw), "Legacy raw preservation");
  const upgraded = await openDatabase();
  try {
    assert(upgraded.version === 4 && upgraded.objectStoreNames.contains("offers"), "Offer store upgrade");
    assert(!upgraded.objectStoreNames.contains("coupons"), "Retired offer store name");
  } finally { upgraded.close(); }
  passed.push("PASS: IndexedDB v1 → v4, offer store renamed and existing row preserved");

  const merchants = [{ id: "9", name: "Selected", selected: true }, { id: "10", name: "Not selected", selected: false }];
  workspace.saveBrowserConnector("cj", { status: "connected", merchants });
  await workspace.saveBrowserOffers([offer], [run]);
  [saved] = await workspace.listBrowserOffers();
  assert(saved.createdAt === undefined, "Recollection cannot date a previously undated offer");
  for (const field of Object.keys(offer) as (keyof typeof offer)[]) assert(JSON.stringify(saved[field]) === JSON.stringify(offer[field]), `Round trip: ${field}`);
  assert(JSON.stringify(await readStoredSyncRuns()) === JSON.stringify([run]), "Outcome raw round trip");
  passed.push("PASS: all fields, nested raw, 0/false, line breaks, failure and exclusion records");

  await workspace.setBrowserOfferStaged({ id: saved.id, staged: true });
  for (const field of ["merchantName", "title", "description", "terms", "couponCode", "destinationUrl", "startsAt", "endsAt"] as const) {
    const value = field.endsWith("At") ? "2026-10-15T00:00:00Z" : "Changed";
    await workspace.saveBrowserOffers([{ ...offer, [field]: value }]);
    [saved] = await workspace.listBrowserOffers();
    assert(saved.staged && saved[field] === value, `Recollection updates ${field} and keeps the selection`);
  }
  passed.push("PASS: changes to offer details keep the user's selection");

  await Promise.all([
    workspace.saveBrowserOffers([{ ...offer, raw: { concurrent: 1 } }]),
    workspace.saveBrowserOffers([{ ...offer, raw: { concurrent: 2 } }]),
  ]);
  const before = await workspace.listBrowserOffers();
  assert(before.length === 1 && before[0].staged, "Concurrent upserts");
  passed.push("PASS: concurrent saves keep one row and preserve the selection");

  let failed = false;
  const beforeHistory = await readStoredSyncRuns();
  try {
    await workspace.saveBrowserOffers([
      { ...offer, title: "Must roll back" },
      { ...offer, id: "invalid", raw: { cannotClone: () => {} } },
    ], [{ ...run, id: "must-not-save" }]);
  } catch { failed = true; }
  assert(failed, "Storage error must reject");
  assert(JSON.stringify(await workspace.listBrowserOffers()) === JSON.stringify(before), "Offer rollback");
  assert(JSON.stringify(await readStoredSyncRuns()) === JSON.stringify(beforeHistory), "History rollback");
  passed.push("PASS: storage failure rolls back links and history together");

  await workspace.saveBrowserOffers([], [{ ...run, id: "failed-fetch", status: "failed", normalizedCount: 0 }]);
  assert(JSON.stringify(await workspace.listBrowserOffers()) === JSON.stringify(before), "Missing / invalid items must not delete links");
  assert(JSON.stringify(workspace.getBrowserConnector("cj")?.merchants) === JSON.stringify(merchants), "Selections must survive saves");
  passed.push("PASS: failed/empty collection preserves existing links and advertiser choices");

  const started = "2026-10-17T10:00:00Z";
  const completed = "2026-10-17T10:01:00Z";
  const later = "2026-10-18T10:00:00Z";
  await workspace.saveBrowserOffers([], [
    { ...run, id: "success-fetch", status: "success", createdAt: started, completedAt: completed },
    { ...run, id: "later-partial-fetch", createdAt: later },
    { ...run, id: "other-network-fetch", network: "rakuten", status: "success", createdAt: later },
  ]);
  const history = await workspace.readBrowserCollectionHistory("workspace", "cj");
  assert(history?.completedAt === completed, "Latest successful fetch uses the selected network and ignores partial results");

  [saved] = await workspace.listBrowserOffers();
  const unstaged = await workspace.setBrowserOfferStaged({ id: saved.id, staged: false });
  assert(JSON.stringify(unstaged) === JSON.stringify({ ...saved, staged: false }), "Unstage only changes the selection");
  await Promise.all([
    workspace.setBrowserOfferStaged({ id: saved.id, staged: true }),
    workspace.saveBrowserOffers([{ ...offer, terms: "Changed after load", raw: { metadata: "only" } }]),
  ]);
  [saved] = await workspace.listBrowserOffers();
  assert(saved.staged && saved.terms === "Changed after load", "Concurrent recollection and stage must both persist");

  let missing = false;
  try { await workspace.setBrowserOfferStaged({ id: "missing", staged: true }); }
  catch (error) { missing = errorDetails(error).statusCode === 404; }
  assert(missing, "A missing offer must reject a stage change");
  const exported = buildOfferCsv(await workspace.listBrowserOffers());
  assert(exported.exportedCount === 1 && exported.failures.length === 0, "Saved browser data must export");
  assert(exported.csv.endsWith(`,"${saved.destinationUrl}"`) && !exported.csv.includes('"staged"'), "CSV includes offer fields only");
  assert(JSON.stringify((await workspace.listBrowserOffers())[0].raw) === JSON.stringify({ metadata: "only" }), "Export must not change stored raw");
  passed.push("PASS: staging survives collection and the CSV exports offer fields without changing raw");

  const midnightRun = {
    ...run, id: "midnight-fetch", status: "success" as const,
    createdAt: "2026-10-30T23:59:59Z", completedAt: "2026-10-31T00:00:01Z",
  };
  const newOffer = { ...offer, id: "cj:9:new", logicalKey: "cj:9:new", sourceOfferId: "new", fetchedAt: midnightRun.createdAt };
  await workspace.saveBrowserOffers([newOffer], [midnightRun]);
  const firstSaved = (await workspace.listBrowserOffers()).find(({ id }) => id === newOffer.id);
  assert(firstSaved?.createdAt === midnightRun.completedAt, "A fetch across midnight uses its completion date as first seen");
  await workspace.saveBrowserOffers([{ ...newOffer, fetchedAt: "2026-11-01T10:00:00Z" }]);
  const savedAgain = (await workspace.listBrowserOffers()).find(({ id }) => id === newOffer.id);
  assert(savedAgain?.createdAt === firstSaved.createdAt, "Recollection preserves the original creation date");
  assert(savedAgain?.changedAt === midnightRun.completedAt, "Identical offers retain their observed change time");
  await workspace.saveBrowserOffers([{ ...newOffer, terms: "Updated", fetchedAt: "2026-11-02T10:00:00Z" }]);
  const updated = (await workspace.listBrowserOffers()).find(({ id }) => id === newOffer.id);
  assert(updated?.changedAt === "2026-11-02T10:00:00Z", "An existing offer gets a new change time when its terms change");
  sessionStorage.setItem(EXPECTED, JSON.stringify({ offers: await workspace.listBrowserOffers(), runs: await readStoredSyncRuns() }));
  return passed.join("\n");
}

export async function checkBrowserReload(workspace: BrowserWorkspace) {
  guard();
  const stored = sessionStorage.getItem(EXPECTED);
  const expected = stored && JSON.parse(stored);
  assert(expected, "Run checks before reloading");
  assert(JSON.stringify(await workspace.listBrowserOffers()) === JSON.stringify(expected.offers), "Reloaded links differ");
  assert(JSON.stringify(await readStoredSyncRuns()) === JSON.stringify(expected.runs), "Reloaded history differs");
  return "PASS: full reload preserves fields, stage, raw data, and failure/exclusion records";
}

export async function cleanBrowserTestData() {
  guard();
  assert(localStorage.getItem(MARKER) === "owned", "Not test-owned data");
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("affitalink");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  localStorage.removeItem("affitalink.browser.workspace.v1");
  localStorage.removeItem(MARKER);
  sessionStorage.removeItem(EXPECTED);
  return "Test data removed";
}
