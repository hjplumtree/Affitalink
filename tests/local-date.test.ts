import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { localDateInput } from "../lib/localDate.ts";
import { collectionWindow, matchesCollection } from "../lib/collectionPeriod.ts";

test("date inputs and CSV filenames follow the local day on both sides of UTC midnight", () => {
  const cases = [
    ["Asia/Seoul", "2026-10-16T23:20:00Z", "2026-10-17"],
    ["America/Los_Angeles", "2026-10-17T02:00:00Z", "2026-10-16"],
    ["UTC", "2026-10-17T02:00:00Z", "2026-10-17"],
  ];
  for (const [zone, instant, expected] of cases) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `import { localDateInput } from "./lib/localDate.ts"; process.stdout.write(localDateInput(0, new Date(${JSON.stringify(instant)})))`], {
      cwd: path.join(import.meta.dirname, ".."), env: { ...process.env, TZ: zone }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, expected, zone);
  }
});

test("relative dates cross months, leap days and years without changing the input date", () => {
  const now = new Date(2026, 11, 20, 8, 30);
  const original = now.getTime();
  assert.equal(localDateInput(30, now), "2027-01-19");
  assert.equal(now.getTime(), original);
  assert.equal(localDateInput(1, new Date(2028, 1, 28, 8)), "2028-02-29");
  assert.equal(localDateInput(-1, new Date(2026, 0, 1, 8)), "2025-12-31");
});

test("collection presets use local days and start the week on Monday", () => {
  const sunday = new Date(2027, 0, 3, 20);
  assert.deepEqual(collectionWindow("today", null, sunday), { since: new Date(2027, 0, 3).toISOString(), day: "2027-01-03", through: "2027-01-03" });
  assert.deepEqual(collectionWindow("yesterday", null, sunday), { since: new Date(2027, 0, 2).toISOString(), day: "2027-01-02", through: "2027-01-03" });
  assert.deepEqual(collectionWindow("week", null, sunday), { since: new Date(2026, 11, 28).toISOString(), day: "2026-12-28", through: "2027-01-03" });
  assert.equal(collectionWindow("week", null, new Date(2027, 0, 4, 8)).day, "2027-01-04");
});

test("last fetch excludes changes already observed at the previous successful fetch", () => {
  const last = "2026-12-23T13:00:00.000Z";
  const now = "2026-12-23T14:00:00.000Z";
  const offer = { network: "impact", raw: {}, changedAt: last };
  assert.equal(matchesCollection(offer, collectionWindow("latest"), now), true);
  assert.equal(matchesCollection(offer, collectionWindow("latest", last), now), false);
  assert.equal(matchesCollection({ ...offer, changedAt: "2026-12-23T13:00:00.001Z" }, collectionWindow("latest", last), now), true);
  assert.equal(matchesCollection({ ...offer, network: "cj", raw: { "last-updated": ["2026-12-23T13:01:00Z"] } }, collectionWindow("latest", last), now), true);
});

test("calendar collection uses CJ updates and falls back to changes observed by the workspace", () => {
  const window = { day: "2026-12-23", through: "2026-12-23", since: "2026-12-23T00:00:00.000Z" };
  const completed = "2026-12-23T15:00:00.000Z";
  const cj = { network: "cj", raw: { "last-updated": ["Wed Dec 23 02:11:23 PST 2026"] } };
  assert.equal(matchesCollection(cj, window, completed), true);
  assert.equal(matchesCollection({ ...cj, raw: { "last-updated": ["12/23/2026"] } }, window, completed), true);
  assert.equal(matchesCollection({ ...cj, changedAt: completed, raw: { "last-updated": ["12/22/2026"] } }, window, completed), false);
  assert.equal(matchesCollection({ ...cj, raw: { "last-updated": ["12/24/2026"] } }, window, completed), false);
  assert.equal(matchesCollection({ network: "rakuten", raw: {}, changedAt: window.since }, window, completed), true);
  assert.equal(matchesCollection({ network: "rakuten", raw: {} }, window, completed), false);
});
