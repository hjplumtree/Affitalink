import type { ConnectorListPayload, OfferListPayload } from "../lib/apiTypes";
import type { BrowserConnector, SavedOffer } from "../lib/collectionTypes";
import { errorDetails } from "../lib/errorDetails";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Building2, Link2, Network } from "lucide-react";
import { useAuth } from "../components/AuthProvider";
import { PageHeader, PageShell, Section } from "../components/primitives";
import { authFetch } from "../lib/client/authFetch";
import { listBrowserConnectors, listBrowserCoupons } from "../lib/client/browserWorkspace";

export default function DashboardPage() {
  const { user, loading: authLoading, getAccessToken } = useAuth();
  const [summary, setSummary] = useState<{ connectors: BrowserConnector[]; coupons: SavedOffer[] }>({ connectors: [], coupons: [] });
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    if (authLoading) return;
    setError("");
    try {
      if (user) {
        const [connectorsResponse, couponsResponse] = await Promise.all([
          authFetch(getAccessToken, "/api/connectors"),
          authFetch(getAccessToken, "/api/offers"),
        ]);
        const connectorsPayload: ConnectorListPayload = await connectorsResponse.json();
        const couponsPayload: OfferListPayload = await couponsResponse.json();
        if (!connectorsResponse.ok) throw new Error(connectorsPayload.error?.message || "Could not load networks");
        if (!couponsResponse.ok) throw new Error(couponsPayload.error?.message || "Could not load links");
        setSummary({ connectors: connectorsPayload.connectors || [], coupons: couponsPayload.offers || [] });
        return;
      }
      setSummary({ connectors: listBrowserConnectors(), coupons: await listBrowserCoupons() });
    } catch (nextError) {
      setError(errorDetails(nextError).message || "Could not load the dashboard");
    }
  }, [authLoading, getAccessToken, user]);

  useEffect(() => { loadDashboard(); }, [loadDashboard]);
  useEffect(() => {
    window.addEventListener("affitalink:workspace-change", loadDashboard);
    return () => window.removeEventListener("affitalink:workspace-change", loadDashboard);
  }, [loadDashboard]);

  const connected = summary.connectors.filter((connector) => connector.status === "connected");
  const selectedAdvertisers = summary.connectors.reduce((total, connector) => total + (connector.merchants || []).filter((merchant) => merchant.selected).length, 0);

  return (
    <PageShell>
      <PageHeader title="Dashboard" />
      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : null}
      <Section>
        <div className="grid overflow-hidden rounded-xl border border-border bg-card md:grid-cols-3">
          {[
            { label: "Connected networks", value: connected.length, icon: Network, href: "/networks", action: connected.length ? null : "Connect network" },
            { label: "Selected advertisers", value: selectedAdvertisers, icon: Building2, href: "/networks" },
            { label: "Links", value: summary.coupons.length, icon: Link2, href: "/links", action: connected.length ? "View links" : null },
          ].map((item, index) => (
            <Link key={item.label} href={item.href} className={`group flex flex-col items-start gap-3 p-5 hover:bg-muted/45 ${index ? "border-t border-border md:border-l md:border-t-0" : ""}`}>
              <div className="flex items-center gap-4">
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-accent"><item.icon className="h-5 w-5" /></div>
                <div><p className="text-2xl font-semibold tabular-nums">{item.value}</p><p className="text-sm">{item.label}</p></div>
              </div>
              {item.action ? <span className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground group-hover:bg-primary-hover">{item.action}<ArrowRight aria-hidden="true" className="h-4 w-4" /></span> : null}
            </Link>
          ))}
        </div>
      </Section>
    </PageShell>
  );
}
