import type { SavedOffer } from "../lib/collectionTypes";
import { errorDetails } from "../lib/errorDetails";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Copy, Download, ExternalLink, Search } from "lucide-react";
import { useAuth } from "../components/AuthProvider";
import { Cluster, PageHeader, PageShell, Panel } from "../components/primitives";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { collectWorkspaceLinks, updateLinkStage, useWorkspaceLinks } from "../lib/client/linksWorkspace";
import { buildOfferCsv } from "../lib/offerCsv.ts";
import { localDateInput as dateInput } from "../lib/localDate.ts";
import { collectionPeriods, type CollectionPeriod } from "../lib/collectionPeriod";
import { networkName } from "../lib/networks";

const PAGE_SIZE = 50;
const ALL_NETWORKS = "all";
const SELECT_STYLE = "h-11 w-full rounded-lg border border-input bg-white px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-muted";
const CSV_FIELD_LABELS: Record<string, string> = {
  network: "Network", merchantName: "Advertiser", title: "Title", description: "Description",
  terms: "Terms", couponCode: "Code", startsAt: "Start date", endsAt: "End date",
  destinationUrl: "Link",
};
const TABLE_COLUMNS = ["link", "merchantName", "description", "couponCode", "startsAt", "endsAt"] as const;
type SortField = "merchantName" | "startsAt" | "endsAt";
type OfferSort = { field: SortField; direction: "ascending" | "descending" };
const emptyCollection = { changedIds: new Set<string>(), error: "" };

function filterByNetwork<T extends { network: string }>(rows: T[], network: string) {
  return network === ALL_NETWORKS ? rows : rows.filter((row) => row.network === network);
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function compareOffers(left: SavedOffer, right: SavedOffer, sort: OfferSort | null, changedIds: ReadonlySet<string>) {
  if (!sort) {
    const byCollection = Number(changedIds.has(right.id)) - Number(changedIds.has(left.id));
    return byCollection || new Date(right.updatedAt || right.fetchedAt || 0).getTime() - new Date(left.updatedAt || left.fetchedAt || 0).getTime();
  }
  const a = left[sort.field];
  const b = right[sort.field];
  if (!a || !b) return Number(!a) - Number(!b);
  const order = sort.field === "merchantName" ? a.localeCompare(b) : Date.parse(a) - Date.parse(b);
  return sort.direction === "ascending" ? order : -order;
}

function findMatchingOffers(offers: SavedOffer[], advertiser: string, search: string, sort: OfferSort | null, changedIds: ReadonlySet<string>) {
  return offers.filter((offer) => {
    if (advertiser && offer.merchantName !== advertiser) return false;
    const searchableFields = [offer.title, offer.description, offer.merchantName, offer.couponCode, offer.terms, networkName(offer.network)];
    return !search || searchableFields.join(" ").toLowerCase().includes(search);
  }).sort((a, b) => compareOffers(a, b, sort, changedIds));
}

function downloadCsv(csv: string, filename: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Allow the browser to start reading the download before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export default function LinksPage() {
  const auth = useAuth();
  return <LinksPageContent key={auth.user?.id ?? "guest"} auth={auth} />;
}

type StageError = { id: string; message: string };

function LinksPageContent({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const router = useRouter();
  const getAccessToken = auth.user ? auth.getAccessToken : undefined;
  const workspace = useWorkspaceLinks(getAccessToken, router.isReady && !auth.loading);
  const [networkFilter, setNetworkFilter] = useState<string | null>(null);
  const showStaged = router.query.view === "staged";
  const [advertiserFilter, setAdvertiserFilter] = useState("");
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState<CollectionPeriod>("latest");
  const [sort, setSort] = useState<OfferSort | null>(null);
  const [gettingLinks, setGettingLinks] = useState(false);
  const [page, setPage] = useState(1);
  const [collectionResult, setCollectionResult] = useState(emptyCollection);
  const [savingStage, setSavingStage] = useState<string | null>(null);
  const [stageError, setStageError] = useState<StageError | null>(null);
  const [exportError, setExportError] = useState("");
  const operationPending = useRef(false);
  const { connectors, offers, error: loadError } = workspace.data;
  const connectedNetworks = connectors.map(({ network }) => network).sort((a, b) => networkName(a).localeCompare(networkName(b)));
  const requestedNetwork = networkFilter ?? router.query.network;
  const network = typeof requestedNetwork === "string" && connectedNetworks.includes(requestedNetwork) ? requestedNetwork : ALL_NETWORKS;
  const activeConnectors = filterByNetwork(connectors, network);

  async function collectLinks() {
    if (operationPending.current) return;
    if (!activeConnectors.length) return;
    operationPending.current = true;
    setGettingLinks(true);
    setCollectionResult(emptyCollection);
    setStageError(null);
    setExportError("");
    try {
      const result = await collectWorkspaceLinks(getAccessToken, activeConnectors, period);
      setCollectionResult(result);
      if (result.changedIds.size > 0) setSort(null);
      setPage(1);
      await workspace.reload();
    } finally {
      operationPending.current = false;
      setGettingLinks(false);
    }
  }

  async function changeStage(offer: SavedOffer) {
    if (operationPending.current) return;
    operationPending.current = true;
    setSavingStage(offer.id);
    setStageError(null);
    setExportError("");
    const input = { id: offer.id, staged: !offer.staged };
    try {
      workspace.updateOffer(await updateLinkStage(getAccessToken, offer.network, input));
    } catch (nextError) {
      const missing = errorDetails(nextError).statusCode === 404;
      const message = missing ? "This link is no longer available." : `Could not ${input.staged ? "stage" : "unstage"} this link. Try again.`;
      setStageError({ id: offer.id, message });
    } finally {
      operationPending.current = false;
      setSavingStage(null);
    }
  }

  const networkOffers = useMemo(() => filterByNetwork(offers, network), [offers, network]);
  const selectedOffers = useMemo(() => networkOffers.filter((offer) => offer.staged === showStaged), [networkOffers, showStaged]);
  const stagedCount = networkOffers.filter((offer) => offer.staged).length;
  const advertisers = useMemo(() => Array.from(new Set(selectedOffers.map((offer) => offer.merchantName).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b)), [selectedOffers]);
  const search = query.trim().toLowerCase();
  const hasResultFilters = Boolean(search || advertiserFilter);
  const changedIds = showStaged ? emptyCollection.changedIds : collectionResult.changedIds;
  const matchingOffers = useMemo(() => findMatchingOffers(selectedOffers, advertiserFilter, search, sort, changedIds), [selectedOffers, advertiserFilter, search, sort, changedIds]);
  const pageCount = Math.max(1, Math.ceil(matchingOffers.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageOffers = matchingOffers.slice(pageStart, pageStart + PAGE_SIZE);
  const canExport = showStaged && !workspace.loading && !gettingLinks && !savingStage && matchingOffers.length > 0;
  const pagination = pageCount > 1 ? (
    <nav aria-label="Link pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3 text-sm">
      <span>{pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, matchingOffers.length)} of {matchingOffers.length} links</span>
      <Cluster>
        <Button variant="outline" size="sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</Button>
        <span aria-live="polite">Page {currentPage} of {pageCount}</span>
        <Button variant="outline" size="sm" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next</Button>
      </Cluster>
    </nav>
  ) : null;

  function exportCsv() {
    if (!canExport || operationPending.current) return;
    try {
      const { csv, exportedCount, failures } = buildOfferCsv(matchingOffers);
      if (exportedCount) downloadCsv(csv, `affitalink-links-${dateInput()}.csv`);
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

  function sortBy(field: SortField) {
    setSort((current) => ({ field, direction: current?.field === field && current.direction === "ascending" ? "descending" : "ascending" }));
    resetResultsPage();
  }

  function changeNetworkFilter(nextNetwork: string) {
    setNetworkFilter(nextNetwork);
    if (router.query.network) {
      void router.replace({ pathname: router.pathname, query: showStaged ? { view: "staged" } : {} }, undefined, { shallow: true, scroll: false });
    }
    setAdvertiserFilter("");
    resetResultsPage();
  }

  function changeStageView(staged: boolean) {
    if (showStaged === staged) return;
    clearResultFilters();
    const query = { ...router.query };
    if (staged) query.view = "staged";
    else delete query.view;
    void router.replace({ pathname: router.pathname, query }, undefined, { shallow: true, scroll: false });
  }

  const networkSelect = (
    <label className="min-w-0 space-y-2 text-sm font-medium">
      <span>Network</span>
      <select value={network} onChange={(event) => changeNetworkFilter(event.target.value)} disabled={workspace.loading || gettingLinks} className={SELECT_STYLE}>
        <option value={ALL_NETWORKS}>All networks</option>
        {connectedNetworks.map((id) => <option key={id} value={id}>{networkName(id)}</option>)}
      </select>
    </label>
  );
  return (
    <PageShell>
      <PageHeader title="Links" />
      <div role="group" aria-label="Link stage" className="inline-flex gap-1 rounded-lg border border-border bg-card p-1">
        <button type="button" aria-pressed={!showStaged} disabled={gettingLinks} onClick={() => changeStageView(false)} className="rounded-md px-4 py-2 text-sm font-medium hover:bg-muted/60 aria-pressed:bg-accent aria-pressed:text-accent-foreground">Inbox</button>
        <button type="button" aria-label="Staged" aria-pressed={showStaged} aria-describedby="stage-count" disabled={gettingLinks} onClick={() => changeStageView(true)} className="flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium hover:bg-muted/60 aria-pressed:bg-accent aria-pressed:text-accent-foreground">
          Staged
          <span id="stage-count" aria-live="polite" className="text-xs tabular-nums">{!workspace.loading && stagedCount > 0 ? stagedCount : null}</span>
        </button>
      </div>
      {!showStaged ? <Panel>
        <h2 className="text-base font-semibold">Collect links</h2>
        <div className="mt-4 grid gap-4 min-[440px]:grid-cols-2 lg:grid-cols-[1.2fr_1fr_auto] lg:items-end">
          {networkSelect}
          <label className="min-w-0 space-y-2 text-sm font-medium">
            <span>Collection period</span>
            <select value={period} onChange={(event) => setPeriod(event.target.value as CollectionPeriod)} disabled={gettingLinks || workspace.loading} className={SELECT_STYLE}>
              {Object.entries(collectionPeriods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <Button className="min-[440px]:col-span-2 lg:col-span-1" onClick={collectLinks} disabled={gettingLinks || workspace.loading || Boolean(savingStage) || !activeConnectors.length}>{gettingLinks ? "Getting links…" : "Get links"}</Button>
        </div>
        {!workspace.loading && !loadError && !activeConnectors.length ? <Link href="/networks" className="mt-4 inline-block text-sm font-medium underline underline-offset-4">Connect a network to get links</Link> : null}
        {collectionResult.error ? <div role="alert" className="mt-4 whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-foreground">{collectionResult.error}</div> : null}
      </Panel> : null}
      <Panel className="p-0">
        <div className="space-y-4 border-b border-border p-5">
          {showStaged ? <Cluster className="justify-between">
            <p id="link-count" aria-live="polite" className="text-sm font-medium">
              {!workspace.loading ? `${matchingOffers.length} ${hasResultFilters || network !== ALL_NETWORKS ? "matching " : ""}${matchingOffers.length === 1 ? "link" : "links"}` : ""}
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
        {!workspace.loading && loadError ? <Cluster className="border-b border-border p-5 text-sm"><p role="alert" className="whitespace-pre-line">{loadError}</p><Button variant="outline" size="sm" onClick={workspace.reload}>Retry loading links</Button></Cluster> : null}
        {workspace.loading ? <p role="status" className="p-5 text-sm">Loading links…</p>
          : !matchingOffers.length ? (
            <Cluster className="p-5 text-sm">
              <p>{hasResultFilters ? "No links match these filters." : showStaged ? "Stage links from the Inbox to export them here." : "No links in the Inbox."}</p>
              {hasResultFilters ? <Button variant="outline" size="sm" onClick={clearResultFilters}>Clear filters</Button> : null}
            </Cluster>
          ) : (
            <>
              {pageOffers.some(({ id }) => changedIds.has(id)) ? (
                <p className="flex items-center justify-end gap-2 px-5 py-2 text-xs font-medium">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full border border-accent-foreground bg-accent" />
                  New / Updated
                </p>
              ) : null}
              <OffersTable offers={pageOffers} changedIds={changedIds} showStaged={showStaged} disabled={gettingLinks || Boolean(savingStage)} savingStage={savingStage} stageError={stageError} onStage={changeStage} sort={sort} onSort={sortBy} />
              {pagination}
            </>
          )}
      </Panel>
    </PageShell>
  );
}

function OffersTable({ offers, changedIds, showStaged, disabled, savingStage, stageError, onStage, sort, onSort }: {
  offers: SavedOffer[];
  changedIds: ReadonlySet<string>;
  showStaged: boolean;
  disabled: boolean;
  savingStage: string | null;
  stageError: StageError | null;
  onStage: (offer: SavedOffer) => void;
  sort: OfferSort | null;
  onSort: (field: SortField) => void;
}) {
  const action = showStaged ? "Unstage" : "Stage";
  const pendingAction = showStaged ? "Unstaging…" : "Staging…";

  return (
    <div className="isolate overflow-x-auto scroll-pr-28">
      <table className="w-full min-w-[880px] text-left text-sm" aria-label={showStaged ? "Staged" : "Inbox"}>
        <thead className="bg-muted/60 text-xs">
          <tr>
            {TABLE_COLUMNS.map((field) => {
              const label = field === "link" ? "Link" : CSV_FIELD_LABELS[field];
              if (field !== "merchantName" && field !== "startsAt" && field !== "endsAt") {
                return <th key={field} scope="col" className="px-4 py-3 font-semibold">{label}</th>;
              }
              const direction = sort?.field === field ? sort.direction : undefined;
              const Icon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowUpDown;
              return (
                <th key={field} scope="col" aria-sort={direction} className="px-4 py-3 font-semibold">
                  <button type="button" aria-label={`Sort by ${label}`} className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring" onClick={() => onSort(field)}>
                    {label}<Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </th>
              );
            })}
            <th scope="col" className="sticky right-0 z-10 w-28 min-w-28 border-l border-border bg-muted px-4 py-3 font-semibold">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {offers.map((offer) => {
            const pending = savingStage === offer.id;
            const changed = changedIds.has(offer.id);
            const offerName = offer.title || offer.couponCode || offer.merchantName;
            return (
              <tr key={offer.id || offer.logicalKey} className={`align-top ${changed ? "bg-accent" : "hover:bg-muted/30"}`}>
                <td className="w-28 px-4 py-4">
                  {offer.destinationUrl ? <OfferLinkControls url={offer.destinationUrl} name={offerName} /> : "—"}
                </td>
                <td className="w-40 break-words px-4 py-4">
                  <p className="font-medium">{offer.merchantName || "—"}</p>
                  <p className="mt-1 text-xs">{networkName(offer.network)}</p>
                </td>
                <td className="min-w-[180px] max-w-md break-words px-4 py-4">
                  {changed ? <span className="sr-only">New or updated</span> : null}
                  {offer.title ? <p className="font-medium">{offer.title}</p> : null}
                  {offer.description ? <p className="mt-1">{offer.description}</p> : null}
                  {offer.terms ? <details className="mt-2 text-xs"><summary className="cursor-pointer font-medium">Terms</summary><p className="mt-1 whitespace-pre-line">{offer.terms}</p></details> : null}
                  {!offer.title && !offer.description && !offer.terms ? "—" : null}
                </td>
                <td className="w-24 break-words px-4 py-4">{offer.couponCode ? <code className="rounded bg-accent px-1.5 py-0.5 text-xs font-semibold text-accent-foreground">{offer.couponCode}</code> : "—"}</td>
                <td className="w-28 whitespace-nowrap px-4 py-4 text-xs">
                  {offer.startsAt ? <time dateTime={offer.startsAt}>{formatDate(offer.startsAt)}</time> : null}
                </td>
                <td className="w-28 whitespace-nowrap px-4 py-4 text-xs">
                  {offer.endsAt ? <time dateTime={offer.endsAt}>{formatDate(offer.endsAt)}</time> : null}
                </td>
                <td className={`sticky right-0 z-10 w-28 min-w-28 border-l border-border px-4 py-4 ${changed ? "bg-accent" : "bg-card"}`}>
                  <Button size="sm" variant="outline" className="px-3" disabled={disabled} aria-busy={pending} aria-label={`${action}: ${offerName}`} onClick={() => onStage(offer)}>
                    {pending ? pendingAction : action}
                  </Button>
                  {stageError?.id === offer.id ? <p role="alert" className="mt-2 text-xs">{stageError.message}</p> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function OfferLinkControls({ url, name }: { url: string; name: string }) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (copyStatus !== "copied") return;
    const timer = window.setTimeout(() => setCopyStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  async function copyLink() {
    setCopyStatus("idle");
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <a href={url} target="_blank" rel="noreferrer" aria-label={`Open link: ${name}`} title="Open link" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ExternalLink aria-hidden="true" className="h-4 w-4" />
        </a>
        <Button type="button" size="sm" variant="outline" className="h-8 w-8 shrink-0 px-0" aria-label={`Copy link: ${name}`} title={copyStatus === "copied" ? "Link copied" : "Copy link"} onClick={copyLink}>
          {copyStatus === "copied" ? <Check aria-hidden="true" className="h-4 w-4 text-primary" /> : <Copy aria-hidden="true" className="h-4 w-4" />}
        </Button>
      </div>
      <p role="status" className="sr-only">{copyStatus === "copied" ? "Link copied" : ""}</p>
      {copyStatus === "failed" ? <p role="alert" className="mt-2 text-xs">Could not copy link.</p> : null}
    </>
  );
}
