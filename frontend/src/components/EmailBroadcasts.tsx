/* Email broadcasts: pick who gets it, write once with {{tags}}, test it, send now or later, then watch the results.
   Unsubscribed people are skipped automatically; sending respects the mailbox's daily limit and resumes by itself. */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BellOff,
  CalendarClock,
  CheckCircle2,
  Copy,
  Eye,
  FlaskConical,
  Hourglass,
  Megaphone,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { VariableChips } from "@/components/email";
import { Seg, Toggle } from "@/components/hrui";
import { EmptyState, Modal, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { STAGES } from "@/lib/constants";
import {
  EMPTY_AUDIENCE,
  audiencePreview,
  broadcastPreview,
  useBroadcast,
  useBroadcastMeta,
  useBroadcasts,
  useEmailMutation,
  useEmailTemplates,
  useSuppressions,
  type AudienceSummary,
  type Broadcast,
  type BroadcastAudience,
  type BroadcastContact,
  type BroadcastStatus,
} from "@/lib/email";
import { cn, dateTime, relTime, toLocalInput } from "@/lib/format";
import { useUsers } from "@/lib/queries";

const STATUS: Record<BroadcastStatus, { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "border-stone-200 bg-stone-50 text-stone-600" },
  scheduled: { label: "Scheduled", cls: "border-sky-200 bg-sky-50 text-sky-700" },
  running: { label: "Sending", cls: "border-amber-200 bg-amber-50 text-amber-800" },
  done: { label: "Sent", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  cancelled: { label: "Stopped", cls: "border-rose-200 bg-rose-50 text-rose-700" },
};

const VARS = [
  { tag: "lead.first_name", label: "First name" },
  { tag: "lead.name", label: "Full name" },
  { tag: "lead.company", label: "Company" },
  { tag: "lead.city", label: "City" },
  { tag: "owner.name", label: "Their rep" },
  { tag: "owner.phone", label: "Rep's phone" },
  { tag: "company.name", label: "Your company" },
];

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const n = (x: number) => x.toLocaleString("en-IN");

function StatusChip({ s }: { s: BroadcastStatus }) {
  return <span className={cn("chip", STATUS[s].cls)}>{s === "running" && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />}{STATUS[s].label}</span>;
}

/* ------------------------------------------------------------------ tab */
export function BroadcastsTab() {
  const meta = useBroadcastMeta();
  const list = useBroadcasts();
  const [editing, setEditing] = useState<Broadcast | "new" | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [supOpen, setSupOpen] = useState(false);
  const m = meta.data;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
        <div className="min-w-[220px] flex-1">
          <p className="text-xs font-semibold text-stone-500">Sent in the last 24 hours</p>
          {m ? (
            <>
              <p className="text-sm font-bold tabular-nums text-stone-900">
                {n(m.sent_24h)} <span className="font-medium text-stone-400">of {n(m.daily_limit)} a day</span>
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-stone-100" role="meter" aria-valuemin={0} aria-valuemax={m.daily_limit} aria-valuenow={m.sent_24h} aria-label="Daily limit used">
                <div className={cn("h-full rounded-full", m.sent_24h >= m.daily_limit ? "bg-rose-500" : "bg-brand-500")} style={{ width: `${Math.min(100, pct(m.sent_24h, m.daily_limit))}%` }} />
              </div>
            </>
          ) : (
            <div className="mt-1 h-5 w-32 animate-pulse rounded bg-stone-100" />
          )}
        </div>
        <p className="text-xs text-stone-500">
          About {m?.per_minute ?? "…"} a minute, so mail providers don't flag you.
          <br />
          {m && m.frees_at && m.sent_24h >= m.daily_limit && <>More room {relTime(m.frees_at)}.</>}
        </p>
        <div className="flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => setSupOpen(true)}>
            <BellOff className="size-4" /> Unsubscribed{m ? ` (${n(m.suppressed)})` : ""}
          </button>
          <button className="btn-primary" onClick={() => setEditing("new")}>
            <Plus className="size-4" /> New broadcast
          </button>
        </div>
      </div>

      {m && !m.configured && (
        <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="size-5 shrink-0 text-amber-600" />
          You can write and save broadcasts, but connect a mailbox (Mailbox tab) before sending.
        </div>
      )}

      {list.isLoading ? (
        <div className="grid place-items-center py-16"><Spinner /></div>
      ) : !list.data?.length ? (
        <div className="card">
          <EmptyState
            icon={<Megaphone className="size-6" />}
            title="No broadcasts yet"
            hint="Send one email to many leads at once, like an offer, a launch or a festival greeting. Each person sees their own name."
            action={<button className="btn-primary" onClick={() => setEditing("new")}><Plus className="size-4" /> New broadcast</button>}
          />
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {list.data.map((c) => <BroadcastCard key={c.id} c={c} onOpen={() => setOpen(c.id)} onEdit={() => setEditing(c)} />)}
        </div>
      )}

      {editing && <Composer initial={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => setOpen(id)} />}
      {open != null && <Detail id={open} onClose={() => setOpen(null)} onEdit={(c) => { setOpen(null); setEditing(c); }} />}
      <SuppressionModal open={supOpen} onClose={() => setSupOpen(false)} />
    </div>
  );
}

function Funnel({ s }: { s: Broadcast["stats"] }) {
  const items: [string, number, string, string?][] = [
    ["Sent", s.sent, "text-stone-900"],
    ["Opened", s.opened, "text-emerald-700", s.sent ? `${pct(s.opened, s.sent)}%` : undefined],
    ["Failed", s.failed, s.failed ? "text-rose-700" : "text-stone-400"],
    ["Unsubscribed", s.unsubscribed, s.unsubscribed ? "text-amber-700" : "text-stone-400"],
  ];
  return (
    <dl className="grid grid-cols-4 gap-2">
      {items.map(([label, v, cls, extra]) => (
        <div key={label} className="min-w-0 rounded-xl bg-stone-50 px-2.5 py-2">
          <dt className="truncate text-[11px] font-medium text-stone-500">{label}</dt>
          <dd className={cn("text-base font-bold tabular-nums", cls)}>
            {n(v)} {extra && <span className="text-[11px] font-semibold text-emerald-600">{extra}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Progress({ c }: { c: Broadcast }) {
  const s = c.stats;
  const done = s.sent + s.failed + s.skipped;
  return (
    <div>
      <div className="flex justify-between text-[11px] text-stone-500">
        <span>{n(done)} of {n(s.total)} done</span>
        <span>{n(s.pending)} to go</span>
      </div>
      <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-stone-100">
        <div className="bg-brand-500" style={{ width: `${pct(s.sent, s.total)}%` }} />
        <div className="bg-rose-400" style={{ width: `${pct(s.failed, s.total)}%` }} />
        <div className="bg-stone-300" style={{ width: `${pct(s.skipped, s.total)}%` }} />
      </div>
    </div>
  );
}

function BroadcastCard({ c, onOpen, onEdit }: { c: Broadcast; onOpen: () => void; onEdit: () => void }) {
  return (
    <div className="card flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <button className="min-w-0 flex-1 text-left" onClick={onOpen}>
          <p className="truncate text-sm font-bold text-stone-900 hover:text-brand-700">{c.name}</p>
          <p className="truncate text-xs text-stone-500">{c.subject || "No subject yet"}</p>
        </button>
        <StatusChip s={c.status} />
      </div>
      {c.status === "draft" ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-stone-500">Not sent yet · edited {relTime(c.updated_at)}</p>
          <button className="btn-outline py-1.5 text-sm" onClick={onEdit}><Pencil className="size-3.5" /> Continue</button>
        </div>
      ) : c.status === "scheduled" ? (
        <p className="flex items-center gap-1.5 text-xs text-sky-700"><CalendarClock className="size-3.5" /> Goes out {dateTime(c.scheduled_at)} to {n(c.stats.total)} people</p>
      ) : (
        <>
          <Funnel s={c.stats} />
          {c.status === "running" && <Progress c={c} />}
          {c.note && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
              <Hourglass className="mt-0.5 size-3.5 shrink-0" /> {c.note}
            </p>
          )}
        </>
      )}
      <button className="self-start text-xs font-semibold text-brand-700 hover:underline" onClick={onOpen}>
        {c.status === "draft" ? "Details" : "See who got it"} →
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ composer */
function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function ChipPick<T extends string | number>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T[]; onChange: (v: T[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={value.includes(o.value)}
          onClick={() => onChange(toggle(value, o.value))}
          className={cn("chip", value.includes(o.value) ? "border-brand-500 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[a-z]{2,}$/i;

/** "email", "name, email", "email, name", or a CSV with a header row (extra columns become merge tags). */
export function parseContacts(text: string): { contacts: BroadcastContact[]; bad: number } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { contacts: [], bad: 0 };
  const split = (l: string) => l.split(/[,\t;]/).map((x) => x.trim().replace(/^"|"$/g, ""));
  const first = split(lines[0]).map((h) => h.toLowerCase());
  const header = first.includes("email") ? first : null;
  const rows = header ? lines.slice(1) : lines;
  const out: BroadcastContact[] = [];
  let bad = 0;
  for (const l of rows) {
    const cells = split(l);
    if (header) {
      const rec: Record<string, string> = {};
      header.forEach((h, i) => (rec[h.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")] = cells[i] ?? ""));
      const { email = "", name = "", ...extra } = rec;
      if (!EMAIL.test(email)) { bad++; continue; }
      out.push({ email, name: name || null, extra: Object.keys(extra).length ? extra : null });
    } else {
      const email = cells.find((x) => EMAIL.test(x));
      if (!email) { bad++; continue; }
      out.push({ email, name: cells.filter((x) => x !== email).join(" ").trim() || null });
    }
  }
  return { contacts: out, bad };
}

function Composer({ initial, onClose, onSaved }: { initial: Broadcast | null; onClose: () => void; onSaved: (id: number) => void }) {
  const qc = useQueryClient();
  const users = useUsers();
  const tpls = useEmailTemplates();
  const meta = useBroadcastMeta();
  const [id, setId] = useState<number | null>(initial?.id ?? null);
  const [name, setName] = useState(initial?.name ?? "");
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [tplKey, setTplKey] = useState<string | null>(initial?.template_key ?? null);
  const [track, setTrack] = useState(initial?.track_opens ?? true);
  const [aud, setAud] = useState<BroadcastAudience>({ ...EMPTY_AUDIENCE, ...(initial?.audience ?? {}) });
  const [pasted, setPasted] = useState(() => (initial?.audience?.mode === "contacts" ? (initial.audience.contacts ?? []).map((c) => (c.name ? `${c.name}, ${c.email}` : c.email)).join("\n") : ""));
  const [city, setCity] = useState("");
  const [when, setWhen] = useState<"now" | "later">(initial?.scheduled_at ? "later" : "now");
  const [at, setAt] = useState(initial?.scheduled_at ? toLocalInput(initial.scheduled_at) : "");
  const [summary, setSummary] = useState<AudienceSummary | null>(null);
  const [pv, setPv] = useState<{ subject: string; html: string; as: string; sample: boolean } | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test" | "send">("");
  const subjRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const hasExtraCols = aud.mode === "contacts" && aud.contacts.some((c) => c.extra && Object.keys(c.extra).length);

  // keep the pasted list in sync with the audience
  useEffect(() => {
    if (aud.mode !== "contacts") return;
    const t = setTimeout(() => setAud((a) => ({ ...a, contacts: parseContacts(pasted).contacts })), 250);
    return () => clearTimeout(t);
  }, [pasted, aud.mode]);
  const bad = useMemo(() => (aud.mode === "contacts" ? parseContacts(pasted).bad : 0), [pasted, aud.mode]);

  // live audience count
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => audiencePreview(aud).then((r) => live && setSummary(r), () => {}), 400);
    return () => { live = false; clearTimeout(t); };
  }, [aud]);
  // live preview as the first recipient
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => broadcastPreview({ name: name || "x", subject, body, audience: aud }).then((r) => live && setPv(r), () => {}), 450);
    return () => { live = false; clearTimeout(t); };
  }, [subject, body, aud, name]);

  const usable = (tpls.data ?? []).filter((t) => t.enabled && ["lead", "general", "meeting"].includes(t.category));
  const save = useEmailMutation(async () => {
    const payload = { name: name.trim(), subject, body, template_key: tplKey, track_opens: track, audience: aud };
    const { data } = id ? await api.put<Broadcast>(`/api/email/broadcasts/${id}`, payload) : await api.post<Broadcast>("/api/email/broadcasts", payload);
    setId(data.id);
    return data;
  });

  async function run(kind: "save" | "test" | "send") {
    if (name.trim().length < 2) return toast.error("Give the broadcast a name (only you see it)");
    if (kind !== "save" && (!subject.trim() || !body.trim())) return toast.error("Add a subject and a message");
    if (kind === "send") {
      if (!summary?.count) return toast.error("No one to send to. Change the audience.");
      if (when === "later" && !at) return toast.error("Pick when to send it");
      const whenText = when === "now" ? "now" : dateTime(new Date(at).toISOString());
      if (!confirm(`Send "${subject}" to ${n(summary.count)} ${summary.count === 1 ? "person" : "people"} ${when === "now" ? "now" : `on ${whenText}`}?`)) return;
    }
    setBusy(kind);
    try {
      const c = await save.mutateAsync(undefined);
      if (kind === "save") {
        toast.success("Draft saved");
      } else if (kind === "test") {
        const { data } = await api.post<{ to: string; as: string }>(`/api/email/broadcasts/${c.id}/test`, {});
        toast.success(`Test sent to ${data.to}`, { description: `Filled in as ${data.as}` });
      } else {
        await api.post(`/api/email/broadcasts/${c.id}/launch`, { scheduled_at: when === "later" ? new Date(at).toISOString() : null });
        toast.success(when === "now" ? "Sending started" : "Broadcast scheduled");
        qc.invalidateQueries({ queryKey: ["email"] });
        save.reset();
        onClose();
        onSaved(c.id);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy("");
    }
  }

  const days = meta.data ? Math.ceil((summary?.count ?? 0) / Math.max(1, meta.data.daily_limit)) : 1;

  return (
    <Modal open onClose={onClose} title={initial ? `Edit: ${initial.name}` : "New broadcast"} width="max-w-6xl">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          <div>
            <label className="label" htmlFor="b-name">Broadcast name <span className="font-normal text-stone-400">(only your team sees this)</span></label>
            <input id="b-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Diwali offer · Chennai buyers" maxLength={120} />
          </div>

          {/* audience */}
          <section className="space-y-3 rounded-2xl border border-stone-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-bold text-stone-900"><Users className="size-4 text-stone-400" /> Who gets it</p>
              <Seg value={aud.mode} onChange={(v) => setAud({ ...aud, mode: v })} options={[["leads", "CRM leads"], ["contacts", "Paste a list"]]} />
            </div>
            {aud.mode === "leads" ? (
              <>
                <p className="text-xs text-stone-500">Leave everything empty to send to every lead that has an email. Filters combine.</p>
                <div>
                  <p className="label">Stage</p>
                  <ChipPick options={STAGES.map((s) => ({ value: s.key as string, label: s.label }))} value={aud.stages} onChange={(v) => setAud({ ...aud, stages: v })} />
                </div>
                <div>
                  <p className="label">Lead owner</p>
                  <ChipPick options={(users.data ?? []).filter((u) => u.is_active).map((u) => ({ value: u.id, label: u.name }))} value={aud.owner_ids} onChange={(v) => setAud({ ...aud, owner_ids: v })} />
                </div>
                <div>
                  <label className="label" htmlFor="b-city">City</label>
                  <div className="flex gap-2">
                    <input
                      id="b-city"
                      className="input"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && city.trim()) {
                          e.preventDefault();
                          setAud({ ...aud, cities: [...new Set([...aud.cities, city.trim()])] });
                          setCity("");
                        }
                      }}
                      placeholder="Type a city and press Enter"
                    />
                    <button type="button" className="btn-outline shrink-0" disabled={!city.trim()} onClick={() => { setAud({ ...aud, cities: [...new Set([...aud.cities, city.trim()])] }); setCity(""); }}>Add</button>
                  </div>
                  {aud.cities.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {aud.cities.map((c) => (
                        <span key={c} className="chip border-brand-500 bg-brand-50 text-brand-800">
                          {c}
                          <button type="button" onClick={() => setAud({ ...aud, cities: aud.cities.filter((x) => x !== c) })} aria-label={`Remove ${c}`}><X className="size-3" /></button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div>
                <label className="label" htmlFor="b-paste">Emails, one per line</label>
                <textarea
                  id="b-paste"
                  className="input min-h-[140px] font-mono text-[13px]"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder={"Priya Sharma, priya@example.com\narjun@example.com\n\nOr paste from Excel with a header row:\nName, Email, Offer"}
                />
                <p className="mt-1 text-xs text-stone-500">
                  {n(aud.contacts.length)} email{aud.contacts.length === 1 ? "" : "s"} found{bad ? ` · ${bad} line${bad === 1 ? "" : "s"} without a valid email` : ""}.
                  {hasExtraCols && " Extra columns can be used as {{lead.column_name}}."} People already in the CRM get their lead details too.
                </p>
              </div>
            )}
          </section>

          {/* message */}
          <section className="space-y-3">
            {usable.length > 0 && (
              <div>
                <label className="label" htmlFor="b-tpl">Start from a template <span className="font-normal text-stone-400">(optional)</span></label>
                <select
                  id="b-tpl"
                  className="input"
                  value={tplKey ?? ""}
                  onChange={(e) => {
                    const t = usable.find((x) => x.key === e.target.value);
                    setTplKey(t?.key ?? null);
                    if (t && (!body.trim() || confirm("Replace the subject and message with this template?"))) {
                      setSubject(t.subject);
                      setBody(t.body);
                    }
                  }}
                >
                  <option value="">Write my own</option>
                  {usable.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                </select>
              </div>
            )}
            <div>
              <label className="label" htmlFor="b-subj">Subject</label>
              <input id="b-subj" ref={subjRef} className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} placeholder="{{lead.first_name}}, our festive offer is here" />
            </div>
            <div>
              <label className="label" htmlFor="b-body">Message</label>
              <textarea id="b-body" ref={bodyRef} className="input min-h-[220px] text-[14px] leading-relaxed" value={body} onChange={(e) => setBody(e.target.value)}
                placeholder={"Hi {{lead.first_name}},\n\nWrite your message. Leave a blank line between paragraphs. Links are clickable.\n\nThanks,\n{{owner.name}}"} />
              <p className="mb-1.5 mt-2 text-[11px] font-semibold text-stone-500">Click to add to the message:</p>
              <VariableChips vars={VARS} target={bodyRef} onInsert={setBody} />
            </div>
            <Toggle checked={track} onChange={setTrack} label="Track who opens it" />
            <p className="-mt-1 text-[11px] text-stone-400">Opens are approximate: some mail apps load images automatically, some block them.</p>
          </section>
        </div>

        {/* right side */}
        <div className="min-w-0 space-y-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-4" aria-live="polite">
            <p className="text-xs font-semibold text-stone-500">Will receive</p>
            <p className="text-3xl font-bold tabular-nums text-stone-900">{summary ? n(summary.count) : "…"}</p>
            {summary && (
              <dl className="mt-2 space-y-1 text-xs text-stone-500">
                {summary.no_email > 0 && <div className="flex justify-between"><dt>No email address</dt><dd className="tabular-nums">−{n(summary.no_email)}</dd></div>}
                {summary.invalid > 0 && <div className="flex justify-between"><dt>Invalid email</dt><dd className="tabular-nums">−{n(summary.invalid)}</dd></div>}
                {summary.duplicate > 0 && <div className="flex justify-between"><dt>Same email twice</dt><dd className="tabular-nums">−{n(summary.duplicate)}</dd></div>}
                {summary.suppressed > 0 && <div className="flex justify-between"><dt>Unsubscribed</dt><dd className="tabular-nums">−{n(summary.suppressed)}</dd></div>}
              </dl>
            )}
            {meta.data && summary && days > 1 && (
              <p className="mt-2 rounded-lg bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-800">
                Your limit is {n(meta.data.daily_limit)} a day, so this goes out over about {days} days, automatically.
              </p>
            )}
          </div>
          <div>
            <div className="rounded-t-xl border border-b-0 border-stone-200 bg-stone-50 px-4 py-2 text-xs text-stone-500">
              <p className="truncate"><span className="font-semibold text-stone-700">Subject:</span> {pv?.subject || "…"}</p>
              {pv && <p className="truncate text-[11px]">{pv.sample ? <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-700">sample data</span> : <>As {pv.as} will see it</>}</p>}
            </div>
            <iframe title="Broadcast preview" sandbox="" srcDoc={pv?.html ?? ""} className="h-[380px] w-full rounded-b-xl border border-stone-200 bg-white" />
          </div>
          <div className="space-y-2 rounded-2xl border border-stone-200 p-4">
            <Seg value={when} onChange={setWhen} options={[["now", "Send now"], ["later", "Schedule"]]} />
            {when === "later" && (
              <input type="datetime-local" className="input" aria-label="Send at" value={at} min={toLocalInput(new Date())} onChange={(e) => setAt(e.target.value)} />
            )}
          </div>
        </div>
      </div>

      <div className="sticky -bottom-6 z-10 -mx-6 -mb-6 mt-6 flex flex-wrap items-center gap-2 border-t border-stone-100 bg-white px-6 py-4">
        <button type="button" className="btn-ghost" onClick={() => run("save")} disabled={!!busy}>
          {busy === "save" && <Spinner className="size-4" />} Save draft
        </button>
        <button type="button" className="btn-outline" onClick={() => run("test")} disabled={!!busy}>
          {busy === "test" ? <Spinner className="size-4" /> : <FlaskConical className="size-4" />} Send me a test
        </button>
        <div className="flex-1" />
        <button type="button" className="btn-jade" onClick={() => run("send")} disabled={!!busy || !meta.data?.configured}>
          {busy === "send" ? <Spinner className="size-4 text-white" /> : when === "now" ? <Send className="size-4" /> : <CalendarClock className="size-4" />}
          {when === "now" ? `Send to ${summary ? n(summary.count) : ""}` : "Schedule"}
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ detail */
const SHOW: [string, string][] = [["all", "All"], ["sent", "Sent"], ["opened", "Opened"], ["failed", "Failed"], ["skipped", "Skipped"], ["unsubscribed", "Unsubscribed"]];

function Detail({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (c: Broadcast) => void }) {
  const [show, setShow] = useState("all");
  const q = useBroadcast(id, show);
  const act = useEmailMutation(async (fn: () => Promise<unknown>) => fn());
  const c = q.data;

  async function run(fn: () => Promise<{ data: unknown }>, msg: string, after?: (d: Broadcast) => void) {
    try {
      const r = await act.mutateAsync(fn);
      toast.success(msg);
      after?.((r as { data: Broadcast }).data);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  const copy = (who: "same" | "not_opened" | "failed", msg: string) =>
    run(() => api.post(`/api/email/broadcasts/${id}/duplicate`, null, { params: { who } }), msg, (d) => { onClose(); onEdit(d); });

  return (
    <Modal open onClose={onClose} title={c?.name ?? "Broadcast"} width="max-w-4xl">
      {!c ? (
        <div className="grid place-items-center py-16"><Spinner /></div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip s={c.status} />
            <p className="min-w-0 flex-1 truncate text-sm text-stone-600"><span className="font-semibold text-stone-800">{c.subject}</span></p>
            <p className="text-xs text-stone-400">by {c.created_by ?? "—"} · {c.started_at ? `started ${dateTime(c.started_at)}` : `created ${dateTime(c.created_at)}`}</p>
          </div>
          {c.status !== "draft" && c.status !== "scheduled" && <Funnel s={c.stats} />}
          {c.status === "running" && <Progress c={c} />}
          {c.status === "scheduled" && <p className="flex items-center gap-1.5 text-sm text-sky-700"><CalendarClock className="size-4" /> Goes out {dateTime(c.scheduled_at)} to {n(c.stats.total)} people.</p>}
          {c.note && <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800"><Hourglass className="mt-0.5 size-4 shrink-0" /> {c.note}</p>}
          {c.status === "draft" && c.audience_summary && (
            <p className="rounded-xl bg-stone-50 px-3 py-2 text-sm text-stone-600">Draft · would go to <b>{n(c.audience_summary.count)}</b> people right now.</p>
          )}

          <div className="flex flex-wrap gap-2">
            {(c.status === "draft" || c.status === "scheduled") && <button className="btn-primary" onClick={() => { onClose(); onEdit(c); }}><Pencil className="size-4" /> Edit</button>}
            {(c.status === "running" || c.status === "scheduled") && (
              <button className="btn-outline text-rose-700" disabled={act.isPending}
                onClick={() => confirm("Stop this broadcast? Emails already sent can't be recalled; the rest won't go out.") && run(() => api.post(`/api/email/broadcasts/${id}/cancel`), "Stopped")}>
                <Square className="size-4" /> Stop
              </button>
            )}
            {(c.status === "done" || c.status === "cancelled") && c.stats.sent - c.stats.opened > 0 && c.track_opens && (
              <button className="btn-outline" disabled={act.isPending} onClick={() => copy("not_opened", "Draft made for people who didn't open")}>
                <Eye className="size-4" /> Resend to {n(c.stats.sent - c.stats.opened)} who didn't open
              </button>
            )}
            {c.stats.failed > 0 && c.status !== "running" && (
              <button className="btn-outline" disabled={act.isPending} onClick={() => copy("failed", "Draft made for the failed ones")}>
                <RotateCcw className="size-4" /> Retry {n(c.stats.failed)} failed
              </button>
            )}
            <button className="btn-ghost" disabled={act.isPending} onClick={() => copy("same", "Copied as a new draft")}><Copy className="size-4" /> Duplicate</button>
            <div className="flex-1" />
            {c.status !== "running" && (
              <button className="btn-ghost text-rose-600 hover:bg-rose-50" disabled={act.isPending}
                onClick={() => confirm(`Delete "${c.name}" and its results?`) && run(() => api.delete(`/api/email/broadcasts/${id}`), "Deleted", () => onClose())}>
                <Trash2 className="size-4" /> Delete
              </button>
            )}
          </div>

          {c.status !== "draft" && (
            <>
              <div className="overflow-x-auto"><Seg value={show} onChange={setShow} options={SHOW as [string, string][]} /></div>
              <div className="overflow-hidden rounded-xl border border-stone-200">
                {!c.recipients.length ? (
                  <p className="p-6 text-center text-sm text-stone-400">No one here.</p>
                ) : (
                  <div className="max-h-[45vh] divide-y divide-stone-100 overflow-y-auto">
                    {c.recipients.map((r) => (
                      <div key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-stone-800">{r.name || r.email}</span>
                          {r.name && <span className="block truncate text-xs text-stone-500">{r.email}</span>}
                          {r.error && <span className="block truncate text-xs text-rose-600">{r.error}</span>}
                        </span>
                        {r.unsubscribed_at && <span className="chip border-amber-200 bg-amber-50 text-amber-800"><BellOff className="size-3" /> Unsubscribed</span>}
                        {r.opened_at && <span className="chip border-emerald-200 bg-emerald-50 text-emerald-700" title={`First opened ${dateTime(r.opened_at)}`}><Eye className="size-3" /> Opened{r.open_count > 1 ? ` ×${r.open_count}` : ""}</span>}
                        <span className={cn("w-20 shrink-0 text-right text-xs font-semibold",
                          r.status === "sent" ? "text-stone-600" : r.status === "failed" ? "text-rose-600" : r.status === "pending" ? "text-amber-700" : "text-stone-400")}>
                          {r.status === "sent" ? <span className="inline-flex items-center gap-1"><CheckCircle2 className="size-3.5 text-emerald-500" /> Sent</span> : r.status[0].toUpperCase() + r.status.slice(1)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ suppression list */
function SuppressionModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [add, setAdd] = useState("");
  const list = useSuppressions(q);
  const addM = useEmailMutation(async (emails: string[]) => (await api.post<{ added: number; invalid: number }>("/api/email/broadcasts/suppressions/list", { emails })).data);
  const del = useEmailMutation(async (id: number) => api.delete(`/api/email/broadcasts/suppressions/list/${id}`));
  return (
    <Modal open={open} onClose={onClose} title="Unsubscribed & blocked emails" width="max-w-xl">
      <div className="space-y-4">
        <p className="text-sm text-stone-600">These addresses never get a broadcast. People who click <b>Unsubscribe</b> are added here automatically. Everyday one-to-one emails still work.</p>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const emails = add.split(/[\s,;]+/).filter(Boolean);
            if (!emails.length) return;
            addM.mutate(emails, {
              onSuccess: (r) => { toast.success(`${r.added} added${r.invalid ? `, ${r.invalid} not valid` : ""}`); setAdd(""); },
              onError: (err) => toast.error(errorMessage(err)),
            });
          }}
        >
          <label className="label" htmlFor="sup-add">Block emails (e.g. someone asked on the phone)</label>
          <div className="flex gap-2">
            <input id="sup-add" className="input" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="name@example.com, other@example.com" />
            <button className="btn-outline shrink-0" disabled={!add.trim() || addM.isPending}>Add</button>
          </div>
        </form>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search unsubscribed emails" />
        <div className="max-h-[45vh] divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200">
          {list.isLoading ? (
            <div className="grid place-items-center py-10"><Spinner /></div>
          ) : !list.data?.length ? (
            <p className="p-6 text-center text-sm text-stone-400">No one yet.</p>
          ) : (
            list.data.map((s) => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-stone-800">{s.email}</span>
                <span className="text-xs text-stone-400">{s.reason === "unsubscribed" ? "Unsubscribed" : "Blocked by team"} · {relTime(s.created_at)}</span>
                {s.reason === "manual" ? (
                  <button className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-rose-600" aria-label={`Remove ${s.email}`}
                    onClick={() => del.mutate(s.id, { onError: (e) => toast.error(errorMessage(e)) })}>
                    <X className="size-4" />
                  </button>
                ) : (
                  <span className="w-6" title="Only they can opt back in" />
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
