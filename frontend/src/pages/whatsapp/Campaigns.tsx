import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { CalendarClock, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Keyboard, Lock, Megaphone, Play, Plus, Send, ShieldCheck, Trash2, Upload, Users, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { TemplateBubble, WA_WALL, WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, relTime } from "@/lib/format";
import { useLeadFields, useUsers } from "@/lib/queries";
import {
  VAR_FIELDS,
  downloadCampaignSample,
  useCreateWaCampaign,
  useWaParseCampaignContacts,
  useWaAccount,
  useWaAudiencePreview,
  useWaCampaignAction,
  useWaCampaigns,
  useWaRecipients,
  useWaTemplates,
  waPhone,
  type WaAudience,
  type WaAudiencePreview,
  type WaCampaign,
  type WaCampaignStatus,
  type WaContact,
  type WaRecipient,
  type WaVar,
} from "@/lib/whatsapp";

/* Bulk campaigns: send an approved template to a filtered list of leads, rate-limited, with
   delivery / read / reply tracking. Opted-out (STOP) contacts are always skipped. */

const STATUS_TONE: Record<WaCampaignStatus, string> = {
  draft: "bg-stone-100 text-stone-600 ring-stone-200",
  scheduled: "bg-sky-50 text-sky-700 ring-sky-200",
  running: "bg-amber-50 text-amber-700 ring-amber-200",
  done: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  cancelled: "bg-rose-50 text-rose-700 ring-rose-200",
};
const STATUS_LABEL: Record<WaCampaignStatus, string> = { draft: "Draft", scheduled: "Scheduled", running: "Sending", done: "Completed", cancelled: "Cancelled" };

function CampStatus({ s }: { s: WaCampaignStatus }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", STATUS_TONE[s])}>
      {s === "running" && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />}
      {STATUS_LABEL[s]}
    </span>
  );
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

// ------------------------------------------------------------------ recipients
const REC_TABS: { key: string; label: string }[] = [
  { key: "", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "sent", label: "Sent" },
  { key: "delivered", label: "Delivered" },
  { key: "read", label: "Read" },
  { key: "replied", label: "Replied" },
  { key: "failed", label: "Failed" },
];
const REC_TONE: Record<WaRecipient["status"], string> = {
  pending: "text-stone-500",
  sent: "text-stone-600",
  delivered: "text-sky-700",
  read: "text-brand-700",
  replied: "text-emerald-700",
  failed: "text-rose-600",
};

function Recipients({ camp, onClose }: { camp: WaCampaign; onClose: () => void }) {
  const [tab, setTab] = useState("");
  const q = useWaRecipients(camp.id, tab);
  return (
    <Modal open onClose={onClose} title={`Recipients · ${camp.name}`} width="max-w-3xl">
      <div className="-mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {REC_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn("chip shrink-0", tab === t.key ? "border-ink-950 bg-ink-950 text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
          >
            {t.label}
          </button>
        ))}
      </div>
      {q.isLoading ? (
        <PageLoader />
      ) : !q.data?.length ? (
        <p className="py-10 text-center text-sm text-stone-500">No one here.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-stone-200">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-stone-50 text-left text-xs text-stone-500">
              <tr>
                <th className="px-3 py-2 font-semibold">Contact</th>
                <th className="px-3 py-2 font-semibold">Status</th>
                <th className="px-3 py-2 font-semibold">Sent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {q.data.map((r, i) => (
                <tr key={i}>
                  <td className="px-3 py-2">
                    {r.lead_id ? (
                      <Link to={`/leads/${r.lead_id}`} className="font-medium text-stone-800 hover:text-brand-700 hover:underline">{r.name || waPhone(r.wa_id)}</Link>
                    ) : (
                      <span className="font-medium text-stone-800">{r.name || waPhone(r.wa_id)}</span>
                    )}
                    <span className="block text-xs tabular-nums text-stone-500">{waPhone(r.wa_id)}</span>
                  </td>
                  <td className="px-3 py-2">
                    <span className={cn("text-xs font-semibold capitalize", REC_TONE[r.status])}>{r.status}</span>
                    {r.error && <span className="block max-w-xs text-xs text-rose-600">{r.error}</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-stone-500">{r.sent_at ? dateTime(r.sent_at) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ campaign card
function Funnel({ s }: { s: WaCampaign["stats"] }) {
  const steps = [
    { label: "Sent", n: s.sent, tone: "bg-stone-400" },
    { label: "Delivered", n: s.delivered, tone: "bg-sky-500" },
    { label: "Read", n: s.read, tone: "bg-brand-500" },
    { label: "Replied", n: s.replied, tone: "bg-emerald-600" },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {steps.map((st) => (
        <div key={st.label} className="rounded-xl border border-stone-100 bg-stone-50/60 px-3 py-2">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
            <span className={cn("size-1.5 rounded-full", st.tone)} /> {st.label}
          </p>
          <p className="text-lg font-bold tabular-nums text-stone-900">
            {st.n.toLocaleString("en-IN")} <span className="text-xs font-semibold text-stone-400">{pct(st.n, s.total)}%</span>
          </p>
        </div>
      ))}
      <div className="rounded-xl border border-rose-100 bg-rose-50/50 px-3 py-2">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-600">
          <span className="size-1.5 rounded-full bg-rose-500" /> Failed
        </p>
        <p className="text-lg font-bold tabular-nums text-rose-700">
          {s.failed.toLocaleString("en-IN")} <span className="text-xs font-semibold text-rose-400">{pct(s.failed, s.total)}%</span>
        </p>
      </div>
    </div>
  );
}

function CampaignCard({ c, onRecipients }: { c: WaCampaign; onRecipients: () => void }) {
  const act = useWaCampaignAction();
  const done = c.stats.total - c.stats.pending;

  async function run(action: "launch" | "cancel" | "delete") {
    const q = { launch: `Send "${c.name}" now?`, cancel: `Stop "${c.name}"? Messages already sent can't be recalled.`, delete: `Delete "${c.name}" and its report?` }[action];
    if (!confirm(q)) return;
    try {
      await act.mutateAsync({ id: c.id, action });
      toast.success({ launch: "Campaign started", cancel: "Campaign stopped", delete: "Campaign deleted" }[action]);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-semibold text-stone-900">{c.name}</h3>
            <CampStatus s={c.status} />
          </div>
          <p className="mt-0.5 text-xs text-stone-500">
            Template <code className="rounded bg-stone-100 px-1">{c.template_name ?? "deleted"}</code>
            {" · "}
            {c.status === "scheduled" && c.scheduled_at
              ? `Sends ${dateTime(c.scheduled_at)}`
              : c.started_at
                ? `Started ${relTime(c.started_at)}`
                : `Created ${relTime(c.created_at)}`}
            {c.finished_at && c.status === "done" && ` · Finished ${relTime(c.finished_at)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.stats.total > 0 && (
            <button className="btn-outline px-3 py-2 text-xs" onClick={onRecipients}>
              <Users className="size-3.5" /> Recipients
            </button>
          )}
          {c.status === "draft" && (
            <button className="btn-jade px-3 py-2 text-xs" onClick={() => run("launch")} disabled={act.isPending}>
              <Play className="size-3.5" /> Send now
            </button>
          )}
          {(c.status === "scheduled" || c.status === "running") && (
            <button className="btn-outline px-3 py-2 text-xs text-rose-600 hover:bg-rose-50" onClick={() => run("cancel")} disabled={act.isPending}>
              <XCircle className="size-3.5" /> Stop
            </button>
          )}
          {(c.status === "draft" || c.status === "done" || c.status === "cancelled") && (
            <button className="btn-ghost px-2 text-rose-600 hover:bg-rose-50" onClick={() => run("delete")} disabled={act.isPending} title="Delete campaign">
              <Trash2 className="size-4" />
            </button>
          )}
        </div>
      </div>

      {c.stats.total > 0 ? (
        <>
          <div className="mt-4">
            <div className="mb-1 flex justify-between text-xs text-stone-500">
              <span>
                {done.toLocaleString("en-IN")} of {c.stats.total.toLocaleString("en-IN")} processed
              </span>
              <span className="font-semibold tabular-nums">{pct(done, c.stats.total)}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-stone-100">
              <div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${pct(done, c.stats.total)}%` }} />
            </div>
          </div>
          <div className="mt-4">
            <Funnel s={c.stats} />
          </div>
        </>
      ) : (
        <p className="mt-3 text-xs text-stone-500">Not sent yet. The audience is picked when you send it.</p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ wizard
const STEPS = ["Template", "Audience", "Personalise", "Send"];
const EMPTY_AUD: WaAudience = { mode: "contacts", contacts: [], stages: [], sources: [], owner_ids: [], cities: [], lead_ids: [] };
const digits = (p: string) => p.replace(/\D/g, "");

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function ChipPick<T extends string | number>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T[]; onChange: (v: T[]) => void }) {
  if (!options.length) return <p className="text-xs text-stone-400">None available</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          onClick={() => onChange(toggle(value, o.value))}
          className={cn("chip", value.includes(o.value) ? "border-brand-500 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ContactList({ contacts, onChange, onClear }: { contacts: WaContact[]; onChange: (c: WaContact[]) => void; onClear: () => void }) {
  const [all, setAll] = useState(false);
  if (!contacts.length) return <p className="rounded-xl bg-stone-50 p-4 text-center text-sm text-stone-500">No numbers yet. Upload a file or type them above.</p>;
  const shown = all ? contacts.slice(0, 500) : contacts.slice(0, 6);
  return (
    <div className="rounded-xl border border-stone-200">
      <div className="flex items-center gap-2 border-b border-stone-100 px-3 py-2">
        <p className="flex-1 text-sm font-semibold text-stone-800">
          {contacts.length.toLocaleString("en-IN")} number{contacts.length === 1 ? "" : "s"}
        </p>
        <button type="button" className="text-xs font-semibold text-rose-600 hover:underline" onClick={onClear}>
          Clear all
        </button>
      </div>
      <ul className={cn("divide-y divide-stone-100", all && "max-h-72 overflow-y-auto")}>
        {shown.map((c) => (
          <li key={c.phone} className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate text-stone-700">{c.name || <span className="text-stone-400">No name</span>}</span>
            <span className="shrink-0 tabular-nums text-xs text-stone-500">{waPhone(c.phone.replace(/^\+/, ""))}</span>
            <button type="button" className="shrink-0 rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-rose-600" aria-label={`Remove ${c.phone}`} onClick={() => onChange(contacts.filter((x) => x.phone !== c.phone))}>
              <X className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
      {contacts.length > 6 && (
        <button type="button" className="w-full border-t border-stone-100 py-2 text-xs font-semibold text-brand-700 hover:bg-stone-50" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all${contacts.length > 500 ? " (first 500)" : ""}`}
        </button>
      )}
    </div>
  );
}

function NewCampaign({ onClose }: { onClose: () => void }) {
  const tpls = useWaTemplates();
  const users = useUsers();
  const fields = useLeadFields();
  const acc = useWaAccount();
  const preview = useWaAudiencePreview();
  const create = useCreateWaCampaign();

  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [tplId, setTplId] = useState<number | null>(null);
  const [aud, setAud] = useState<WaAudience>(EMPTY_AUD);
  const [city, setCity] = useState("");
  const [vars, setVars] = useState<WaVar[]>([]);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  const [pv, setPv] = useState<WaAudiencePreview | null>(null);
  const [typed, setTyped] = useState("");
  const [columns, setColumns] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const parse = useWaParseCampaignContacts();

  const approved = (tpls.data ?? []).filter((t) => t.status === "APPROVED");
  const tpl = approved.find((t) => t.id === tplId) ?? null;
  const n = tpl?.variables ?? 0;
  const fieldOptions = useMemo(
    () =>
      aud.mode === "contacts"
        ? [
            { value: "first_name", label: "First name" },
            { value: "name", label: "Full name" },
            ...columns.map((c) => ({ value: c, label: `${c} (Excel column)` })),
            { value: "company_name", label: "Your company name" },
          ]
        : [...VAR_FIELDS, ...(fields.data?.fields ?? []).map((f) => ({ value: f.key, label: f.label }))],
    [fields.data, aud.mode, columns],
  );

  /** Add numbers from an Excel / CSV file or typed text; same number twice is kept once. */
  async function addContacts(src: { file?: File; text?: string }) {
    try {
      const d = await parse.mutateAsync(src);
      const have = new Set(aud.contacts.map((c) => digits(c.phone)));
      const fresh = d.contacts.filter((c) => !have.has(digits(c.phone)));
      setA({ contacts: [...aud.contacts, ...fresh] });
      if (d.columns.length) setColumns((cs) => [...new Set([...cs, ...d.columns])]);
      const skipped = d.invalid + d.duplicates + (d.contacts.length - fresh.length);
      if (!d.contacts.length) toast.error("No phone numbers found", { description: src.file ? "Keep the numbers in a column named Phone." : "Type one number per line." });
      else toast.success(`${fresh.length} number${fresh.length === 1 ? "" : "s"} added`, { description: skipped ? `${skipped} skipped (invalid or repeated)` : undefined });
      if (src.text !== undefined && d.contacts.length) setTyped("");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function pickTemplate(id: number) {
    setTplId(id);
    const t = approved.find((x) => x.id === id);
    const k = t?.variables ?? 0;
    // Sensible default: {{1}} = first name, the rest fixed text the manager fills in.
    setVars(Array.from({ length: k }, (_, i) => (i === 0 ? { source: "field", value: "first_name", fallback: "there" } : { source: "text", value: "" })));
    setPv(null);
  }

  async function runPreview(a = aud, v = vars) {
    try {
      const d = await preview.mutateAsync({ audience: a, variables: v });
      setPv(d);
      return d;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  }

  const setVar = (i: number, p: Partial<WaVar>) => {
    setVars((vs) => vs.map((v, j) => (j === i ? { ...v, ...p } : v)));
    setPv(null);
  };
  const setA = (p: Partial<WaAudience>) => {
    setAud((a) => ({ ...a, ...p }));
    setPv(null);
  };

  const varsOk = vars.length >= n && vars.slice(0, n).every((v) => v.value.trim());
  const audOk = aud.mode === "leads" || aud.contacts.length > 0;
  const canNext = [!!name.trim() && !!tpl, audOk, varsOk, true][step];

  async function next() {
    if (step === 1) setPv(null); // the audience count is re-checked with the blanks filled in
    if (step === 2 && !pv) await runPreview();
    setStep((s) => Math.min(3, s + 1));
  }

  async function submit(launch: boolean) {
    if (!tpl) return;
    if (launch && when === "later" && !at) return toast.error("Pick a date and time");
    if (launch) {
      const p = pv ?? (await runPreview());
      if (p && p.will_send === 0) return toast.error("No one to send to. Widen the audience or add fallback values.");
    }
    try {
      const c = await create.mutateAsync({
        name: name.trim(),
        template_id: tpl.id,
        audience: aud,
        variables: vars.slice(0, n),
        scheduled_at: launch && when === "later" ? new Date(at).toISOString() : null,
        launch,
      });
      toast.success(!launch ? "Saved as draft" : c.status === "scheduled" ? `Scheduled for ${dateTime(c.scheduled_at)}` : "Campaign is sending", {
        description: launch ? `${c.stats.total} recipients` : undefined,
      });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const sampleParams = pv?.sample[0]?.params ?? vars.map((v) => (v.source === "text" ? v.value : `[${fieldOptions.find((f) => f.value === v.value)?.label ?? v.value}]`));

  return (
    <Modal open onClose={onClose} title="New campaign" width="max-w-5xl">
      {/* steps */}
      <ol className="mb-6 grid grid-cols-4 gap-2">
        {STEPS.map((s, i) => (
          <li key={s} className="min-w-0">
            <div className={cn("h-1 rounded-full", i <= step ? "bg-brand-500" : "bg-stone-200")} />
            <p className={cn("mt-1.5 truncate text-[11px] font-semibold sm:text-xs", i === step ? "text-stone-900" : "text-stone-400")}>
              {i + 1}. {s}
            </p>
          </li>
        ))}
      </ol>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          {step === 0 && (
            <>
              <div>
                <label className="label" htmlFor="c-name">Campaign name</label>
                <input id="c-name" className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. December follow-up · Website leads" />
              </div>
              <div>
                <p className="label">Approved template</p>
                {tpls.isLoading ? (
                  <PageLoader />
                ) : approved.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-stone-300 p-5 text-center text-sm text-stone-500">
                    No approved templates yet. <Link to="/whatsapp/templates" className="font-semibold text-brand-700 hover:underline">Create one</Link> first.
                  </div>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {approved.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => pickTemplate(t.id)}
                        className={cn(
                          "min-w-0 rounded-xl border p-3 text-left transition",
                          t.id === tplId ? "border-brand-500 bg-brand-50/60 ring-2 ring-brand-100" : "border-stone-200 bg-white hover:border-stone-300",
                        )}
                      >
                        <span className="block truncate text-sm font-semibold text-stone-800">{t.name}</span>
                        <span className="mt-0.5 line-clamp-2 block text-xs text-stone-500">{t.body}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1" role="tablist" aria-label="Who gets it">
                {([
                  ["contacts", "Numbers & Excel"],
                  ["leads", "CRM leads"],
                ] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={aud.mode === k}
                    onClick={() => setA({ mode: k })}
                    className={cn("rounded-lg px-3 py-2 text-sm font-semibold transition", aud.mode === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {aud.mode === "contacts" ? (
                <>
                  <div className="rounded-xl border border-dashed border-stone-300 p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <FileSpreadsheet className="size-8 shrink-0 text-brand-600" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-stone-800">Upload Excel or CSV</p>
                        <p className="text-xs text-stone-500">Columns: <b>Name</b>, <b>Phone</b>. Extra columns (City, Offer…) can fill the message's blanks.</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <button type="button" className="btn-ghost text-xs" onClick={() => downloadCampaignSample().catch((e) => toast.error(errorMessage(e)))}>
                          <Download className="size-3.5" /> Sample Excel
                        </button>
                        <button type="button" className="btn-outline" onClick={() => fileRef.current?.click()} disabled={parse.isPending}>
                          {parse.isPending ? <Spinner className="size-4" /> : <Upload className="size-4" />} Upload file
                        </button>
                      </div>
                      <input
                        ref={fileRef}
                        type="file"
                        accept=".xlsx,.xlsm,.csv"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (f) addContacts({ file: f });
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label flex items-center gap-1.5" htmlFor="c-typed">
                      <Keyboard className="size-3.5" /> Or type numbers
                    </label>
                    <textarea
                      id="c-typed"
                      className="input min-h-[96px] font-mono text-[13px]"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      placeholder={"One per line, name optional:\nPriya, 98400 12345\n+91 98765 43210"}
                    />
                    <button type="button" className="btn-outline mt-2" disabled={!typed.trim() || parse.isPending} onClick={() => addContacts({ text: typed })}>
                      <Plus className="size-4" /> Add numbers
                    </button>
                  </div>

                  <ContactList contacts={aud.contacts} onChange={(c) => setA({ contacts: c })} onClear={() => { setA({ contacts: [] }); setColumns([]); }} />
                </>
              ) : (
                <>
                  <p className="text-sm text-stone-600">Leave everything empty to send to all leads with a mobile number. Filters combine (AND).</p>
                  <div>
                    <p className="label">Lead owner</p>
                    <ChipPick options={(users.data ?? []).filter((u) => u.is_active).map((u) => ({ value: u.id, label: u.name }))} value={aud.owner_ids} onChange={(v) => setA({ owner_ids: v })} />
                  </div>
                  <div>
                    <label className="label" htmlFor="c-city">City</label>
                    <div className="flex gap-2">
                      <input
                        id="c-city"
                        className="input"
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && city.trim()) {
                            e.preventDefault();
                            setA({ cities: [...new Set([...aud.cities, city.trim()])] });
                            setCity("");
                          }
                        }}
                        placeholder="Type a city and press Enter"
                      />
                      <button
                        type="button"
                        className="btn-outline shrink-0"
                        disabled={!city.trim()}
                        onClick={() => {
                          setA({ cities: [...new Set([...aud.cities, city.trim()])] });
                          setCity("");
                        }}
                      >
                        Add
                      </button>
                    </div>
                    {aud.cities.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {aud.cities.map((c) => (
                          <span key={c} className="chip border-brand-500 bg-brand-50 text-brand-800">
                            {c}
                            <button type="button" onClick={() => setA({ cities: aud.cities.filter((x) => x !== c) })} aria-label={`Remove ${c}`}>
                              <X className="size-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              <button type="button" className="btn-outline" onClick={() => runPreview(aud, [])} disabled={preview.isPending || !audOk}>
                {preview.isPending ? <Spinner className="size-4" /> : <Users className="size-4" />} Preview audience
              </button>
            </>
          )}

          {step === 2 && tpl && (
            <>
              {n === 0 ? (
                <p className="rounded-xl bg-stone-50 p-4 text-sm text-stone-600">This template has no variables. Everyone gets the same message.</p>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-stone-600">Choose what goes into each blank. A fallback is used when a contact doesn't have that detail; without one, that contact is skipped.</p>
                  {Array.from({ length: n }, (_, i) => {
                    const v = vars[i] ?? { source: "text", value: "" };
                    return (
                      <div key={i} className="grid gap-2 rounded-xl border border-stone-200 p-3 sm:grid-cols-[auto_140px_1fr_1fr] sm:items-center">
                        <span className="w-fit rounded bg-brand-100 px-1.5 py-0.5 text-xs font-semibold text-brand-800">{`{{${i + 1}}}`}</span>
                        <select
                          className="input py-2"
                          value={v.source}
                          onChange={(e) => setVar(i, { source: e.target.value as WaVar["source"], value: e.target.value === "field" ? "first_name" : "" })}
                          aria-label="Value from"
                        >
                          <option value="field">{aud.mode === "contacts" ? "From contact" : "Lead field"}</option>
                          <option value="text">Fixed text</option>
                        </select>
                        {v.source === "field" ? (
                          <select className="input py-2" value={v.value} onChange={(e) => setVar(i, { value: e.target.value })} aria-label="Lead field">
                            {fieldOptions.map((f) => (
                              <option key={f.value} value={f.value}>{f.label}</option>
                            ))}
                          </select>
                        ) : (
                          <input className="input py-2" value={v.value} maxLength={500} onChange={(e) => setVar(i, { value: e.target.value })} placeholder="Same text for everyone" aria-label="Fixed text" />
                        )}
                        {v.source === "field" ? (
                          <input className="input py-2" value={v.fallback ?? ""} maxLength={200} onChange={(e) => setVar(i, { fallback: e.target.value })} placeholder="Fallback (optional)" aria-label="Fallback" />
                        ) : (
                          <span className="hidden sm:block" />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <button type="button" className="btn-outline" onClick={() => runPreview()} disabled={preview.isPending || !varsOk}>
                {preview.isPending ? <Spinner className="size-4" /> : <Users className="size-4" />} Check with real contacts
              </button>
            </>
          )}

          {step === 3 && (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["now", "later"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setWhen(k)}
                    className={cn("flex items-start gap-3 rounded-xl border p-3 text-left", when === k ? "border-brand-500 bg-brand-50/60 ring-2 ring-brand-100" : "border-stone-200 bg-white")}
                  >
                    {k === "now" ? <Send className="mt-0.5 size-4 text-brand-600" /> : <CalendarClock className="mt-0.5 size-4 text-brand-600" />}
                    <span>
                      <span className="block text-sm font-semibold text-stone-800">{k === "now" ? "Send now" : "Schedule"}</span>
                      <span className="block text-xs text-stone-500">{k === "now" ? "Starts right away, a few messages per second." : "Pick a date and time."}</span>
                    </span>
                  </button>
                ))}
              </div>
              {when === "later" && (
                <div>
                  <label className="label" htmlFor="c-at">Send at</label>
                  <input id="c-at" type="datetime-local" className="input sm:w-72" value={at} onChange={(e) => setAt(e.target.value)} />
                </div>
              )}
              <div className="flex gap-3 rounded-xl bg-brand-50/60 p-4 text-sm text-brand-900/80">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-600" />
                <ul className="list-disc space-y-1 pl-4">
                  <li>Only message people who agreed to hear from you on WhatsApp.</li>
                  <li>Anyone who replied STOP is skipped automatically, now and in future campaigns.</li>
                  <li>Meta limits how many new people a number can message per day, and blocks or reports lower your number's quality. Start small and keep messages useful.</li>
                  {acc.data?.mode !== "live" && <li><b>Test mode:</b> nothing reaches real phones; results are simulated.</li>}
                </ul>
              </div>
            </>
          )}
        </div>

        {/* side panel: preview */}
        <div className="min-w-0 space-y-4">
          {tpl ? (
            <div className={cn("rounded-2xl p-4", WA_WALL)}>
              <TemplateBubble header={tpl.header} body={tpl.body} footer={tpl.footer} buttons={tpl.buttons} params={step >= 2 ? sampleParams : tpl.examples} />
              {step >= 2 && pv?.sample[0] && <p className="mt-2 text-[11px] text-stone-500">As {pv.sample[0].name} will see it</p>}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-stone-300 p-6 text-center text-xs text-stone-400">Pick a template to preview it</div>
          )}
          {pv && (
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <p className="text-xs font-semibold text-stone-500">Will receive</p>
              <p className="text-3xl font-bold tabular-nums text-stone-900">{pv.will_send.toLocaleString("en-IN")}</p>
              <dl className="mt-2 space-y-1 text-xs text-stone-500">
                <div className="flex justify-between"><dt>{aud.mode === "contacts" ? "Numbers added" : "Leads matched"}</dt><dd className="tabular-nums">{pv.matched}</dd></div>
                <div className="flex justify-between"><dt>Opted out (STOP)</dt><dd className="tabular-nums">−{pv.opted_out}</dd></div>
                <div className="flex justify-between"><dt>Invalid number</dt><dd className="tabular-nums">−{pv.invalid_phone}</dd></div>
                <div className="flex justify-between"><dt>Missing values</dt><dd className="tabular-nums">−{pv.missing_values}</dd></div>
              </dl>
              {pv.sample.length > 0 && (
                <ul className="mt-3 space-y-1.5 border-t border-stone-100 pt-3">
                  {pv.sample.map((s, i) => (
                    <li key={i} className="min-w-0 text-xs">
                      <span className="font-semibold text-stone-700">{s.name}</span> <span className="tabular-nums text-stone-400">{s.phone}</span>
                      {s.params.length > 0 && <span className="block truncate text-stone-500">{s.params.join(" · ")}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-4">
        {step > 0 && (
          <button type="button" className="btn-ghost" onClick={() => setStep((s) => s - 1)}>
            <ChevronLeft className="size-4" /> Back
          </button>
        )}
        <div className="flex-1" />
        {tpl && name.trim() && varsOk && (
          <button type="button" className="btn-outline" onClick={() => submit(false)} disabled={create.isPending}>
            Save as draft
          </button>
        )}
        {step < 3 ? (
          <button type="button" className="btn-primary" onClick={next} disabled={!canNext || preview.isPending}>
            Next <ChevronRight className="size-4" />
          </button>
        ) : (
          <button type="button" className="btn-jade" onClick={() => submit(true)} disabled={create.isPending || !varsOk}>
            {create.isPending ? <Spinner className="size-4 text-white" /> : when === "now" ? <Send className="size-4" /> : <CalendarClock className="size-4" />}
            {when === "now" ? `Send to ${pv ? pv.will_send.toLocaleString("en-IN") : ""} ${aud.mode === "contacts" ? "numbers" : "leads"}` : "Schedule campaign"}
          </button>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ page
export default function WaCampaignsPage() {
  const { isManager } = useAuth();
  const q = useWaCampaigns();
  const [creating, setCreating] = useState(false);
  const [recipients, setRecipients] = useState<WaCampaign | null>(null);

  if (!isManager)
    return (
      <div className="card animate-fade-in">
        <EmptyState icon={<Lock className="size-6" />} title="Campaigns are for managers" hint="Ask your admin or manager to send a bulk WhatsApp campaign." />
      </div>
    );

  const list = q.data ?? [];
  const totals = list.reduce((s, c) => ({ sent: s.sent + c.stats.sent, read: s.read + c.stats.read, replied: s.replied + c.stats.replied }), { sent: 0, read: 0, replied: 0 });

  return (
    <div className="animate-fade-in">
      <WaModeBanner />
      <PageHeader
        title="Bulk campaigns"
        subtitle="Send an approved template to numbers from Excel, typed numbers or your CRM leads, and track delivery, reads and replies."
        actions={
          <button className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New campaign
          </button>
        }
      />

      {list.length > 0 && (
        <div className="mb-4 grid grid-cols-3 gap-3">
          {[
            { label: "Messages sent", v: totals.sent },
            { label: "Read", v: totals.read, p: pct(totals.read, totals.sent) },
            { label: "Replied", v: totals.replied, p: pct(totals.replied, totals.sent) },
          ].map((s) => (
            <div key={s.label} className="card min-w-0 p-4">
              <p className="truncate text-xs font-semibold text-stone-500">{s.label}</p>
              <p className="text-xl font-bold tabular-nums text-stone-900 sm:text-2xl">
                {s.v.toLocaleString("en-IN")}
                {s.p !== undefined && <span className="ml-1 text-xs font-semibold text-stone-400">{s.p}%</span>}
              </p>
            </div>
          ))}
        </div>
      )}

      {q.isLoading ? (
        <PageLoader />
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Megaphone className="size-6" />}
            title="No campaigns yet"
            hint="Pick an approved template, choose who gets it, and send or schedule it."
            action={<button className="btn-primary" onClick={() => setCreating(true)}><Plus className="size-4" /> New campaign</button>}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {list.map((c) => (
            <CampaignCard key={c.id} c={c} onRecipients={() => setRecipients(c)} />
          ))}
        </div>
      )}

      {creating && <NewCampaign onClose={() => setCreating(false)} />}
      {recipients && <Recipients camp={recipients} onClose={() => setRecipients(null)} />}
    </div>
  );
}
