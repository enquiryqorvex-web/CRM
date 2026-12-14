/* Customer Relationship Health Passport: every customer's 0-100 health, worst first, with the reason. */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Activity, HeartPulse, Info, Search, ShieldAlert, SlidersHorizontal, Smile } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Modal, PageHeader, PageLoader, StagePill, StatTile } from "@/components/ui";
import { Seg } from "@/components/hrui";
import { Change, HealthPill, MetricBars } from "@/components/Health";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { BAND, METRICS, METRIC_HINT, METRIC_LABEL, useHealthList, useHealthSettings, useSaveHealthSettings, type HealthBand, type HealthScope, type HealthSettings } from "@/lib/health";
import { useUsers } from "@/lib/queries";

function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useHealthSettings(open);
  const save = useSaveHealthSettings();
  const [s, setS] = useState<HealthSettings | null>(null);
  useEffect(() => {
    if (open && q.data) setS(q.data.settings);
  }, [open, q.data]);
  const totalWeight = s ? METRICS.reduce((t, k) => t + (s.metrics[k].enabled ? s.metrics[k].weight : 0), 0) : 0;
  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    if (s.attention_from >= s.healthy_from) return toast.error("'Needs attention' must start below 'Healthy'");
    if (!totalWeight) return toast.error("Turn on at least one metric");
    try {
      await save.mutateAsync(s);
      toast.success("Health rules saved");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not save"));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="How health is scored" width="max-w-xl">
      {!s || !q.data ? <PageLoader /> : (
        <form onSubmit={submit} className="space-y-5">
          <div>
            <p className="mb-2 text-sm text-stone-500">Pick what counts and how much. Weights are shares of the score; a metric with no data for a customer is skipped and the rest are scaled up.</p>
            <div className="divide-y divide-stone-100 rounded-2xl ring-1 ring-stone-200">
              {METRICS.map((k) => {
                const m = s.metrics[k];
                const share = m.enabled && totalWeight ? Math.round((100 * m.weight) / totalWeight) : 0;
                return (
                  <div key={k} className="flex items-center gap-3 px-4 py-3">
                    <input id={`hm-${k}`} type="checkbox" className="size-4 accent-brand-600" checked={m.enabled}
                      onChange={(e) => setS({ ...s, metrics: { ...s.metrics, [k]: { ...m, enabled: e.target.checked } } })} />
                    <label htmlFor={`hm-${k}`} className="min-w-0 flex-1">
                      <span className={cn("block text-sm font-semibold", m.enabled ? "text-stone-800" : "text-stone-400")}>{METRIC_LABEL[k]}</span>
                      <span className="block text-xs text-stone-500">{METRIC_HINT[k]}</span>
                    </label>
                    <input type="number" min={0} max={100} aria-label={`${METRIC_LABEL[k]} weight`} disabled={!m.enabled}
                      className="input w-20 py-1.5 text-right font-bold tabular-nums disabled:opacity-40" value={m.weight}
                      onChange={(e) => setS({ ...s, metrics: { ...s.metrics, [k]: { ...m, weight: num(e.target.value, 0, 100) } } })} />
                    <span className="w-10 text-right text-xs tabular-nums text-stone-400">{share}%</span>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="h-healthy">Healthy from</label>
              <input id="h-healthy" type="number" min={1} max={100} className="input" value={s.healthy_from} onChange={(e) => setS({ ...s, healthy_from: num(e.target.value, 1, 100) })} />
            </div>
            <div>
              <label className="label" htmlFor="h-att">Needs attention from</label>
              <input id="h-att" type="number" min={0} max={99} className="input" value={s.attention_from} onChange={(e) => setS({ ...s, attention_from: num(e.target.value, 0, 99) })} />
              <p className="mt-1 text-xs text-stone-500">Below this = at risk.</p>
            </div>
            <div>
              <label className="label" htmlFor="h-win">Look back (days)</label>
              <input id="h-win" type="number" min={14} max={365} className="input" value={s.window_days} onChange={(e) => setS({ ...s, window_days: num(e.target.value, 14, 365) })} />
              <p className="mt-1 text-xs text-stone-500">Follow-ups, replies, tickets.</p>
            </div>
            <div>
              <label className="label" htmlFor="h-pay">Invoices look back (days)</label>
              <input id="h-pay" type="number" min={30} max={1095} className="input" value={s.payment_days} onChange={(e) => setS({ ...s, payment_days: num(e.target.value, 30, 1095) })} />
            </div>
          </div>
          <div className="flex justify-between gap-2">
            <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => setS(q.data!.defaults)}>Defaults</button>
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

export default function HealthPage() {
  const { isManager } = useAuth();
  const users = useUsers();
  const [scope, setScope] = useState<HealthScope>("customers");
  const [owner, setOwner] = useState<number | undefined>();
  const [band, setBand] = useState<HealthBand | null>(null);
  const [text, setText] = useState("");
  const [settings, setSettings] = useState(false);
  const { data, isLoading, isFetching } = useHealthList(scope, owner);

  const rows = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (data?.items ?? []).filter((i) => (!band || i.band === band) && (!t || i.name.toLowerCase().includes(t) || i.company?.toLowerCase().includes(t)));
  }, [data, band, text]);

  if (isLoading || !data) return <PageLoader />;
  const sm = data.summary;
  const { healthy_from: hf, attention_from: af } = data.settings;
  const toggle = (b: HealthBand) => setBand(band === b ? null : b);
  const measured = sm.total - sm.no_data;

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Customer Health"
        subtitle="A 0–100 score for each customer from follow-ups kept, replies, payments and support, worst first."
        actions={
          <>
            {isManager && (
              <select aria-label="Whose customers" className="input w-auto py-2 text-sm" value={owner ?? ""} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : undefined)}>
                <option value="">Whole team</option>
                {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            )}
            <Seg value={scope} options={[["customers", "Customers"], ["open", "Open deals"], ["all", "Everyone"]]} onChange={(v) => { setScope(v); setBand(null); }} />
            {isManager && <button className="btn-outline" onClick={() => setSettings(true)}><SlidersHorizontal className="size-4" /> Scoring</button>}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Healthy" value={sm.healthy} tone={BAND.healthy.text} icon={<Smile />} hint={`Score ${hf}–100`} onClick={() => toggle("healthy")} active={band === "healthy"} />
        <StatTile label="Needs attention" value={sm.attention} tone={BAND.attention.text} icon={<Activity />} hint={`Score ${af}–${hf - 1}`} onClick={() => toggle("attention")} active={band === "attention"} />
        <StatTile label="At risk" value={sm.at_risk} tone={BAND.at_risk.text} icon={<ShieldAlert />} hint={`Score below ${af}`} onClick={() => toggle("at_risk")} active={band === "at_risk"} />
        <StatTile label="Average score" value={sm.average ?? "—"} icon={<HeartPulse />} onClick={() => toggle("no_data")} active={band === "no_data"}
          hint={isFetching ? "Updating…" : `${measured} of ${sm.total} scored · ${sm.no_data} not enough data`} />
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-5 py-3.5">
          <h3 className="text-sm font-bold text-stone-900">
            {band ? BAND[band].label : "All"} <span className="font-normal text-stone-400">· {rows.length}</span>
            {band && <button className="ml-2 text-xs font-semibold text-brand-700 hover:underline" onClick={() => setBand(null)}>Show all</button>}
          </h3>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="input py-2 pl-9 text-sm" placeholder="Search name or company" aria-label="Search customers" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
        {!rows.length ? (
          <EmptyState icon={<HeartPulse className="size-7" />} title={sm.total ? "Nobody here" : scope === "customers" ? "No won customers yet" : "No leads yet"}
            hint={sm.total ? "Try another band or clear the search." : "Health scores appear once you have customers."} />
        ) : (
          <ul className="divide-y divide-stone-100">
            {rows.map((i) => (
              <li key={i.id} className="grid items-center gap-x-5 gap-y-2 px-5 py-3.5 md:grid-cols-[minmax(0,1.2fr)_10.5rem_minmax(0,1fr)] xl:grid-cols-[minmax(0,1.1fr)_10.5rem_minmax(14rem,1fr)_4.5rem_minmax(0,1.2fr)]">
                <div className="min-w-0">
                  <Link to={`/leads/${i.id}`} className="block truncate font-semibold text-stone-900 hover:text-brand-700">{i.name}</Link>
                  <p className="flex min-w-0 items-center gap-1.5 truncate text-xs text-stone-500">
                    {scope !== "customers" && <StagePill stage={i.stage} />}
                    <span className="truncate">{[i.company, i.owner_name].filter(Boolean).join(" · ") || "—"}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className={cn("w-9 text-right text-2xl font-bold tabular-nums", BAND[i.band].text)}>{i.score ?? "—"}</span>
                  <HealthPill band={i.band} className={i.band === "no_data" ? "px-2 text-[10px]" : ""} />
                </div>
                <MetricBars parts={i.parts} healthy={hf} attention={af} />
                <div className="hidden xl:block"><Change value={i.change} /></div>
                <p className={cn("min-w-0 truncate text-xs md:col-span-3 xl:col-span-1", i.reason ? "text-rose-700" : "text-stone-400")} title={i.reason ?? undefined}>
                  {i.reason ?? (i.band === "no_data" ? "Nothing to judge yet" : "Nothing worrying")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="flex items-start gap-2 text-xs text-stone-400">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        Built from what happened in the last {data.settings.window_days} days (invoices: {data.settings.payment_days} days). A metric with no data is skipped, never counted as zero,
        so a customer who is simply quiet isn't marked unhappy. Scores are saved daily; the arrow compares with about 30 days ago.
      </p>
      <SettingsModal open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}
