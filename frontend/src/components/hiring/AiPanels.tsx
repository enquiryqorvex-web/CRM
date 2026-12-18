/* AI Recruitment pieces: score chip + score card, screening card, bulk resume import, AI insights tab, agency clients. */
import { useRef, useState } from "react";
import {
  AlarmClock, BadgeCheck, Bot, Building2, CheckCircle2, CircleAlert, ClipboardList, Clock3, Copy, FileStack, Gauge, Mail,
  MessageCircle, Pencil, Plus, RefreshCw, ScanSearch, ShieldCheck, Trash2, Upload, UserCheck, Wallet,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { EmptyState, Modal, PageLoader, StatTile } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cn, dateTime } from "@/lib/format";
import {
  HSTAGE, SOURCE_LABEL, VERDICT, money, useAiDashboard, useHiringAction, useRecruitClients, verdictOf,
  type AiStatus, type AppDetail, type ImportResult, type Job, type RecruitClientT, type Verdict,
} from "@/lib/hiring";
import { useUsers } from "@/lib/queries";

// ---------------------------------------------------------------- score chip (board cards, lists)
export function AiChip({ score, status, className }: { score: number | null; status?: AiStatus | null; className?: string }) {
  if (score == null) {
    if (status === "pending") return <span className={cn("rounded-md bg-stone-100 px-1.5 py-0.5 font-semibold text-stone-500", className)} title="AI is scoring">AI …</span>;
    return null;
  }
  const v = verdictOf(score);
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-bold tabular-nums ring-1 ring-inset", VERDICT[v].pill, className)}
      title={`AI match: ${VERDICT[v].label}`}>
      <Gauge className="size-3" /> {score}
    </span>
  );
}

// ---------------------------------------------------------------- AI score card (drawer)
export function AiScoreCard({ app }: { app: AppDetail }) {
  const act = useHiringAction();
  const ai = app.ai;
  if (!ai) return null;
  async function rescore() {
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${app.id}/ai-score` });
      toast.success("Scored again");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const v: Verdict | null = ai.score != null ? verdictOf(ai.score) : null;
  return (
    <section className="rounded-2xl bg-white p-4 ring-1 ring-stone-200" aria-label="AI resume score">
      <div className="flex items-start gap-4">
        {ai.score != null && v ? (
          <div className="grid size-16 shrink-0 place-items-center rounded-2xl bg-stone-50 ring-1 ring-stone-200">
            <div className="text-center">
              <p className="text-2xl font-bold tabular-nums leading-none text-stone-900">{ai.score}</p>
              <p className="mt-0.5 text-[10px] font-semibold text-stone-400">/ 100</p>
            </div>
          </div>
        ) : (
          <div className="grid size-16 shrink-0 place-items-center rounded-2xl bg-stone-50 text-stone-400 ring-1 ring-stone-200"><ScanSearch className="size-6" /></div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-bold uppercase tracking-wide text-stone-400">AI resume match</p>
            {v && <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", VERDICT[v].pill)}>{VERDICT[v].label}</span>}
            {ai.engine === "basic" && <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-500" title="No AI key set: skills keyword match">Basic match</span>}
          </div>
          <p className="mt-1 text-sm text-stone-700">
            {ai.status === "pending" ? "AI is reading the profile. It shows up here in a minute."
              : ai.reason || (ai.status == null ? "Not scored yet." : "")}
          </p>
          {ai.scored_at && <p className="mt-0.5 text-[11px] text-stone-400">Scored {dateTime(ai.scored_at)}</p>}
        </div>
        {app.access !== "panel" && (
          <button className="btn-ghost shrink-0 px-2.5 py-1.5 text-xs" onClick={rescore} disabled={act.isPending}>
            <RefreshCw className={cn("size-3.5", act.isPending && "animate-spin")} /> {ai.score == null ? "Score now" : "Re-score"}
          </button>
        )}
      </div>
      {(ai.strengths?.length || ai.gaps?.length) ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <ul className="space-y-1.5">
            {(ai.strengths ?? []).map((s) => <li key={s} className="flex gap-1.5 text-xs text-stone-700"><CheckCircle2 className="mt-px size-3.5 shrink-0 text-emerald-600" />{s}</li>)}
          </ul>
          <ul className="space-y-1.5">
            {(ai.gaps ?? []).map((s) => <li key={s} className="flex gap-1.5 text-xs text-stone-700"><CircleAlert className="mt-px size-3.5 shrink-0 text-amber-600" />{s}</li>)}
          </ul>
        </div>
      ) : null}
      {(ai.matched_skills?.length || ai.missing_skills?.length) ? (
        <div className="mt-3 flex flex-wrap gap-1">
          {(ai.matched_skills ?? []).map((s) => <span key={s} className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">{s}</span>)}
          {(ai.missing_skills ?? []).map((s) => <span key={s} className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] text-stone-500 line-through decoration-stone-300">{s}</span>)}
        </div>
      ) : null}
      <p className="mt-3 flex items-center gap-1.5 text-[11px] text-stone-400">
        <ShieldCheck className="size-3.5" /> Advice only. Age, gender, religion, caste, marital status and photos are ignored. You decide.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- screening card (drawer)
export function ScreeningCard({ app }: { app: AppDetail }) {
  const act = useHiringAction();
  const [open, setOpen] = useState(false);
  const s = app.screening;
  if (!s) return null;
  const closed = ["hired", "rejected", "withdrawn"].includes(app.stage);
  async function send(how: "copy" | "whatsapp" | "email") {
    try {
      const r = (await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${app.id}/screening-link`, body: { email: how === "email" } })) as {
        url: string; whatsapp: string | null; message: string; email: { ok: boolean; error?: string } | null };
      if (how === "copy") {
        await navigator.clipboard.writeText(r.message).catch(() => {});
        toast.success("Message with the link copied", { description: "Paste it in WhatsApp or SMS." });
      } else if (how === "whatsapp") {
        if (r.whatsapp) window.open(r.whatsapp, "_blank", "noopener");
        else toast.error("No phone number for this candidate");
      } else if (r.email?.ok) toast.success("Screening questions emailed");
      else toast.warning("Link ready, but not emailed", { description: r.email?.error });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <section className="rounded-2xl bg-white p-4 ring-1 ring-stone-200" aria-label="Screening questions">
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardList className="size-4 text-stone-400" />
        <p className="text-xs font-bold uppercase tracking-wide text-stone-400">Screening questions</p>
        {s.done_at && s.score != null && (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", VERDICT[verdictOf(s.score)].pill)}>Fit {s.score}/100</span>
        )}
        <span className="ml-auto text-[11px] text-stone-400">
          {s.done_at ? `Answered ${dateTime(s.done_at)}` : s.sent_at ? `Sent ${dateTime(s.sent_at)} · waiting` : "Replaces the first screening call"}
        </span>
      </div>
      {s.done_at ? (
        <>
          {s.summary && <p className="mt-2 text-sm text-stone-700">{s.summary}</p>}
          {s.flags.length > 0 && (
            <ul className="mt-2 space-y-1">{s.flags.map((f) => <li key={f} className="flex gap-1.5 text-xs text-amber-800"><CircleAlert className="mt-px size-3.5 shrink-0" />{f}</li>)}</ul>
          )}
          <button className="mt-2 text-xs font-semibold text-brand-700 hover:underline" onClick={() => setOpen(!open)}>{open ? "Hide answers" : `See all ${s.answers.length} answers`}</button>
          {open && (
            <dl className="mt-2 divide-y divide-stone-100 rounded-xl bg-stone-50 px-3 text-xs">
              {s.answers.map((x) => (
                <div key={x.id} className="grid gap-1 py-2 sm:grid-cols-[1fr_1fr]">
                  <dt className="text-stone-500">{x.question}</dt><dd className="font-semibold text-stone-800">{x.answer || "—"}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      ) : !closed && app.access !== "panel" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="mr-auto text-xs text-stone-500">Salary, notice, city and the job's own questions. They answer on their phone; the record fills itself.</p>
          <button className="btn-outline px-2.5 py-1.5 text-xs" disabled={act.isPending} onClick={() => send("whatsapp")}><MessageCircle className="size-3.5" /> WhatsApp</button>
          {app.candidate.email && <button className="btn-outline px-2.5 py-1.5 text-xs" disabled={act.isPending} onClick={() => send("email")}><Mail className="size-3.5" /> Email</button>}
          <button className="btn-ghost px-2.5 py-1.5 text-xs" disabled={act.isPending} onClick={() => send("copy")}><Copy className="size-3.5" /> Copy</button>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- bulk resume import
const STATUS_TEXT: Record<ImportResult["status"], string> = { created: "Added", existing: "Matched an existing person", already: "Already in this job", failed: "Skipped" };

export function BulkImportModal({ jobs, jobId, onClose, onOpen }: { jobs: Job[]; jobId?: number; onClose: () => void; onOpen: (id: number) => void }) {
  const users = useUsers();
  const qc = useQueryClient();
  const openJobs = jobs.filter((j) => j.status !== "closed");
  const [job, setJob] = useState<number | "">(jobId && openJobs.some((j) => j.id === jobId) ? jobId : openJobs[0]?.id ?? "");
  const [owner, setOwner] = useState<number | "">("");
  const [source, setSource] = useState("job_portal");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const add = (list: FileList | null) => {
    if (!list) return;
    const ok = Array.from(list).filter((f) => /\.(pdf|docx?|zip)$/i.test(f.name));
    if (ok.length < list.length) toast.warning("Only PDF, Word or ZIP files are taken");
    setFiles((cur) => [...cur, ...ok].slice(0, 30));
  };

  async function upload() {
    if (!job || !files.length) return;
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    if (owner) fd.append("owner_id", String(owner));
    fd.append("source", source);
    setBusy(true);
    setProgress(0);
    try {
      const r = await api.post<{ results: ImportResult[]; created: number; existing: number }>(`/api/hiring/jobs/${job}/import`, fd, {
        timeout: 10 * 60_000, onUploadProgress: (e) => e.total && setProgress(Math.round((100 * e.loaded) / e.total)),
      });
      setResults([...r.data.results].sort((a, b) => (b.score ?? -1) - (a.score ?? -1)));
      qc.invalidateQueries({ queryKey: ["hiring"] });
      toast.success(`${r.data.created + r.data.existing} candidate(s) added`);
    } catch (err) {
      toast.error(errorMessage(err, "Import failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title="Import resumes" width="max-w-2xl">
      {results ? (
        <div className="space-y-4">
          <div className="max-h-[55vh] overflow-y-auto rounded-xl ring-1 ring-stone-200">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-400">
                <tr><th className="px-3 py-2 font-semibold">Resume</th><th className="px-3 py-2 font-semibold">Result</th><th className="px-3 py-2 font-semibold">AI match</th></tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {results.map((r, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2">
                      {r.application_id ? <button className="font-semibold text-stone-900 hover:text-brand-700" onClick={() => onOpen(r.application_id!)}>{r.name}</button>
                        : <span className="font-semibold text-stone-700">{r.name || "—"}</span>}
                      <p className="truncate text-[11px] text-stone-400">{r.file}</p>
                    </td>
                    <td className={cn("px-3 py-2 text-xs", r.status === "failed" ? "text-rose-700" : "text-stone-600")}>{STATUS_TEXT[r.status]}{r.error ? `: ${r.error}` : ""}</td>
                    <td className="px-3 py-2 text-xs">{r.score != null ? <AiChip score={r.score} /> : r.application_id ? <span className="text-stone-400">Scoring…</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-outline" onClick={() => { setResults(null); setFiles([]); }}>Import more</button>
            <button className="btn-primary" onClick={onClose}>Done</button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="bi-job">Job</label>
              <select id="bi-job" className="input" value={job} onChange={(e) => setJob(e.target.value ? Number(e.target.value) : "")}>
                {!openJobs.length && <option value="">No open jobs</option>}
                {openJobs.map((j) => <option key={j.id} value={j.id}>{j.title} ({j.code})</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="bi-owner">Who calls them</label>
              <select id="bi-owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : "")}>
                <option value="">Nobody yet</option>
                {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="bi-src">Came from</label>
              <select id="bi-src" className="input" value={source} onChange={(e) => setSource(e.target.value)}>
                {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          </div>
          <button type="button" onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}
            className={cn("flex w-full flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-6 py-8 text-center transition",
              drag ? "border-brand-400 bg-brand-50" : "border-stone-300 bg-stone-50 hover:border-stone-400")}>
            <Upload className="size-7 text-stone-400" />
            <span className="text-sm font-semibold text-stone-800">Drop resumes here or click to pick</span>
            <span className="text-xs text-stone-500">PDF or Word, or one ZIP from Naukri / your email. Up to 30 at a time, 5 MB each.</span>
          </button>
          <input ref={input} type="file" multiple accept=".pdf,.doc,.docx,.zip" className="hidden" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          {files.length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">
              {files.map((f, i) => (
                <li key={i} className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-stone-200">
                  <FileStack className="size-3.5 text-stone-400" /><span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="text-stone-400">{Math.ceil(f.size / 1024)} KB</span>
                  <button className="btn-ghost p-1" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Trash2 className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
          <p className="flex items-start gap-1.5 text-xs text-stone-500">
            <Bot className="mt-px size-3.5 shrink-0" /> AI reads each resume, fills name, phone, email, experience and skills, matches people already in your database,
            adds them to the job and scores them. Nobody is rejected automatically.
          </p>
          <div className="flex items-center justify-end gap-2">
            {busy && <span className="mr-auto text-xs text-stone-500">{progress < 100 ? `Uploading ${progress}%` : "AI is reading the resumes…"}</span>}
            <button className="btn-outline" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn-primary" onClick={upload} disabled={busy || !job || !files.length}>
              <Upload className="size-4" /> Import {files.length || ""} resume{files.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- AI insights tab
const BUCKETS: { key: Verdict | "unscored"; label: string; color: string }[] = [
  { key: "strong", label: "Strong (80+)", color: VERDICT.strong.bar },
  { key: "good", label: "Good (60–79)", color: VERDICT.good.bar },
  { key: "maybe", label: "Maybe (40–59)", color: VERDICT.maybe.bar },
  { key: "weak", label: "Weak (<40)", color: VERDICT.weak.bar },
  { key: "unscored", label: "Not scored", color: "bg-stone-200" },
];

export function AiInsights({ open }: { open: (id: number) => void }) {
  const [days, setDays] = useState(30);
  const { data: d, isLoading } = useAiDashboard(days);
  if (isLoading || !d) return <PageLoader />;
  const total = Object.values(d.buckets).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {[7, 30, 90].map((n) => (
          <button key={n} className={cn("chip", days === n ? "border-ink-900 bg-ink-900 text-white" : "border-stone-200 bg-white text-stone-600")} onClick={() => setDays(n)}>
            Last {n} days
          </button>
        ))}
        {!d.ai_ready && <span className="ml-auto rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">AI key not set: using basic keyword match</span>}
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Hours saved" value={d.hours_saved} tone="text-emerald-700" icon={<Clock3 />}
          hint={`${d.settings.minutes_per_resume} min a resume, ${d.settings.minutes_per_screen_call} min a call`} />
        <StatTile label="Resumes scored" value={d.resumes_scored} icon={<ScanSearch />} hint={d.imported ? `${d.imported} from bulk import` : "Read and matched by AI"} />
        <StatTile label="Screenings answered" value={d.screenings_done} icon={<ClipboardList />} hint={d.screening_waiting ? `${d.screening_waiting} still waiting` : "Calls you didn't have to make"} />
        <StatTile label="Reminders sent" value={d.reminders_sent} icon={<AlarmClock />} hint={d.noshow_followups ? `${d.noshow_followups} missed-interview follow-ups` : "24 h and 2 h before"} />
      </div>
      <div className="grid gap-5 lg:grid-cols-5">
        <div className="card p-5 lg:col-span-2">
          <p className="text-sm font-bold text-stone-900">Open candidates by AI match</p>
          <p className="text-xs text-stone-500">{total} in progress</p>
          {total > 0 && (
            <div className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={BUCKETS.map((b) => `${b.label}: ${d.buckets[b.key]}`).join(", ")}>
              {BUCKETS.filter((b) => d.buckets[b.key] > 0).map((b) => (
                <div key={b.key} className={cn("h-full first:rounded-l-full last:rounded-r-full", b.color)} style={{ width: `${(100 * d.buckets[b.key]) / total}%` }}
                  title={`${b.label}: ${d.buckets[b.key]}`} />
              ))}
            </div>
          )}
          <ul className="mt-4 space-y-2 text-sm">
            {BUCKETS.map((b) => (
              <li key={b.key} className="flex items-center gap-2">
                <span className={cn("size-2.5 rounded-sm", b.color)} /><span className="flex-1 text-stone-600">{b.label}</span>
                <span className="font-semibold tabular-nums text-stone-900">{d.buckets[b.key]}</span>
              </li>
            ))}
          </ul>
          <div className="mt-5 grid grid-cols-3 gap-2 border-t border-stone-100 pt-4 text-center">
            <div><p className="text-lg font-bold tabular-nums text-stone-900">{d.waiting_for_ai}</p><p className="text-[11px] text-stone-500">Waiting for AI</p></div>
            <div><p className="text-lg font-bold tabular-nums text-stone-900">{d.interviews_next_24h}</p><p className="text-[11px] text-stone-500">Interviews in 24 h</p></div>
            <div><p className="text-lg font-bold tabular-nums text-stone-900">₹{d.ai_spend.toLocaleString("en-IN")}</p><p className="text-[11px] text-stone-500">AI spend</p></div>
          </div>
        </div>
        <div className="card p-5 lg:col-span-3">
          <p className="text-sm font-bold text-stone-900">Call these first</p>
          <p className="text-xs text-stone-500">Best AI matches still in New, Screening or Shortlisted.</p>
          {!d.top.length ? (
            <EmptyState icon={<UserCheck className="size-7" />} title="No scored candidates yet" hint="Import resumes or add candidates to a job." />
          ) : (
            <ol className="mt-3 divide-y divide-stone-100">
              {d.top.map((t, i) => (
                <li key={t.id} className="flex items-center gap-3 py-2.5">
                  <span className="w-4 text-xs font-bold tabular-nums text-stone-400">{i + 1}</span>
                  <button className="min-w-0 flex-1 text-left" onClick={() => open(t.id)}>
                    <p className="truncate text-sm font-semibold text-stone-900 hover:text-brand-700">{t.name}</p>
                    <p className="truncate text-xs text-stone-500">{t.job} · {HSTAGE[t.stage].label}{t.screen_score != null ? ` · screening ${t.screen_score}` : ""}</p>
                  </button>
                  <AiChip score={t.score} className="text-xs" />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-stone-400"><Wallet className="size-3.5" /> Hours saved = resumes × {d.settings.minutes_per_resume} min + screenings × {d.settings.minutes_per_screen_call} min + 3 min per reminder or import. Change the minutes in settings.</p>
    </div>
  );
}

// ---------------------------------------------------------------- agency clients
function ClientModal({ client, onClose }: { client?: RecruitClientT; onClose: () => void }) {
  const act = useHiringAction();
  const [f, setF] = useState({
    name: client?.name ?? "", contact_name: client?.contact_name ?? "", email: client?.email ?? "", phone: client?.phone ?? "",
    fee_percent: client?.fee_percent?.toString() ?? "", notes: client?.notes ?? "", active: client?.active ?? true,
  });
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = { ...f, contact_name: f.contact_name || null, email: f.email || null, phone: f.phone || null, notes: f.notes || null,
      fee_percent: f.fee_percent.trim() ? Number(f.fee_percent) : null };
    try {
      await act.mutateAsync(client ? { method: "put", url: `/api/hiring/clients/${client.id}`, body } : { method: "post", url: "/api/hiring/clients", body });
      toast.success(client ? "Client saved" : `${f.name} added`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open onClose={onClose} title={client ? `Edit ${client.name}` : "New client"} width="max-w-lg">
      <form onSubmit={save} className="space-y-3">
        <div><label className="label" htmlFor="cl-name">Company name</label><input id="cl-name" className="input" required minLength={2} maxLength={150} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="cl-contact">Contact person</label><input id="cl-contact" className="input" maxLength={150} value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} /></div>
          <div><label className="label" htmlFor="cl-fee">Placement fee (% of yearly CTC)</label><input id="cl-fee" className="input" inputMode="decimal" value={f.fee_percent} onChange={(e) => setF({ ...f, fee_percent: e.target.value })} placeholder="8.33" /></div>
          <div><label className="label" htmlFor="cl-email">Email</label><input id="cl-email" type="email" className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div><label className="label" htmlFor="cl-phone">Phone</label><input id="cl-phone" className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        </div>
        <div><label className="label" htmlFor="cl-notes">Notes</label><textarea id="cl-notes" className="input min-h-16" maxLength={3000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        {client && <label className="flex items-center gap-2 text-sm text-stone-700"><input type="checkbox" className="accent-brand-600" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active client</label>}
        <div className="flex justify-end gap-2"><button type="button" className="btn-outline" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={act.isPending}>Save</button></div>
      </form>
    </Modal>
  );
}

export function ClientsTab({ onJobs }: { onJobs: (clientId: number) => void }) {
  const { data, isLoading } = useRecruitClients();
  const act = useHiringAction();
  const [edit, setEdit] = useState<RecruitClientT | "new" | null>(null);
  async function remove(c: RecruitClientT) {
    if (!window.confirm(`Delete ${c.name}?`)) return;
    try {
      await act.mutateAsync({ method: "delete", url: `/api/hiring/clients/${c.id}` });
      toast.success("Client deleted");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  if (isLoading || !data) return <PageLoader />;
  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-stone-500">Companies you hire for. Link each job to a client to see placements and fees per client.</p>
        <button className="btn-primary" onClick={() => setEdit("new")}><Plus className="size-4" /> New client</button>
      </div>
      {!data.length ? (
        <div className="card"><EmptyState icon={<Building2 className="size-7" />} title="No clients yet" hint="Add the companies you recruit for." /></div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {data.map((c) => (
            <div key={c.id} className={cn("card flex flex-col p-5", !c.active && "opacity-60")}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-lg font-bold text-stone-900">{c.name}</h3>
                  <p className="truncate text-xs text-stone-500">{[c.contact_name, c.phone, c.email].filter(Boolean).join(" · ") || "No contact saved"}</p>
                </div>
                {c.fee_percent != null && <span className="shrink-0 rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-bold text-stone-600">{c.fee_percent}% fee</span>}
              </div>
              <div className="my-4 grid grid-cols-4 gap-2 rounded-xl bg-stone-50 p-3 text-center">
                {([["Open jobs", c.open_jobs], ["In pipeline", c.in_pipeline], ["Placed", c.placements], ["Fees", c.fees != null ? money(c.fees) : "—"]] as const).map(([k, v]) => (
                  <div key={k} className="min-w-0"><p className="truncate text-base font-bold tabular-nums text-stone-900">{v}</p><p className="truncate text-[10px] text-stone-400">{k}</p></div>
                ))}
              </div>
              <div className="mt-auto flex flex-wrap gap-2">
                <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => onJobs(c.id)}><BadgeCheck className="size-3.5" /> Jobs ({c.jobs})</button>
                <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setEdit(c)}><Pencil className="size-3.5" /> Edit</button>
                {!c.jobs && <button className="btn-ghost px-3 py-1.5 text-xs text-rose-700" onClick={() => remove(c)}><Trash2 className="size-3.5" /> Delete</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && <ClientModal client={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

