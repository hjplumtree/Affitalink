import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { localDateInput } from "../lib/localDate.ts";
import { discoveryDateRange, wasDiscovered } from "../lib/offerDiscovery.ts";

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

test("discovery presets use local days and start the week on Monday", () => {
  const sunday = new Date(2027, 0, 3, 20);
  assert.deepEqual(discoveryDateRange("today", sunday), { from: "2027-01-03", to: "2027-01-03" });
  assert.deepEqual(discoveryDateRange("yesterday", sunday), { from: "2027-01-02", to: "2027-01-03" });
  assert.deepEqual(discoveryDateRange("week", sunday), { from: "2026-12-28", to: "2027-01-03" });
  assert.deepEqual(discoveryDateRange("week", new Date(2027, 0, 4, 8)), { from: "2027-01-04", to: "2027-01-04" });

  const range = { from: "2027-01-02", to: "2027-01-03" };
  assert.equal(wasDiscovered(new Date(2027, 0, 2, 0).toISOString(), range), true);
  assert.equal(wasDiscovered(new Date(2027, 0, 3, 23, 59).toISOString(), range), true);
  assert.equal(wasDiscovered(new Date(2027, 0, 4, 0).toISOString(), range), false);
  assert.equal(wasDiscovered(undefined, range), false);
});

test("last fetch uses the exact timestamp, including offers fetched at its start", () => {
  const range = { since: "2026-12-23T13:00:00.000Z" };
  assert.equal(wasDiscovered("2026-12-23T12:59:59.999Z", range), false);
  assert.equal(wasDiscovered("2026-12-23T13:00:00.000Z", range), true);
  assert.equal(wasDiscovered("2026-12-23T13:00:00.001Z", range), true);
});
