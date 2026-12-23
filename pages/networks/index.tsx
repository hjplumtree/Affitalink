import type { ConnectorListPayload } from "../../lib/apiTypes";
import type { BrowserConnector } from "../../lib/collectionTypes";
import { errorDetails } from "../../lib/errorDetails";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../../components/AuthProvider";
import NetworkMark from "../../components/NetworkMark";
import { PageHeader, PageShell, Panel } from "../../components/primitives";
import { authFetch } from "../../lib/client/authFetch";
import { getBrowserConnector, listBrowserConnectors } from "../../lib/client/browserWorkspace";
import { NETWORKS, TEST_NETWORK } from "../../lib/networks";

type NetworkConnections = {
  connectors: BrowserConnector[];
  testConnector: BrowserConnector | null;
  error: string;
};

const emptyConnections: NetworkConnections = { connectors: [], testConnector: null, error: "" };

async function readNetworkConnections(getAccessToken?: Parameters<typeof authFetch>[0]): Promise<NetworkConnections> {
  let testConnector: BrowserConnector | null = null;
  try {
    testConnector = getBrowserConnector(TEST_NETWORK.id, "test");
    if (!getAccessToken) return { connectors: listBrowserConnectors(), testConnector, error: "" };

    const response = await authFetch(getAccessToken, "/api/connectors");
    const payload: ConnectorListPayload = await response.json();
    if (!response.ok) throw new Error(payload.error?.message || "Could not load networks");
    return { connectors: payload.connectors ?? [], testConnector, error: "" };
  } catch (error) {
    return { connectors: [], testConnector, error: errorDetails(error).message || "Could not load networks" };
  }
}

export default function NetworksPage() {
  const { user, loading: authLoading, getAccessToken } = useAuth();
  const userId = user?.id ?? null;
  const [connections, setConnections] = useState<(NetworkConnections & { userId: string | null }) | null>(null);
  const { connectors, testConnector, error } = connections?.userId === userId ? connections : emptyConnections;

  useEffect(() => {
    if (authLoading) return;
    let active = true;
    readNetworkConnections(userId ? getAccessToken : undefined).then((result) => {
      if (active) setConnections({ ...result, userId });
    });
    return () => { active = false; };
  }, [authLoading, getAccessToken, userId]);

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
