import type { ConnectorListPayload } from "../../lib/apiTypes";
import type { BrowserConnector } from "../../lib/collectionTypes";
import { errorDetails } from "../../lib/errorDetails";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../../components/AuthProvider";
import NetworkMark from "../../components/NetworkMark";
import { PageHeader, PageShell, Panel } from "../../components/primitives";
import { authFetch } from "../../lib/client/authFetch";
import { getBrowserConnector, listBrowserConnectors } from "../../lib/client/browserWorkspace";
import { NETWORKS, TEST_NETWORK } from "../../lib/networks";

export default function NetworksPage() {
  const { user, loading: authLoading, getAccessToken } = useAuth();
  const [connectors, setConnectors] = useState<BrowserConnector[]>([]);
  const [testConnector, setTestConnector] = useState<BrowserConnector | null>(null);
  const [error, setError] = useState("");

  const loadConnectors = useCallback(async () => {
    if (authLoading) return;
    try {
      setTestConnector(getBrowserConnector(TEST_NETWORK.id, "test"));
      if (!user) return setConnectors(listBrowserConnectors());
      const response = await authFetch(getAccessToken, "/api/connectors");
      const payload: ConnectorListPayload = await response.json();
      if (!response.ok) throw new Error(payload.error?.message || "Could not load networks");
      setConnectors(payload.connectors || []);
    } catch (nextError) { setError(errorDetails(nextError).message || ""); }
  }, [authLoading, getAccessToken, user]);

  useEffect(() => { loadConnectors(); }, [loadConnectors]);

  const rows = [...Object.values(NETWORKS), TEST_NETWORK].map((network) => {
    const connector = network.id === TEST_NETWORK.id ? testConnector : connectors.find((item) => item.network === network.id);
    return { network, connector, connected: connector?.status === "connected" };
  }).sort((a, b) => Number(b.connected) - Number(a.connected) || a.network.name.localeCompare(b.network.name, "en"));

  return (
    <PageShell>
      <PageHeader title="Networks" />
      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : null}
      <Panel className="p-0">
        {rows.map(({ network, connector, connected }, index) => (
          <Link key={network.id} href={`/networks/${network.id}`} className={`flex items-center gap-4 p-5 hover:bg-muted/45 ${index ? "border-t border-border" : ""}`}>
            <NetworkMark network={network} />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-foreground">{network.name}</p>
              {connected ? <p className="mt-1 text-sm">{connector?.merchants?.filter((merchant) => merchant.selected).length ?? 0} advertisers selected</p> : null}
            </div>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${connected ? "bg-emerald-100 text-foreground" : "bg-muted text-foreground"}`}>{connected ? "Connected" : "Connect"}</span>
            <ArrowRight className="h-4 w-4 text-foreground" />
          </Link>
        ))}
      </Panel>
    </PageShell>
  );
}
