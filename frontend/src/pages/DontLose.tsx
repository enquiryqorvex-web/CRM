/* AI Calls → Don't Lose: every open lead that is slipping away, worst first, each one a tap away from the Call Desk. */
import { useState } from "react";
import { Link } from "react-router";
import { ExternalLink, PhoneCall, ShieldCheck } from "lucide-react";
import { EmptyState, PageHeader, PageLoader, StagePill } from "@/components/ui";
import { RISK_KIND, RISK_ORDER, severityTone, useAtRisk, type AtRiskKind } from "@/lib/atRisk";
import { useAuth } from "@/lib/auth";
import { cn, inr, relTime } from "@/lib/format";

export default function DontLosePage() {
  const { isManager } = useAuth();
  const { data, isLoading } = useAtRisk();
  const [kind, setKind] = useState<AtRiskKind | "all">("all");

  if (isLoading) return <PageLoader />;
  const all = data ?? [];
  const count = (k: AtRiskKind) => all.filter((i) => i.kind === k).length;
  const list = kind === "all" ? all : all.filter((i) => i.kind === kind);
  const atStake = all.reduce((n, i) => n + (i.lead.deal_value || 0), 0);

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader
        title="Don't Lose"
        subtitle={isManager ? "Your team's open leads that are quietly slipping away. Worst first." : "Your open leads that are quietly slipping away. Call them before a competitor does."}
        actions={
          all.length > 0 && (
            <Link to="/queue?list=risk" className="btn-primary">
              <PhoneCall className="size-4" /> Call them one by one
            </Link>
          )
        }
      />

      {all.length === 0 ? (
        <div className="card">
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No lead is slipping" hint="Every open lead has a follow-up date and recent contact. Keep it that way: end every call with a next step." />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <button onClick={() => setKind("all")}
              className={cn("card p-4 text-left transition", kind === "all" ? "ring-2 ring-brand-400" : "hover:shadow-md")}>
              <p className="text-xs font-semibold text-stone-500">All slipping</p>
              <p className="mt-1 text-2xl font-bold text-stone-900 tabular-nums">{all.length}</p>
              <p className="mt-0.5 truncate text-[11px] text-stone-500">{inr(atStake)} at stake</p>
            </button>
            {RISK_ORDER.map((k) => {
              const K = RISK_KIND[k];
              const n = count(k);
              return (
                <button key={k} onClick={() => setKind(k)} disabled={!n}
                  className={cn("card p-4 text-left transition disabled:opacity-50", kind === k ? "ring-2 ring-brand-400" : n && "hover:shadow-md")}>
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
                    <span className={cn("grid size-5 place-items-center rounded-md", K.cls)}><K.icon className="size-3" /></span>
                    {K.label}
                  </p>
                  <p className="mt-1 text-2xl font-bold text-stone-900 tabular-nums">{n}</p>
                </button>
              );
            })}
          </div>

          {kind !== "all" && (
            <p className="rounded-xl bg-brand-50 px-4 py-2.5 text-sm text-brand-900">
              <span className="font-semibold">How to win these back:</span> {RISK_KIND[kind].tip}
            </p>
          )}

          <div className="card divide-y divide-stone-100 overflow-hidden">
            {list.map((i) => {
              const K = RISK_KIND[i.kind];
              return (
                <div key={i.lead.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 sm:flex-nowrap">
                  <span className={cn("h-10 w-1 shrink-0 rounded-full", severityTone(i.severity))} title={`Risk ${i.severity}/100`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/leads/${i.lead.id}`} className="truncate font-semibold text-stone-900 hover:text-brand-700">{i.lead.name}</Link>
                      <StagePill stage={i.lead.stage} />
                      {i.lead.deal_value > 0 && <span className="text-xs font-semibold text-stone-500">{inr(i.lead.deal_value)}</span>}
                    </div>
                    <p className="mt-1 flex items-center gap-1.5 text-sm text-stone-600">
                      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold", K.cls)}>
                        <K.icon className="size-3" />{K.label}
                      </span>
                      <span className="truncate">{i.reason}</span>
                    </p>
                  </div>
                  <div className="hidden w-40 shrink-0 text-xs text-stone-500 md:block">
                    {isManager && <p className="truncate font-medium text-stone-700">{i.lead.owner_name ?? "Unassigned"}</p>}
                    <p>{i.lead.last_contacted_at ? `Last talk ${relTime(i.lead.last_contacted_at)}` : "Never contacted"}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Link to={`/queue?list=risk&lead=${i.lead.id}`} className="btn-primary px-3 py-2 text-sm">
                      <PhoneCall className="size-4" /> Call now
                    </Link>
                    <Link to={`/leads/${i.lead.id}`} className="btn-ghost px-2.5" title="Open full profile">
                      <ExternalLink className="size-4" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
