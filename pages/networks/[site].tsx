import type { FormEvent } from "react";
import type { ApiResult, ConnectorPayload } from "../../lib/apiTypes";
import type { AdvertiserCommission, BrowserConnector, Credentials } from "../../lib/collectionTypes";
import { errorDetails } from "../../lib/errorDetails";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Eye, EyeOff, Search } from "lucide-react";
import { useAuth } from "../../components/AuthProvider";
import NetworkMark from "../../components/NetworkMark";
import { Cluster, PageHeader, PageShell, Panel, Stack } from "../../components/primitives";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { authFetch } from "../../lib/client/authFetch";
import { getBrowserConnector, getSessionCredentials, removeBrowserConnector, saveBrowserConnector, saveSessionCredentials } from "../../lib/client/browserWorkspace";
import type { Network } from "../../lib/networks";
import { createEmptyCredentials, getNetwork, mergeAdvertiserSelections, supportsAdvertiserCommissions, TEST_NETWORK } from "../../lib/networks";

export default function NetworkSettingsPage() {
  const router = useRouter();
  const networkId = typeof router.query.site === "string" ? router.query.site : "";
  const test = networkId === TEST_NETWORK.id;
  const scope = test ? "test" : "workspace";
  const network: Network | null = test ? TEST_NETWORK : getNetwork(networkId);
  const auth = useAuth();
  const user = test ? null : auth.user;
  const authLoading = !test && auth.loading;
  const { getAccessToken } = auth;
  const [credentials, setCredentials] = useState<Credentials>({});
  const [connector, setConnector] = useState<BrowserConnector | null>(null);
  const [showSecrets, setShowSecrets] = useState(false);
  const [savingConnection, setSavingConnection] = useState<"connect" | "disconnect" | null>(null);
  const loading = savingConnection !== null;
  const [loadingConnector, setLoadingConnector] = useState(true);
  const [error, setError] = useState("");
  const [savingSelection, setSavingSelection] = useState(false);
  const [selectionError, setSelectionError] = useState("");

  useEffect(() => {
    if (!network || authLoading) return;
    let current = true;
    async function loadConnector() {
      setLoadingConnector(true);
      setConnector(null);
      setError(""); setSelectionError("");
      try {
        if (!test) setCredentials(getSessionCredentials(networkId) || createEmptyCredentials(networkId));
        if (!user) {
          setConnector(getBrowserConnector(networkId, scope));
          return;
        }
        const response = await authFetch(getAccessToken, `/api/connectors/${networkId}`);
        const payload: ConnectorPayload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || "Could not load network");
        if (current) setConnector(payload.connector);
      } catch (nextError) { if (current) setError(errorDetails(nextError).message || ""); }
      finally { if (current) setLoadingConnector(false); }
    }
    loadConnector();
    return () => { current = false; };
  }, [authLoading, getAccessToken, network, networkId, scope, test, user]);

  async function connectNetwork(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || savingSelection) return;
    if (network?.fields.some((field) => !credentials[field.key]?.trim())) return setError("Fill in every field");
    setSavingConnection("connect"); setError("");
    try {
      const response = user
        ? await authFetch(getAccessToken, `/api/connectors/${networkId}/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auth: credentials }) })
        : await fetch(`/api/guest/connectors/${networkId}/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(test ? {} : { auth: credentials }) });
      const payload: ConnectorPayload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || "Connection failed");
      const nextConnector: BrowserConnector = user ? payload.connector : {
        network: networkId, status: "connected", lastTestedAt: new Date().toISOString(),
        merchants: mergeAdvertiserSelections(connector?.merchants || [], payload.merchants || []),
      };
      if (!user) saveBrowserConnector(networkId, nextConnector, scope);
      if (!test) saveSessionCredentials(networkId, credentials);
      setConnector(nextConnector);
    } catch (nextError) { setError(errorDetails(nextError).message || "Connection failed"); }
    finally { setSavingConnection(null); }
  }

  async function disconnectNetwork() {
    if (loading || savingSelection || !network || !window.confirm(`Disconnect ${network.name}?`)) return;
    setSavingConnection("disconnect"); setError("");
    try {
      if (user) {
        const response = await authFetch(getAccessToken, `/api/connectors/${networkId}`, { method: "DELETE" });
        const payload: ConnectorPayload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || "Could not disconnect network");
      } else removeBrowserConnector(networkId, scope);
      setConnector(null);
      if (!test) setCredentials(createEmptyCredentials(networkId));
    } catch (nextError) { setError(errorDetails(nextError).message || "Could not disconnect network"); }
    finally { setSavingConnection(null); }
  }

  async function toggleAdvertiser(merchantId: string) {
    if (savingSelection || loading || !connector) return;
    const previous = connector;
    const merchants = connector.merchants.map((merchant) => merchant.id === merchantId ? { ...merchant, selected: !merchant.selected } : merchant);
    setConnector({ ...connector, merchants });
    setSavingSelection(true); setSelectionError("");
    try {
      if (user) {
        const response = await authFetch(getAccessToken, `/api/connectors/${networkId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ merchants }) });
        const payload: ConnectorPayload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || "Could not save selection");
      } else saveBrowserConnector(networkId, { ...previous, merchants }, scope);
    } catch (nextError) {
      setConnector(previous);
      setSelectionError(errorDetails(nextError).message || "Could not save selection");
    } finally { setSavingSelection(false); }
  }

  if (!network && router.isReady) return <PageShell><Panel>Network not found. <Link href="/networks" className="underline">Back to networks</Link></Panel></PageShell>;
  if (!network) return null;
  const connected = connector?.status === "connected";

  return (
    <PageShell className="max-w-3xl">
      <Link href="/networks" className="inline-flex items-center gap-2 text-sm font-medium"><ArrowLeft className="h-4 w-4" />Networks</Link>
      <PageHeader title={<span className="flex items-center gap-3"><NetworkMark network={network} />{network.name}</span>} action={connected ? <span className="rounded-full bg-emerald-100 px-3 py-1 text-sm font-medium">Connected</span> : null} />
      {authLoading || loadingConnector ? <Panel><p role="status">Loading network…</p></Panel> : <>
        <Panel>
          <form onSubmit={connectNetwork}>
            <Stack>
              {network.fields.map((field) => (
                <div key={field.key} className="space-y-2">
                  <label htmlFor={field.key} className="text-sm font-medium">{field.label}</label>
                  <div className="relative">
                    <Input id={field.key} type={field.secret && !showSecrets ? "password" : "text"} value={credentials[field.key] || ""} disabled={loading} onChange={(event) => setCredentials((current) => ({ ...current, [field.key]: event.target.value }))} className={field.secret ? "pr-11" : ""} />
                    {field.secret ? <button type="button" onClick={() => setShowSecrets((current) => !current)} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label={showSecrets ? "Hide secret" : "Show secret"}>{showSecrets ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button> : null}
                  </div>
                </div>
              ))}
              {network.setupLinks?.length ? (
                <details className="text-sm">
                  <summary className="w-fit cursor-pointer font-medium">Where to find these values</summary>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {network.setupLinks.map(({ label, href }) => (
                      <li key={href}><a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{label}</a></li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p> : null}
              <Cluster>
                <Button type="submit" disabled={loading || savingSelection}>{savingConnection === "connect" ? "Connecting…" : connected ? "Reconnect" : "Connect"}</Button>
                {connected ? <Button type="button" variant="outline" disabled={loading || savingSelection} onClick={disconnectNetwork}>{savingConnection === "disconnect" ? "Disconnecting…" : "Disconnect"}</Button> : null}
                {test && connected ? <Link href={`/links?network=${TEST_NETWORK.id}`} className="text-sm font-medium underline underline-offset-4">View test links</Link> : null}
              </Cluster>
            </Stack>
          </form>
        </Panel>
        {connected && connector.network === networkId ? (
          <AdvertiserSettings
            key={`${networkId}:${user?.id ?? "guest"}:${connector.lastTestedAt ?? ""}`}
            connector={connector}
            disabled={loading || savingSelection}
            savingSelection={savingSelection}
            selectionError={selectionError}
            onSelect={toggleAdvertiser}
            getAccessToken={user ? getAccessToken : undefined}
          />
        ) : null}
      </>}
    </PageShell>
  );
}

async function loadAdvertiserCommissions(network: string, getAccessToken?: Parameters<typeof authFetch>[0]) {
  const url = `/api/connectors/${network}/commissions`;
  let response: Response;
  if (network === TEST_NETWORK.id) response = await fetch(url);
  else if (getAccessToken) response = await authFetch(getAccessToken, url);
  else {
    const auth = getSessionCredentials(network);
    if (!auth) throw new Error("Reconnect this network to load commission terms.");
    response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auth }) });
  }
  const payload: ApiResult<{ commissions: AdvertiserCommission[] }> = await response.json();
  if (!payload.ok) throw new Error(payload.error.message);
  if (!response.ok) throw new Error("Could not load commissions");
  return payload.commissions;
}

function AdvertiserSettings({ connector, disabled, savingSelection, selectionError, onSelect, getAccessToken }: {
  connector: BrowserConnector;
  disabled: boolean;
  savingSelection: boolean;
  selectionError: string;
  onSelect: (advertiserId: string) => void;
  getAccessToken?: Parameters<typeof authFetch>[0];
}) {
  const { network, merchants } = connector;
  const [query, setQuery] = useState("");
  const [commissions, setCommissions] = useState<AdvertiserCommission[] | null>(null);
  const [commissionError, setCommissionError] = useState("");
  const showCommissions = Boolean(merchants?.length) && (network === TEST_NETWORK.id || supportsAdvertiserCommissions(network));

  useEffect(() => {
    if (window.location.hash === "#advertisers") document.getElementById("advertisers")?.focus();
  }, []);
  const advertisers = useMemo(() => (merchants || [])
    .filter((merchant) => merchant.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name)), [merchants, query]);
  const selectedCount = (merchants || []).filter((merchant) => merchant.selected).length;
  const commissionByAdvertiser = useMemo(() => {
    const terms = new Map<string, AdvertiserCommission[]>();
    for (const commission of commissions || []) {
      const entries = terms.get(commission.advertiserId) || [];
      entries.push(commission);
      terms.set(commission.advertiserId, entries);
    }
    return terms;
  }, [commissions]);

  useEffect(() => {
    if (!showCommissions) return;
    let current = true;
    loadAdvertiserCommissions(network, getAccessToken).then((terms) => {
      if (current) setCommissions(terms);
    }).catch((failure) => {
      if (current) setCommissionError(errorDetails(failure).message || "Could not load commissions");
    });
    return () => { current = false; };
  }, [getAccessToken, network, showCommissions]);

  return (
    <Panel className="p-0">
      <div className="space-y-4 border-b border-border p-5">
        <Cluster className="justify-between">
          <h2 id="advertisers" tabIndex={-1} className="scroll-mt-4 text-xl font-semibold">Advertisers</h2>
          <span className="text-sm">{selectedCount} selected</span>
        </Cluster>
        <p className="text-sm">Get links from the advertisers you select.</p>
        <div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" /><Input aria-label="Search advertisers" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search advertisers" className="pl-9" /></div>
        {commissionError ? <p role="alert" className="text-sm text-red-700">{commissionError}</p> : null}
        {selectionError ? <p role="alert" className="text-sm text-red-700">{selectionError}</p> : null}
        {savingSelection ? <p role="status" className="text-sm">Saving…</p> : null}
      </div>
      <div className="divide-y divide-border" aria-busy={showCommissions && !commissions && !commissionError}>
        {advertisers.map((advertiser) => <div key={advertiser.id} className="flex flex-col items-start gap-x-6 gap-y-1 px-5 py-4 hover:bg-muted/35 sm:flex-row sm:justify-between">
          <label className="flex cursor-pointer items-center gap-3">
            <input type="checkbox" checked={Boolean(advertiser.selected)} onChange={() => onSelect(advertiser.id)} disabled={disabled} className="h-4 w-4 shrink-0 rounded border-border accent-[hsl(var(--primary))] disabled:cursor-not-allowed" />
            <span className="font-medium">{advertiser.name}</span>
          </label>
          <CommissionTerms programs={commissionByAdvertiser.get(advertiser.id)} />
        </div>)}
        {!advertisers.length ? <p className="p-5 text-sm">{query ? "No advertisers match your search." : "No advertisers found in this network."}</p> : null}
      </div>
    </Panel>
  );
}

function CommissionTerms({ programs }: { programs?: AdvertiserCommission[] }) {
  if (!programs?.length) return null;
  return (
    <div className="min-w-0 max-w-sm break-words pl-7 text-sm sm:pl-0 sm:text-right">
      {programs.map(({ program, rules }, index) => <div key={`${program}:${index}`}>
        {programs.length > 1 && program ? <p className="font-medium">{program}</p> : null}
        {[...new Set(rules)].map((rule, ruleIndex) => <p key={rule}>{index === 0 && ruleIndex === 0 ? "Commission · " : null}{rule}</p>)}
      </div>)}
    </div>
  );
}
