import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { AlarmClock, CheckCircle2, Clock3, FileSignature, FileText, Plus, Search, Timer } from "lucide-react";
import { toast } from "sonner";
import { AgreementEditor, AgreementPanel, AgreementRow } from "@/components/agreements";
import { Money3DStats } from "@/components/Money3DStats";
import { GLASS_CARD, GLASS_INPUT } from "@/components/MoneyGlass";
import { Seg, Tabs, Toggle } from "@/components/hrui";
import { SignaturePad } from "@/components/SignaturePad";
import { EmptyState, PageHeader, Spinner, StatTile } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, relTime } from "@/lib/format";
import { rupees } from "@/lib/invoices";
import { findUnknownTags, invalidInputCls } from "@/lib/moneyValidation";
import {
  lateText,
  useAgreements,
  useAgreementSettings,
  useAgreementSummary,
  useBreaches,
  useSlaSettings,
  useSlaSummary,
  type AgreementSettings,
  type BreachKind,
  type SlaSettings,
} from "@/lib/sla";
import { useQueryClient } from "@tanstack/react-query";

type Tab = "agreements" | "response" | "settings";

export default function Sla() {
  const { isManager } = useAuth();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab") as Tab | null;
  const tab: Tab = raw === "response" || (raw === "settings" && isManager) ? raw : "agreements";
  const setTab = (t: Tab) => setParams(t === "agreements" ? {} : { tab: t }, { replace: true });
  const [creating, setCreating] = useState(false);
  const tabs: [Tab, string][] = [["agreements", "Agreements"], ["response", "Response times"]];
  if (isManager) tabs.push(["settings", "Settings"]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agreements & SLA"
        subtitle="Service agreements your clients sign online, and how fast your team responds to leads."
        actions={tab === "agreements" && <button className="btn-primary" onClick={() => setCreating(true)}><Plus className="size-4" /> New agreement</button>}
      />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === "agreements" && <AgreementsTab params={params} setParams={setParams} />}
      {tab === "response" && <ResponseTab />}
      {tab === "settings" && <SettingsTab />}
      {creating && (
        <AgreementEditor requireLead={!isManager} onClose={() => setCreating(false)} onSaved={(id) => setParams({ agreement: String(id) }, { replace: true })} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- agreements
const A_FILTERS: [string, string][] = [["all", "All"], ["draft", "Drafts"], ["sent", "Awaiting"], ["expired", "Expired"], ["signed", "Signed"], ["cancelled", "Cancelled"]];

function AgreementsTab({ params, setParams }: { params: URLSearchParams; setParams: ReturnType<typeof useSearchParams>[1] }) {
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const summary = useAgreementSummary();
  const list = useAgreements({ status_: status === "all" ? undefined : status, q: q.trim() || undefined });
  const openId = Number(params.get("agreement")) || null;
  const s = summary.data;
  return (
    <>
      <Money3DStats
        title="Agreement pipeline"
        subtitle="Click any 3D pillar to filter agreements"
        bars={[
          { key: "sent", label: "Awaiting signature", value: s?.awaiting ?? 0, displayValue: s ? String(s.awaiting) : "–", color: "#d97706", icon: Clock3, active: status === "sent", onClick: () => setStatus("sent") },
          { key: "expired", label: "Link expired", value: s?.expired ?? 0, displayValue: s ? String(s.expired) : "–", color: "#e11d48", icon: AlarmClock, active: status === "expired", onClick: () => setStatus("expired") },
          { key: "signed", label: "Signed", value: s?.signed ?? 0, displayValue: s ? String(s.signed) : "–", color: "#00b484", icon: CheckCircle2, active: status === "signed", onClick: () => setStatus("signed") },
          { key: "draft", label: `Drafts · ${s ? rupees(s.signed_value) : "–"}`, value: s?.draft ?? 0, displayValue: s ? String(s.draft) : "–", color: "#16171a", icon: FileText, active: status === "draft", onClick: () => setStatus("draft") },
        ]}
      />
      <div className={GLASS_CARD}>
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/60 px-5 py-3">
          <Seg value={status} onChange={setStatus} options={A_FILTERS} />
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className={cn("input py-2 pl-9", GLASS_INPUT)} placeholder="Number, client or title" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {list.isLoading ? (
          <div className="grid place-items-center py-16"><Spinner /></div>
        ) : list.data?.length ? (
          <div className="divide-y divide-stone-200/50">
            {list.data.map((a) => <AgreementRow key={a.id} a={a} onOpen={() => setParams({ agreement: String(a.id) }, { replace: true })} />)}
          </div>
        ) : (
          <EmptyState
            icon={<FileSignature className="size-6" />}
            title={status !== "all" || q ? "No agreements match" : "No agreements yet"}
            hint={status !== "all" || q ? "Try another filter." : "Create one, send the link, and your client signs on their phone. The invoice follows automatically."}
          />
        )}
      </div>
      {openId && <AgreementPanel id={openId} onClose={() => setParams({}, { replace: true })} />}
    </>
  );
}

// ---------------------------------------------------------------- response times
const KIND_FILTERS: [BreachKind | "all", string][] = [["all", "All"], ["first_response", "First response"], ["followup", "Follow-up overdue"], ["stage", "Stuck in stage"]];

function ResponseTab() {
  const { isManager } = useAuth();
  const [days, setDays] = useState(30);
  const [state, setState] = useState<"open" | "resolved">("open");
  const [kind, setKind] = useState<BreachKind | "all">("all");
  const summary = useSlaSummary(days);
  const breaches = useBreaches({ state, kind: kind === "all" ? undefined : kind });
  const s = summary.data;
  if (s && !s.enabled)
    return (
      <EmptyState
        icon={<Timer className="size-6" />}
        title="Response-time SLA is switched off"
        hint={isManager ? "Turn it on in Settings to track first-response time, missed follow-ups and leads stuck in a stage." : "Ask your manager to turn it on."}
      />
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-500">New leads in the last</p>
        <Seg value={String(days)} onChange={(v) => setDays(Number(v))} options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Open breaches" value={s ? String(s.open) : "–"} tone={s?.open ? "text-rose-600" : "text-stone-900"} />
        <Tile label="Avg first response" value={s?.avg_first_response_min != null ? lateText(s.avg_first_response_min) : "–"} hint={s ? `target ${s.target_min} min` : undefined} />
        <Tile label="Answered on time" value={s?.on_time_pct != null ? `${s.on_time_pct}%` : "–"} tone="text-emerald-700" hint={s ? `${s.responded} of ${s.leads} leads answered` : undefined} />
        <Tile label="Not answered yet" value={s ? String(s.waiting) : "–"} tone={s?.waiting ? "text-amber-700" : "text-stone-900"} />
      </div>

      <Money3DStats
        title="Response-time SLA breakdown"
        subtitle={s ? `${s.responded} of ${s.leads} leads answered · ${s.on_time_pct ?? 0}% on time` : undefined}
        bars={[
          { key: "open", label: "Open breaches", value: s?.open ?? 0, displayValue: s ? String(s.open) : "–", color: "#e11d48", icon: AlarmClock, active: kind === "all", onClick: () => setKind("all") },
          { key: "first", label: "First response", value: s?.open_by_kind.first_response ?? 0, displayValue: s ? String(s.open_by_kind.first_response ?? 0) : "–", color: "#d97706", icon: Timer, active: kind === "first_response", onClick: () => setKind("first_response") },
          { key: "followup", label: "Follow-up overdue", value: s?.open_by_kind.followup ?? 0, displayValue: s ? String(s.open_by_kind.followup ?? 0) : "–", color: "#4f46e5", icon: Clock3, active: kind === "followup", onClick: () => setKind("followup") },
          { key: "stage", label: "Stuck in stage", value: s?.open_by_kind.stage ?? 0, displayValue: s ? String(s.open_by_kind.stage ?? 0) : "–", color: "#00b484", icon: CheckCircle2, active: kind === "stage", onClick: () => setKind("stage") },
        ]}
      />

      <div className={GLASS_CARD}>
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3">
          <Seg value={state} onChange={setState} options={[["open", `Open${s ? ` · ${s.open}` : ""}`], ["resolved", "Closed"]]} />
          <Seg value={kind} onChange={setKind} options={KIND_FILTERS} />
        </div>
        {breaches.isLoading ? (
          <div className="grid place-items-center py-12"><Spinner /></div>
        ) : breaches.data?.length ? (
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] font-bold uppercase tracking-wide text-stone-500">
              <tr className="border-b border-stone-100">
                <th className="px-5 py-2">Lead</th><th className="px-3 py-2">Missed</th><th className="px-3 py-2">Owner</th>
                <th className="px-3 py-2">Was due</th><th className="px-5 py-2 text-right">{state === "open" ? "Late by" : "Closed after"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {breaches.data.map((b) => (
                <tr key={b.id} className="hover:bg-stone-50">
                  <td className="px-5 py-2.5"><Link to={`/leads/${b.lead_id}`} className="font-semibold text-stone-900 hover:text-brand-700">{b.lead_name ?? `#${b.lead_id}`}</Link></td>
                  <td className="px-3 py-2.5 text-stone-700">{b.label}{b.stage && <span className="text-stone-400"> · {b.stage}</span>}</td>
                  <td className="px-3 py-2.5 text-stone-600">{b.owner_name ?? "Unassigned"}</td>
                  <td className="px-3 py-2.5 text-stone-500" title={dateTime(b.due_at)}>{relTime(b.due_at)}</td>
                  <td className={cn("px-5 py-2.5 text-right font-semibold tabular-nums", state === "open" ? "text-rose-600" : "text-stone-600")}>{lateText(b.late_min)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={<AlarmClock className="size-6" />} title={state === "open" ? "Nothing overdue" : "No closed breaches in this period"} hint={state === "open" ? "Every lead is within its target. Nice." : undefined} />
        )}
      </div>

      {isManager && s && s.reps.length > 0 && (
        <div className="card overflow-x-auto">
          <h3 className="border-b border-stone-100 px-5 py-3 text-sm font-bold text-stone-900">By person</h3>
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-[11px] font-bold uppercase tracking-wide text-stone-500">
              <tr className="border-b border-stone-100">
                <th className="px-5 py-2">Person</th><th className="px-3 py-2 text-right">New leads</th><th className="px-3 py-2 text-right">Answered</th>
                <th className="px-3 py-2 text-right">Avg first response</th><th className="px-3 py-2 text-right">On time</th><th className="px-5 py-2 text-right">Open breaches</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {s.reps.map((r) => (
                <tr key={r.owner_id ?? 0}>
                  <td className="px-5 py-2.5 font-medium text-stone-900">{r.name}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.leads}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.responded}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.avg_min != null ? lateText(r.avg_min) : "–"}</td>
                  <td className={cn("px-3 py-2.5 text-right tabular-nums", r.on_time_pct != null && r.on_time_pct < 70 && "text-rose-600")}>{r.on_time_pct != null ? `${r.on_time_pct}%` : "–"}</td>
                  <td className={cn("px-5 py-2.5 text-right font-semibold tabular-nums", r.open_breaches ? "text-rose-600" : "text-stone-400")}>{r.open_breaches}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Tile({ label, value, tone, hint }: { label: string; value: string; tone?: string; hint?: string }) {
  return <StatTile label={label} value={value} tone={tone} hint={hint} />;
}

// ---------------------------------------------------------------- settings
function SettingsTab() {
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <ResponseSettings />
      <AgreementSettingsForm />
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = { new: "New", contacted: "Contacted", interested: "Interested", demo: "Demo / visit", negotiation: "Negotiation" };

function ResponseSettings() {
  const q = useSlaSettings();
  const qc = useQueryClient();
  const [f, setF] = useState<SlaSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (q.data && !f) setF(q.data);
  }, [q.data, f]);
  if (!f) return <div className="card grid place-items-center p-10"><Spinner /></div>;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { stages: _s, ...body } = f;
      const out = (await api.put<SlaSettings>("/api/sla/settings", body)).data;
      qc.setQueryData(["sla", "settings"], out);
      qc.invalidateQueries({ queryKey: ["sla"] });
      setF(out);
      toast.success("Response targets saved");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={submit} className="card space-y-4 p-5">
      <h3 className="text-sm font-bold text-stone-900">Response-time targets</h3>
      <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Track response times" hint="Turning it on starts the clock now; older leads aren't marked late." />
      <div className={cn("space-y-4", !f.enabled && "pointer-events-none opacity-50")}>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs">
            <span className="label">First response within (minutes)</span>
            <input type="number" min={0} max={10080} className="input py-2" value={f.first_response_min} onChange={(e) => setF({ ...f, first_response_min: Number(e.target.value) })} />
            <span className="mt-1 block text-[11px] text-stone-400">A call, WhatsApp or email to a new lead. 0 = off.</span>
          </label>
          <label className="text-xs">
            <span className="label">Follow-up grace (minutes)</span>
            <input type="number" min={0} max={10080} className="input py-2" value={f.followup_grace_min} onChange={(e) => setF({ ...f, followup_grace_min: Number(e.target.value) })} />
            <span className="mt-1 block text-[11px] text-stone-400">How long after the follow-up time before it counts as missed. 0 = off.</span>
          </label>
        </div>
        <div>
          <p className="label text-xs">Most hours a lead may stay in each stage (0 = no limit)</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {f.stages.map((st) => (
              <label key={st} className="text-xs">
                <span className="mb-1 block text-stone-500">{STAGE_LABEL[st] ?? st}</span>
                <input type="number" min={0} step="any" className="input py-1.5" value={f.stage_hours[st] ?? 0} onChange={(e) => setF({ ...f, stage_hours: { ...f.stage_hours, [st]: Number(e.target.value) } })} />
              </label>
            ))}
          </div>
        </div>
        <Toggle checked={f.working_hours_only} onChange={(v) => setF({ ...f, working_hours_only: v })} label="Count working hours only" hint="Uses the office hours, weekly offs and holidays from HR settings." />
        <Toggle checked={f.email_alerts} onChange={(v) => setF({ ...f, email_alerts: v })} label="Email the team lead when a target is missed" hint="Needs a connected mailbox (Email → Mailbox)." />
      </div>
      <div className="flex justify-end"><button className="btn-primary" disabled={saving}>{saving ? "Saving…" : "Save targets"}</button></div>
    </form>
  );
}

function AgreementSettingsForm() {
  const q = useAgreementSettings();
  const qc = useQueryClient();
  type Form = Omit<AgreementSettings, "tags" | "has_provider_signature">;
  const [f, setF] = useState<Form | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  const [changingSig, setChangingSig] = useState(false);
  const [sigVer, setSigVer] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (q.data && !f) {
      const { tags: _t, has_provider_signature: _h, ...rest } = q.data;
      setF(rest);
    }
  }, [q.data, f]);
  const [sigUrl, setSigUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data?.has_provider_signature) return setSigUrl(null);
    let url: string | null = null;
    api.get<Blob>("/api/agreements/settings/provider-signature", { responseType: "blob" }).then((r) => setSigUrl((url = URL.createObjectURL(r.data))), () => {});
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [q.data?.has_provider_signature, sigVer]);
  if (!f || !q.data) return <div className="card grid place-items-center p-10"><Spinner /></div>;

  const titleErr = !f.default_title.trim() ? "Required" : null;
  const validityErr = f.validity_months < 0 || f.validity_months > 120 || Number.isNaN(f.validity_months) ? "0–120 months" : null;
  const linkDaysErr = f.link_days < 1 || f.link_days > 60 || Number.isNaN(f.link_days) ? "1–60 days" : null;
  const gstRateErr = f.gst_rate < 0 || f.gst_rate > 100 || Number.isNaN(f.gst_rate) ? "0–100%" : null;
  const advErr = f.advance_value < 0 || Number.isNaN(f.advance_value)
    ? "Can't be negative"
    : f.advance_type === "percent" && f.advance_value > 100
      ? "0–100%"
      : null;
  const unknownTags = findUnknownTags(f.default_body, q.data.tags);
  const hasErr = !!(titleErr || validityErr || linkDaysErr || gstRateErr || advErr);

  const submit = async (e: FormEvent, removeSig = false) => {
    e.preventDefault();
    if (hasErr) return toast.error("Fix the highlighted agreement settings");
    setSaving(true);
    try {
      const out = (await api.put<AgreementSettings>("/api/agreements/settings", { ...f, provider_signature: removeSig ? "" : changingSig && sig ? sig : null })).data;
      qc.setQueryData(["agreements", "settings"], out);
      setChangingSig(false);
      setSig(null);
      setSigVer((v) => v + 1);
      toast.success("Agreement settings saved");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  const num = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: Number(e.target.value) });

  return (
    <form onSubmit={submit} className={cn(GLASS_CARD, "space-y-4 p-5")}>
      <h3 className="text-sm font-bold text-stone-900">Agreements</h3>
      <div className="grid grid-cols-2 gap-3">
        <label className="col-span-2 text-xs">
          <span className="label">Default title</span>
          <input className={cn("input py-2", invalidInputCls(!!titleErr))} maxLength={200} value={f.default_title} onChange={(e) => setF({ ...f, default_title: e.target.value })} />
          {titleErr && <span className="mt-1 block text-[11px] text-rose-600">{titleErr}</span>}
        </label>
        <label className="text-xs">
          <span className="label">Agreement runs for (months)</span>
          <input type="number" min={0} max={120} className={cn("input py-2", invalidInputCls(!!validityErr))} value={f.validity_months} onChange={num("validity_months")} />
          {validityErr && <span className="mt-1 block text-[11px] text-rose-600">{validityErr}</span>}
        </label>
        <label className="text-xs">
          <span className="label">Signing link valid for (days)</span>
          <input type="number" min={1} max={60} className={cn("input py-2", invalidInputCls(!!linkDaysErr))} value={f.link_days} onChange={num("link_days")} />
          {linkDaysErr && <span className="mt-1 block text-[11px] text-rose-600">{linkDaysErr}</span>}
        </label>
        <label className="text-xs">
          <span className="label">GST</span>
          <select className="input py-2" value={f.gst_mode} onChange={(e) => setF({ ...f, gst_mode: e.target.value as Form["gst_mode"] })}>
            <option value="exclusive">+ GST on top</option><option value="inclusive">Included in amounts</option><option value="none">No GST</option>
          </select>
        </label>
        <label className="text-xs">
          <span className="label">GST rate %</span>
          <input type="number" min={0} max={100} step="any" className={cn("input py-2", invalidInputCls(!!gstRateErr))} value={f.gst_rate} onChange={num("gst_rate")} />
          {gstRateErr && <span className="mt-1 block text-[11px] text-rose-600">{gstRateErr}</span>}
        </label>
        <label className="text-xs">
          <span className="label">Advance</span>
          <select className="input py-2" value={f.advance_type} onChange={(e) => setF({ ...f, advance_type: e.target.value as Form["advance_type"] })}>
            <option value="percent">% of total</option><option value="fixed">Fixed ₹</option>
          </select>
        </label>
        <label className="text-xs">
          <span className="label">{f.advance_type === "percent" ? "Advance %" : "Advance ₹"}</span>
          <input type="number" min={0} step="any" className={cn("input py-2", invalidInputCls(!!advErr))} value={f.advance_value} onChange={num("advance_value")} />
          {advErr && <span className="mt-1 block text-[11px] text-rose-600">{advErr}</span>}
        </label>
        <label className="text-xs">
          <span className="label">When the client signs</span>
          <select className="input py-2" value={f.after_sign} onChange={(e) => setF({ ...f, after_sign: e.target.value as Form["after_sign"] })}>
            <option value="proforma">Raise a proforma invoice</option><option value="tax">Raise a tax invoice</option><option value="none">Don't raise an invoice</option>
          </select>
          <span className="mt-1 block text-[11px] text-stone-400">For the advance if there is one, else the full amount.</span>
        </label>
        <div className="flex items-end pb-5">
          <Toggle checked={f.email_invoice} onChange={(v) => setF({ ...f, email_invoice: v })} label="Email that invoice to the client" disabled={f.after_sign === "none"} />
        </div>
      </div>

      <div className="rounded-2xl border border-stone-200 p-4">
        <p className="text-xs font-bold uppercase tracking-wide text-stone-500">Your signature on every agreement</p>
        <label className="mt-2 block text-xs">
          <span className="label">Signatory name</span>
          <input className="input py-2" maxLength={120} placeholder="e.g. Sathya Narayanan, Director" value={f.provider_name ?? ""} onChange={(e) => setF({ ...f, provider_name: e.target.value })} />
        </label>
        {changingSig || !q.data.has_provider_signature ? (
          <SignaturePad className="mt-3" height={120} onChange={(v) => { setSig(v); setChangingSig(true); }} />
        ) : (
          <div className="mt-3 flex items-center gap-4">
            {sigUrl && <img src={sigUrl} alt="Saved signature" className="h-16 rounded-lg border border-stone-200 bg-white p-1" />}
            <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setChangingSig(true)}>Change</button>
            <button type="button" className="text-xs font-semibold text-rose-600 hover:underline" onClick={(e) => confirm("Remove the saved signature?") && submit(e, true)}>Remove</button>
          </div>
        )}
      </div>

      <label className="block text-xs">
        <span className="label">Default terms (new agreements start with this)</span>
        <textarea className="input min-h-56 font-mono text-[12.5px]" maxLength={30000} value={f.default_body} onChange={(e) => setF({ ...f, default_body: e.target.value })} />
        {unknownTags.length > 0 && (
          <span className="mt-1 block text-[11px] text-amber-700">
            Unknown tag{unknownTags.length > 1 ? "s" : ""}: {unknownTags.map((t) => `{{${t}}}`).join(", ")}
          </span>
        )}
        <span className="mt-1 block text-[11px] text-stone-400">“# ” starts a heading, “- ” a bullet. Tags like {"{{client.name}}"} and {"{{agreement.total}}"} are filled in.</span>
      </label>
      <div className="flex justify-end"><button className="btn-primary" disabled={saving || hasErr}>{saving ? "Saving…" : "Save agreement settings"}</button></div>
    </form>
  );
}
