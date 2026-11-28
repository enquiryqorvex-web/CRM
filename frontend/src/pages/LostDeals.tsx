import { useState } from "react";
import { Link } from "react-router";
import { Lightbulb, Loader2, RefreshCw, RotateCcw, Sparkles, Swords, Target, TrendingDown } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Avatar, EmptyState, PageHeader, PageLoader } from "@/components/ui";
import { errorMessage, type Bucket } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, inr, relTime } from "@/lib/format";
import { useAIStatus, useGenerateLostInsights, useLostDeals, useUpdateLead } from "@/lib/queries";

const PERIODS = [30, 90, 180, 365];
const IMPACT = { high: "bg-rose-50 text-rose-700", medium: "bg-amber-50 text-amber-700", low: "bg-stone-100 text-stone-600" };

function Bars({ title, rows, total }: { title: string; rows: Bucket[]; total: number }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="card p-5">
      <h3 className="mb-4 text-sm font-bold text-stone-900">{title}</h3>
      {rows.length ? (
        <div className="space-y-3">
          {rows.slice(0, 8).map((r) => (
            <div key={r.label} title={`${r.label}: ${r.count} deals, ${inr(r.value)}`}>
              <div className="mb-1 flex justify-between gap-2 text-xs">
                <span className="truncate font-medium text-stone-600">{r.label}</span>
                <span className="shrink-0 tabular-nums text-stone-500">
                  <b className="text-stone-900">{r.count}</b> · {total ? Math.round((100 * r.count) / total) : 0}% · {inr(r.value)}
                </span>
              </div>
              <div className="h-2 rounded-full bg-stone-100">
                <div className="h-2 rounded-full bg-rose-400" style={{ width: `${(100 * r.count) / max}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="py-6 text-center text-sm text-stone-500">No data for this period.</p>
      )}
    </div>
  );
}

export default function LostDealsPage() {
  const { isManager } = useAuth();
  const ai = useAIStatus();
  const [days, setDays] = useState(90);
  const { data, isLoading, isFetching } = useLostDeals(days);
  const gen = useGenerateLostInsights(days);
  const reopen = useUpdateLead();
  const qc = useQueryClient();
  if (isLoading || !data) return <PageLoader />;
  const ins = data.insights?.content;
  const trendMax = Math.max(1, ...data.trend.map((t) => t.count));

  async function generate() {
    try {
      await gen.mutateAsync();
      toast.success("Insights ready");
    } catch (e) {
      toast.error(errorMessage(e, "Could not analyse"));
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Lost Deal AI"
        subtitle={`Why deals slip away${isManager ? " across the team" : " from your pipeline"}, and what to change.`}
        actions={
          <div className="inline-flex rounded-xl bg-stone-100 p-1">
            {PERIODS.map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold transition", days === d ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
              >
                {d === 365 ? "1 year" : `${d} days`}
              </button>
            ))}
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          { label: "Deals lost", value: data.lost_count, sub: `vs ${data.won_count} won in the same period` },
          { label: "Value lost", value: inr(data.lost_value), sub: "Sum of deal values" },
          { label: "Loss rate", value: `${data.loss_rate}%`, sub: "Lost ÷ (lost + won)" },
          { label: "Average lost deal", value: inr(data.avg_lost_value), sub: isFetching ? "Updating…" : `Last ${days} days` },
        ].map((s) => (
          <div key={s.label} className="card p-5">
            <p className="text-xs font-semibold text-stone-500">{s.label}</p>
            <p className="mt-2 text-[26px] font-extrabold leading-none tabular-nums text-stone-900">{s.value}</p>
            <p className="mt-2 text-xs text-stone-500">{s.sub}</p>
          </div>
        ))}
      </div>

      {/* AI insights */}
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-ink-950 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-xl bg-white/10">
              <TrendingDown className="size-5 text-brand-400" />
            </span>
            <div>
              <h3 className="text-sm font-bold">AI loss analysis</h3>
              <p className="text-xs text-stone-400">
                {data.insights ? `Generated ${relTime(data.insights.created_at)} · ${data.insights.model}` : "Finds the patterns behind lost deals and tells you what to fix."}
              </p>
            </div>
          </div>
          <button className="btn-jade" disabled={!ai.data?.llm.configured || gen.isPending || data.lost_count < 3} onClick={generate}>
            {gen.isPending ? <Loader2 className="size-4 animate-spin" /> : ins ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
            {gen.isPending ? "Analysing…" : ins ? "Re-analyse" : "Analyse with AI"}
          </button>
        </div>
        {ins ? (
          <div className="grid gap-6 p-5 lg:grid-cols-2">
            <div className="space-y-4">
              <p className="text-lg font-bold leading-snug text-stone-900">{ins.headline}</p>
              <ul className="space-y-2">
                {ins.key_findings.map((f) => (
                  <li key={f} className="flex gap-2 text-sm text-stone-700">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-rose-400" /> {f}
                  </li>
                ))}
              </ul>
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wide text-stone-400">Root causes</p>
                {ins.root_causes.map((r) => (
                  <div key={r.cause} className="rounded-xl bg-stone-50 p-3">
                    <p className="text-sm font-semibold text-stone-900">{r.cause}</p>
                    <p className="mt-0.5 text-xs text-stone-500">{r.evidence}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="space-y-4">
              <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-stone-400">
                <Target className="size-3.5" /> What to do
              </p>
              <ul className="space-y-2">
                {ins.actions.map((a) => (
                  <li key={a.action} className="flex items-start gap-3 rounded-xl border border-stone-200 p-3">
                    <span className={cn("shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold capitalize", IMPACT[a.impact])}>{a.impact}</span>
                    <div className="min-w-0">
                      <p className="text-sm text-stone-800">{a.action}</p>
                      <p className="mt-0.5 text-[11px] font-semibold capitalize text-stone-400">Owner: {a.owner}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2 rounded-xl bg-brand-50/70 p-3 text-sm text-stone-800">
                <Lightbulb className="mt-0.5 size-4 shrink-0 text-brand-600" />
                <p>
                  <b>Win-back: </b>
                  {ins.win_back_tip}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <p className="p-5 text-sm text-stone-500">
            {data.lost_count < 3 ? "Need at least 3 lost deals in this period for an analysis." : "Click Analyse with AI. Only totals are sent to the AI, never customer names or phone numbers."}
          </p>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Bars title="Why they were lost" rows={data.by_reason} total={data.lost_count} />
        <Bars title="Stage where they were lost" rows={data.by_stage} total={data.lost_count} />
        <Bars title="Lead source" rows={data.by_source} total={data.lost_count} />
        {isManager && <Bars title="By sales rep" rows={data.by_owner} total={data.lost_count} />}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <h3 className="mb-1 text-sm font-bold text-stone-900">Lost deals per month</h3>
          <p className="mb-4 text-xs text-stone-500">Last 6 months, all periods</p>
          <div className="flex h-44 items-end gap-3">
            {data.trend.map((t) => (
              <div key={t.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5" title={`${t.month}: ${t.count} lost, ${inr(t.value)}`}>
                <span className="text-xs font-bold tabular-nums text-stone-700">{t.count}</span>
                <div className="w-full max-w-12 rounded-t-md bg-rose-400" style={{ height: `${Math.max(2, (100 * t.count) / trendMax)}%` }} />
                <span className="text-[11px] text-stone-500">
                  {new Date(t.month + "-01").toLocaleDateString("en-IN", { month: "short" })}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-5">
          <h3 className="mb-4 flex items-center gap-1.5 text-sm font-bold text-stone-900">
            <Swords className="size-4 text-rose-500" /> Competitors heard on calls
          </h3>
          {data.competitors.length ? (
            <ul className="space-y-2">
              {data.competitors.map((c) => (
                <li key={c.label} className="flex justify-between text-sm">
                  <span className="text-stone-700">{c.label}</span>
                  <b className="tabular-nums text-stone-900">{c.count}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-stone-500">None yet. Competitors are picked up automatically from AI-analysed calls.</p>
          )}
          {data.objection_samples.length > 0 && (
            <>
              <p className="mb-2 mt-5 text-xs font-bold uppercase tracking-wide text-stone-400">Objections heard</p>
              <ul className="list-disc space-y-1 pl-4 text-sm text-stone-600">
                {data.objection_samples.slice(0, 6).map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="p-5 pb-3">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-stone-900">
            <RotateCcw className="size-4 text-brand-600" /> Win-back opportunities
          </h3>
          <p className="mt-0.5 text-xs text-stone-500">Lost 30+ days ago for reasons that change with time (price, timing, loan, no need yet). Biggest first.</p>
        </div>
        {data.winback.length ? (
          <ul className="divide-y divide-stone-100">
            {data.winback.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Avatar name={l.name} size="sm" />
                <Link to={`/leads/${l.id}`} className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-stone-800 hover:text-brand-700">{l.name}</p>
                  <p className="truncate text-xs text-stone-500">
                    {l.lost_reason} · lost {l.lost_days_ago} days ago · {l.owner_name ?? "Unassigned"}
                  </p>
                </Link>
                <span className="text-sm font-bold tabular-nums text-stone-800">{inr(l.deal_value)}</span>
                <button
                  className="btn-outline py-1.5 text-xs"
                  disabled={reopen.isPending}
                  onClick={async () => {
                    try {
                      await reopen.mutateAsync({ id: l.id, stage: "contacted" });
                      await qc.invalidateQueries({ queryKey: ["lost-deals"] });
                      toast.success(`${l.name} reopened`, { description: "Moved back to Contacted. Schedule a call." });
                    } catch (e) {
                      toast.error(errorMessage(e));
                    }
                  }}
                >
                  <RotateCcw className="size-3.5" /> Reopen
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<RotateCcw className="size-6" />} title="No win-back candidates right now" />
        )}
      </div>
    </div>
  );
}
