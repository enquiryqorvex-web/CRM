/* Predictable Revenue Calculator: weighted pipeline by month / quarter, forecast vs won, by stage and salesperson. */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { CalendarClock, Gauge, Info, PiggyBank, SlidersHorizontal, Target, Trophy } from "lucide-react";
import { toast } from "sonner";
import { Modal, PageHeader, PageLoader, StagePill, StatTile } from "@/components/ui";
import { Seg } from "@/components/hrui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { STAGE_MAP } from "@/lib/constants";
import { cn, inr } from "@/lib/format";
import { useForecast, useForecastSettings, useSaveForecastSettings, type Forecast, type ForecastPeriod, type OpenStage } from "@/lib/planning";
import { useUpdateLead, useUsers } from "@/lib/queries";

// Chart colours, checked with the dataviz palette validator (light surface): won = jade, forecast = indigo.
const C_WON = "#009a71";
const C_FORECAST = "#6366f1";
const OPEN: OpenStage[] = ["new", "contacted", "interested", "demo", "negotiation"];
const fmtDate = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** Forecast (frozen when the period began) vs won, one pair of bars per period. */
function ForecastVsWon({ past }: { past: Forecast["past"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...past.flatMap((p) => [p.forecast ?? 0, p.actual]));
  return (
    <div className="card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-stone-900">Forecast vs won</h3>
          <p className="text-xs text-stone-500">Forecast = what we expected when the period started.</p>
        </div>
        <div className="flex items-center gap-4 text-xs text-stone-600">
          <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: C_FORECAST }} /> Forecast</span>
          <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: C_WON }} /> Won</span>
          <button className="font-semibold text-brand-700 hover:underline" onClick={() => setTable(!table)}>{table ? "Chart" : "Table"}</button>
        </div>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
            <tr><th className="py-1.5 font-semibold">Period</th><th className="py-1.5 text-right font-semibold">Forecast</th><th className="py-1.5 text-right font-semibold">Won</th><th className="py-1.5 text-right font-semibold">Hit</th></tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {past.map((p) => (
              <tr key={p.key}>
                <td className="py-1.5 font-medium text-stone-700">{p.label}{p.current && " (so far)"}</td>
                <td className="py-1.5 text-right tabular-nums">{p.forecast == null ? "—" : inr(p.forecast)}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums text-stone-900">{inr(p.actual)}</td>
                <td className="py-1.5 text-right tabular-nums text-stone-500">{p.forecast ? `${Math.round((100 * p.actual) / p.forecast)}%` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="relative">
          <div className="flex h-48 items-end gap-3 border-b border-stone-200">
            {past.map((p, i) => (
              <div key={p.key} className="relative flex h-full flex-1 cursor-default items-end justify-center gap-0.5 rounded-t-lg px-1 hover:bg-stone-50"
                onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <div className="w-1/2 max-w-7 rounded-t-[4px]" style={{ height: `${(100 * (p.forecast ?? 0)) / max}%`, background: C_FORECAST, opacity: p.forecast == null ? 0 : 1 }} />
                <div className="w-1/2 max-w-7 rounded-t-[4px]" style={{ height: `${(100 * p.actual) / max}%`, background: C_WON }} />
                {hover === i && (
                  <div className="pointer-events-none absolute bottom-full z-10 mb-2 w-44 rounded-xl bg-ink-900 p-3 text-xs text-white shadow-lg">
                    <p className="mb-1 font-bold">{p.label}{p.current && " (so far)"}</p>
                    <p className="flex justify-between"><span className="text-stone-300">Forecast</span><b>{p.forecast == null ? "not recorded" : inr(p.forecast)}</b></p>
                    <p className="flex justify-between"><span className="text-stone-300">Won</span><b>{inr(p.actual)}</b></p>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex gap-3">
            {past.map((p) => (
              <p key={p.key} className={cn("flex-1 text-center text-[11px]", p.current ? "font-bold text-stone-900" : "text-stone-500")}>{p.label}</p>
            ))}
          </div>
          {past.every((p) => p.forecast == null || p.current) && (
            <p className="mt-3 text-xs text-stone-500">Forecasts are recorded from the first time this page is opened in a period, so earlier periods show only what was won.</p>
          )}
        </div>
      )}
    </div>
  );
}

function ChancesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useForecastSettings(open);
  const save = useSaveForecastSettings();
  const [probs, setProbs] = useState<Record<OpenStage, number> | null>(null);
  useEffect(() => {
    if (open && s.data) setProbs(s.data.probs);
  }, [open, s.data]);
  const hist = s.data?.history;
  const canUseHistory = !!hist && OPEN.some((k) => hist[k].rate != null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!probs) return;
    try {
      await save.mutateAsync(probs);
      toast.success("Stage chances saved");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not save"));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Chance of winning, by stage">
      {!probs || !s.data ? <PageLoader /> : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-stone-500">Out of 100 deals in each stage, how many usually end up won? The forecast multiplies each deal's value by this.</p>
          <div className="divide-y divide-stone-100 rounded-2xl ring-1 ring-stone-200">
            {OPEN.map((k) => (
              <div key={k} className="flex items-center gap-3 px-4 py-2.5">
                <span className="flex-1"><StagePill stage={k} /></span>
                <span className="text-xs text-stone-500" title={`${hist?.[k].sample ?? 0} closed deals reached this stage in the last year`}>
                  {hist?.[k].rate != null ? `history ${hist[k].rate}%` : "not enough history"}
                </span>
                <div className="relative w-24">
                  <input type="number" min={0} max={100} step={1} className="input py-1.5 pr-7 text-right font-bold tabular-nums" aria-label={`${STAGE_MAP[k].label} chance`}
                    value={probs[k]} onChange={(e) => setProbs({ ...probs, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-stone-400">%</span>
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <div className="flex gap-2">
              <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => setProbs(s.data!.defaults)}>Defaults</button>
              {canUseHistory && (
                <button type="button" className="btn-outline px-3 py-1.5 text-xs"
                  onClick={() => setProbs(Object.fromEntries(OPEN.map((k) => [k, hist![k].rate ?? probs[k]])) as Record<OpenStage, number>)}>
                  Use my history
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
              <button className="btn-primary" disabled={save.isPending}>Save</button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}

function CloseDate({ leadId, value, estimated, overdue }: { leadId: number; value: string; estimated: boolean; overdue: boolean }) {
  const update = useUpdateLead();
  return (
    <label className="inline-flex flex-col items-end gap-0.5">
      <input type="date" aria-label="Expected close date" defaultValue={estimated ? "" : value}
        className={cn("rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-right text-xs tabular-nums hover:border-stone-200 focus:border-brand-300 focus:outline-none", overdue && "text-rose-600")}
        onChange={(e) =>
          update.mutateAsync({ id: leadId, expected_close_on: e.target.value || null }).then(
            () => toast.success("Close date saved"),
            (err) => toast.error(errorMessage(err)),
          )
        } />
      <span className={cn("text-[11px]", overdue ? "font-semibold text-rose-600" : "text-stone-400")}>
        {overdue ? "date passed, counted now" : estimated ? `guess: ${fmtDate(value)}` : ""}
      </span>
    </label>
  );
}

export default function ForecastPage() {
  const { isManager } = useAuth();
  const users = useUsers();
  const [period, setPeriod] = useState<ForecastPeriod>("month");
  const [owner, setOwner] = useState<number | undefined>(undefined);
  const [chances, setChances] = useState(false);
  const { data, isLoading, isFetching } = useForecast(period, owner);
  if (isLoading || !data) return <PageLoader />;
  const cur = data.ahead[0];
  const unit = period === "month" ? "month" : "quarter";
  const pct = cur.expected ? Math.min(100, Math.round((100 * cur.won) / cur.expected)) : 0;
  const maxStage = Math.max(1, ...data.by_stage.map((s) => s.value));

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Revenue Forecast"
        subtitle="Each open deal's value × its stage's chance of winning, placed in the month it should close."
        actions={
          <>
            {isManager && (
              <select aria-label="Whose deals" className="input w-auto py-2 text-sm" value={owner ?? ""} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : undefined)}>
                <option value="">Whole team</option>
                {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            )}
            <Seg value={period} options={[["month", "Monthly"], ["quarter", "Quarterly"]]} onChange={setPeriod} />
            {isManager && (
              <button className="btn-outline" onClick={() => setChances(true)}><SlidersHorizontal className="size-4" /> Stage chances</button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label={`Expected this ${unit}`} value={inr(cur.expected)} tone="text-brand-700" icon={<Target />} hint={`${cur.count} deal${cur.count === 1 ? "" : "s"} due to close · ${cur.label}`} />
        <StatTile label={`Won this ${unit}`} value={inr(cur.won)} icon={<Trophy />} hint={cur.expected ? `${pct}% of expected so far` : "Nothing expected yet"}>
          <div className="mt-2 h-1.5 rounded-full bg-stone-100"><div className="h-1.5 rounded-full bg-brand-600" style={{ width: `${pct}%` }} /></div>
        </StatTile>
        <StatTile label="Weighted pipeline" value={inr(data.pipeline.weighted)} icon={<Gauge />} hint="All open deals, by chance" />
        <StatTile label="Open pipeline" value={inr(data.pipeline.value)} icon={<PiggyBank />} hint={isFetching ? "Updating…" : `${data.pipeline.count} deals · ${data.dated_share}% have a close date`} />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {data.ahead.map((a) => (
          <div key={a.key} className={cn("rounded-3xl p-5", a.current ? "bg-qorvex text-white" : "card")}>
            <p className={cn("text-xs font-bold uppercase tracking-wide", a.current ? "text-brand-200/80" : "text-stone-400")}>{a.current ? `This ${unit}` : a.label}{a.current && ` · ${a.label}`}</p>
            <p className={cn("mt-1 text-3xl font-bold tabular-nums", a.current ? "text-white" : "text-stone-900")}>{inr(a.expected)}</p>
            <p className={cn("text-xs", a.current ? "text-white/70" : "text-stone-500")}>
              expected from {a.count} deal{a.count === 1 ? "" : "s"} worth {inr(a.pipeline)}
            </p>
          </div>
        ))}
      </div>
      {data.later.count > 0 && (
        <p className="-mt-3 text-xs text-stone-500">+ {inr(data.later.expected)} expected later from {data.later.count} more deal{data.later.count === 1 ? "" : "s"}.</p>
      )}

      <ForecastVsWon past={data.past} />

      <div className={cn("grid gap-6", data.by_owner.length > 0 && "xl:grid-cols-2")}>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">By stage</h3>
          <div className="space-y-3">
            {data.by_stage.map((s) => (
              <div key={s.stage} title={`${s.count} deals · ${inr(s.value)} × ${s.prob}% = ${inr(s.weighted)}`}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-2"><StagePill stage={s.stage} /><span className="text-stone-500">{s.count} · {s.prob}% chance</span></span>
                  <span className="tabular-nums text-stone-500">{inr(s.value)} → <b className="text-stone-900">{inr(s.weighted)}</b></span>
                </div>
                <div className="relative h-2 rounded-full bg-stone-100">
                  <div className="absolute h-2 rounded-full bg-stone-300" style={{ width: `${(100 * s.value) / maxStage}%` }} />
                  <div className="absolute h-2 rounded-full bg-brand-600" style={{ width: `${(100 * s.weighted) / maxStage}%` }} />
                </div>
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs text-stone-500"><span className="mr-1 inline-block size-2 rounded-full bg-stone-300" /> deal value <span className="ml-3 mr-1 inline-block size-2 rounded-full bg-brand-600" /> expected</p>
        </div>

        {data.by_owner.length > 0 && (
          <div className="card overflow-hidden">
            <h3 className="border-b border-stone-100 px-5 py-3.5 text-sm font-bold text-stone-900">By salesperson</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
                  <tr>
                    <th className="px-5 py-2 font-semibold">Name</th>
                    <th className="px-3 py-2 text-right font-semibold">Pipeline</th>
                    <th className="px-3 py-2 text-right font-semibold">Weighted</th>
                    <th className="px-3 py-2 text-right font-semibold">Expected / {unit}</th>
                    <th className="px-5 py-2 text-right font-semibold">Won / {unit}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {data.by_owner.map((o) => (
                    <tr key={o.owner_id ?? 0} className={cn(o.owner_id && "cursor-pointer hover:bg-brand-50/50")} onClick={() => o.owner_id && setOwner(o.owner_id)}>
                      <td className="px-5 py-2 font-medium text-stone-800">{o.owner_name} <span className="text-xs text-stone-400">· {o.count}</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr(o.pipeline)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr(o.weighted)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{inr(o.expected_now)}</td>
                      <td className={cn("px-5 py-2 text-right font-semibold tabular-nums", o.won_now >= o.expected_now && o.won_now > 0 ? "text-brand-700" : "text-stone-900")}>{inr(o.won_now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-5 py-3.5">
          <h3 className="text-sm font-bold text-stone-900">Deals that move the forecast most</h3>
          <p className="flex items-center gap-1.5 text-xs text-stone-500"><CalendarClock className="size-3.5" /> Set a close date to place a deal in the right {unit}.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
              <tr>
                <th className="px-5 py-2 font-semibold">Deal</th>
                <th className="px-3 py-2 font-semibold">Stage</th>
                <th className="px-3 py-2 text-right font-semibold">Value</th>
                <th className="px-3 py-2 text-right font-semibold">Chance</th>
                <th className="px-3 py-2 text-right font-semibold">Expected</th>
                <th className="px-5 py-2 text-right font-semibold">Close by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.top.map((t) => (
                <tr key={t.lead_id}>
                  <td className="px-5 py-2.5">
                    <Link to={`/leads/${t.lead_id}`} className="font-semibold text-stone-900 hover:text-brand-700">{t.name}</Link>
                    {t.owner_name && <p className="text-xs text-stone-500">{t.owner_name}</p>}
                  </td>
                  <td className="px-3 py-2.5"><StagePill stage={t.stage} /></td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{inr(t.value)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-stone-500">{t.prob}%</td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-stone-900">{inr(t.weighted)}</td>
                  <td className="px-5 py-2"><div className="flex justify-end"><CloseDate key={t.close_on + t.estimated} leadId={t.lead_id} value={t.close_on} estimated={t.estimated} overdue={t.overdue} /></div></td>
                </tr>
              ))}
              {!data.top.length && <tr><td colSpan={6} className="px-5 py-8 text-center text-sm text-stone-500">No open deals yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <p className="flex items-start gap-2 text-xs text-stone-400">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        These are estimates, not promises. Deals without a close date are guessed at {data.cycle_days} days after they came in (your usual time to win).
        Stage chances: {OPEN.map((k) => `${STAGE_MAP[k].label} ${data.probs[k]}%`).join(", ")}.
      </p>
      <ChancesModal open={chances} onClose={() => setChances(false)} />
    </div>
  );
}
