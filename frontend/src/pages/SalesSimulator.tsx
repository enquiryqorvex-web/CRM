/* What-If Sales Simulator: leads x conversion x average deal = revenue. Today's numbers vs a "what if". */
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Equal, Info, RotateCcw, Target, X } from "lucide-react";
import { PageHeader, PageLoader, StatTile } from "@/components/ui";
import { Seg } from "@/components/hrui";
import { useAuth } from "@/lib/auth";
import { cn, inr } from "@/lib/format";
import { contributions, deals, revenue, useSimBaseline, type Scenario } from "@/lib/planning";
import { useUsers } from "@/lib/queries";

type Period = "1" | "3" | "12";
const PERIOD_LABEL: Record<Period, string> = { "1": "per month", "3": "per quarter", "12": "per year" };

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (a: number, b: number) => (a ? ((b - a) / a) * 100 : b ? 100 : 0);
const signed = (n: number, fmt: (x: number) => string) => (n > 0.5 ? "+" : n < -0.5 ? "−" : "") + fmt(Math.abs(n));
const num = (n: number) => (Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-IN") : round1(n).toString());

interface Lever {
  key: keyof Scenario;
  label: string;
  hint: string;
  unit: (v: number) => string;
  step: number;
  max: (base: number) => number;
}

const LEVERS: Lever[] = [
  { key: "leads", label: "Leads per month", hint: "New enquiries coming in", unit: (v) => num(v), step: 1, max: (b) => Math.max(50, Math.ceil(b * 3)) },
  { key: "conv", label: "Conversion rate", hint: "Out of 100 leads, how many buy", unit: (v) => `${round1(v)}%`, step: 0.5, max: (b) => Math.min(100, Math.max(20, Math.ceil(b * 3))) },
  { key: "deal", label: "Average deal value", hint: "What one sale is worth", unit: (v) => inr(v), step: 1000, max: (b) => Math.max(100000, Math.ceil((b * 3) / 1000) * 1000) },
];

function Slider({ lever, base, value, onChange }: { lever: Lever; base: number; value: number; onChange: (v: number) => void }) {
  const max = lever.max(base);
  const change = pct(base, value);
  return (
    <div className="rounded-2xl bg-stone-50/70 p-4 ring-1 ring-stone-200/60">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <label htmlFor={`sim-${lever.key}`} className="text-sm font-bold text-stone-900">{lever.label}</label>
          <p className="text-xs text-stone-500">{lever.hint} · today {lever.unit(base)}</p>
        </div>
        <div className="text-right">
          <input
            id={`sim-${lever.key}`}
            type="number"
            inputMode="decimal"
            min={0}
            max={lever.key === "conv" ? 100 : undefined}
            step={lever.step}
            value={Number.isFinite(value) ? round1(value) : 0}
            onChange={(e) => onChange(Math.max(0, Math.min(lever.key === "conv" ? 100 : Infinity, Number(e.target.value) || 0)))}
            className="input w-32 py-1.5 text-right font-bold tabular-nums"
          />
          {Math.abs(change) >= 0.5 && (
            <p className={cn("mt-1 text-xs font-bold tabular-nums", change > 0 ? "text-brand-700" : "text-rose-600")}>
              {signed(change, (x) => `${round1(x)}%`)} vs today
            </p>
          )}
        </div>
      </div>
      <input
        type="range"
        aria-label={lever.label}
        min={0}
        max={Math.max(max, value)}
        step={lever.step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-brand-600"
      />
    </div>
  );
}

function Formula({ s, tone }: { s: Scenario; tone: "now" | "new" }) {
  const cell = (label: string, v: ReactNode) => (
    <div className="min-w-0 text-center">
      <p className={cn("truncate text-lg font-bold tabular-nums", tone === "new" ? "text-white" : "text-stone-900")}>{v}</p>
      <p className={cn("text-[11px] font-semibold uppercase tracking-wide", tone === "new" ? "text-brand-200/80" : "text-stone-400")}>{label}</p>
    </div>
  );
  const op = (c: ReactNode) => <span className={cn("grid place-items-center", tone === "new" ? "text-brand-300" : "text-stone-300")}>{c}</span>;
  return (
    <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr_auto_1.3fr] items-center gap-1.5">
      {cell("Leads", num(s.leads))}
      {op(<X className="size-4" />)}
      {cell("Convert", `${round1(s.conv)}%`)}
      {op(<X className="size-4" />)}
      {cell("Avg deal", inr(s.deal))}
      {op(<Equal className="size-4" />)}
      {cell("Revenue / mo", inr(revenue(s)))}
    </div>
  );
}

export default function SalesSimulatorPage() {
  const { isManager } = useAuth();
  const users = useUsers();
  const [months, setMonths] = useState("3");
  const [owner, setOwner] = useState<number | undefined>(undefined);
  const [period, setPeriod] = useState<Period>("1");
  const [target, setTarget] = useState<number | "">("");
  const { data, isLoading, isFetching } = useSimBaseline(Number(months), owner);

  const base: Scenario | null = data ? { leads: data.leads_per_month, conv: data.conversion_rate, deal: data.avg_deal_value } : null;
  const [next, setNext] = useState<Scenario | null>(null);
  // New baseline (window or person changed): start the "what if" from today's numbers again.
  useEffect(() => {
    if (base) setNext(base);
  }, [data?.leads_per_month, data?.conversion_rate, data?.avg_deal_value]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading || !data || !base || !next) return <PageLoader />;

  const k = Number(period);
  const r0 = revenue(base) * k;
  const r1 = revenue(next) * k;
  const diff = r1 - r0;
  const parts = contributions(base, next);
  const changed = next.leads !== base.leads || next.conv !== base.conv || next.deal !== base.deal;
  const maxBar = Math.max(r0, r1, 1);
  const noData = data.leads === 0 && data.won === 0;

  const set = (key: keyof Scenario) => (v: number) => setNext({ ...next, [key]: v });
  const nudge = (key: keyof Scenario, f: (v: number) => number) => setNext({ ...next, [key]: Math.max(0, key === "conv" ? Math.min(100, f(next[key])) : f(next[key])) });

  // Goal: what it takes to reach a monthly target, one lever at a time (the other two as in the "what if").
  const goal = typeof target === "number" && target > 0 ? target / k : 0;
  const needLeads = goal && next.conv && next.deal ? goal / ((next.conv / 100) * next.deal) : null;
  const needConv = goal && next.leads && next.deal ? (100 * goal) / (next.leads * next.deal) : null;
  const needDeal = goal && next.leads && next.conv ? goal / (next.leads * (next.conv / 100)) : null;

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="What-If Simulator"
        subtitle="Change leads, conversion or deal size and see what it does to revenue. Starts from your real numbers."
        actions={
          <>
            {isManager && (
              <select
                aria-label="Whose numbers"
                className="input w-auto py-2 text-sm"
                value={owner ?? ""}
                onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : undefined)}
              >
                <option value="">Whole team</option>
                {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            )}
            <Seg value={months} options={[["3", "Last 3 months"], ["6", "6 months"], ["12", "12 months"]]} onChange={setMonths} />
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Leads per month" value={num(data.leads_per_month)} hint={`${data.leads} leads in ${data.months} months`} />
        <StatTile label="Conversion rate" value={`${round1(data.conversion_rate)}%`} hint={`${data.won} won out of ${data.leads}`} />
        <StatTile label="Average deal" value={inr(data.avg_deal_value)} hint="Across deals won" />
        <StatTile label="Revenue per month" value={inr(data.revenue_per_month)} tone="text-brand-700" hint={isFetching ? "Updating…" : `Won value ÷ ${data.months} months`} />
      </div>

      {noData && (
        <div className="flex items-start gap-3 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-200">
          <Info className="mt-0.5 size-4 shrink-0" />
          No leads or wins in this window yet, so "today" is all zeros. Type your own numbers into the sliders to try ideas.
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[1.1fr_1fr]">
        {/* Levers */}
        <div className="card h-fit p-5 xl:sticky xl:top-36">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-stone-900">Your "what if"</h3>
              <p className="text-xs text-stone-500">Drag, type, or use a quick idea below.</p>
            </div>
            <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => setNext(base)} disabled={!changed}>
              <RotateCcw className="size-3.5" /> Back to today
            </button>
          </div>
          <div className="space-y-3">
            {LEVERS.map((l) => <Slider key={l.key} lever={l} base={base[l.key]} value={next[l.key]} onChange={set(l.key)} />)}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {[
              ["+10% leads", () => nudge("leads", (v) => v * 1.1)],
              ["+2 pts conversion", () => nudge("conv", (v) => v + 2)],
              ["+10% deal size", () => nudge("deal", (v) => v * 1.1)],
              ["−20% leads", () => nudge("leads", (v) => v * 0.8)],
            ].map(([label, fn]) => (
              <button key={label as string} className="chip key3d hover:bg-brand-50" onClick={fn as () => void}>{label as string}</button>
            ))}
          </div>
        </div>

        {/* Result */}
        <div className="space-y-6">
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-5 py-3.5">
              <h3 className="text-sm font-bold text-stone-900">Today vs what if</h3>
              <Seg value={period} options={[["1", "Month"], ["3", "Quarter"], ["12", "Year"]]} onChange={setPeriod} />
            </div>
            <div className="space-y-4 p-5">
              <div className="rounded-2xl bg-stone-50 p-4 ring-1 ring-stone-200/60">
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">Today</p>
                <Formula s={base} tone="now" />
              </div>
              <div className="rounded-2xl bg-qorvex p-4">
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-brand-200/80">What if</p>
                <Formula s={next} tone="new" />
              </div>

              <div className="space-y-2.5 pt-1">
                {[
                  ["Today", r0, "bg-stone-300"],
                  ["What if", r1, "bg-brand-600"],
                ].map(([label, v, bar]) => (
                  <div key={label as string} title={`${label}: ${inr(v as number, false)} ${PERIOD_LABEL[period]}`}>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="font-semibold text-stone-600">{label as string}</span>
                      <span className="font-bold tabular-nums text-stone-900">{inr(v as number)} <span className="font-medium text-stone-400">{PERIOD_LABEL[period]}</span></span>
                    </div>
                    <div className="h-3 rounded-full bg-stone-100">
                      <div className={cn("h-3 rounded-full transition-[width] duration-300", bar as string)} style={{ width: `${(100 * (v as number)) / maxBar}%` }} />
                    </div>
                  </div>
                ))}
              </div>

              <div className={cn("flex items-center gap-4 rounded-2xl p-4 ring-1", diff > 0.5 ? "bg-brand-50 ring-brand-200" : diff < -0.5 ? "bg-rose-50 ring-rose-200" : "bg-stone-50 ring-stone-200")}>
                <span className={cn("tile3d grid size-11 shrink-0 place-items-center rounded-xl text-white", diff > 0.5 ? "bg-linear-to-br from-brand-400 to-ink-800" : diff < -0.5 ? "bg-rose-500" : "bg-stone-400")}>
                  {diff < -0.5 ? <ArrowDownRight className="size-5" /> : <ArrowUpRight className="size-5" />}
                </span>
                <div className="min-w-0">
                  <p className={cn("text-2xl font-bold tabular-nums", diff > 0.5 ? "text-brand-800" : diff < -0.5 ? "text-rose-700" : "text-stone-700")}>
                    {signed(diff, (x) => inr(x))} <span className="text-sm font-semibold">{PERIOD_LABEL[period]}</span>
                  </p>
                  <p className="text-xs text-stone-600">
                    {changed
                      ? `${signed(pct(r0, r1), (x) => `${round1(x)}%`)} revenue · ${num(deals(base) * k)} → ${num(deals(next) * k)} deals ${PERIOD_LABEL[period]}`
                      : "Move a slider to see the difference."}
                  </p>
                </div>
              </div>

              {changed && Math.abs(diff) > 0.5 && (
                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">Where the difference comes from</p>
                  <ul className="space-y-1.5 text-sm">
                    {([
                      ["More / fewer leads", parts.leads],
                      ["Better / worse conversion", parts.conv],
                      ["Bigger / smaller deals", parts.deal],
                    ] as const).filter(([, v]) => Math.abs(v) > 0.5).map(([label, v]) => (
                      <li key={label} className="flex justify-between gap-3">
                        <span className="text-stone-600">{label}</span>
                        <span className={cn("font-bold tabular-nums", v > 0 ? "text-brand-700" : "text-rose-600")}>{signed(v * k, (x) => inr(x))}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* Goal */}
          <div className="card p-5">
            <div className="mb-3 flex items-center gap-2">
              <Target className="size-4 text-brand-700" />
              <h3 className="text-sm font-bold text-stone-900">Working back from a target</h3>
            </div>
            <label className="label" htmlFor="sim-target">Revenue target {PERIOD_LABEL[period]} (₹)</label>
            <input
              id="sim-target"
              type="number"
              min={0}
              step={10000}
              className="input"
              placeholder={`e.g. ${Math.round((r1 * 1.25) / 10000) * 10000 || 500000}`}
              value={target}
              onChange={(e) => setTarget(e.target.value ? Math.max(0, Number(e.target.value)) : "")}
            />
            {goal > 0 && (
              <ul className="mt-3 space-y-1.5 text-sm text-stone-600">
                <li>Keep conversion and deal size as in "what if", get <b className="text-stone-900">{needLeads != null ? `${num(needLeads)} leads / month` : "—"}</b></li>
                <li>Or keep leads and deal size, convert <b className={cn(needConv != null && needConv > 100 ? "text-rose-600" : "text-stone-900")}>{needConv != null ? (needConv > 100 ? "over 100% (not possible)" : `${round1(needConv)}%`) : "—"}</b></li>
                <li>Or keep leads and conversion, sell at <b className="text-stone-900">{needDeal != null ? `${inr(needDeal)} a deal` : "—"}</b></li>
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className={cn("grid gap-6", isManager && !owner && data.by_owner.length > 0 && "xl:grid-cols-2")}>
        <div className="card overflow-hidden">
          <h3 className="border-b border-stone-100 px-5 py-3.5 text-sm font-bold text-stone-900">Last 6 months</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
              <tr><th className="px-5 py-2 font-semibold">Month</th><th className="px-3 py-2 text-right font-semibold">Leads</th><th className="px-3 py-2 text-right font-semibold">Won</th><th className="px-5 py-2 text-right font-semibold">Revenue</th></tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.history.map((h) => (
                <tr key={h.month}>
                  <td className="px-5 py-2 font-medium text-stone-700">{new Date(h.month + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "numeric" })}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{h.leads}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{h.won}</td>
                  <td className="px-5 py-2 text-right font-semibold tabular-nums text-stone-900">{inr(h.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {isManager && !owner && data.by_owner.length > 0 && (
          <div className="card overflow-hidden">
            <h3 className="border-b border-stone-100 px-5 py-3.5 text-sm font-bold text-stone-900">By salesperson <span className="font-medium text-stone-400">· last {data.months} months</span></h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
                  <tr><th className="px-5 py-2 font-semibold">Name</th><th className="px-3 py-2 text-right font-semibold">Leads/mo</th><th className="px-3 py-2 text-right font-semibold">Convert</th><th className="px-3 py-2 text-right font-semibold">Avg deal</th><th className="px-5 py-2 text-right font-semibold">Revenue/mo</th></tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {data.by_owner.map((o) => (
                    <tr key={o.owner_id ?? 0} className={cn(o.owner_id && "cursor-pointer hover:bg-brand-50/50")} onClick={() => o.owner_id && setOwner(o.owner_id)} title={o.owner_id ? `Simulate ${o.owner_name}'s numbers` : undefined}>
                      <td className="px-5 py-2 font-medium text-stone-800">{o.owner_name}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{num(o.leads_per_month)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{round1(o.conversion_rate)}%</td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr(o.avg_deal_value)}</td>
                      <td className="px-5 py-2 text-right font-semibold tabular-nums text-stone-900">{inr(o.revenue_per_month)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <p className="flex items-center gap-2 text-xs text-stone-400">
        <Info className="size-3.5" /> These are estimates from simple maths on past numbers, not a promise. Seasons, prices and team changes will move the real result.
      </p>
    </div>
  );
}
