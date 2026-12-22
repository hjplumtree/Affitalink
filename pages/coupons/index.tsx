import type { CollectionPayload, ConnectorListPayload, OfferListPayload, OfferPayload } from "../../lib/apiTypes";
import type { BrowserConnector, SavedOffer, SyncRun } from "../../lib/collectionTypes";
import { errorDetails } from "../../lib/errorDetails";
import Link from "next/link";
import { useRouter } from "next/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, Search } from "lucide-react";
import { useAuth } from "../../components/AuthProvider";
import { Cluster, PageHeader, PageShell, Panel } from "../../components/primitives";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { authFetch } from "../../lib/client/authFetch";
import { getSessionCredentials, listBrowserConnectors, listBrowserCoupons, saveBrowserCoupons, setBrowserCouponStaged } from "../../lib/client/browserWorkspace";
import { buildOfferCsv } from "../../lib/offerCsv.ts";
import { localDateInput as dateInput } from "../../lib/localDate.ts";
import { NETWORKS, TEST_NETWORK } from "../../lib/networks";

const PAGE_SIZE = 50;
const SELECT_STYLE = "h-11 w-full rounded-lg border border-input bg-white px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-muted";
const CSV_FIELD_LABELS: Record<string, string> = {
  network: "Network", merchantName: "Advertiser", title: "Title", description: "Description",
  terms: "Terms", couponCode: "Code", startsAt: "Start date", endsAt: "End date",
  destinationUrl: "Link",
};

function networkName(network: string) {
  return network === TEST_NETWORK.id ? TEST_NETWORK.name : NETWORKS[network]?.name || network;
}

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function collectionProblems(run: SyncRun) {
  const failures = run.partialFailures || [];
  const unreadable = failures.filter((failure) => failure.stage === "conversion").length;
  const messages = [...new Set(failures.filter((failure) => failure.stage !== "conversion").map((failure) => failure.message).filter(Boolean))];
  if (unreadable) messages.push(`${unreadable} ${unreadable === 1 ? "link" : "links"} could not be read.`);
  return messages.join(" ") || "Could not finish collecting links.";
}

export default function LinksPage() {
  const router = useRouter();
  const auth = useAuth();
  const test = router.query.network === TEST_NETWORK.id;
  const workspace = test ? "test" : auth.user ? `account:${auth.user.id}` : "guest";
  const [showStaged, setShowStaged] = useState(false);

  function selectTestNetwork(selected: boolean) {
    void router.replace({ pathname: router.pathname, query: selected ? { network: TEST_NETWORK.id } : {} }, undefined, { shallow: true });
  }

  return <LinksWorkspace key={workspace} auth={auth} test={test} ready={router.isReady} selectTestNetwork={selectTestNetwork} showStaged={showStaged} setShowStaged={setShowStaged} />;
}

function LinksWorkspace({ auth, test, ready, selectTestNetwork, showStaged, setShowStaged }: {
  auth: ReturnType<typeof useAuth>; test: boolean; ready: boolean; selectTestNetwork: (selected: boolean) => void;
  showStaged: boolean; setShowStaged: (staged: boolean) => void;
}) {
  const user = test ? null : auth.user;
  const authLoading = !ready || (!test && auth.loading);
  const { getAccessToken } = auth;
  const scope = test ? "test" : "workspace";
  const [connectors, setConnectors] = useState<BrowserConnector[]>([]);
  const [coupons, setCoupons] = useState<SavedOffer[]>([]);
  const [networkFilter, setNetworkFilter] = useState<string>(test ? TEST_NETWORK.id : "all");
  const [advertiserFilter, setAdvertiserFilter] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState(dateInput());
  const [to, setTo] = useState(dateInput(30));
  const [loading, setLoading] = useState(false);
  const [loadingData, setLoadingData] = useState(true);
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [savingStage, setSavingStage] = useState<string | null>(null);
  const [stageError, setStageError] = useState<{ id: string; message: string } | null>(null);
  const [exportError, setExportError] = useState("");
  const collecting = useRef(false);
  const stagePending = useRef(false);

  const loadData = useCallback(async () => {
    if (authLoading) return;
    try {
      if (!user) {
        const saved = await listBrowserCoupons(scope);
        setConnectors(listBrowserConnectors(scope));
        setCoupons(saved);
      } else {
        const [connectorsResponse, couponsResponse] = await Promise.all([authFetch(getAccessToken, "/api/connectors"), authFetch(getAccessToken, "/api/offers")]);
        const connectorsPayload: ConnectorListPayload = await connectorsResponse.json();
        const couponsPayload: OfferListPayload = await couponsResponse.json();
        if (!connectorsResponse.ok) throw new Error(connectorsPayload.error?.message || "Could not load networks");
        if (!couponsResponse.ok) throw new Error(couponsPayload.error?.message || "Could not load links");
        setConnectors(connectorsPayload.connectors || []);
        setCoupons(couponsPayload.offers || []);
      }
      setLoadError("");
    } catch (nextError) {
      setLoadError(errorDetails(nextError).message || "Could not load links.");
    } finally { setLoadingData(false); }
  }, [authLoading, getAccessToken, scope, user]);

  useEffect(() => { void loadData(); }, [loadData]);

  function reloadLinks() {
    setLoadingData(true);
    return loadData();
  }

  async function fetchCoupons() {
    if (collecting.current || stagePending.current) return;
    if (from && to && from > to) return setError("Start date must be before end date");
    if (!activeConnectors.length) return setError("Connect a network first");
    collecting.current = true;
    setLoading(true); setError(""); setMessage(""); setStageError(null); setExportError("");
    let savedCount = 0;
    let completedCount = 0;
    const problems = [];
    try {
      for (const connector of activeConnectors) {
        const name = networkName(connector.network);
        try {
          let response;
          if (user) {
            response = await authFetch(getAccessToken, `/api/sync/${connector.network}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to }) });
          } else {
            const credentials = test ? undefined : getSessionCredentials(connector.network);
            if (!test && !credentials) throw new Error("Reconnect in Networks to get links.");
            const merchantIds = (connector.merchants || []).filter((merchant) => merchant.selected).map((merchant) => merchant.id);
            response = await fetch(`/api/guest/fetch/${connector.network}${test ? "?test=1" : ""}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auth: credentials, merchantIds, from, to }) });
          }
          const payload: CollectionPayload = await response.json();
          if (!user && payload.syncRun) {
            try { await saveBrowserCoupons(payload.coupons || [], [payload.syncRun], scope); }
            catch { throw new Error("Could not save links. Try again."); }
          }
          if (!response.ok) throw new Error(payload.error?.message || "Could not get links.");
          const run = payload.syncRun;
          if (!run || !["success", "partial_failure", "failed"].includes(run.status)) throw new Error("Could not read the collection result.");
          savedCount += run.normalizedCount;
          if (run.status === "success") completedCount += 1;
          else problems.push(`${name}: ${collectionProblems(run)}`);
        } catch (nextError) {
          problems.push(`${name}: ${errorDetails(nextError).message || "Could not get links."}`);
        }
      }
      setPage(1);
      setMessage(problems.length
        ? savedCount || completedCount ? `${savedCount} ${savedCount === 1 ? "link" : "links"} collected. Collection incomplete.` : "Could not get links."
        : savedCount ? "" : "No links found for these dates.");
      setError(problems.join("\n"));
      await reloadLinks();
    } finally { collecting.current = false; setLoading(false); }
  }

  async function changeStage(coupon: SavedOffer) {
    if (collecting.current || stagePending.current) return;
    stagePending.current = true;
    setSavingStage(coupon.id);
    setStageError(null);
    setExportError("");
    const input = { id: coupon.id, staged: !coupon.staged };
    try {
      let saved;
      if (user) {
        const response = await authFetch(getAccessToken, "/api/offers", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
        });
        const payload: OfferPayload = await response.json();
        if (!response.ok) throw Object.assign(new Error(payload.error?.message), { statusCode: response.status });
        saved = payload.offer;
      } else {
        saved = await setBrowserCouponStaged(input, scope);
      }
      setCoupons((previous) => previous.map((row) => row.id === coupon.id ? saved : row));
    } catch (nextError) {
      const missing = errorDetails(nextError).statusCode === 404;
      const message = missing ? "This link is no longer available." : `Could not ${input.staged ? "stage" : "unstage"} this link. Try again.`;
      setStageError({ id: coupon.id, message });
    } finally {
      stagePending.current = false;
      setSavingStage(null);
    }
  }

  const scopedCoupons = useMemo(() => coupons.filter((coupon) => (coupon.network === TEST_NETWORK.id) === test), [coupons, test]);
  const stageCoupons = useMemo(() => scopedCoupons.filter((coupon) => (
    coupon.staged === showStaged && (networkFilter === "all" || coupon.network === networkFilter)
  )), [scopedCoupons, networkFilter, showStaged]);
  const stagedCount = scopedCoupons.filter((coupon) => coupon.staged && (networkFilter === "all" || coupon.network === networkFilter)).length;
  const advertisers = useMemo(() => Array.from(new Set(stageCoupons.map((coupon) => coupon.merchantName).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b)), [stageCoupons]);
  const search = query.trim().toLowerCase();
  const hasResultFilters = Boolean(search || advertiserFilter);
  const visibleCoupons = useMemo(() => stageCoupons.filter((coupon) => {
    if (advertiserFilter && coupon.merchantName !== advertiserFilter) return false;
    return !search || [coupon.title, coupon.description, coupon.merchantName, coupon.couponCode, coupon.terms, networkName(coupon.network)]
      .join(" ").toLowerCase().includes(search);
  }).sort((a, b) => new Date(b.updatedAt || b.fetchedAt || 0).getTime() - new Date(a.updatedAt || a.fetchedAt || 0).getTime()), [stageCoupons, advertiserFilter, search]);
  const pageCount = Math.max(1, Math.ceil(visibleCoupons.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageCoupons = visibleCoupons.slice(pageStart, pageStart + PAGE_SIZE);
  const dataLoading = authLoading || loadingData;
  const resultsUnavailable = dataLoading || Boolean(loadError);
  const canExport = showStaged && !resultsUnavailable && !loading && !savingStage && visibleCoupons.length > 0;
  const pagination = visibleCoupons.length > PAGE_SIZE ? (
    <nav aria-label="Link pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 text-sm">
      <span>{pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, visibleCoupons.length)} of {visibleCoupons.length} links</span>
      <Cluster>
        <Button variant="outline" size="sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</Button>
        <span aria-live="polite">Page {currentPage} of {pageCount}</span>
        <Button variant="outline" size="sm" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button>
      </Cluster>
    </nav>
  ) : null;

  function exportCsv() {
    if (!canExport || collecting.current || stagePending.current) return;
    try {
      const { csv, exportedCount, failures } = buildOfferCsv(visibleCoupons);
      if (exportedCount) {
        const link = document.createElement("a");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        link.href = url;
        link.download = `${test ? "affitalink-test-links" : "affitalink-links"}-${dateInput()}.csv`;
        document.body.appendChild(link);
        try { link.click(); } finally {
          link.remove();
          // Allow the browser to start reading the download before releasing it.
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      }
      const reasons = [...new Set(failures.map(({ field, reason }) => `${CSV_FIELD_LABELS[field ?? ""] || field} (${reason})`))].join(", ");
      setExportError(failures.length ? `${failures.length} ${failures.length === 1 ? "link" : "links"} could not be included in the CSV. ${reasons}.` : "");
    } catch {
      setExportError("Could not create CSV. Try again.");
    }
  }

  function resetResultsPage() {
    setPage(1);
    setExportError("");
  }

  function clearResultFilters() {
    setQuery("");
    setAdvertiserFilter("");
    resetResultsPage();
  }

  function changeNetworkFilter(network: string) {
    const showTest = network === TEST_NETWORK.id;
    if (showTest !== test) {
      selectTestNetwork(showTest);
      return;
    }
    setNetworkFilter(network);
    setAdvertiserFilter("");
    resetResultsPage();
  }

  function changeStageView(staged: boolean) {
    if (showStaged === staged) return;
    setShowStaged(staged);
    clearResultFilters();
  }

  const connectedNetworks = connectors.filter((connector) => connector.status === "connected" && (connector.network === TEST_NETWORK.id) === test);
  const activeConnectors = connectedNetworks.filter((connector) => networkFilter === "all" || connector.network === networkFilter);
  const networks = Array.from(new Set([
    ...connectedNetworks.map((connector) => connector.network),
    ...scopedCoupons.map((coupon) => coupon.network),
  ])).sort((a, b) => networkName(a).localeCompare(networkName(b)));
  const networkSelect = (
    <label className="min-w-0 space-y-2 text-sm font-medium min-[440px]:col-span-2 lg:col-span-1">
      <span>Network</span>
      <select value={networkFilter} onChange={(event) => changeNetworkFilter(event.target.value)} className={SELECT_STYLE}>
        <option value="all">All networks</option>
        {!test && networks.map((network) => <option key={network} value={network}>{networkName(network)}</option>)}
        <option value={TEST_NETWORK.id}>{TEST_NETWORK.name}</option>
      </select>
    </label>
  );
  return (
    <PageShell>
      <PageHeader title="Links" />
      <div role="group" aria-label="Link stage" className="inline-flex gap-1 rounded-lg border border-border bg-card p-1">
        <button type="button" aria-pressed={!showStaged} onClick={() => changeStageView(false)} className="rounded-md px-4 py-2 text-sm font-medium hover:bg-muted/60 aria-pressed:bg-accent aria-pressed:text-accent-foreground">Inbox</button>
        <button type="button" aria-label="Staged" aria-pressed={showStaged} aria-describedby="stage-count" onClick={() => changeStageView(true)} className="flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium hover:bg-muted/60 aria-pressed:bg-accent aria-pressed:text-accent-foreground">
          Staged
          <span id="stage-count" aria-live="polite" className="text-xs tabular-nums">{!resultsUnavailable && stagedCount > 0 ? stagedCount : null}</span>
        </button>
      </div>
      {!showStaged ? <Panel>
        <h2 className="text-base font-semibold">Collect links</h2>
        <div className="mt-4 grid gap-4 min-[440px]:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_auto] lg:items-end">
          {networkSelect}
          <label className="min-w-0 space-y-2 text-sm font-medium"><span>Active from</span><Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="min-w-0 space-y-2 text-sm font-medium"><span>Active to</span><Input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          <Button className="min-[440px]:col-span-2 lg:col-span-1" onClick={fetchCoupons} disabled={loading || resultsUnavailable || Boolean(savingStage) || !activeConnectors.length}>{loading ? "Getting links…" : "Get links"}</Button>
        </div>
        {!resultsUnavailable && !activeConnectors.length ? (
          <Link href={test ? `/networks/${TEST_NETWORK.id}` : "/networks"} className="mt-4 inline-block text-sm font-medium underline underline-offset-4">
            {test ? "Connect Test Network" : "Connect a network to get links"}
          </Link>
        ) : null}
        {message ? <p role="status" className="mt-4 text-sm">{message}</p> : null}
        {error ? <div role="alert" className="mt-4 whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-foreground">{error}</div> : null}
      </Panel> : null}
      <Panel className="p-0">
        <div className="space-y-4 border-b border-border p-5">
          {showStaged ? <Cluster className="justify-between">
            <p id="link-count" aria-live="polite" className="text-sm font-medium">
              {!resultsUnavailable ? `${visibleCoupons.length} ${hasResultFilters || networkFilter !== "all" ? "matching " : ""}${visibleCoupons.length === 1 ? "link" : "links"}` : ""}
            </p>
            <Button onClick={exportCsv} disabled={!canExport} aria-describedby="link-count" title="Export matching staged links across pages">
              <Download className="mr-2 h-4 w-4" />Export CSV
            </Button>
          </Cluster> : null}
          <div className={`grid gap-3 min-[440px]:grid-cols-2 ${showStaged ? "lg:grid-cols-[1fr_1.5fr_1fr]" : "lg:grid-cols-[1.5fr_1fr]"}`}>
            {showStaged ? networkSelect : null}
            <label className="min-w-0 space-y-2 text-sm font-medium">
              <span>Search links</span>
              <span className="relative block">
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
                <Input type="search" value={query} onChange={(event) => { setQuery(event.target.value); resetResultsPage(); }} placeholder="Title or code" className="pl-9" />
              </span>
            </label>
            <label className="min-w-0 space-y-2 text-sm font-medium">
              <span>Advertiser</span>
              <select value={advertiserFilter} onChange={(event) => { setAdvertiserFilter(event.target.value); resetResultsPage(); }} className={SELECT_STYLE}>
                <option value="">All advertisers</option>
                {advertisers.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
          </div>
        </div>
        {showStaged && exportError ? <p role="alert" className="border-b border-border px-5 py-3 text-sm">{exportError}</p> : null}
        {dataLoading ? <p role="status" className="p-5 text-sm">Loading links…</p>
          : loadError ? <Cluster className="p-5 text-sm"><p role="alert">{loadError}</p><Button variant="outline" size="sm" onClick={reloadLinks}>Retry loading links</Button></Cluster>
          : !visibleCoupons.length ? (
            <Cluster className="p-5 text-sm">
              <p>{hasResultFilters ? "No links match these filters." : showStaged ? "Stage links from the Inbox to export them here." : "No links in the Inbox."}</p>
              {hasResultFilters ? <Button variant="outline" size="sm" onClick={clearResultFilters}>Clear filters</Button> : null}
            </Cluster>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[740px] text-left text-sm" aria-label={showStaged ? "Staged" : "Inbox"}>
                  <thead className="bg-muted/60 text-xs"><tr>{["Action", "Advertiser", "Link", "Code", "Active dates"].map((heading) => <th key={heading} scope="col" className="px-5 py-3 font-semibold">{heading}</th>)}</tr></thead>
                  <tbody className="divide-y divide-border">
                    {pageCoupons.map((coupon) => (
                      <tr key={coupon.id || coupon.logicalKey} className="align-top hover:bg-muted/30">
                        <td className="w-32 px-5 py-4">
                          <Button size="sm" variant="outline" disabled={loading || Boolean(savingStage)} aria-busy={savingStage === coupon.id} aria-label={`${showStaged ? "Unstage" : "Stage"}: ${coupon.title || coupon.couponCode || coupon.merchantName}`} onClick={() => changeStage(coupon)}>
                            {savingStage === coupon.id ? (showStaged ? "Unstaging…" : "Staging…") : showStaged ? "Unstage" : "Stage"}
                          </Button>
                          {stageError?.id === coupon.id ? <p role="alert" className="mt-2 text-xs">{stageError.message}</p> : null}
                        </td>
                        <td className="w-44 break-words px-5 py-4">
                          <p className="font-medium">{coupon.merchantName || "—"}</p>
                          <p className="mt-1 text-xs">{networkName(coupon.network)}</p>
                        </td>
                        <td className="max-w-md break-words px-5 py-4">
                          {coupon.destinationUrl ? (
                            <a href={coupon.destinationUrl} target="_blank" rel="noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                              {coupon.title || "Open link"} <ExternalLink aria-hidden="true" className="inline h-3.5 w-3.5" />
                            </a>
                          ) : <p className="font-medium">{coupon.title || "—"}</p>}
                          {coupon.description ? <p className="mt-1">{coupon.description}</p> : null}
                          {coupon.terms ? <details className="mt-2 text-xs"><summary className="cursor-pointer font-medium">Terms</summary><p className="mt-1 whitespace-pre-line">{coupon.terms}</p></details> : null}
                        </td>
                        <td className="w-28 break-words px-5 py-4">{coupon.couponCode ? <code className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold text-accent-foreground">{coupon.couponCode}</code> : "—"}</td>
                        <td className="w-40 px-5 py-4 text-xs">
                          {coupon.startsAt ? <p>From {formatDate(coupon.startsAt)}</p> : null}
                          {coupon.endsAt ? <p className={coupon.startsAt ? "mt-1" : undefined}>Until {formatDate(coupon.endsAt)}</p> : null}
                          {!coupon.startsAt && !coupon.endsAt ? "—" : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pagination}
            </>
          )}
      </Panel>
    </PageShell>
  );
}
