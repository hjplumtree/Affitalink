import { errorDetails } from "../../lib/errorDetails";
// Temporary entry for the real Links page with fake network replies, on an
// isolated origin. No network credentials or external requests are used.
import { useEffect, useRef, useState } from "react";
import * as workspace from "../../lib/client/browserWorkspace";
import { readStoredSyncRuns } from "./browserStorageChecks";

const MARKER = "affitalink.links-test";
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
  const pendingReply = useRef<(() => void) | null>(null);
  const calls = useRef(0);
  const lastRequest = useRef<{ network: string; merchantIds: string[]; from: string; to: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [framePath, setFramePath] = useState("/links");
  const [status, setStatus] = useState("Test data only");
  const [saved, setSaved] = useState("");
  const [csv, setCsv] = useState("");
  const [downloads, setDownloads] = useState(0);

  useEffect(() => setMounted(true), []);

  async function prepare() {
    guard();
    if (localStorage.getItem("affitalink.browser.workspace.v1")) throw new Error("Existing settings: refusing to overwrite");
    const rows = await workspace.listBrowserOffers();
    const runs = await readStoredSyncRuns();
    if (rows.length || runs.length) throw new Error("Existing data: refusing to overwrite");
    localStorage.setItem(MARKER, "owned");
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
      if (String(url) === "/api/guest/connectors/cj/test") return new Response(JSON.stringify({
        merchants: [{ id: "10", name: "Unselected Shop", selected: true }, { id: "9", name: "Sample Shop", selected: true }],
      }), { headers: { "Content-Type": "application/json" } });
      if (!String(url).includes("/api/guest/fetch/")) return nativeFetch(url, options);
      calls.current += 1;
      setStatus(`Requests: ${calls.current}`);
      const network = String(url).split("/").pop()!;
      const { merchantIds, from, to } = JSON.parse(options?.body as string);
      lastRequest.current = { network, merchantIds, from, to };
      const mode = scenario.current;
      if (mode === "delay") await new Promise<void>((resolve) => { pendingReply.current = resolve; });
      const failure = mode === "failure" || (mode === "first-failure" && network === "cj") || (mode === "partial" && network === "rakuten");
      const coupons = failure || mode === "empty" ? [] : Array.from({ length: ["pages", "csv", "csv-errors"].includes(mode) ? 51 : 1 }, (_, index) => ({
        ...base, network, sourceOfferId: `fixture-${index}`, id: `${network}:9:fixture-${index}`,
        logicalKey: `${network}:9:fixture-${index}`, title: `${network.toUpperCase()} offer ${index + 1}`,
        fetchedAt: new Date().toISOString(),
        terms: mode === "changed" ? "New terms" : base.terms,
        ...(mode === "changed" ? { startsAt: "2026-12-21T12:00:00Z", endsAt: network === "cj" ? "2026-12-27T12:00:00Z" : null } : {}),
        ...(mode.startsWith("csv") ? {
          title: mode === "csv-errors" && index < 2 ? `${network.toUpperCase()} invalid ${index}` : `${network.toUpperCase()} offer ${index + 1}`,
          description: '한글, "offer"\r\nSecond line', terms: index === 0 ? base.terms : ["Members, only", "A\nB", 0, false],
          startsAt: "2026-10-01T09:00:00+09:00", endsAt: mode === "csv-errors" && index < 2 ? "bad" : null,
        } : {}),
      }));
      const partialFailures = failure ? [{ stage: "collection", type: "transport", message: "Network unavailable", raw: null }]
        : mode === "partial" ? [{ stage: "conversion", message: "Invalid date", raw: { date: "bad" } }] : [];
      const run = {
        id: crypto.randomUUID(), network, status: failure ? "failed" : partialFailures.length ? "partial_failure" : "success",
        normalizedCount: coupons.length, fetchedCount: coupons.length + partialFailures.length,
        partialFailures, excluded: [], createdAt: new Date().toISOString(), completedAt: new Date().toISOString(),
      };
      return new Response(JSON.stringify({ ok: !failure, coupons, syncRun: run, ...(failure ? { error: { message: "Network unavailable" } } : {}) }), { status: failure ? 502 : 200, headers: { "Content-Type": "application/json" } });
    };
    const put = child.IDBObjectStore.prototype.put;
    child.IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, ...args) {
      if (this.name === "coupons" && (scenario.current === "storage-failure" || failRowSave.current)) throw new DOMException("Test storage failure", "QuotaExceededError");
      return put.call(this, value, ...args);
    };
    // Observe the actual download bytes without replacing the native download.
    const createUrl = child.URL.createObjectURL;
    child.URL.createObjectURL = function (blob) {
      if (blob instanceof child.Blob && blob.type.startsWith("text/csv")) {
        blob.text().then(setCsv);
        setDownloads((count) => count + 1);
      }
      return createUrl.call(this, blob);
    };
    setStatus("Links ready");
  }

  async function inspect() {
    const rows = await workspace.listBrowserOffers();
    const runs = await readStoredSyncRuns();
    setSaved(JSON.stringify({ count: rows.length, staged: rows.filter((row) => row.staged).map(({ id }) => id), runs: runs.length, requests: calls.current, lastRequest: lastRequest.current, cjSelections: workspace.getBrowserConnector("cj")?.merchants.map(({ id, selected }) => ({ id, selected })) }));
  }
  async function changeBehindPage() {
    const rows = await workspace.listBrowserOffers();
    await workspace.saveBrowserOffers(rows.map((row) => ({ ...row, terms: "Changed in another tab" })));
    setStatus("Stored terms changed; visible page still has old details");
  }
  async function clean() {
    guard();
    if (localStorage.getItem(MARKER) !== "owned") throw new Error("Not test-owned");
    setReady(false);
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("affitalink");
      request.onsuccess = () => resolve(); request.onerror = () => reject(request.error);
    });
    localStorage.removeItem("affitalink.browser.workspace.v1");
    sessionStorage.removeItem("affitalink.session.credentials.v1");
    localStorage.removeItem(MARKER);
    setSaved(""); setCsv(""); setDownloads(0); setStatus("Test data removed");
  }
  return <main>
    <h1>Workflow checks</h1>
    <button disabled={!mounted} onClick={() => prepare().catch((error) => setStatus(errorDetails(error).message || ""))}>Prepare test</button>{" | "}
    <label>Response <select defaultValue="success" onChange={(event) => { scenario.current = event.target.value; }}>
      {["success", "empty", "partial", "first-failure", "failure", "storage-failure", "changed", "pages", "csv", "csv-errors", "delay"].map((value) => <option key={value}>{value}</option>)}
    </select></label>{" | "}
    <label><input type="checkbox" onChange={(event) => { failRowSave.current = event.target.checked; }} />Fail row save</label>{" | "}
    <button onClick={() => { scenario.current = "success"; pendingReply.current?.(); }}>Release request</button>{" | "}
    <button onClick={inspect}>Inspect saved data</button>{" | "}
    <button onClick={changeBehindPage}>Change stored terms</button>{" | "}
    <button onClick={() => setFramePath("/networks/cj")}>Open CJ settings</button>{" | "}
    <button onClick={() => setFramePath("/links")}>Open Links</button>{" | "}
    <button onClick={() => frame.current?.contentWindow?.location.reload()}>Reload links</button>{" | "}
    <button onClick={clean}>Clean test data</button>
    <p role="status">{status}</p><pre style={{ whiteSpace: "pre-wrap" }}>{saved}</pre>
    {ready ? <iframe ref={frame} src={framePath} title="Links under test" onLoad={attach} style={{ width: "100%", height: "760px", border: "1px solid" }} /> : null}
    <p>CSV downloads: {downloads}</p><pre aria-label="Last CSV">{csv}</pre>
  </main>;
}
