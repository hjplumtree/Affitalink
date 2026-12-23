import Link from "next/link";
import { useEffect } from "react";
import { ArrowRight } from "lucide-react";
import { useAuth } from "../components/AuthProvider";
import { PageHeader, PageShell, Panel } from "../components/primitives";
import { Button } from "../components/ui/button";
import { useWorkspaceLinks } from "../lib/client/linksWorkspace";

export default function DashboardPage() {
  const auth = useAuth();
  return <DashboardSummary key={auth.user?.id ?? "guest"} auth={auth} />;
}

function DashboardSummary({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const { data, loading, reload } = useWorkspaceLinks(auth.user ? auth.getAccessToken : undefined, !auth.loading);
  const { connectors, offers, error } = data;
  useEffect(() => {
    window.addEventListener("affitalink:workspace-change", reload);
    return () => window.removeEventListener("affitalink:workspace-change", reload);
  }, [reload]);

  const selectedAdvertisers = connectors.reduce((total, connector) => total + (connector.merchants || []).filter((merchant) => merchant.selected).length, 0);
  const staged = offers.filter((offer) => offer.staged).length;
  const advertiserSettings = connectors.length === 1 ? `/networks/${connectors[0].network}#advertisers` : "/networks";
  const counts = [
    { label: "Inbox", value: offers.length - staged, href: "/links", colors: "bg-accent text-accent-foreground hover:bg-violet-100" },
    { label: "Staged", value: staged, href: "/links?view=staged", colors: "bg-emerald-50 text-emerald-950 hover:bg-emerald-100" },
  ];
  const nextAction = !connectors.length ? { label: "Connect network", href: "/networks" }
    : !selectedAdvertisers ? { label: "Choose advertisers", href: advertiserSettings }
    : { label: "Get links", href: "/links" };

  return (
    <PageShell>
      <PageHeader title="Dashboard" />
      {!loading && error ? <div role="alert" className="whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : null}
      <Panel className="space-y-5">
        {loading ? <p role="status" className="text-sm">Loading dashboard…</p> : <>
          <p className="text-sm" id="network-summary">
            <Link href="/networks" className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary">
              <span className="font-semibold tabular-nums">{connectors.length}</span> connected {connectors.length === 1 ? "network" : "networks"}
            </Link>
            <span aria-hidden="true" className="mx-2">·</span>
            <Link href={advertiserSettings} className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary">
              <span className="font-semibold tabular-nums">{selectedAdvertisers}</span> selected {selectedAdvertisers === 1 ? "advertiser" : "advertisers"}
            </Link>
          </p>
          {offers.length ? (
            <nav aria-label="Link counts" className="grid grid-cols-2 gap-3 border-t border-border pt-3">
              {counts.map(({ label, value, href, colors }) => (
                <Link key={label} href={href} className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-4 ${colors}`}>
                  <span>
                    <span className="block text-2xl font-semibold tabular-nums">{value}</span>
                    <span className="block text-sm">{label}</span>
                  </span>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                </Link>
              ))}
            </nav>
          ) : error ? <Button onClick={reload}>Retry loading</Button> : (
            <Link href={nextAction.href} className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
              {nextAction.label}<ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          )}
        </>}
      </Panel>
    </PageShell>
  );
}
