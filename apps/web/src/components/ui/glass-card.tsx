import { cn } from "@/lib/utils";

function GlassCard({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="glass-card"
      className={cn("base-card p-5", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function GlassCardLg({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="glass-card-lg"
      className={cn("report-card p-6", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function SectionHeader({ icon, title, action, className }: {
  icon?: React.ReactNode;
  title: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("section-header", className)}>
      {icon && <span className="section-icon">{icon}</span>}
      <h3 className="section-title">{title}</h3>
      {action && <div className="ml-auto">{action}</div>}
    </div>
  );
}

function EmptyState({ title, description, action, className }: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("empty-state", className)}>
      <h3 className="text-base font-semibold">{title}</h3>
      {description && <p className="text-sm text-muted-foreground mt-2 max-w-prose leading-relaxed">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

function ScoreBadge({ score, size = "md" }: { score: number; size?: "sm" | "md" | "lg" }) {
  const sizeClasses = {
    sm: "text-[10px] px-1.5 py-0.5",
    md: "text-xs px-2 py-0.5",
    lg: "text-sm px-2.5 py-1",
  };
  const colorClass = score >= 80
    ? "bg-emerald-500/10 text-[color:var(--success)]"
    : score >= 60
      ? "bg-primary/10 text-primary"
      : score >= 40
        ? "bg-amber-500/10 text-[color:var(--warning)]"
        : "bg-destructive/10 text-destructive";

  return (
    <span className={cn("inline-flex items-center font-semibold rounded-md", sizeClasses[size], colorClass)}>
      {score}
    </span>
  );
}

function CTABlock({ title, description, primaryAction, secondaryAction, className }: {
  title: string;
  description?: string;
  primaryAction?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("action-card p-6 text-center", className)}>
      <h3 className="text-base font-semibold mb-1">{title}</h3>
      {description && <p className="text-xs text-muted-foreground mb-4">{description}</p>}
      <div className="flex items-center justify-center gap-2">
        {primaryAction}
        {secondaryAction}
      </div>
    </div>
  );
}

export { GlassCard, GlassCardLg, SectionHeader, EmptyState, ScoreBadge, CTABlock };
