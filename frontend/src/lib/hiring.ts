/* Hiring: jobs, candidates, pipeline board, interviews (Smart Slot Finder), scorecards. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type HStage = "new" | "screening" | "shortlisted" | "interview" | "offered" | "hired" | "rejected" | "withdrawn";
export type JobStatus = "draft" | "open" | "on_hold" | "closed";
export type IMode = "in_person" | "video" | "phone";
export type IResult = "pass" | "hold" | "fail";
export type CallOutcome = "interested" | "call_back" | "not_interested" | "no_answer" | "busy" | "switched_off" | "wrong_number";

export const HSTAGES: { key: HStage; label: string; dot: string; pill: string }[] = [
  { key: "new", label: "New", dot: "bg-sky-500", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  { key: "screening", label: "Screening", dot: "bg-indigo-500", pill: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
  { key: "shortlisted", label: "Shortlisted", dot: "bg-violet-500", pill: "bg-violet-50 text-violet-700 ring-violet-200" },
  { key: "interview", label: "Interview", dot: "bg-amber-500", pill: "bg-amber-50 text-amber-800 ring-amber-200" },
  { key: "offered", label: "Offered", dot: "bg-teal-500", pill: "bg-teal-50 text-teal-700 ring-teal-200" },
  { key: "hired", label: "Hired", dot: "bg-emerald-600", pill: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  { key: "rejected", label: "Rejected", dot: "bg-rose-500", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  { key: "withdrawn", label: "Withdrawn", dot: "bg-stone-400", pill: "bg-stone-100 text-stone-600 ring-stone-200" },
];
export const HSTAGE = Object.fromEntries(HSTAGES.map((s) => [s.key, s])) as Record<HStage, (typeof HSTAGES)[number]>;
export const MODE_LABEL: Record<IMode, string> = { in_person: "In person", video: "Video call", phone: "Phone call" };
export const RESULT_LABEL: Record<IResult, string> = { pass: "Pass", hold: "On hold", fail: "Fail" };
export const RESULT_PILL: Record<IResult, string> = {
  pass: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  hold: "bg-amber-50 text-amber-800 ring-amber-200",
  fail: "bg-rose-50 text-rose-700 ring-rose-200",
};
export const SOURCE_LABEL: Record<string, string> = {
  careers_page: "Careers page", referral: "Referral", job_portal: "Job portal", linkedin: "LinkedIn", walk_in: "Walk-in",
  agency: "Agency", campus: "Campus", other: "Other",
};
export const EMPLOYMENT_LABEL: Record<string, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", internship: "Internship" };
export const WORK_MODE_LABEL: Record<string, string> = { onsite: "On-site", hybrid: "Hybrid", remote: "Remote" };
export const JOB_STATUS_LABEL: Record<JobStatus, string> = { draft: "Draft", open: "Open", on_hold: "On hold", closed: "Closed" };

export interface Meta {
  is_recruiter: boolean;
  reject_reasons: string[];
  call_outcomes: { key: CallOutcome; label: string; connected: boolean }[];
  criteria: string[];
  email_ready: boolean;
  email_candidate: boolean;
  email_panel: boolean;
  timezone: string;
  agency_mode: boolean;
  ai_ready: boolean;
  ai_reminders: boolean;
}
export interface Round { name: string; mode: IMode; duration_min: number; questions: string[] }
export interface Job {
  id: number; code: string; title: string; department_id: number | null; department: string | null; location: string | null;
  employment_type: string; work_mode: string; exp_min: number | null; exp_max: number | null; salary_min: number | null; salary_max: number | null;
  openings: number; description: string; skills: string[]; rounds: Round[]; status: JobStatus; is_public: boolean; self_book: boolean; booking_panel_ids: number[];
  hiring_manager_id: number | null; hiring_manager: string | null; closing_date: string | null; created_at: string;
  counts: Partial<Record<HStage, number>>; applicants: number; hired: number; active: number; left: number;
  ai_auto: boolean; screening_questions: string[]; client_id: number | null; client: string | null;
}
export type JobInput = Omit<Job, "id" | "code" | "department" | "hiring_manager" | "created_at" | "counts" | "applicants" | "hired" | "active" | "left" | "client">;
export interface CandidateT {
  id: number; name: string; email: string | null; phone: string | null; location: string | null; current_company: string | null;
  current_title: string | null; experience_years: number | null; current_ctc: number | null; expected_ctc: number | null;
  notice_days: number | null; skills: string[]; source: string; source_detail: string | null; linkedin_url: string | null;
  resume_name: string | null; has_resume: boolean; notes: string | null; created_at: string;
  applications?: { id: number; job: string; stage: HStage }[];
}
export interface Card {
  id: number; stage: HStage; position: number; job_id: number; job: string; candidate_id: number; name: string; title: string | null;
  company: string | null; experience_years: number | null; source: string; has_resume: boolean; owner_id: number | null; owner_name: string | null;
  rating: number | null; score: number | null; days_in_stage: number; next_interview: { id: number; name: string; starts_at: string } | null;
  awaiting_feedback: boolean; last_result: IResult | null; next_call_at: string | null; last_call_outcome: CallOutcome | null;
  ai_score: number | null; ai_verdict: Verdict | null; ai_status: AiStatus | null; screen_score: number | null; screen_done: boolean; screen_sent: boolean;
}
export type Verdict = "strong" | "good" | "maybe" | "weak";
export type AiStatus = "pending" | "done" | "failed" | "skipped";
export interface AiScore {
  status: AiStatus | null; score: number | null; verdict: Verdict | null; scored_at: string | null; reason: string | null;
  strengths: string[] | null; gaps: string[] | null; matched_skills: string[] | null; missing_skills: string[] | null; engine: "ai" | "basic" | null;
}
export interface Screening {
  sent_at: string | null; done_at: string | null; score: number | null; answers: { id: string; question: string; answer: string }[];
  summary: string | null; flags: string[];
}
export interface PanelEntry {
  user_id: number; name: string; submitted: boolean; result: IResult | null; rating: number | null; scores: Record<string, number> | null;
  feedback: string | null; submitted_at: string | null;
}
export interface InterviewT {
  id: number; name: string; mode: IMode; starts_at: string; duration_min: number; location: string | null;
  status: "scheduled" | "completed" | "cancelled" | "no_show"; result: IResult | null; panel: PanelEntry[]; mine: boolean; my_submitted: boolean; when: string;
}
export interface NextStep { kind: string; text: string; interview_id?: number; at?: string; round?: Round | null; reason?: string }
export interface AppDetail {
  id: number; stage: HStage; access: "recruiter" | "caller" | "panel"; rating: number | null; reject_reason: string | null;
  owner_id: number | null; owner_name: string | null; next_call_at: string | null; last_call_at: string | null; last_call_outcome: CallOutcome | null;
  stage_changed_at: string; created_at: string; candidate: CandidateT;
  job: { id: number; code: string; title: string; status: JobStatus; rounds: Round[]; openings: number };
  interviews: InterviewT[];
  activities: { id: number; type: string; text: string; outcome: string | null; user: string | null; created_at: string }[];
  next_step: NextStep | null; other_jobs: { id: number; job: string; stage: HStage }[];
  site?: string | null;
  booking?: { active: boolean; sent_at: string | null; available: boolean; url: string | null } | null;
  ai?: AiScore | null;
  screening?: Screening | null;
}
export interface Slots {
  days: { date: string; label: string; slots: { start: string; label: string }[]; more: number; blocked: string[] }[];
  timezone: string; work_start?: string; work_end?: string;
}
export interface Clash { user_id: number | null; name: string; reason: string }
export interface EmailResult { to: string; ok: boolean; error?: string }
export interface Summary {
  is_recruiter: boolean; my_scorecards_due: number; my_interviews_today: number; active: number; calls_due: number; stuck: number;
  open_jobs?: number; interviews_today?: number; awaiting_feedback?: number; hired_this_month?: number;
}
export interface AgendaItem extends InterviewT { application_id: number; candidate: string; job: string; stage: HStage }
export interface DupMatch { id: number; name: string; email: string | null; phone: string | null; matched_on: "email" | "phone"; applications: { job: string; stage: HStage }[] }

const K = ["hiring"] as const;

export const useHiringMeta = () => useQuery({ queryKey: [...K, "meta"], queryFn: async () => (await api.get<Meta>("/api/hiring/meta")).data, staleTime: 60_000 });
export const useHiringSummary = () =>
  useQuery({ queryKey: [...K, "summary"], queryFn: async () => (await api.get<Summary>("/api/hiring/summary")).data, refetchInterval: 5 * 60_000, refetchOnWindowFocus: false });
export const useJobs = () => useQuery({ queryKey: [...K, "jobs"], queryFn: async () => (await api.get<Job[]>("/api/hiring/jobs")).data });
export const useBoard = (jobId?: number, ownerId?: number) =>
  useQuery({
    queryKey: [...K, "board", jobId ?? null, ownerId ?? null],
    queryFn: async () => (await api.get<Card[]>("/api/hiring/applications", { params: { job_id: jobId, owner_id: ownerId } })).data,
    placeholderData: keepPreviousData,
  });
export const useApplication = (id: number | null) =>
  useQuery({ queryKey: [...K, "app", id], queryFn: async () => (await api.get<AppDetail>(`/api/hiring/applications/${id}`)).data, enabled: !!id });
export interface TalentFilter { minExp?: string; maxExp?: string; location?: string }
export const useCandidates = (q: string, source: string, enabled: boolean, t: TalentFilter = {}) =>
  useQuery({
    queryKey: [...K, "candidates", q, source, t.minExp ?? "", t.maxExp ?? "", t.location ?? ""],
    queryFn: async () => (await api.get<CandidateT[]>("/api/hiring/candidates", { params: {
      q: q || undefined, source: source || undefined, min_exp: t.minExp || undefined, max_exp: t.maxExp || undefined, location: t.location || undefined,
    } })).data,
    placeholderData: keepPreviousData, enabled,
  });
export const useAgenda = (start: string, end: string, mine: boolean) =>
  useQuery({
    queryKey: [...K, "agenda", start, end, mine],
    queryFn: async () => (await api.get<{ items: AgendaItem[] }>("/api/hiring/interviews", { params: { start, end, mine } })).data.items,
    placeholderData: keepPreviousData,
  });

export function useHiringAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ method, url, body }: { method: "post" | "put" | "patch" | "delete"; url: string; body?: unknown }) =>
      (await api.request({ method, url, data: body })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: K }),
  });
}

export async function openResume(candidateId: number, download = false) {
  const r = await api.get(`/api/hiring/candidates/${candidateId}/resume`, { params: { download }, responseType: "blob" });
  const url = URL.createObjectURL(r.data as Blob);
  if (download) {
    const a = document.createElement("a");
    a.href = url;
    a.download = "resume";
    a.click();
  } else window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function money(v: number | null | undefined) {
  if (v == null) return "—";
  if (v >= 100000) return `₹${(v / 100000).toFixed(v % 100000 ? 1 : 0)} L`;
  return `₹${v.toLocaleString("en-IN")}`;
}

/* ------------------------------------------------------------------ careers websites */
export interface CareerSite {
  id: number; name: string; url: string | null; key: string; enabled: boolean; owner_id: number | null; owner_name: string | null;
  applications: number; last_30_days: number; last_application_at: string | null; created_at: string;
}
export const useCareerSites = () =>
  useQuery({
    queryKey: ["hiring", "sites"],
    queryFn: async () => (await api.get<{ sites: CareerSite[]; public_jobs: number; app_url: string }>("/api/hiring/sites")).data,
  });
/** Where the app is reachable for candidates (server setting, else this browser's address). */
export const appOrigin = (fromServer?: string) => (fromServer || window.location.origin).replace(/\/$/, "");
export const absUrl = (u: string) => (u.startsWith("/") ? window.location.origin + u : u);

/* ------------------------------------------------------------------ AI Recruitment */
export const VERDICT: Record<Verdict, { label: string; pill: string; bar: string }> = {
  strong: { label: "Strong match", pill: "bg-emerald-50 text-emerald-800 ring-emerald-200", bar: "bg-emerald-500" },
  good: { label: "Good match", pill: "bg-sky-50 text-sky-800 ring-sky-200", bar: "bg-sky-500" },
  maybe: { label: "Maybe", pill: "bg-amber-50 text-amber-800 ring-amber-200", bar: "bg-amber-500" },
  weak: { label: "Weak match", pill: "bg-stone-100 text-stone-600 ring-stone-200", bar: "bg-stone-400" },
};
export const verdictOf = (score: number): Verdict => (score >= 80 ? "strong" : score >= 60 ? "good" : score >= 40 ? "maybe" : "weak");

export interface AiDashboard {
  days: number; ai_ready: boolean; resumes_scored: number; screenings_done: number; reminders_sent: number; noshow_followups: number; imported: number;
  hours_saved: number; ai_spend: number; waiting_for_ai: number; screening_waiting: number; interviews_next_24h: number;
  buckets: Record<Verdict | "unscored", number>;
  top: { id: number; name: string; job: string; score: number; verdict: Verdict; stage: HStage; screen_score: number | null }[];
  settings: { minutes_per_resume: number; minutes_per_screen_call: number; ai_reminders: boolean; ai_noshow_followup: boolean };
}
export const useAiDashboard = (days: number) =>
  useQuery({ queryKey: [...K, "ai-dashboard", days], queryFn: async () => (await api.get<AiDashboard>("/api/hiring/ai/dashboard", { params: { days } })).data });

export interface RecruitClientT {
  id: number; name: string; contact_name: string | null; email: string | null; phone: string | null; fee_percent: number | null; notes: string | null;
  active: boolean; jobs: number; open_jobs: number; in_pipeline: number; placements: number; fees: number | null;
}
export const useRecruitClients = (enabled = true) =>
  useQuery({ queryKey: [...K, "clients"], queryFn: async () => (await api.get<RecruitClientT[]>("/api/hiring/clients")).data, enabled });

export interface ImportResult {
  file: string; status: "created" | "existing" | "already" | "failed"; name?: string | null; application_id?: number; candidate_id?: number;
  score?: number | null; verdict?: Verdict | null; error?: string;
}
