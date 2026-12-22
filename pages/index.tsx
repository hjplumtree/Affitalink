import Link from "next/link";
import { useEffect } from "react";
import { ArrowRight, Building2, Link2, Network } from "lucide-react";
import { useAuth } from "../components/AuthProvider";
import { PageHeader, PageShell, Section } from "../components/primitives";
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

  return (
    <PageShell>
      <PageHeader title="Dashboard" />
      {!loading && error ? <div role="alert" className="whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : null}
      <Section>
        <div aria-busy={loading} className="grid overflow-hidden rounded-xl border border-border bg-card md:grid-cols-3">
          {[
            { label: "Connected networks", value: connectors.length, icon: Network, href: "/networks", action: connectors.length ? null : "Connect network" },
            { label: "Selected advertisers", value: selectedAdvertisers, icon: Building2, href: "/networks" },
            { label: "Links", value: offers.length, icon: Link2, href: "/links", action: connectors.length ? "View links" : null },
          ].map((item, index) => (
            <Link key={item.label} href={item.href} className={`group flex flex-col items-start gap-3 p-5 hover:bg-muted/45 ${index ? "border-t border-border md:border-l md:border-t-0" : ""}`}>
              <div className="flex items-center gap-4">
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-accent"><item.icon className="h-5 w-5" /></div>
                <div><p className="text-2xl font-semibold tabular-nums">{loading ? "—" : item.value}</p><p className="text-sm">{item.label}</p></div>
              </div>
              {!loading && item.action ? <span className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground group-hover:bg-primary-hover">{item.action}<ArrowRight aria-hidden="true" className="h-4 w-4" /></span> : null}
            </Link>
          ))}
        </div>
      </Section>
    </PageShell>
  );
}
