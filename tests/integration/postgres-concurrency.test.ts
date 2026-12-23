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

type Offer = { id: string; workspace_id: string; connector_id: string; network: string;
  terms: string; staged: boolean; raw_json: unknown; checked: boolean; checked_at: string };

function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

const readOffer = "select to_jsonb(c) from public.coupon_snapshots c where id = 'old_id';";

function stageOffer(offer: Offer, staged: boolean) {
  return `update public.coupon_snapshots set staged = ${staged}
    where workspace_id = ${sqlString(offer.workspace_id)} and id = ${sqlString(offer.id)};`;
}

function saveCollection(offer: Offer, runId: string, terms = offer.terms) {
  const incoming = { ...offer, terms, raw_json: { runId } };
  const run = {
    id: runId, workspace_id: offer.workspace_id, connector_id: offer.connector_id,
    network: offer.network, status: "success", fetched_count: 1, normalized_count: 1,
    created_at: "2026-10-16T10:00:00Z", completed_at: "2026-10-16T10:01:00Z",
  };
  return `select public.save_sync_result(
    '{"status":"connected","sync_status":"success"}'::jsonb,
    ${sqlString(JSON.stringify(run))}::jsonb,
    jsonb_build_array(${sqlString(JSON.stringify(incoming))}::jsonb)
  );`;
}

test("Postgres preserves stage and recollected details in both transaction orders", { timeout: 45_000 }, async (t) => {
  const editor = new PsqlSession();
  const collector = new PsqlSession();
  const observer = new PsqlSession();
  t.after(() => Promise.all([editor.close(), collector.close(), observer.close()]));

  await Promise.all([editor, collector, observer].map((session) =>
    session.query("set statement_timeout = '15s'; set standard_conforming_strings = on;")));
  const [stagePid, collectPid] = await Promise.all([editor, collector].map((session) =>
    session.query("select pg_backend_pid();").then(Number)));
  assert.ok(Number.isInteger(stagePid) && stagePid > 0);
  assert.ok(Number.isInteger(collectPid) && collectPid > 0);

  async function currentOffer(): Promise<Offer> {
    return JSON.parse(await observer.query(readOffer));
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

  const initial = await currentOffer();
  assert.equal(initial.id, "old_id", "Run storage-postgres.sql before the concurrency check");
  assert.equal(initial.staged, false);
  assert.equal(initial.checked, true);
  assert.ok(initial.checked_at);
  for (const stageFirst of [true, false]) {
    for (const staged of [true, false]) {
      const previous = await currentOffer();
      const runId = `concurrent_${stageFirst ? "stage_first" : "collection_first"}_${staged}`;
      const terms = `Updated terms for ${runId}`;
      const selection = stageOffer(previous, staged);
      const collection = saveCollection(previous, runId, terms);
      if (stageFirst) {
        await editor.query(`begin; set local role service_role; ${selection}`);
        await finishInOrder(editor, collector, stagePid, collectPid, collection);
      } else {
        await collector.query(`begin; ${collection}`);
        await finishInOrder(collector, editor, collectPid, stagePid, `set role service_role; ${selection} reset role;`);
      }
      const saved = await currentOffer();
      assert.equal(saved.staged, staged);
      assert.equal(saved.terms, terms);
      assert.deepEqual(saved.raw_json, { runId });
      assert.equal(saved.checked, initial.checked);
      assert.equal(saved.checked_at, initial.checked_at);
    }
  }
  t.diagnostic("Staging and unstaging each preserve fresh benefit terms in either transaction order");
});
