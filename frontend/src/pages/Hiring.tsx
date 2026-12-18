/* AI Recruitment (Hiring): pipeline board with AI match scores, job openings, talent database, interviews, AI insights, agency clients. */
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import {
  AlarmClock, ArrowDownWideNarrow, Briefcase, Building2, CalendarCheck2, CalendarDays, ChevronLeft, ChevronRight, ClipboardCheck, ClipboardList, FileText, Gauge,
  Globe, GripVertical, MapPin, PhoneCall, Plus, RefreshCw, Search, Settings2, Trophy, Upload, UserPlus, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, StatTile } from "@/components/ui";
import { Tabs } from "@/components/hrui";
import { WebsitesTab } from "@/components/hiring/WebsitesTab";
import { AiChip, AiInsights, BulkImportModal, ClientsTab } from "@/components/hiring/AiPanels";
import { ApplicationDrawer, RejectModal } from "@/components/hiring/ApplicationDrawer";
import { CandidateModal } from "@/components/hiring/CandidateModal";
import { JobModal } from "@/components/hiring/JobModal";
import { ScorecardModal } from "@/components/hiring/ScorecardModal";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime } from "@/lib/format";
import {
  EMPLOYMENT_LABEL, HSTAGE, HSTAGES, JOB_STATUS_LABEL, MODE_LABEL, RESULT_LABEL, RESULT_PILL, SOURCE_LABEL, WORK_MODE_LABEL, money, useAgenda, useApplication,
  useBoard, useCandidates, useHiringAction, useHiringMeta, useHiringSummary, useJobs, useRecruitClients, type AgendaItem, type Card, type HStage, type Job,
} from "@/lib/hiring";
import { useUsers } from "@/lib/queries";
import { useQuery } from "@tanstack/react-query";

type Tab = "board" | "ai" | "jobs" | "candidates" | "interviews" | "website" | "clients";

function timeOnly(iso: string) {
  return new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

// ---------------------------------------------------------------- board
function BoardCard({ c, showJob, onOpen }: { c: Card; showJob: boolean; onOpen: () => void }) {
  const callDue = c.next_call_at && new Date(c.next_call_at) <= new Date();
  return (
    <div draggable onDragStart={(e) => e.dataTransfer.setData("text/app-id", String(c.id))}
      className="group cursor-grab rounded-xl border border-stone-200 bg-white p-3 shadow-card transition hover:border-brand-300 hover:shadow-pop active:cursor-grabbing">
      <div className="flex items-start gap-2">
        <GripVertical className="mt-0.5 size-4 shrink-0 text-stone-300 group-hover:text-stone-400" />
        <button type="button" className="min-w-0 flex-1 text-left" onClick={onOpen} draggable={false}>
          <p className="truncate text-sm font-semibold text-stone-800 hover:text-brand-700">{c.name}</p>
          <p className="truncate text-xs text-stone-500">{[c.title, c.company].filter(Boolean).join(" · ") || (c.experience_years != null ? `${c.experience_years} yrs` : "—")}</p>
          {showJob && <p className="mt-0.5 truncate text-[11px] font-medium text-stone-400">{c.job}</p>}
        </button>
        {c.owner_name && <span title={`Calls: ${c.owner_name}`}><Avatar name={c.owner_name} size="sm" className="size-6 text-[10px]" /></span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6 text-[11px]">
        <AiChip score={c.ai_score} status={c.ai_status} />
        {c.screen_done ? <span className="flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700" title="Screening answered">
          <ClipboardList className="size-3" /> {c.screen_score ?? "✓"}</span>
          : c.screen_sent ? <span className="text-stone-400" title="Screening questions sent, waiting">Screening sent</span> : null}
        {c.next_interview && <span className="flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800"><CalendarDays className="size-3" /> {dateTime(c.next_interview.starts_at)}</span>}
        {c.awaiting_feedback && <span className="flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-700"><ClipboardCheck className="size-3" /> Scorecards due</span>}
        {c.last_result && <span className={cn("rounded-md px-1.5 py-0.5 font-bold ring-1 ring-inset", RESULT_PILL[c.last_result])}>{RESULT_LABEL[c.last_result]}</span>}
        {c.score != null && <span className="font-semibold text-stone-600" title="Average interview rating">★ {c.score}</span>}
        {callDue && <span className="flex items-center gap-1 font-semibold text-rose-600"><PhoneCall className="size-3" /> Call now</span>}
        {c.has_resume && <FileText className="size-3 text-stone-400" aria-label="Has resume" />}
        <span className={cn("ml-auto tabular-nums", c.days_in_stage >= 7 && ["new", "screening", "shortlisted"].includes(c.stage) ? "font-semibold text-rose-600" : "text-stone-400")}
          title="Days in this stage">{c.days_in_stage}d</span>
      </div>
    </div>
  );
}

function Board({ jobId, setJob, open, onImport }: { jobId?: number; setJob: (j?: number) => void; open: (id: number) => void; onImport: () => void }) {
  const meta = useHiringMeta();
  const jobs = useJobs();
  const users = useUsers();
  const [owner, setOwner] = useState<number | undefined>();
  const { data, isLoading } = useBoard(jobId, owner);
  const act = useHiringAction();
  const [over, setOver] = useState<HStage | null>(null);
  const [overrides, setOverrides] = useState<Record<number, HStage>>({});
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [bestFirst, setBestFirst] = useState(false);
  const rejectApp = useApplication(rejecting);

  async function scoreAll() {
    if (!jobId) return;
    try {
      const r = (await act.mutateAsync({ method: "post", url: `/api/hiring/jobs/${jobId}/ai-score`, body: { rescore: false } })) as { queued: number };
      toast.success(r.queued ? `AI is scoring ${r.queued} candidate(s)` : "Everyone here is already scored");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (isLoading || !data) return <PageLoader />;
  const cards = data.map((c) => (overrides[c.id] ? { ...c, stage: overrides[c.id] } : c));
  const recruiter = meta.data?.is_recruiter;

  async function drop(e: React.DragEvent, stage: HStage) {
    e.preventDefault();
    setOver(null);
    const id = Number(e.dataTransfer.getData("text/app-id"));
    const card = cards.find((c) => c.id === id);
    if (!card || card.stage === stage) return;
    if (stage === "rejected") return setRejecting(id);
    setOverrides((o) => ({ ...o, [id]: stage }));
    try {
      await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${id}/stage`, body: { stage } });
      toast.success(`${card.name} → ${HSTAGE[stage].label}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setOverrides((o) => {
        const { [id]: _, ...rest } = o;
        return rest;
      });
    }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select className="input w-auto py-2 text-sm" aria-label="Job" value={jobId ?? ""} onChange={(e) => setJob(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">All jobs</option>
          {jobs.data?.map((j) => <option key={j.id} value={j.id}>{j.title} ({j.code}){j.status !== "open" ? ` · ${JOB_STATUS_LABEL[j.status]}` : ""}</option>)}
        </select>
        {recruiter && (
          <select className="input w-auto py-2 text-sm" aria-label="Caller" value={owner ?? ""} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : undefined)}>
            <option value="">Everyone's</option>
            {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        <button type="button" aria-pressed={bestFirst} onClick={() => setBestFirst(!bestFirst)}
          className={cn("chip", bestFirst ? "border-brand-600 bg-brand-600 text-white" : "border-stone-200 bg-white text-stone-600")}>
          <ArrowDownWideNarrow className="size-3.5" /> Best AI match first
        </button>
        <p className="hidden text-xs text-stone-500 xl:block">Drag a card to move it. Click to open.</p>
        {recruiter && (
          <div className="ml-auto flex gap-2">
            {jobId && <button className="btn-ghost px-3 py-1.5 text-xs" onClick={scoreAll} disabled={act.isPending}><RefreshCw className="size-3.5" /> Score all with AI</button>}
            <button className="btn-outline px-3 py-1.5 text-xs" onClick={onImport}><Upload className="size-3.5" /> Import resumes</button>
          </div>
        )}
      </div>
      {!cards.length ? (
        <div className="card"><EmptyState icon={<Users className="size-7" />} title="No candidates yet" hint={recruiter ? "Open a job and add the first candidate." : "Candidates assigned to you show up here."} /></div>
      ) : (
        <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <div className="flex min-w-max gap-3">
            {HSTAGES.map((s) => {
              const col = cards.filter((c) => c.stage === s.key);
              if (bestFirst) col.sort((x, y) => (y.ai_score ?? -1) - (x.ai_score ?? -1));
              const closed = s.key === "rejected" || s.key === "withdrawn";
              return (
                <div key={s.key} onDragOver={(e) => { e.preventDefault(); setOver(s.key); }} onDragLeave={() => setOver((o) => (o === s.key ? null : o))}
                  onDrop={(e) => drop(e, s.key)}
                  className={cn("flex w-64 flex-col rounded-2xl border bg-stone-100/70 transition", over === s.key ? "border-brand-400 bg-brand-50 ring-4 ring-brand-100" : "border-transparent")}>
                  <div className="flex items-center gap-2 px-3.5 pb-2 pt-3.5">
                    <span className={cn("size-2 rounded-full", s.dot)} />
                    <span className="text-sm font-bold text-stone-800">{s.label}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-stone-500">{col.length}</span>
                  </div>
                  <div className="flex max-h-[calc(100vh-330px)] min-h-32 flex-col gap-2 overflow-y-auto p-2">
                    {(closed ? col.slice(0, 25) : col).map((c) => <BoardCard key={c.id} c={c} showJob={!jobId} onOpen={() => open(c.id)} />)}
                    {closed && col.length > 25 && <p className="py-1 text-center text-[11px] text-stone-400">+{col.length - 25} more</p>}
                    {!col.length && <p className="py-6 text-center text-xs text-stone-400">Drop here</p>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {rejecting && rejectApp.data && <RejectModal app={rejectApp.data} onClose={() => setRejecting(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- jobs
function Funnel({ job }: { job: Job }) {
  const shown = HSTAGES.filter((s) => !["rejected", "withdrawn"].includes(s.key));
  return (
    <div className="grid grid-cols-6 gap-1">
      {shown.map((s) => (
        <div key={s.key} className="min-w-0 text-center" title={`${s.label}: ${job.counts[s.key] ?? 0}`}>
          <p className={cn("text-base font-bold tabular-nums", (job.counts[s.key] ?? 0) ? "text-stone-900" : "text-stone-300")}>{job.counts[s.key] ?? 0}</p>
          <p className="truncate text-[10px] text-stone-400">{s.label}</p>
        </div>
      ))}
    </div>
  );
}

function Jobs({ onBoard, onEdit, onAdd, onImport, clientId, clearClient }: {
  onBoard: (id: number) => void; onEdit: (j: Job) => void; onAdd: (j: Job) => void; onImport: (j: Job) => void; clientId?: number; clearClient: () => void;
}) {
  const { data, isLoading } = useJobs();
  const meta = useHiringMeta();
  const [show, setShow] = useState<"active" | "all">("active");
  if (isLoading || !data) return <PageLoader />;
  const jobs = data.filter((j) => (show === "all" || j.status === "open" || j.status === "on_hold" || j.status === "draft") && (!clientId || j.client_id === clientId));
  const clientName = clientId ? data.find((j) => j.client_id === clientId)?.client : null;
  return (
    <div>
      <div className="mb-4 flex gap-2">
        {(["active", "all"] as const).map((k) => (
          <button key={k} className={cn("chip", show === k ? "border-ink-900 bg-ink-900 text-white" : "border-stone-200 bg-white text-stone-600")} onClick={() => setShow(k)}>
            {k === "active" ? "Active jobs" : `All (${data.length})`}
          </button>
        ))}
        {clientId && (
          <button className="chip border-brand-200 bg-brand-50 text-brand-800" onClick={clearClient}>
            <Building2 className="size-3.5" /> {clientName ?? "Client"} <X className="size-3" />
          </button>
        )}
      </div>
      {!jobs.length ? (
        <div className="card"><EmptyState icon={<Briefcase className="size-7" />} title="No jobs open" hint="Open a job to start collecting candidates." /></div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {jobs.map((j) => (
            <div key={j.id} className="card flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-stone-400">{j.code}{j.client && ` · for ${j.client}`}{j.department && ` · ${j.department}`}</p>
                  <h3 className="truncate text-lg font-bold text-stone-900">{j.title}</h3>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-stone-500">
                    {j.location && <span className="flex items-center gap-1"><MapPin className="size-3" />{j.location}</span>}
                    <span>{EMPLOYMENT_LABEL[j.employment_type]}</span><span>{WORK_MODE_LABEL[j.work_mode]}</span>
                    {(j.exp_min != null || j.exp_max != null) && <span>{j.exp_min ?? 0}–{j.exp_max ?? "+"} yrs</span>}
                    {(j.salary_min || j.salary_max) && <span>{money(j.salary_min)} – {money(j.salary_max)}</span>}
                  </p>
                </div>
                <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ring-inset",
                  j.status === "open" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : j.status === "closed" ? "bg-stone-100 text-stone-500 ring-stone-200" : "bg-amber-50 text-amber-800 ring-amber-200")}>
                  {JOB_STATUS_LABEL[j.status]}
                </span>
              </div>
              <div className="my-4 rounded-xl bg-stone-50 p-3"><Funnel job={j} /></div>
              <div className="flex items-center justify-between text-xs text-stone-500">
                <span><b className="text-stone-800">{j.hired}</b> of {j.openings} hired · {j.active} in progress</span>
                {j.rounds.length > 0 && <span title={j.rounds.map((r) => r.name).join(" → ")}>{j.rounds.length} rounds</span>}
              </div>
              <div className="mt-2 h-1.5 rounded-full bg-stone-100"><div className="h-1.5 rounded-full bg-emerald-600" style={{ width: `${Math.min(100, (100 * j.hired) / j.openings)}%` }} /></div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => onBoard(j.id)}>Open board</button>
                {meta.data?.is_recruiter && j.status !== "closed" && <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => onAdd(j)}><UserPlus className="size-3.5" /> Add candidate</button>}
                {meta.data?.is_recruiter && j.status !== "closed" && <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => onImport(j)}><Upload className="size-3.5" /> Import resumes</button>}
                {meta.data?.is_recruiter && <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => onEdit(j)}>Edit</button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- candidates
function Candidates({ open }: { open: (id: number) => void }) {
  const [q, setQ] = useState("");
  const [source, setSource] = useState("");
  const [minExp, setMinExp] = useState("");
  const [maxExp, setMaxExp] = useState("");
  const [loc, setLoc] = useState("");
  const { data, isLoading, isFetching } = useCandidates(q, source, true, { minExp, maxExp, location: loc });
  const jobs = useJobs();
  const act = useHiringAction();
  async function addTo(candidateId: number, jobId: number) {
    try {
      const r = await act.mutateAsync({ method: "post", url: "/api/hiring/applications", body: { candidate_id: candidateId, job_id: jobId } });
      toast.success("Added to the job");
      open(r.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 px-5 py-3.5">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className="input py-2 pl-9 text-sm" placeholder="Name, phone, company or any word in the resume" aria-label="Search candidates" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="flex items-center gap-1">
          <input className="input w-20 py-2 text-sm" inputMode="decimal" placeholder="Min yrs" aria-label="Minimum experience" value={minExp} onChange={(e) => setMinExp(e.target.value)} />
          <span className="text-stone-400">–</span>
          <input className="input w-20 py-2 text-sm" inputMode="decimal" placeholder="Max yrs" aria-label="Maximum experience" value={maxExp} onChange={(e) => setMaxExp(e.target.value)} />
        </div>
        <input className="input w-36 py-2 text-sm" placeholder="City" aria-label="City" value={loc} onChange={(e) => setLoc(e.target.value)} />
        <select className="input w-auto py-2 text-sm" aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">All sources</option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span className="text-xs text-stone-400">{isFetching ? "Searching…" : `${data?.length ?? 0} people`}</span>
      </div>
      {isLoading ? <PageLoader /> : !data?.length ? (
        <EmptyState icon={<Users className="size-7" />} title="No candidates" hint="Add candidates from a job or with the button above." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-stone-400">
              <tr>
                <th className="px-5 py-2 font-semibold">Candidate</th>
                <th className="px-3 py-2 font-semibold">Experience</th>
                <th className="px-3 py-2 font-semibold">Expects</th>
                <th className="px-3 py-2 font-semibold">Source</th>
                <th className="px-3 py-2 font-semibold">Jobs</th>
                <th className="px-5 py-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.map((c) => {
                const taken = new Set(c.applications?.map((a) => a.job));
                const free = (jobs.data ?? []).filter((j) => j.status !== "closed" && !taken.has(j.title));
                return (
                  <tr key={c.id} className="hover:bg-stone-50/60">
                    <td className="px-5 py-2.5">
                      <p className="font-semibold text-stone-900">{c.name}{c.has_resume && <FileText className="ml-1 inline size-3 text-stone-400" aria-label="Has resume" />}</p>
                      <p className="text-xs text-stone-500">{[c.current_title, c.current_company].filter(Boolean).join(" · ") || c.phone || c.email}</p>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-stone-600">{c.experience_years != null ? `${c.experience_years} yrs` : "—"}</td>
                    <td className="px-3 py-2.5 tabular-nums text-stone-600">{money(c.expected_ctc)}</td>
                    <td className="px-3 py-2.5 text-stone-600">{SOURCE_LABEL[c.source] ?? c.source}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {c.applications?.map((a) => (
                          <button key={a.id} onClick={() => open(a.id)} className="inline-flex items-center gap-1 rounded-md bg-stone-100 px-1.5 py-0.5 text-xs hover:bg-brand-50">
                            <span className={cn("size-1.5 rounded-full", HSTAGE[a.stage].dot)} />{a.job}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      {free.length > 0 && (
                        <select className="input w-auto py-1 text-xs" aria-label={`Add ${c.name} to a job`} value="" onChange={(e) => e.target.value && addTo(c.id, Number(e.target.value))}>
                          <option value="">Add to job…</option>
                          {free.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- interviews (week agenda)
function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function Agenda({ open, forceMine }: { open: (id: number) => void; forceMine: boolean }) {
  const [monday, setMonday] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  });
  const [mine, setMine] = useState(forceMine);
  const end = new Date(monday);
  end.setDate(end.getDate() + 6);
  const { data, isLoading } = useAgenda(iso(monday), iso(end), mine);
  const [score, setScore] = useState<AgendaItem | null>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    return d;
  }), [monday]);
  const shift = (n: number) => { const d = new Date(monday); d.setDate(d.getDate() + n); setMonday(d); };
  const today = iso(new Date());
  const kit = useQuery({
    queryKey: ["hiring", "app", score?.application_id], enabled: !!score,
    queryFn: async () => (await api.get(`/api/hiring/applications/${score!.application_id}`)).data as { job: { rounds: { name: string; questions: string[] }[] } },
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button className="btn-ghost p-2" aria-label="Previous week" onClick={() => shift(-7)}><ChevronLeft className="size-4" /></button>
        <p className="min-w-44 text-center text-sm font-bold text-stone-900">
          {monday.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} – {end.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
        </p>
        <button className="btn-ghost p-2" aria-label="Next week" onClick={() => shift(7)}><ChevronRight className="size-4" /></button>
        <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); setMonday(d); }}>This week</button>
        {!forceMine && (
          <label className="ml-auto flex items-center gap-2 text-sm text-stone-600"><input type="checkbox" className="accent-brand-600" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only interviews I'm on</label>
        )}
      </div>
      {isLoading ? <PageLoader /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-7">
          {days.map((d) => {
            const items = (data ?? []).filter((x) => iso(new Date(x.starts_at)) === iso(d));
            return (
              <div key={iso(d)} className={cn("min-w-0 rounded-2xl p-2.5", iso(d) === today ? "bg-brand-50 ring-1 ring-brand-200" : "bg-stone-100/70")}>
                <p className={cn("mb-2 px-1 text-xs font-bold", iso(d) === today ? "text-brand-800" : "text-stone-600")}>
                  {d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}
                </p>
                <div className="space-y-2">
                  {items.map((x) => {
                    const started = new Date(x.starts_at) <= new Date();
                    return (
                      <div key={x.id} className={cn("rounded-xl bg-white p-2.5 text-xs shadow-card", x.status === "cancelled" && "opacity-50")}>
                        <p className="font-bold tabular-nums text-stone-900">{timeOnly(x.starts_at)} <span className="font-normal text-stone-400">· {x.duration_min}m</span></p>
                        <button className="block w-full truncate text-left text-sm font-semibold text-stone-800 hover:text-brand-700" onClick={() => open(x.application_id)}>{x.candidate}</button>
                        <p className="truncate text-stone-500">{x.name} · {x.job}</p>
                        <p className="truncate text-stone-400">{MODE_LABEL[x.mode]}{x.panel.length ? ` · ${x.panel.map((p) => p.name.split(" ")[0]).join(", ")}` : ""}</p>
                        {x.result ? <span className={cn("mt-1 inline-block rounded px-1.5 py-px font-bold ring-1 ring-inset", RESULT_PILL[x.result])}>{RESULT_LABEL[x.result]}</span>
                          : x.status === "cancelled" ? <p className="mt-1 text-stone-400">Cancelled</p>
                          : x.status === "no_show" ? <p className="mt-1 text-rose-600">No-show</p>
                          : x.mine && started && !x.my_submitted ? <button className="btn-primary mt-1.5 w-full justify-center px-2 py-1 text-[11px]" onClick={() => setScore(x)}>Fill scorecard</button>
                          : started ? <p className="mt-1 font-semibold text-amber-700">Scorecards {x.panel.filter((p) => p.submitted).length}/{x.panel.length}</p> : null}
                      </div>
                    );
                  })}
                  {!items.length && <p className="px-1 py-3 text-center text-[11px] text-stone-400">—</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {score && kit.data && (
        <ScorecardModal iv={score} candidate={score.candidate}
          questions={kit.data.job.rounds.find((r) => r.name.trim().toLowerCase() === score.name.trim().toLowerCase())?.questions ?? []} onClose={() => setScore(null)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- settings
function SettingsModal({ onClose }: { onClose: () => void }) {
  const users = useUsers();
  const act = useHiringAction();
  const s = useQuery({ queryKey: ["hiring", "settings"], queryFn: async () => (await api.get("/api/hiring/settings")).data as {
    recruiter_ids: number[]; criteria: string[]; slot_step_min: number; buffer_min: number; email_candidate: boolean; email_panel: boolean;
    ai_reminders: boolean; ai_noshow_followup: boolean; agency_mode: boolean; minutes_per_resume: number; minutes_per_screen_call: number } });
  const [f, setF] = useState<typeof s.data | null>(null);
  const v = f ?? s.data;
  async function save() {
    if (!v) return;
    try {
      await act.mutateAsync({ method: "put", url: "/api/hiring/settings", body: { ...v, criteria: v.criteria.map((c) => c.trim()).filter(Boolean) } });
      toast.success("Hiring settings saved");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open onClose={onClose} title="AI Recruitment settings" width="max-w-xl">
      {!v ? <PageLoader /> : (
        <div className="space-y-5">
          <div>
            <p className="label">Recruiters</p>
            <p className="mb-2 text-xs text-stone-500">Managers and admins already are. Add anyone else who runs hiring (for example an HR executive).</p>
            <div className="flex flex-wrap gap-1.5">
              {users.data?.filter((u) => u.is_active && u.role === "rep").map((u) => {
                const on = v.recruiter_ids.includes(u.id);
                return (
                  <button key={u.id} type="button" aria-pressed={on} onClick={() => setF({ ...v, recruiter_ids: on ? v.recruiter_ids.filter((x) => x !== u.id) : [...v.recruiter_ids, u.id] })}
                    className={cn("chip", on ? "border-brand-600 bg-brand-600 text-white" : "border-stone-200 bg-white text-stone-700")}>{u.name}</button>
                );
              })}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="hs-crit">Scorecard questions (one per line, up to 8)</label>
            <textarea id="hs-crit" className="input min-h-28" value={v.criteria.join("\n")} onChange={(e) => setF({ ...v, criteria: e.target.value.split("\n").slice(0, 8) })} />
            <p className="mt-1 text-xs text-stone-500">Each interviewer rates the candidate 1–5 on these.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="hs-step">Offer times every</label>
              <select id="hs-step" className="input" value={v.slot_step_min} onChange={(e) => setF({ ...v, slot_step_min: Number(e.target.value) })}>
                {[15, 30, 60].map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="hs-buf">Gap around other interviews</label>
              <select id="hs-buf" className="input" value={v.buffer_min} onChange={(e) => setF({ ...v, buffer_min: Number(e.target.value) })}>
                {[0, 10, 15, 30].map((m) => <option key={m} value={m}>{m ? `${m} minutes` : "None"}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-1.5 text-sm text-stone-700">
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.email_candidate} onChange={(e) => setF({ ...v, email_candidate: e.target.checked })} /> Email candidates their invites by default</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.email_panel} onChange={(e) => setF({ ...v, email_panel: e.target.checked })} /> Email interviewers by default</label>
            <p className="text-xs text-stone-500">Edit the wording under Email → Templates → Hiring & interviews.</p>
          </div>
          <div className="space-y-1.5 rounded-xl bg-stone-50 p-3 text-sm text-stone-700">
            <p className="text-xs font-bold uppercase tracking-wide text-stone-400">AI Recruitment</p>
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.ai_reminders} onChange={(e) => setF({ ...v, ai_reminders: e.target.checked })} /> Remind candidates 24 hours and 2 hours before their interview</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.ai_noshow_followup} onChange={(e) => setF({ ...v, ai_noshow_followup: e.target.checked })} /> When someone misses an interview, email them a pick-a-new-time link</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={v.agency_mode} onChange={(e) => setF({ ...v, agency_mode: e.target.checked })} /> We're a recruitment agency (hire for client companies)</label>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="label" htmlFor="hs-mr">Minutes to read one resume</label>
                <input id="hs-mr" type="number" min={1} max={60} className="input" value={v.minutes_per_resume} onChange={(e) => setF({ ...v, minutes_per_resume: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
              <div>
                <label className="label" htmlFor="hs-mc">Minutes per screening call</label>
                <input id="hs-mc" type="number" min={1} max={60} className="input" value={v.minutes_per_screen_call} onChange={(e) => setF({ ...v, minutes_per_screen_call: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
            </div>
            <p className="text-xs text-stone-500">Used for the "hours saved" number in AI insights.</p>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-outline" onClick={onClose}>Cancel</button>
            <button className="btn-primary" onClick={save} disabled={act.isPending}>Save</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- page
export default function HiringPage() {
  const { isManager } = useAuth();
  const meta = useHiringMeta();
  const sum = useHiringSummary();
  const [params, setParams] = useSearchParams();
  const recruiter = meta.data?.is_recruiter ?? false;
  const tab = (params.get("tab") as Tab) || (recruiter ? "board" : "interviews");
  const jobParam = params.get("job");
  const jobId = jobParam ? Number(jobParam) : undefined;
  const appId = params.get("app") ? Number(params.get("app")) : null;
  const [jobModal, setJobModal] = useState<Job | "new" | null>(null);
  const [candModal, setCandModal] = useState<{ jobId?: number } | null>(null);
  const [settings, setSettings] = useState(false);
  const [importFor, setImportFor] = useState<{ jobId?: number } | null>(null);
  const jobsQ = useJobs();
  const agency = !!meta.data?.agency_mode;
  useRecruitClients(agency && recruiter);
  const clientParam = params.get("client") ? Number(params.get("client")) : undefined;

  const setParam = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v == null ? p.delete(k) : p.set(k, v);
    setParams(p, { replace: true });
  };
  const open = (id: number) => setParam({ app: String(id) });

  if (meta.isLoading || !meta.data) return <PageLoader />;
  const s = sum.data;
  const tabs: [Tab, React.ReactNode][] = recruiter
    ? [["board", <><Users className="size-4" /> Pipeline</>], ["ai", <><Gauge className="size-4" /> AI insights</>], ["jobs", <><Briefcase className="size-4" /> Jobs</>],
       ...(agency ? [["clients", <><Building2 className="size-4" /> Clients</>] as [Tab, React.ReactNode]] : []),
       ["candidates", <><UserPlus className="size-4" /> Talent database</>], ["interviews", <><CalendarDays className="size-4" /> Interviews</>], ["website", <><Globe className="size-4" /> Website</>]]
    : [["interviews", <><CalendarDays className="size-4" /> My interviews</>], ["board", <><Users className="size-4" /> My candidates</>]];

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="AI Recruitment"
        subtitle={recruiter ? "AI reads every resume, screens candidates and reminds them. You pick who to hire." : "Interviews you're on and candidates you're calling."}
        actions={recruiter && (
          <>
            {isManager && <button className="btn-ghost" onClick={() => setSettings(true)} aria-label="AI Recruitment settings"><Settings2 className="size-4" /></button>}
            <button className="btn-outline" onClick={() => setImportFor({ jobId })}><Upload className="size-4" /> Import resumes</button>
            <button className="btn-outline" onClick={() => setJobModal("new")}><Plus className="size-4" /> New job</button>
            <button className="btn-primary" onClick={() => setCandModal({ jobId })}><UserPlus className="size-4" /> Add candidate</button>
          </>
        )}
      />

      {s && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {recruiter ? (
            <>
              <StatTile label="Open jobs" value={s.open_jobs ?? 0} icon={<Briefcase />} hint={`${s.active} candidates in progress`} onClick={() => setParam({ tab: "jobs" })} />
              <StatTile label="Interviews today" value={s.interviews_today ?? 0} icon={<CalendarCheck2 />} hint={s.my_interviews_today ? `${s.my_interviews_today} with you` : "Across the team"} onClick={() => setParam({ tab: "interviews" })} />
              <StatTile label="Waiting for scorecards" value={s.awaiting_feedback ?? 0} tone={s.awaiting_feedback ? "text-rose-600" : undefined} icon={<ClipboardCheck />}
                hint={s.my_scorecards_due ? `${s.my_scorecards_due} from you` : "Rounds that ended"} onClick={() => setParam({ tab: "interviews" })} />
              <StatTile label="Hired this month" value={s.hired_this_month ?? 0} tone="text-emerald-700" icon={<Trophy />}
                hint={s.stuck ? `${s.stuck} stuck over a week in early stages` : "Nobody stuck in early stages"} />
            </>
          ) : (
            <>
              <StatTile label="My interviews today" value={s.my_interviews_today} icon={<CalendarCheck2 />} onClick={() => setParam({ tab: "interviews" })} />
              <StatTile label="My scorecards due" value={s.my_scorecards_due} tone={s.my_scorecards_due ? "text-rose-600" : undefined} icon={<ClipboardCheck />} onClick={() => setParam({ tab: "interviews" })} />
              <StatTile label="Calls due" value={s.calls_due} tone={s.calls_due ? "text-rose-600" : undefined} icon={<AlarmClock />} onClick={() => setParam({ tab: "board" })} />
              <StatTile label="My candidates" value={s.active} icon={<Users />} hint="In progress" onClick={() => setParam({ tab: "board" })} />
            </>
          )}
        </div>
      )}

      <div>
        <Tabs tabs={tabs} value={tab} onChange={(t) => setParam({ tab: t })} />
        {tab === "board" && <Board jobId={jobId} setJob={(j) => setParam({ job: j ? String(j) : null })} open={open} onImport={() => setImportFor({ jobId })} />}
        {tab === "ai" && recruiter && <AiInsights open={open} />}
        {tab === "jobs" && recruiter && <Jobs onBoard={(id) => setParam({ tab: "board", job: String(id) })} onEdit={setJobModal} onAdd={(j) => setCandModal({ jobId: j.id })}
          onImport={(j) => setImportFor({ jobId: j.id })} clientId={clientParam} clearClient={() => setParam({ client: null })} />}
        {tab === "clients" && recruiter && agency && <ClientsTab onJobs={(cid) => setParam({ tab: "jobs", client: String(cid) })} />}
        {tab === "candidates" && recruiter && <Candidates open={open} />}
        {tab === "interviews" && <Agenda open={open} forceMine={!recruiter} />}
        {tab === "website" && recruiter && <WebsitesTab />}
      </div>

      {appId && <ApplicationDrawer key={appId} id={appId} onClose={() => setParam({ app: null })} />}
      {jobModal && <JobModal job={jobModal === "new" ? undefined : jobModal} onClose={() => setJobModal(null)} />}
      {candModal && <CandidateModal jobId={candModal.jobId} onClose={() => setCandModal(null)} onOpen={open} />}
      {settings && <SettingsModal onClose={() => setSettings(false)} />}
      {importFor && jobsQ.data && <BulkImportModal jobs={jobsQ.data} jobId={importFor.jobId} onClose={() => setImportFor(null)} onOpen={(id) => { setImportFor(null); open(id); }} />}
    </div>
  );
}

