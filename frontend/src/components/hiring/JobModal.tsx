/* Create or edit a job opening, including its interview plan (rounds + questions) which drives the "next step" hints. */
import { useState } from "react";
import { ArrowDown, ArrowUp, Lightbulb, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Toggle } from "@/components/hrui";
import { Modal } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import {
  EMPLOYMENT_LABEL, JOB_STATUS_LABEL, MODE_LABEL, WORK_MODE_LABEL, useHiringAction, useHiringMeta, useRecruitClients, type IMode, type Job, type JobStatus, type Round,
} from "@/lib/hiring";
import { useUsers } from "@/lib/queries";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

const STARTER: Round[] = [
  { name: "Phone screen", mode: "phone", duration_min: 30, questions: [] },
  { name: "Skills round", mode: "video", duration_min: 45, questions: [] },
  { name: "HR round", mode: "in_person", duration_min: 30, questions: [] },
];

function num(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || Number.isNaN(n) ? null : n;
}

export function JobModal({ job, onClose }: { job?: Job; onClose: () => void }) {
  const users = useUsers();
  const deps = useQuery({ queryKey: ["hr", "departments"], queryFn: async () => (await api.get<{ id: number; name: string }[]>("/api/hr/departments")).data });
  const act = useHiringAction();
  const meta = useHiringMeta();
  const agency = !!meta.data?.agency_mode;
  const clients = useRecruitClients(agency);
  const [suggesting, setSuggesting] = useState(false);
  const [f, setF] = useState({
    title: job?.title ?? "", department_id: job?.department_id ?? null, location: job?.location ?? "", employment_type: job?.employment_type ?? "full_time",
    work_mode: job?.work_mode ?? "onsite", exp_min: job?.exp_min?.toString() ?? "", exp_max: job?.exp_max?.toString() ?? "",
    salary_min: job?.salary_min ? String(job.salary_min / 100000) : "", salary_max: job?.salary_max ? String(job.salary_max / 100000) : "",
    openings: job?.openings ?? 1, description: job?.description ?? "", skills: (job?.skills ?? []).join(", "), status: (job?.status ?? "open") as JobStatus,
    hiring_manager_id: job?.hiring_manager_id ?? null, closing_date: job?.closing_date ?? "",
    is_public: job?.is_public ?? true, self_book: job?.self_book ?? false, booking_panel_ids: job?.booking_panel_ids ?? ([] as number[]),
    ai_auto: job?.ai_auto ?? true, screening_questions: (job?.screening_questions ?? []).join("\n"), client_id: job?.client_id ?? null,
  });
  async function suggest() {
    if (!job) return;
    setSuggesting(true);
    try {
      const r = await api.post<{ questions: string[] }>(`/api/hiring/jobs/${job.id}/ai-questions`);
      const have = f.screening_questions.split("\n").map((q) => q.trim()).filter(Boolean);
      set("screening_questions", [...have, ...r.data.questions.filter((q) => !have.includes(q))].slice(0, 10).join("\n"));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSuggesting(false);
    }
  }
  const [rounds, setRounds] = useState<Round[]>(job?.rounds?.length ? job.rounds : job ? [] : STARTER);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const setRound = (i: number, r: Partial<Round>) => setRounds(rounds.map((x, j) => (j === i ? { ...x, ...r } : x)));
  const move = (i: number, d: -1 | 1) => {
    const n = [...rounds];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    setRounds(n);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      ...f, location: f.location.trim() || null, exp_min: num(f.exp_min), exp_max: num(f.exp_max),
      salary_min: num(f.salary_min) != null ? num(f.salary_min)! * 100000 : null, salary_max: num(f.salary_max) != null ? num(f.salary_max)! * 100000 : null,
      skills: f.skills.split(",").map((s) => s.trim()).filter(Boolean), closing_date: f.closing_date || null,
      screening_questions: f.screening_questions.split("\n").map((q) => q.trim()).filter(Boolean).slice(0, 10),
      rounds: rounds.filter((r) => r.name.trim()).map((r) => ({ ...r, name: r.name.trim(), questions: r.questions.map((q) => q.trim()).filter(Boolean) })),
    };
    if (f.self_book && !f.booking_panel_ids.length) return toast.error("Pick who interviews the candidates who book their own time");
    try {
      await act.mutateAsync(job ? { method: "put", url: `/api/hiring/jobs/${job.id}`, body } : { method: "post", url: "/api/hiring/jobs", body });
      toast.success(job ? "Job saved" : `${f.title} is open`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save the job"));
    }
  }

  return (
    <Modal open onClose={onClose} title={job ? `Edit ${job.code}` : "New job opening"} width="max-w-3xl">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="j-title">Job title</label>
            <input id="j-title" className="input" required minLength={2} maxLength={150} value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Sales Executive" />
          </div>
          {agency && (
            <div className="sm:col-span-2">
              <label className="label" htmlFor="j-client">Hiring for (client)</label>
              <select id="j-client" className="input" value={f.client_id ?? ""} onChange={(e) => set("client_id", e.target.value ? Number(e.target.value) : null)}>
                <option value="">Our own company</option>
                {clients.data?.filter((c) => c.active || c.id === f.client_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label className="label" htmlFor="j-dep">Department</label>
            <select id="j-dep" className="input" value={f.department_id ?? ""} onChange={(e) => set("department_id", e.target.value ? Number(e.target.value) : null)}>
              <option value="">—</option>
              {deps.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="j-loc">Location</label>
            <input id="j-loc" className="input" maxLength={120} value={f.location} onChange={(e) => set("location", e.target.value)} placeholder="Chennai" />
          </div>
          <div>
            <label className="label" htmlFor="j-type">Type</label>
            <select id="j-type" className="input" value={f.employment_type} onChange={(e) => set("employment_type", e.target.value)}>
              {Object.entries(EMPLOYMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="j-mode">Work from</label>
            <select id="j-mode" className="input" value={f.work_mode} onChange={(e) => set("work_mode", e.target.value)}>
              {Object.entries(WORK_MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <span className="label">Experience (years)</span>
            <div className="flex items-center gap-2">
              <input className="input" inputMode="decimal" aria-label="Minimum experience" placeholder="Min" value={f.exp_min} onChange={(e) => set("exp_min", e.target.value)} />
              <span className="text-stone-400">–</span>
              <input className="input" inputMode="decimal" aria-label="Maximum experience" placeholder="Max" value={f.exp_max} onChange={(e) => set("exp_max", e.target.value)} />
            </div>
          </div>
          <div>
            <span className="label">Salary (lakhs per year)</span>
            <div className="flex items-center gap-2">
              <input className="input" inputMode="decimal" aria-label="Minimum salary in lakhs" placeholder="Min" value={f.salary_min} onChange={(e) => set("salary_min", e.target.value)} />
              <span className="text-stone-400">–</span>
              <input className="input" inputMode="decimal" aria-label="Maximum salary in lakhs" placeholder="Max" value={f.salary_max} onChange={(e) => set("salary_max", e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="j-open">People to hire</label>
            <input id="j-open" type="number" min={1} max={500} className="input" value={f.openings} onChange={(e) => set("openings", Math.max(1, Number(e.target.value) || 1))} />
          </div>
          <div>
            <label className="label" htmlFor="j-hm">Hiring manager</label>
            <select id="j-hm" className="input" value={f.hiring_manager_id ?? ""} onChange={(e) => set("hiring_manager_id", e.target.value ? Number(e.target.value) : null)}>
              <option value="">—</option>
              {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="j-status">Status</label>
            <select id="j-status" className="input" value={f.status} onChange={(e) => set("status", e.target.value as JobStatus)}>
              {Object.entries(JOB_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="j-close">Stop taking applicants on</label>
            <input id="j-close" type="date" className="input" value={f.closing_date} onChange={(e) => set("closing_date", e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="j-skills">Key skills (comma separated)</label>
            <input id="j-skills" className="input" value={f.skills} onChange={(e) => set("skills", e.target.value)} placeholder="Field sales, Tamil, Two-wheeler" />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="j-desc">About the role</label>
            <textarea id="j-desc" className="input min-h-24" maxLength={20000} value={f.description} onChange={(e) => set("description", e.target.value)} />
          </div>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <div>
              <p className="text-sm font-bold text-stone-900">Interview plan</p>
              <p className="text-xs text-stone-500">The rounds every candidate goes through, in order. Qorvex suggests the next one and shows the questions to the panel.</p>
            </div>
            <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => setRounds([...rounds, { name: "", mode: "video", duration_min: 45, questions: [] }])}
              disabled={rounds.length >= 10}>
              <Plus className="size-3.5" /> Round
            </button>
          </div>
          <div className="space-y-2">
            {rounds.map((r, i) => (
              <div key={i} className="rounded-xl bg-stone-50 p-3 ring-1 ring-stone-200/70">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="grid size-6 place-items-center rounded-full bg-qorvex text-[11px] font-bold text-white">{i + 1}</span>
                  <input className="input min-w-40 flex-1 py-1.5" aria-label={`Round ${i + 1} name`} placeholder="Round name" maxLength={100} value={r.name} onChange={(e) => setRound(i, { name: e.target.value })} />
                  <select className="input w-auto py-1.5" aria-label={`Round ${i + 1} mode`} value={r.mode} onChange={(e) => setRound(i, { mode: e.target.value as IMode })}>
                    {(Object.keys(MODE_LABEL) as IMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                  </select>
                  <select className="input w-auto py-1.5" aria-label={`Round ${i + 1} length`} value={r.duration_min} onChange={(e) => setRound(i, { duration_min: Number(e.target.value) })}>
                    {[15, 30, 45, 60, 90, 120].map((d) => <option key={d} value={d}>{d} min</option>)}
                  </select>
                  <div className="flex">
                    <button type="button" className="btn-ghost p-1.5" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" /></button>
                    <button type="button" className="btn-ghost p-1.5" aria-label="Move down" disabled={i === rounds.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" /></button>
                    <button type="button" className="btn-ghost p-1.5 text-rose-600" aria-label="Remove round" onClick={() => setRounds(rounds.filter((_, j) => j !== i))}><Trash2 className="size-3.5" /></button>
                  </div>
                </div>
                <textarea className={cn("input mt-2 min-h-14 py-1.5 text-xs")} aria-label={`Round ${i + 1} questions`}
                  placeholder="Questions for the panel, one per line (optional)" value={r.questions.join("\n")}
                  onChange={(e) => setRound(i, { questions: e.target.value.split("\n").slice(0, 30) })} />
              </div>
            ))}
            {!rounds.length && <p className="rounded-xl border border-dashed border-stone-300 p-4 text-center text-xs text-stone-500">No plan. You can still book any round you like.</p>}
          </div>
        </div>

        <div className="space-y-3 rounded-2xl border border-stone-200 p-4">
          <p className="text-sm font-bold text-stone-900">AI Recruitment</p>
          <Toggle checked={f.ai_auto} onChange={(v) => set("ai_auto", v)} label="AI scores every new applicant against this job"
            hint="0–100 match with the reason, strengths and gaps. Advice only: nobody is rejected automatically." />
          <div>
            <div className="flex items-end justify-between gap-2">
              <label className="label" htmlFor="j-screen">Your screening questions (one per line, up to 10)</label>
              {job && <button type="button" className="btn-ghost mb-1 px-2 py-1 text-xs" onClick={suggest} disabled={suggesting}><Lightbulb className="size-3.5" /> {suggesting ? "Thinking…" : "Suggest from the job"}</button>}
            </div>
            <textarea id="j-screen" className="input min-h-20 text-sm" value={f.screening_questions} onChange={(e) => set("screening_questions", e.target.value)}
              placeholder={"Have you sold to retail shops before?\nDo you have a two-wheeler and licence?"} />
            <p className="mt-1 text-[11px] text-stone-400">Salary, notice period, city and experience are always asked. Candidates answer from a link on WhatsApp or email.</p>
          </div>
        </div>

        <div className="space-y-3 rounded-2xl border border-stone-200 p-4">
          <p className="text-sm font-bold text-stone-900">Website & self-booking</p>
          <Toggle checked={f.is_public} onChange={(v) => set("is_public", v)} label="Show on our careers website"
            hint="Listed on every website saved in Hiring → Website. People apply there and land in New." />
          <Toggle checked={f.self_book} onChange={(v) => set("self_book", v)}
            label={<>Applicants book their own <b>{rounds[0]?.name?.trim() || "Screening call"}</b></>}
            hint="Right after applying they pick a free time. Leave, holidays and other interviews are skipped automatically." />
          <div>
            <p className="label">Who interviews them{f.self_book ? "" : " (also used for booking links you send)"}</p>
            <div className="flex flex-wrap gap-1.5">
              {users.data?.filter((u) => u.is_active).map((u) => {
                const on = f.booking_panel_ids.includes(u.id);
                return (
                  <button key={u.id} type="button" aria-pressed={on}
                    onClick={() => set("booking_panel_ids", on ? f.booking_panel_ids.filter((x) => x !== u.id) : [...f.booking_panel_ids, u.id])}
                    className={cn("chip", on ? "border-brand-500 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}>
                    {u.name}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[11px] text-stone-400">Only times when everyone picked is free are offered.</p>
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={act.isPending}>{job ? "Save" : "Open job"}</button>
        </div>
      </form>
    </Modal>
  );
}
