/* Customer Relationship Health Passport pieces shared by the Health page and the lead page. */
import { Link } from "react-router";
import { HeartPulse, Info, TrendingDown, TrendingUp } from "lucide-react";
import { cn, dateShort } from "@/lib/format";
import { BAND, METRICS, METRIC_HINT, METRIC_LABEL, METRIC_SHORT, usePassport, type HealthBand, type HealthMetric, type Passport } from "@/lib/health";

export function HealthPill({ band, className }: { band: HealthBand; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ring-inset", BAND[band].pill, className)}>{BAND[band].label}</span>;
}

/** Band for a single metric's score, using the company's thresholds. */
export function bandOf(score: number | null, healthy: number, attention: number): HealthBand {
  if (score == null) return "no_data";
  return score >= healthy ? "healthy" : score >= attention ? "attention" : "at_risk";
}

export function Change({ value }: { value: number | null }) {
  if (value == null || value === 0) return <span className="text-xs text-stone-400">{value === 0 ? "no change" : "—"}</span>;
  const up = value > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-semibold tabular-nums", up ? "text-emerald-700" : "text-rose-600")} title="Compared with about 30 days ago">
      <Icon className="size-3.5" /> {up ? "+" : ""}{value}
    </span>
  );
}

/** Four tiny bars, one per metric. A metric with no data shows a dashed empty bar, not zero. */
export function MetricBars({ parts, healthy, attention }: { parts: Record<HealthMetric, number | null>; healthy: number; attention: number }) {
  return (
    <div className="grid grid-cols-4 gap-1.5">
      {METRICS.map((k) => {
        const v = parts[k];
        return (
          <div key={k} title={`${METRIC_LABEL[k]}: ${v == null ? "no data" : v}`}>
            <p className="mb-1 truncate text-[10.5px] font-semibold text-stone-400">{METRIC_SHORT[k]}</p>
            <div className={cn("h-1.5 rounded-full", v == null ? "border border-dashed border-stone-300" : "bg-stone-100")}>
              {v != null && <div className={cn("h-full rounded-full", BAND[bandOf(v, healthy, attention)].bar)} style={{ width: `${Math.max(4, v)}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Score over time. One line, so no legend; each point names its day and score on hover. */
function History({ points }: { points: Passport["history"] }) {
  const pts = points.filter((p) => p.score != null) as { day: string; score: number }[];
  if (pts.length < 2) return <p className="text-xs text-stone-400">History builds up day by day. Check back in a few days for the trend.</p>;
  const W = 300, H = 64, pad = 4;
  const t0 = new Date(pts[0].day).getTime(), t1 = new Date(pts[pts.length - 1].day).getTime();
  const x = (d: string) => pad + ((new Date(d).getTime() - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = (s: number) => pad + (1 - s / 100) * (H - 2 * pad);
  const line = pts.map((p) => `${x(p.day).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full overflow-visible" role="img" aria-label={`Score from ${pts[0].score} to ${pts[pts.length - 1].score}`}>
        {[50, 80].map((g) => <line key={g} x1={0} x2={W} y1={y(g)} y2={y(g)} className="stroke-stone-200" strokeDasharray="3 3" strokeWidth={1} />)}
        <polyline points={line} fill="none" className="stroke-brand-600" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((p) => (
          <g key={p.day} className="group">
            <circle cx={x(p.day)} cy={y(p.score)} r={8} fill="transparent" />
            <circle cx={x(p.day)} cy={y(p.score)} r={3} className="fill-brand-600 stroke-white opacity-0 group-hover:opacity-100" strokeWidth={2} />
            <title>{`${dateShort(p.day)}: ${p.score}`}</title>
          </g>
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-stone-400"><span>{dateShort(pts[0].day)}</span><span>Today</span></div>
    </div>
  );
}

export function PassportCard({ leadId }: { leadId: number }) {
  const { data: p, isLoading } = usePassport(leadId);
  if (isLoading || !p) return <div className="card h-40 animate-pulse p-5" />;
  return (
    <div className="card p-5">
      <h3 className="mb-3 flex items-center justify-between text-sm font-bold text-stone-900">
        <span className="flex items-center gap-1.5"><HeartPulse className="size-4 text-brand-600" /> Relationship health</span>
        <Link to="/health" className="text-xs font-semibold text-stone-500 hover:text-brand-700">All customers</Link>
      </h3>
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className={cn("text-4xl font-bold tabular-nums leading-none", BAND[p.band].text)}>{p.score ?? "—"}</p>
          <HealthPill band={p.band} className="mt-2" />
        </div>
        <Change value={p.change} />
      </div>
      <div className="mt-4 space-y-2.5">
        {p.metrics.filter((m) => m.enabled).map((m) => (
          <div key={m.key} title={METRIC_HINT[m.key]}>
            <div className="mb-1 flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-stone-700">{m.label}</span>
              <span className={cn("tabular-nums", m.score == null ? "text-stone-400" : "font-bold text-stone-900")}>{m.score ?? "no data"}</span>
            </div>
            <div className={cn("h-1.5 rounded-full", m.score == null ? "border border-dashed border-stone-300" : "bg-stone-100")}>
              {m.score != null && <div className={cn("h-full rounded-full", BAND[bandOf(m.score, p.healthy_from, p.attention_from)].bar)} style={{ width: `${Math.max(3, m.score)}%` }} />}
            </div>
            {m.note && <p className="mt-0.5 text-[11px] text-stone-500">{m.note}</p>}
          </div>
        ))}
      </div>
      {p.reasons.length > 0 && (
        <div className="mt-4 rounded-xl bg-rose-50/70 p-3">
          <p className="mb-1 text-xs font-bold text-rose-700">Needs a look</p>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-rose-800">{p.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      )}
      <div className="mt-4 border-t border-stone-100 pt-3"><History points={p.history} /></div>
      <p className="mt-3 flex items-start gap-1.5 text-[11px] text-stone-400">
        <Info className="mt-px size-3 shrink-0" /> Last {p.window_days} days. Metrics with no data are left out, so a quiet customer isn't marked unhappy.
      </p>
    </div>
  );
}
