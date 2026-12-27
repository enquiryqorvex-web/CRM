/* One candidate in one job: next step, stage, interviews & scorecards, calls, notes and the timeline. Slides in from the right. */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  ArrowRight, Ban, CalendarClock, CalendarPlus, CheckCircle2, Clock3, Download, ExternalLink, FileText, Lightbulb, Link2, Mail, MessageSquareText,
  Pencil, Phone, PhoneCall, UserPlus, UserX, X,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, Modal } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, fromLocalInput, phoneDisplay, relTime, toLocalInput } from "@/lib/format";
import {
  HSTAGE, HSTAGES, MODE_LABEL, RESULT_LABEL, RESULT_PILL, SOURCE_LABEL, money, openResume, useApplication, useHiringAction, useHiringMeta,
  type AppDetail, type CallOutcome, type HStage, type InterviewT, type Round,
} from "@/lib/hiring";
import { useUsers } from "@/lib/queries";
import { AiScoreCard, ScreeningCard } from "./AiPanels";
import { CandidateModal } from "./CandidateModal";
import { ScheduleModal, reportEmails } from "./ScheduleModal";
import { ScorecardModal, Stars } from "./ScorecardModal";

export function StagePillH({ stage }: { stage: HStage }) {
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ring-inset", HSTAGE[stage].pill)}>
    <span className={cn("size-1.5 rounded-full", HSTAGE[stage].dot)} />{HSTAGE[stage].label}</span>;
}

export function RejectModal({ app, preset, onClose }: { app: AppDetail; preset?: string; onClose: () => void }) {
  const meta = useHiringMeta();
  const act = useHiringAction();
  const [reason, setReason] = useState(preset ?? "");
  const [extra, setExtra] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason) return toast.error("Pick a reason");
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${app.id}/stage`, body: { stage: "rejected", reason: extra.trim() ? `${reason}: ${extra.trim()}` : reason } });
      toast.success(`${app.candidate.name} moved to Rejected`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open onClose={onClose} title={`Reject ${app.candidate.name}?`}>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {meta.data?.reject_reasons.map((r) => (
            <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
              className={cn("chip", reason === r ? "border-rose-600 bg-rose-600 text-white" : "border-stone-200 bg-white text-stone-700 hover:border-stone-300")}>{r}</button>
          ))}
        </div>
        <textarea className="input min-h-16" maxLength={200} placeholder="Anything else (optional)" aria-label="More detail" value={extra} onChange={(e) => setExtra(e.target.value)} />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary bg-rose-600" disabled={act.isPending}>Reject</button>
        </div>
      </form>
    </Modal>
  );
}

function CallBox({ app }: { app: AppDetail }) {
  const meta = useHiringMeta();
  const act = useHiringAction();
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [note, setNote] = useState("");
  const [when, setWhen] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(11, 0, 0, 0);
    return toLocalInput(d);
  });
  async function save() {
    if (!outcome) return toast.error("How did the call go?");
    try {
      const r = await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${app.id}/calls`,
        body: { outcome, note: note.trim() || null, next_call_at: outcome === "call_back" ? fromLocalInput(when) : null } });
      toast.success(r.stage !== app.stage ? `Call saved · moved to ${HSTAGE[r.stage as HStage].label}` : "Call saved");
      setOutcome(null);
      setNote("");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {meta.data?.call_outcomes.map((o) => (
          <button key={o.key} type="button" onClick={() => setOutcome(o.key)} aria-pressed={outcome === o.key}
            className={cn("chip", outcome === o.key ? (o.connected ? "border-brand-600 bg-brand-600 text-white" : "border-stone-700 bg-stone-700 text-white") : "border-stone-200 bg-white text-stone-700 hover:border-stone-300")}>
            {o.label}
          </button>
        ))}
      </div>
      {outcome === "call_back" && <input type="datetime-local" className="input w-auto" aria-label="Call back at" value={when} onChange={(e) => setWhen(e.target.value)} />}
      {outcome && ["no_answer", "busy", "switched_off"].includes(outcome) && <p className="text-xs text-stone-500">We'll remind you to try again in 2 hours.</p>}
      {outcome === "not_interested" && <p className="text-xs text-rose-600">This moves them to Rejected.</p>}
      <div className="flex gap-2">
        <input className="input flex-1" placeholder="What did they say? (optional)" aria-label="Call note" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        <button type="button" className="btn-primary" disabled={act.isPending || !outcome} onClick={save}>Save</button>
      </div>
    </div>
  );
}

function InterviewRow({ iv, app, onScore, onEdit }: { iv: InterviewT; app: AppDetail; onScore: () => void; onEdit: () => void }) {
  const act = useHiringAction();
  const [confirm, setConfirm] = useState<"cancel" | "no_show" | null>(null);
  const started = new Date(iv.starts_at) <= new Date();
  const canManage = app.access !== "panel" && iv.status === "scheduled";
  async function run(kind: "cancel" | "no_show") {
    try {
      const r = await act.mutateAsync({ method: "post", url: `/api/hiring/interviews/${iv.id}/cancel`, body: { no_show: kind === "no_show" } });
      toast.success(kind === "no_show" ? "Marked as no-show" : "Interview cancelled");
      reportEmails(r.emails);
      setConfirm(null);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function close(result: "pass" | "hold" | "fail") {
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/interviews/${iv.id}/complete`, body: { result } });
      toast.success("Round closed");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className={cn("rounded-xl p-3 ring-1", iv.status === "scheduled" ? "bg-white ring-stone-200" : "bg-stone-50 ring-stone-200/60")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold text-stone-900">{iv.name}</p>
          <p className={cn("text-xs", iv.status === "cancelled" ? "text-stone-400 line-through" : "text-stone-500")}>{iv.when} · {MODE_LABEL[iv.mode]}</p>
          {iv.location && iv.status === "scheduled" && (
            /^https?:\/\//.test(iv.location)
              ? <a href={iv.location} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">Join link <ExternalLink className="size-3" /></a>
              : <p className="mt-0.5 text-xs text-stone-500">{iv.location}</p>
          )}
        </div>
        {iv.result ? <span className={cn("rounded-full px-2 py-0.5 text-xs font-bold ring-1 ring-inset", RESULT_PILL[iv.result])}>{RESULT_LABEL[iv.result]}</span>
          : iv.status === "cancelled" ? <span className="text-xs font-semibold text-stone-400">Cancelled</span>
          : iv.status === "no_show" ? <span className="text-xs font-semibold text-rose-600">No-show</span>
          : started ? <span className="text-xs font-semibold text-amber-700">Waiting for scorecards</span>
          : <span className="text-xs font-semibold text-brand-700">Upcoming</span>}
      </div>
      <div className="mt-2 space-y-1.5">
        {iv.panel.map((p) => (
          <div key={p.user_id} className="flex items-start gap-2 text-xs">
            <Avatar name={p.name} size="sm" className="size-5 text-[9px]" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold text-stone-700">{p.name}</span>
                {p.submitted ? (
                  p.result ? <><span className={cn("rounded-full px-1.5 py-px text-[10px] font-bold ring-1 ring-inset", RESULT_PILL[p.result])}>{RESULT_LABEL[p.result]}</span>
                    {p.rating && <Stars label={`${p.name}'s rating`} value={p.rating} size="size-3" />}</>
                    : <span className="flex items-center gap-1 text-emerald-700"><CheckCircle2 className="size-3" /> submitted (hidden until you submit)</span>
                ) : iv.status === "scheduled" && <span className="text-stone-400">{started ? "not in yet" : ""}</span>}
              </div>
              {p.feedback && <p className="mt-0.5 whitespace-pre-line text-stone-600">{p.feedback}</p>}
            </div>
          </div>
        ))}
      </div>
      {(iv.mine || canManage) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {iv.mine && iv.status === "scheduled" && started && (
            <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={onScore}><Star16 /> {iv.my_submitted ? "Edit my scorecard" : "Fill my scorecard"}</button>
          )}
          {canManage && !started && <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={onEdit}><Pencil className="size-3.5" /> Change</button>}
          {canManage && !started && <button type="button" className="btn-ghost px-3 py-1.5 text-xs text-rose-600" onClick={() => setConfirm("cancel")}><Ban className="size-3.5" /> Cancel</button>}
          {canManage && started && <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setConfirm("no_show")}><UserX className="size-3.5" /> Didn't turn up</button>}
          {canManage && started && app.access === "recruiter" && iv.panel.some((p) => !p.submitted) && (
            <select className="input w-auto py-1 text-xs" aria-label="Close the round without every scorecard" value="" onChange={(e) => e.target.value && close(e.target.value as "pass")}>
              <option value="">Close round as…</option>
              <option value="pass">Pass</option><option value="hold">On hold</option><option value="fail">Fail</option>
            </select>
          )}
        </div>
      )}
      {confirm && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-rose-50 p-2 text-xs text-rose-800">
          {confirm === "cancel" ? "Cancel this interview and tell everyone?" : "Mark that the candidate didn't turn up?"}
          <button type="button" className="btn-outline px-2 py-1 text-xs" onClick={() => setConfirm(null)}>Keep</button>
          <button type="button" className="btn-primary bg-rose-600 px-2 py-1 text-xs" onClick={() => run(confirm)} disabled={act.isPending}>Yes</button>
        </div>
      )}
    </div>
  );
}

const Star16 = () => <CheckCircle2 className="size-3.5" />;

export function ApplicationDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: a, isLoading } = useApplication(id);
  const { user } = useAuth();
  const users = useUsers();
  const act = useHiringAction();
  const [schedule, setSchedule] = useState<{ suggest?: Round | null; existing?: InterviewT } | null>(null);
  const [score, setScore] = useState<InterviewT | null>(null);
  const [reject, setReject] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<"call" | "note">("call");

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !schedule && !score && reject === null && !edit && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, schedule, score, reject, edit]);

  async function stage(s: HStage) {
    if (!a) return;
    if (s === "rejected") return setReject("");
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${a.id}/stage`, body: { stage: s } });
      toast.success(`${a.candidate.name} → ${HSTAGE[s].label}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function patch(body: object, msg: string) {
    try {
      await act.mutateAsync({ method: "patch", url: `/api/hiring/applications/${id}`, body });
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function addNote() {
    if (!note.trim()) return;
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${id}/notes`, body: { text: note.trim() } });
      setNote("");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const c = a?.candidate;
  const canAct = a && a.access !== "panel";
  const closed = a && ["hired", "rejected", "withdrawn"].includes(a.stage);
  const step = a?.next_step;
  const stepAction = step && canAct && (
    step.kind === "schedule" ? <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => setSchedule({ suggest: step.round })}><CalendarPlus className="size-3.5" /> Book it</button>
    : step.kind === "reschedule" || step.kind === "decide" ? <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => setSchedule({})}><CalendarPlus className="size-3.5" /> Book a round</button>
    : step.kind === "offer" && a.access === "recruiter" ? <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => stage("offered")}>Move to Offered <ArrowRight className="size-3.5" /></button>
    : step.kind === "hire" && a.access === "recruiter" ? <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => stage("hired")}>Mark hired <ArrowRight className="size-3.5" /></button>
    : step.kind === "reject" ? <button className="btn-outline px-3 py-1.5 text-xs text-rose-700" onClick={() => setReject(step.reason ?? "")}>Reject</button>
    : null);
  const questionsFor = (iv: InterviewT) => a?.job.rounds.find((r) => r.name.trim().toLowerCase() === iv.name.trim().toLowerCase())?.questions ?? [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label={c ? `${c.name}, ${a?.job.title}` : "Candidate"}>
      <button className="absolute inset-0 bg-ink-950/30 backdrop-blur-[2px]" aria-label="Close" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-2xl flex-col overflow-hidden bg-paper shadow-2xl animate-fade-in">
        {isLoading || !a || !c ? <div className="m-6 h-40 animate-pulse rounded-2xl bg-stone-100" /> : (
          <>
            <div className="border-b border-stone-200 bg-white px-6 py-5">
              <div className="flex items-start gap-4">
                <Avatar name={c.name} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-xl font-bold text-stone-900">{c.name}</h2>
                  <p className="truncate text-sm text-stone-500">{[c.current_title, c.current_company].filter(Boolean).join(" at ") || "—"}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-500">
                    <span className="font-semibold text-stone-700">{a.job.title}</span><span>{a.job.code}</span><StagePillH stage={a.stage} />
                    {a.reject_reason && <span className="text-rose-600">{a.reject_reason}</span>}
                    {a.site && <span className="chip border-brand-200 bg-brand-50 text-brand-800">Applied on {a.site}</span>}
                  </p>
                </div>
                <button className="btn-ghost p-2" onClick={onClose} aria-label="Close"><X className="size-5" /></button>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {c.phone && <a className="btn-outline px-3 py-1.5 text-xs" href={`tel:${c.phone}`}><Phone className="size-3.5" /> {phoneDisplay(c.phone)}</a>}
                {c.email && <a className="btn-outline px-3 py-1.5 text-xs" href={`mailto:${c.email}`}><Mail className="size-3.5" /> Email</a>}
                {a.stage === "hired" && (
                  <Link
                    to={`/team?${new URLSearchParams({
                      onboardName: c.name,
                      ...(c.email ? { onboardEmail: c.email } : {}),
                      ...(c.phone ? { onboardPhone: c.phone } : {}),
                    }).toString()}`}
                    onClick={onClose}
                    className="btn-primary px-3 py-1.5 text-xs"
                  >
                    <UserPlus className="size-3.5" /> Onboard to Team
                  </Link>
                )}
                {c.has_resume && <>
                  <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => openResume(c.id).catch(() => toast.error("Couldn't open the resume"))}><FileText className="size-3.5" /> Resume</button>
                  <button className="btn-ghost px-2 py-1.5 text-xs" aria-label="Download resume" onClick={() => openResume(c.id, true)}><Download className="size-3.5" /></button>
                </>}
                {c.linkedin_url && <a className="btn-ghost px-3 py-1.5 text-xs" href={c.linkedin_url} target="_blank" rel="noreferrer"><Link2 className="size-3.5" /> LinkedIn</a>}
                {canAct && <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setEdit(true)}><Pencil className="size-3.5" /> Edit</button>}
              </div>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
              {step && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-brand-50 p-4 ring-1 ring-brand-100">
                  <p className="flex items-start gap-2 text-sm font-semibold text-brand-900">
                    <Lightbulb className="mt-0.5 size-4 shrink-0" />
                    <span>Next: {step.text}{step.at && ` · ${dateTime(step.at)}`}</span>
                  </p>
                  {stepAction}
                </div>
              )}

              <AiScoreCard app={a} />
              <ScreeningCard app={a} />

              {canAct && (
                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">Stage</p>
                  <div className="flex flex-wrap gap-1.5">
                    {HSTAGES.map((s) => {
                      const locked = a.access === "caller" && (!["new", "screening", "shortlisted", "rejected"].includes(s.key) || !["new", "screening", "shortlisted"].includes(a.stage));
                      return (
                        <button key={s.key} type="button" disabled={locked || s.key === a.stage || act.isPending} onClick={() => stage(s.key)}
                          className={cn("chip gap-1.5 disabled:cursor-default", s.key === a.stage ? cn(s.pill, "border-transparent ring-2") : locked ? "border-stone-100 bg-stone-50 text-stone-300" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}>
                          <span className={cn("size-1.5 rounded-full", s.dot)} />{s.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wide text-stone-400">Interviews</p>
                  {canAct && !closed && <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => setSchedule({})}><CalendarPlus className="size-3.5" /> Book interview</button>}
                </div>
                <div className="space-y-2">
                  {a.interviews.map((iv) => <InterviewRow key={iv.id} iv={iv} app={a} onScore={() => setScore(iv)} onEdit={() => setSchedule({ existing: iv })} />)}
                  {!a.interviews.length && <p className="rounded-xl border border-dashed border-stone-300 p-4 text-center text-xs text-stone-500">No interviews yet.</p>}
                </div>
                {canAct && !closed && a.booking && <BookingLink id={a.id} b={a.booking} hasEmail={!!c.email} />}
                {a.job.rounds.length > 0 && (
                  <p className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-stone-400">
                    Plan: {a.job.rounds.map((r, i) => {
                      const done = a.interviews.some((iv) => iv.status === "completed" && iv.result === "pass" && iv.name.trim().toLowerCase() === r.name.trim().toLowerCase());
                      return <span key={i} className={cn(done && "font-semibold text-emerald-700")}>{done ? "✓ " : ""}{r.name}{i < a.job.rounds.length - 1 ? " →" : ""}</span>;
                    })}
                  </p>
                )}
              </div>

              {canAct && !closed && (
                <div className="rounded-2xl bg-white p-4 ring-1 ring-stone-200">
                  <div className="mb-3 flex gap-1">
                    {(["call", "note"] as const).map((t) => (
                      <button key={t} type="button" onClick={() => setTab(t)}
                        className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold", tab === t ? "bg-qorvex text-white" : "text-stone-600 hover:bg-stone-100")}>
                        {t === "call" ? <><PhoneCall className="size-3.5" /> Log a call</> : <><MessageSquareText className="size-3.5" /> Add a note</>}
                      </button>
                    ))}
                    {a.next_call_at && <span className={cn("ml-auto flex items-center gap-1 text-xs", new Date(a.next_call_at) < new Date() ? "font-semibold text-rose-600" : "text-stone-500")}>
                      <Clock3 className="size-3.5" /> Call {relTime(a.next_call_at)}</span>}
                  </div>
                  {tab === "call" ? <CallBox app={a} /> : (
                    <div className="flex gap-2">
                      <textarea className="input min-h-16 flex-1" placeholder="Anything the team should know" aria-label="Note" maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />
                      <button className="btn-primary self-end" onClick={addNote} disabled={!note.trim() || act.isPending}>Add</button>
                    </div>
                  )}
                </div>
              )}

              <div className="grid gap-3 rounded-2xl bg-white p-4 text-sm ring-1 ring-stone-200 sm:grid-cols-2">
                {[
                  ["Experience", c.experience_years != null ? `${c.experience_years} yrs` : "—"],
                  ["Notice period", c.notice_days != null ? `${c.notice_days} days` : "—"],
                  ...(a.access !== "panel" ? [["Current CTC", money(c.current_ctc)], ["Expected CTC", money(c.expected_ctc)]] : []),
                  ["Lives in", c.location ?? "—"],
                  ["Came from", `${SOURCE_LABEL[c.source] ?? c.source}${c.source_detail ? ` · ${c.source_detail}` : ""}`],
                ].map(([k, v]) => (
                  <div key={k}><p className="text-xs text-stone-400">{k}</p><p className="font-semibold text-stone-800">{v}</p></div>
                ))}
                {c.skills.length > 0 && (
                  <div className="sm:col-span-2"><p className="mb-1 text-xs text-stone-400">Skills</p>
                    <div className="flex flex-wrap gap-1">{c.skills.map((s) => <span key={s} className="rounded-md bg-stone-100 px-2 py-0.5 text-xs text-stone-700">{s}</span>)}</div></div>
                )}
                {canAct && (
                  <>
                    <div>
                      <p className="text-xs text-stone-400">Your gut feel</p>
                      <Stars label="Recruiter rating" value={a.rating ?? 0} onChange={(v) => patch({ rating: v }, "Rating saved")} />
                    </div>
                    <div>
                      <label className="text-xs text-stone-400" htmlFor="ad-owner">Who calls them</label>
                      {a.access === "recruiter" ? (
                        <select id="ad-owner" className="input mt-0.5 py-1.5 text-sm" value={a.owner_id ?? ""}
                          onChange={(e) => patch(e.target.value ? { owner_id: Number(e.target.value) } : { clear_owner: true }, "Reassigned")}>
                          <option value="">Nobody</option>
                          {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === user?.id ? " (me)" : ""}</option>)}
                        </select>
                      ) : <p className="font-semibold text-stone-800">{a.owner_name ?? "—"}</p>}
                    </div>
                  </>
                )}
                {a.other_jobs.length > 0 && (
                  <p className="text-xs text-stone-500 sm:col-span-2">Also in: {a.other_jobs.map((o) => `${o.job} (${HSTAGE[o.stage].label})`).join(", ")}</p>
                )}
                {c.notes && <p className="whitespace-pre-line text-xs text-stone-600 sm:col-span-2">{c.notes}</p>}
              </div>

              {a.activities.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">Timeline</p>
                  <ol className="space-y-2.5 border-l border-stone-200 pl-4">
                    {a.activities.map((x) => (
                      <li key={x.id} className="relative">
                        <span className={cn("absolute -left-[21px] top-1.5 size-2.5 rounded-full ring-2 ring-paper",
                          x.type === "stage" ? "bg-brand-500" : x.type === "interview" ? "bg-amber-500" : x.type === "call" ? "bg-sky-500" : "bg-stone-300")} />
                        <p className="text-sm text-stone-800">{x.text}</p>
                        <p className="text-[11px] text-stone-400">{dateTime(x.created_at)}{x.user && ` · ${x.user}`}</p>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {a.access === "panel" && (
                <p className="flex items-center gap-1.5 text-xs text-stone-400"><CalendarClock className="size-3.5" /> You're on the interview panel, so you see what you need to interview them.</p>
              )}
            </div>
          </>
        )}
      </div>
      {a && schedule && <ScheduleModal appId={a.id} candidate={a.candidate.name} rounds={a.job.rounds} suggest={schedule.suggest} existing={schedule.existing} onClose={() => setSchedule(null)} />}
      {a && score && <ScorecardModal iv={score} candidate={a.candidate.name} questions={questionsFor(score)} onClose={() => setScore(null)} />}
      {a && reject !== null && <RejectModal app={a} preset={reject || undefined} onClose={() => setReject(null)} />}
      {a && edit && <CandidateModal candidate={a.candidate} onClose={() => setEdit(false)} />}
    </div>
  );
}

/** "Let them pick a time": copy or email the candidate's self-booking link. */
function BookingLink({ id, b, hasEmail }: { id: number; b: NonNullable<AppDetail["booking"]>; hasEmail: boolean }) {
  const act = useHiringAction();
  if (!b.available && !b.active) return null;
  async function make(email: boolean) {
    try {
      const r = (await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${id}/booking-link`, body: { email } })) as { url: string; email: { ok: boolean; error?: string } | null };
      if (!email) {
        await navigator.clipboard.writeText(r.url).catch(() => {});
        toast.success("Booking link copied", { description: "Paste it in WhatsApp or SMS." });
      } else if (r.email?.ok) toast.success("Booking link emailed");
      else toast.warning("Link ready, but not emailed", { description: r.email?.error });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-600 ring-1 ring-stone-200/70">
      <CalendarPlus className="size-3.5 shrink-0 text-stone-400" />
      <span className="min-w-0 flex-1">{b.sent_at ? `Pick-your-time link shared ${dateTime(b.sent_at)}` : "Let them pick their own interview time"}</span>
      {!b.available ? <span className="text-stone-400">Set interviewers in the job first</span> : <>
        <button className="btn-ghost px-2 py-1 text-xs" disabled={act.isPending} onClick={() => make(false)}><Link2 className="size-3.5" /> Copy link</button>
        {hasEmail && <button className="btn-outline px-2 py-1 text-xs" disabled={act.isPending} onClick={() => make(true)}><Mail className="size-3.5" /> Email it</button>}
      </>}
    </div>
  );
}
