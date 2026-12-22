import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";
import { waitFor } from "./waitFor.ts";

const marker = "__affitalink_query_done__";

class PsqlSession {
  private readonly process = spawn("psql", [
    "-X", "-qAtw", "-v", "ON_ERROR_STOP=1", "--dbname=affitalink_storage_test",
  ], { stdio: ["pipe", "pipe", "pipe"] });
  private readonly closed: Promise<void>;
  private pending?: {
    lines: string[];
    resolve: (result: string) => void;
    reject: (error: Error) => void;
  };
  private error?: Error;

  constructor() {
    let stderr = "";
    this.process.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    const output = createInterface({ input: this.process.stdout });
    output.on("line", (line) => {
      const pending = this.pending;
      if (!pending) return;
      if (line === marker) {
        this.pending = undefined;
        pending.resolve(pending.lines.join("\n"));
      } else pending.lines.push(line);
    });
    this.closed = new Promise((resolve) => {
      this.process.once("close", () => { output.close(); resolve(); });
    });
    this.process.once("error", (error) => this.fail(error));
    this.process.stdin.on("error", (error) => this.fail(error));
    this.process.once("exit", (code) => {
      this.fail(new Error(`psql exited with ${code}: ${stderr.trim()}`));
    });
  }

  private fail(error: Error) {
    this.error = error;
    this.pending?.reject(error);
    this.pending = undefined;
  }

  query(sql: string) {
    if (this.error) return Promise.reject(this.error);
    assert.equal(this.pending, undefined, "Send one query at a time on each session");
    return new Promise<string>((resolve, reject) => {
      this.pending = { lines: [], resolve, reject };
      this.process.stdin.write(`${sql}\n\\echo ${marker}\n`);
    });
  }

  async close() {
    this.process.kill();
    await this.closed;
  }
}

type Coupon = { id: string; workspace_id: string; connector_id: string; network: string;
  terms: string; staged: boolean; checked: boolean; checked_at: string | null; raw_json: unknown };

function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

const readCoupon = "select to_jsonb(c) from public.coupon_snapshots c where id = 'old_id';";

function checkCoupon(coupon: Coupon) {
  return `public.set_offer_checked(${sqlString(coupon.workspace_id)}, ${sqlString(coupon.id)},
    true, ${sqlString(JSON.stringify(coupon))}::jsonb)`;
}

function stageCoupon(coupon: Coupon, staged: boolean) {
  return `update public.coupon_snapshots set staged = ${staged}
    where workspace_id = ${sqlString(coupon.workspace_id)} and id = ${sqlString(coupon.id)};`;
}

function saveCollection(coupon: Coupon, runId: string, terms = coupon.terms) {
  const incoming = { ...coupon, terms, raw_json: { runId } };
  const run = {
    id: runId, workspace_id: coupon.workspace_id, connector_id: coupon.connector_id,
    network: coupon.network, status: "success", fetched_count: 1, normalized_count: 1,
    created_at: "2026-10-16T10:00:00Z", completed_at: "2026-10-16T10:01:00Z",
  };
  return `select public.save_sync_result(
    '{"status":"connected","sync_status":"success"}'::jsonb,
    ${sqlString(JSON.stringify(run))}::jsonb,
    jsonb_build_array(${sqlString(JSON.stringify(incoming))}::jsonb)
  );`;
}

test("Postgres serializes collection, check and stage writes on the same offer", { timeout: 45_000 }, async (t) => {
  const checker = new PsqlSession();
  const collector = new PsqlSession();
  const observer = new PsqlSession();
  t.after(() => Promise.all([checker.close(), collector.close(), observer.close()]));

  await Promise.all([checker, collector, observer].map((session) =>
    session.query("set statement_timeout = '15s'; set standard_conforming_strings = on;")));
  const [checkPid, collectPid] = await Promise.all([checker, collector].map((session) =>
    session.query("select pg_backend_pid();").then(Number)));
  assert.ok(Number.isInteger(checkPid) && checkPid > 0);
  assert.ok(Number.isInteger(collectPid) && collectPid > 0);

  async function currentCoupon(): Promise<Coupon> {
    return JSON.parse(await observer.query(readCoupon));
  }

  async function finishInOrder(holder: PsqlSession, waiter: PsqlSession, blocker: number, blocked: number, sql: string) {
    const result = waiter.query(sql).then(() => null, (error: unknown) => ({ error }));
    try {
      await waitFor("the second Postgres session to block on the first", async () =>
        await observer.query(`select ${blocker} = any(pg_blocking_pids(${blocked}));`) === "t");
      await holder.query("commit;");
    } catch (error) {
      await holder.query("rollback;");
      throw error;
    }
    const failure = await result;
    if (failure) throw failure.error;
  }

  // Capture what the collector saw before the check transaction saved its timestamp.
  let previous = await currentCoupon();
  assert.equal(previous.id, "old_id", "Run storage-postgres.sql before the concurrency check");
  const checkedAt = await checker.query(`begin; select to_jsonb(checked_at) from ${checkCoupon(previous)};`);
  assert.ok(checkedAt);
  await finishInOrder(checker, collector, checkPid, collectPid, saveCollection(previous, "concurrent_same"));
  let saved = await currentCoupon();
  assert.equal(saved.checked, true);
  assert.equal(saved.checked_at, JSON.parse(checkedAt));
  assert.deepEqual(saved.raw_json, { runId: "concurrent_same" });
  t.diagnostic("An unchanged collection waits for the check and keeps its timestamp");

  previous = saved;
  await checker.query(`begin; select checked_at from ${checkCoupon(previous)};`);
  await finishInOrder(checker, collector, checkPid, collectPid,
    saveCollection(previous, "concurrent_changed", "New benefit terms"));
  saved = await currentCoupon();
  assert.equal(saved.terms, "New benefit terms");
  assert.equal(saved.checked, false);
  assert.equal(saved.checked_at, null);
  t.diagnostic("A collection with new terms waits for the check and clears it");

  previous = saved;
  await collector.query(`begin; ${saveCollection(previous, "concurrent_stale_check", "Latest benefit terms")}`);
  await finishInOrder(collector, checker, collectPid, checkPid, `
    do $$
    begin
      perform ${checkCoupon(previous)};
      raise exception 'Expected stale check conflict';
    exception when serialization_failure then
      if SQLERRM <> 'link changed' then raise; end if;
    end;
    $$;
  `);
  saved = await currentCoupon();
  assert.equal(saved.terms, "Latest benefit terms");
  assert.equal(saved.checked, false);
  assert.equal(saved.checked_at, null);
  t.diagnostic("A stale check waits for the collection and receives SQLSTATE 40001");

  assert.equal(saved.staged, false);
  previous = saved;
  await checker.query(`begin; set local role service_role; ${stageCoupon(previous, true)}`);
  await finishInOrder(checker, collector, checkPid, collectPid,
    saveCollection(previous, "concurrent_stage", "Updated terms while staged"));
  saved = await currentCoupon();
  assert.equal(saved.terms, "Updated terms while staged");
  assert.equal(saved.staged, true);

  previous = saved;
  await collector.query(`begin; ${saveCollection(previous, "concurrent_unstage", "Updated terms while unstaging")}`);
  await finishInOrder(collector, checker, collectPid, checkPid,
    `set role service_role; ${stageCoupon(previous, false)} reset role;`);
  saved = await currentCoupon();
  assert.equal(saved.terms, "Updated terms while unstaging");
  assert.equal(saved.staged, false);
  t.diagnostic("Staging and unstaging each preserve fresh benefit terms in either transaction order");
});
