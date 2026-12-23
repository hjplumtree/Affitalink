import { useCallback, useEffect, useState } from "react";
import type { CollectionPayload, ConnectorListPayload, OfferListPayload, OfferPayload } from "../apiTypes";
import type { BrowserConnector, SavedOffer, StageInput, SyncRun } from "../collectionTypes";
import { collectionWindow, matchesCollection, sameAdvertisers, type CollectionPeriod, type CollectionWindow } from "../collectionPeriod";
import { errorDetails } from "../errorDetails";
import { getNetwork, networkName, TEST_NETWORK } from "../networks";
import { authFetch } from "./authFetch";
import { getSessionCredentials, listBrowserConnectors, listBrowserOffers, readBrowserCollectionHistory, saveBrowserOffers, setBrowserOfferStaged } from "./browserWorkspace";

type AccessToken = Parameters<typeof authFetch>[0];
type BrowserScope = "workspace" | "test";
type LinksSource = { scope: BrowserScope; getAccessToken?: AccessToken };
type WorkspaceLinks = { connectors: BrowserConnector[]; offers: SavedOffer[] };
type VisibleWorkspace = WorkspaceLinks & { error: string };
const emptyWorkspace: VisibleWorkspace = { connectors: [], offers: [], error: "" };
const jsonHeaders = { "Content-Type": "application/json" };

function sourceForNetwork(network: string, getAccessToken?: AccessToken): LinksSource {
  return network === TEST_NETWORK.id ? { scope: "test" } : { scope: "workspace", getAccessToken };
}

async function readAccountLinks(getAccessToken: AccessToken): Promise<WorkspaceLinks> {
  const [networks, links] = await Promise.all([
    authFetch(getAccessToken, "/api/connectors"),
    authFetch(getAccessToken, "/api/offers"),
  ]);
  const networksPayload: ConnectorListPayload = await networks.json();
  const linksPayload: OfferListPayload = await links.json();
  if (!networks.ok) throw new Error(networksPayload.error?.message || "Could not load networks");
  if (!links.ok) throw new Error(linksPayload.error?.message || "Could not load links");
  return { connectors: networksPayload.connectors || [], offers: linksPayload.offers || [] };
}

async function readBrowserLinks(scope: BrowserScope): Promise<WorkspaceLinks> {
  const connected = listBrowserConnectors(scope).filter(({ status }) => status === "connected");
  return connected.length ? { connectors: connected, offers: await listBrowserOffers(scope) } : emptyWorkspace;
}

function activeLinks({ connectors, offers }: WorkspaceLinks, scope: BrowserScope): WorkspaceLinks {
  const connected = connectors.filter(({ status, network }) => (
    status === "connected" && (scope === "test" ? network === TEST_NETWORK.id : getNetwork(network))
  ));
  const selectedMerchants = new Map(connected.map(({ network, merchants }) => [
    network, new Set((merchants || []).filter(({ selected }) => selected).map(({ id }) => id)),
  ]));
  return { connectors: connected, offers: offers.filter(({ network, merchantId }) => selectedMerchants.get(network)?.has(merchantId)) };
}

async function readWorkspaceLinks(getAccessToken?: AccessToken): Promise<VisibleWorkspace> {
  const [regular, test] = await Promise.allSettled([
    getAccessToken ? readAccountLinks(getAccessToken) : readBrowserLinks("workspace"),
    readBrowserLinks("test"),
  ]);
  const regularLinks = regular.status === "fulfilled" ? activeLinks(regular.value, "workspace") : emptyWorkspace;
  const testLinks = test.status === "fulfilled" ? activeLinks(test.value, "test") : emptyWorkspace;
  const errors = [];
  if (regular.status === "rejected") errors.push(errorDetails(regular.reason).message || "Could not load links.");
  if (test.status === "rejected") errors.push(`Test Network: ${errorDetails(test.reason).message || "Could not load links."}`);
  return {
    connectors: [...regularLinks.connectors, ...testLinks.connectors],
    offers: [...regularLinks.offers, ...testLinks.offers],
    error: errors.join("\n"),
  };
}

export function useWorkspaceLinks(getAccessToken: AccessToken | undefined, ready: boolean) {
  const [data, setData] = useState(emptyWorkspace);
  const [loading, setLoading] = useState(true);

  const load = useCallback((isCurrent: () => boolean = () => true) => readWorkspaceLinks(getAccessToken)
    .catch((failure: unknown) => ({ ...emptyWorkspace, error: errorDetails(failure).message || "Could not load links." }))
    .then((workspace) => {
      if (!isCurrent()) return;
      setData(workspace);
      setLoading(false);
    }), [getAccessToken]);

  useEffect(() => {
    if (!ready) return;
    let current = true;
    void load(() => current);
    return () => { current = false; };
  }, [load, ready]);

  const reload = useCallback(() => {
    if (!ready) return;
    setLoading(true);
    return load();
  }, [load, ready]);

  function updateOffer(offer: SavedOffer) {
    setData((workspace) => ({
      ...workspace,
      offers: workspace.offers.map((row) => row.network === offer.network && row.id === offer.id ? offer : row),
    }));
  }

  return { data, loading: !ready || loading, reload, updateOffer };
}

async function requestCollection(source: LinksSource, network: string, merchantIds: string[], window: CollectionWindow) {
  const request = { method: "POST", headers: jsonHeaders };
  if (source.getAccessToken) {
    return authFetch(source.getAccessToken, `/api/sync/${network}`, { ...request, body: JSON.stringify(window) });
  }

  const test = source.scope === "test";
  const credentials = test ? undefined : getSessionCredentials(network);
  if (!test && !credentials) throw new Error("Reconnect in Networks to get links.");
  return fetch(`/api/guest/fetch/${network}`, {
    ...request,
    body: JSON.stringify({ auth: credentials, merchantIds, ...window }),
  });
}

async function collectNetwork(source: LinksSource, network: string, merchantIds: string[], window: CollectionWindow) {
  const response = await requestCollection(source, network, merchantIds, window);
  const payload: CollectionPayload = await response.json();
  const run = payload.syncRun;
  let matchingIds = payload.matchingIds ?? [];
  // Persist any returned links and the outcome together, even on failure.
  if (!source.getAccessToken && run) {
    try {
      const saved = await saveBrowserOffers(payload.offers || [], [run], source.scope);
      matchingIds = saved.filter((offer) => matchesCollection(offer, window, run.completedAt)).map(({ id }) => id);
    }
    catch { throw new Error("Could not save links. Try again."); }
  }
  if (!response.ok) throw new Error(payload.error?.message || "Could not get links.");
  if (!run || !["success", "partial_failure", "failed"].includes(run.status)) throw new Error("Could not read the collection result.");
  return { run, matchingIds };
}

function collectionProblems(run: SyncRun) {
  const failures = run.partialFailures || [];
  const unreadable = failures.filter((failure) => failure.stage === "conversion").length;
  const messages = [...new Set(failures.filter((failure) => failure.stage !== "conversion").map((failure) => failure.message).filter(Boolean))];
  if (unreadable) messages.push(`${unreadable} ${unreadable === 1 ? "link" : "links"} could not be read.`);
  return messages.join(" ") || "Could not finish collecting links.";
}

export async function collectWorkspaceLinks(getAccessToken: AccessToken | undefined, connectors: BrowserConnector[], period: CollectionPeriod) {
  const now = new Date();
  const changedIds = new Set<string>();
  const problems = [];
  for (const connector of connectors) {
    const { network, merchants } = connector;
    const name = networkName(network);
    try {
      const source = sourceForNetwork(network, getAccessToken);
      const history = !source.getAccessToken && period === "latest" ? await readBrowserCollectionHistory(source.scope, network) : undefined;
      const window = collectionWindow(period, history?.completedAt, now);
      const merchantIds = merchants.filter(({ selected }) => selected).map(({ id }) => id);
      if (history && network === "cj" && !sameAdvertisers(merchantIds, history.advertiserIds)) window.fullScan = true;
      const { run, matchingIds } = await collectNetwork(source, network, merchantIds, window);
      for (const id of matchingIds) changedIds.add(id);
      if (run.status !== "success") problems.push(`${name}: ${collectionProblems(run)}`);
    } catch (failure) {
      problems.push(`${name}: ${errorDetails(failure).message || "Could not get links."}`);
    }
  }
  return { changedIds, error: problems.join("\n") };
}

export async function updateLinkStage(getAccessToken: AccessToken | undefined, network: string, input: StageInput) {
  const source = sourceForNetwork(network, getAccessToken);
  if (!source.getAccessToken) return setBrowserOfferStaged(input, source.scope);
  const response = await authFetch(source.getAccessToken, "/api/offers", {
    method: "PATCH", headers: jsonHeaders, body: JSON.stringify(input),
  });
  const payload: OfferPayload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error?.message), { statusCode: response.status });
  return payload.offer;
}
