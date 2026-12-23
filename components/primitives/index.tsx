import type { PropsWithChildren, ReactNode } from "react";
import { cn } from "../../lib/utils";

export function PageShell({ children, className }: PropsWithChildren<{ className?: string }>) {
  return <div className={cn("space-y-6", className)}>{children}</div>;
}

export function Panel({ children, className }: PropsWithChildren<{ className?: string }>) {
  return (
    <div className={cn("rounded-xl border border-border bg-card p-5 shadow-[0_8px_28px_rgba(18,18,20,0.05)]", className)}>
      {children}
    </div>
  );
}

export function Stack({ children, className }: PropsWithChildren<{ className?: string }>) {
  return <div className={cn("flex flex-col gap-4", className)}>{children}</div>;
}

export function Cluster({ children, className }: PropsWithChildren<{ className?: string }>) {
  return <div className={cn("flex flex-wrap items-center gap-3", className)}>{children}</div>;
}

export function PageHeader({ title, action }: { title: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 className="text-3xl font-semibold tracking-[-0.035em] text-foreground">{title}</h1>
      </div>
      {action}
    </header>
  );
}
