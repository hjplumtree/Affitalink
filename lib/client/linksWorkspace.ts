import { useCallback, useEffect, useState } from "react";
import type { CollectionPayload, ConnectorListPayload, OfferListPayload, OfferPayload } from "../apiTypes";
import type { BrowserConnector, SavedOffer, StageInput, SyncRun } from "../collectionTypes";
import { errorDetails } from "../errorDetails";
import { networkName, TEST_NETWORK } from "../networks";
import { authFetch } from "./authFetch";
import { getSessionCredentials, listBrowserConnectors, listBrowserCoupons, saveBrowserCoupons, setBrowserCouponStaged } from "./browserWorkspace";

type AccessToken = Parameters<typeof authFetch>[0];
type BrowserScope = "workspace" | "test";
type LinksSource = { scope: BrowserScope; getAccessToken?: AccessToken };
type WorkspaceLinks = { connectors: BrowserConnector[]; offers: SavedOffer[] };
type VisibleWorkspace = WorkspaceLinks & { error: string };
type CollectionDates = { from: string; to: string };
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
  const connectors = listBrowserConnectors(scope);
  const offers = connectors.some(({ status }) => status === "connected") ? await listBrowserCoupons(scope) : [];
  return { connectors, offers };
}

function activeLinks({ connectors, offers }: WorkspaceLinks, scope: BrowserScope): WorkspaceLinks {
  // Read Test Network only from its browser store, even for old account records.
  const connected = connectors.filter((connector) => (
    connector.status === "connected" && (connector.network === TEST_NETWORK.id) === (scope === "test")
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

  const load = useCallback((signal?: AbortSignal) => readWorkspaceLinks(getAccessToken).then(
    (workspace) => {
      if (signal?.aborted) return;
      setData(workspace);
      setLoading(false);
    },
    (failure: unknown) => {
      if (signal?.aborted) return;
      setData({ ...emptyWorkspace, error: errorDetails(failure).message || "Could not load links." });
      setLoading(false);
    },
  ), [getAccessToken]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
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

async function requestCollection(source: LinksSource, connector: BrowserConnector, dates: CollectionDates) {
  const request = { method: "POST", headers: jsonHeaders };
  const { network } = connector;
  if (source.getAccessToken) {
    return authFetch(source.getAccessToken, `/api/sync/${network}`, { ...request, body: JSON.stringify(dates) });
  }

  const test = source.scope === "test";
  const credentials = test ? undefined : getSessionCredentials(network);
  if (!test && !credentials) throw new Error("Reconnect in Networks to get links.");
  const merchantIds = (connector.merchants || []).filter((merchant) => merchant.selected).map((merchant) => merchant.id);
  return fetch(`/api/guest/fetch/${network}${test ? "?test=1" : ""}`, {
    ...request,
    body: JSON.stringify({ auth: credentials, merchantIds, ...dates }),
  });
}

async function collectNetwork(source: LinksSource, connector: BrowserConnector, dates: CollectionDates) {
  const response = await requestCollection(source, connector, dates);
  const payload: CollectionPayload = await response.json();
  const run = payload.syncRun;
  // Persist any returned links and the outcome together, even on failure.
  if (!source.getAccessToken && run) {
    try { await saveBrowserCoupons(payload.coupons || [], [run], source.scope); }
    catch { throw new Error("Could not save links. Try again."); }
  }
  if (!response.ok) throw new Error(payload.error?.message || "Could not get links.");
  if (!run || !["success", "partial_failure", "failed"].includes(run.status)) throw new Error("Could not read the collection result.");
  return run;
}

function collectionProblems(run: SyncRun) {
  const failures = run.partialFailures || [];
  const unreadable = failures.filter((failure) => failure.stage === "conversion").length;
  const messages = [...new Set(failures.filter((failure) => failure.stage !== "conversion").map((failure) => failure.message).filter(Boolean))];
  if (unreadable) messages.push(`${unreadable} ${unreadable === 1 ? "link" : "links"} could not be read.`);
  return messages.join(" ") || "Could not finish collecting links.";
}

export async function collectWorkspaceLinks(getAccessToken: AccessToken | undefined, connectors: BrowserConnector[], dates: CollectionDates) {
  let collected = 0;
  let completed = false;
  const problems = [];
  for (const connector of connectors) {
    const name = networkName(connector.network);
    try {
      const run = await collectNetwork(sourceForNetwork(connector.network, getAccessToken), connector, dates);
      collected += run.normalizedCount;
      if (run.status === "success") completed = true;
      else problems.push(`${name}: ${collectionProblems(run)}`);
    } catch (failure) {
      problems.push(`${name}: ${errorDetails(failure).message || "Could not get links."}`);
    }
  }
  let message = collected ? "" : "No links found for these dates.";
  if (problems.length) {
    message = collected || completed
      ? `${collected} ${collected === 1 ? "link" : "links"} collected. Collection incomplete.`
      : "Could not get links.";
  }
  return { message, error: problems.join("\n") };
}

export async function updateLinkStage(getAccessToken: AccessToken | undefined, network: string, input: StageInput) {
  const source = sourceForNetwork(network, getAccessToken);
  if (!source.getAccessToken) return setBrowserCouponStaged(input, source.scope);
  const response = await authFetch(source.getAccessToken, "/api/offers", {
    method: "PATCH", headers: jsonHeaders, body: JSON.stringify(input),
  });
  const payload: OfferPayload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error?.message), { statusCode: response.status });
  return payload.offer;
}
