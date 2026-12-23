import { errorDetails } from "../../lib/errorDetails";
// Temporary entry for the real Links page with fake network replies, on an
// isolated origin. No network credentials or external requests are used.
import { useEffect, useRef, useState } from "react";
import * as workspace from "../../lib/client/browserWorkspace";
import { readStoredSyncRuns } from "./browserStorageChecks";

const base = {
  merchantId: "9", merchantName: "Sample Shop", description: "20% off selected items",
  terms: "Members only", couponCode: "SAVE20", startsAt: null, endsAt: null,
  destinationUrl: "https://example.com/", sourceUrl: "https://example.com/",
  status: "active", raw: { original: [0, false] },
};
function guard() { if (location.hostname !== "affitalink-storage.localhost") throw new Error("Use the isolated test origin"); }

export default function LinksWorkflowCheckPage() {
  const frame = useRef<HTMLIFrameElement>(null);
  const scenario = useRef("success");
  const failRowSave = useRef(false);
  const [ready, setReady] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [status, setStatus] = useState("Test data only");

  useEffect(() => setMounted(true), []);

  async function prepare() {
    guard();
    if (localStorage.getItem("affitalink.browser.workspace.v1")) throw new Error("Existing settings: refusing to overwrite");
    const rows = await workspace.listBrowserOffers();
    const runs = await readStoredSyncRuns();
    if (rows.length || runs.length) throw new Error("Existing data: refusing to overwrite");
    for (const network of ["cj", "rakuten"] as const) {
      workspace.saveBrowserConnector(network, { status: "connected", merchants: [{ id: "9", name: "Sample Shop", selected: true }, { id: "10", name: "Unselected Shop", selected: false }] });
      workspace.saveSessionCredentials(network, network === "cj" ? { token: "fixture-token", requestor_id: "fixture-company", website_id: "fixture-website" } : { fixture: "fake" });
    }
    // Older browser workspaces can still contain rows for removed connectors.
    const removedNetwork = "retired-provider";
    const retiredOfferId = `${removedNetwork}:9:old`;
    workspace.saveBrowserConnector(removedNetwork, { status: "connected", merchants: [{ id: "9", name: "Sample Shop", selected: true }] });
    await workspace.saveBrowserOffers([{ ...base, network: removedNetwork, title: "Retired offer", id: retiredOfferId,
      logicalKey: retiredOfferId, sourceOfferId: "old", fetchedAt: new Date().toISOString() }]);
    setReady(true);
    setStatus("Prepared");
  }

  function attach() {
    const child = frame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
    if (!child) return;
    const nativeFetch = child.fetch.bind(child);
    child.fetch = async (url, options) => {
      if (!String(url).includes("/api/guest/fetch/")) return nativeFetch(url, options);
      const network = String(url).split("/").pop()!;
      const partial = scenario.current === "partial";
      const changed = scenario.current === "changed";
      const failure = partial && network === "rakuten";
      const key = `${network}:9:fixture-0`;
      const offers = failure ? [] : [{
        ...base,
        network,
        sourceOfferId: "fixture-0",
        id: key,
        logicalKey: key,
        title: `${network.toUpperCase()} offer 1`,
        fetchedAt: new Date().toISOString(),
        terms: changed ? "New terms" : base.terms,
        startsAt: changed ? "2026-12-21T12:00:00Z" : null,
        endsAt: changed && network === "cj" ? "2026-12-27T12:00:00Z" : null,
      }];
      const partialFailures = failure ? [{ stage: "collection", type: "transport", message: "Network unavailable", raw: null }]
        : partial ? [{ stage: "conversion", message: "Invalid date", raw: { date: "bad" } }] : [];
      const run = {
        id: crypto.randomUUID(), network, status: failure ? "failed" : partialFailures.length ? "partial_failure" : "success",
        normalizedCount: offers.length, fetchedCount: offers.length + partialFailures.length,
        partialFailures, excluded: [], createdAt: new Date().toISOString(), completedAt: new Date().toISOString(),
      };
      return new Response(JSON.stringify({ ok: !failure, offers, syncRun: run, ...(failure ? { error: { message: "Network unavailable" } } : {}) }), { status: failure ? 502 : 200, headers: { "Content-Type": "application/json" } });
    };
    const put = child.IDBObjectStore.prototype.put;
    child.IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, ...args) {
      if (this.name === "offers" && failRowSave.current) throw new DOMException("Test storage failure", "QuotaExceededError");
      return put.call(this, value, ...args);
    };
    setStatus("Links ready");
  }

  return <main>
    <h1>Workflow checks</h1>
    <button disabled={!mounted} onClick={() => prepare().catch((error) => setStatus(errorDetails(error).message || ""))}>Prepare test</button>{" | "}
    <label>Response <select defaultValue="success" onChange={(event) => { scenario.current = event.target.value; }}>
      {["success", "partial", "changed"].map((value) => <option key={value}>{value}</option>)}
    </select></label>{" | "}
    <label><input type="checkbox" onChange={(event) => { failRowSave.current = event.target.checked; }} />Fail row save</label>{" | "}
    <button onClick={() => frame.current?.contentWindow?.location.reload()}>Reload links</button>
    <p role="status">{status}</p>
    {ready ? <iframe ref={frame} src="/links" title="Links under test" onLoad={attach} style={{ width: "100%", height: "760px", border: "1px solid" }} /> : null}
  </main>;
}
