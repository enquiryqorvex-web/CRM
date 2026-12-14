/* Public careers page for one saved website: open jobs → job details → apply form → (if allowed) pick an interview time.
   Works as a full page (link from the company website) or inside the website as an iframe (?embed=1). No login. */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeft, Briefcase, CalendarCheck, CheckCircle2, Clock, FileUp, Loader2, MapPin, Search, Users, X } from "lucide-react";
import { cn } from "@/lib/format";

const BASE = import.meta.env.VITE_API_URL ?? "";

interface PJob {
  id: number; code: string; title: string; location: string | null; type: string | null; work_mode: string | null; experience: string | null;
  openings: number; skills: string[]; closing_date: string | null; posted_at: string; self_book: boolean; description?: string;
}

export async function apiError(r: Response) {
  try {
    const j = await r.json();
    if (typeof j.detail === "string") return j.detail;
    if (j.detail?.message) return j.detail.message as string;
    if (Array.isArray(j.detail) && j.detail[0]?.msg) return String(j.detail[0].msg).replace(/^Value error, /, "");
  } catch {
    /* not json */
  }
  return "Something went wrong. Please try again.";
}

/** Tell the parent page (the company website) how tall we are, so the iframe has no inner scrollbar. */
export function useAutoHeight(embed: boolean) {
  useEffect(() => {
    if (!embed || window.parent === window) return;
    const send = () => window.parent.postMessage({ type: "qorvex-careers-height", height: document.documentElement.scrollHeight }, "*");
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    send();
    return () => ro.disconnect();
  }, [embed]);
}

function Shell({ embed, company, children }: { embed: boolean; company?: string; children: ReactNode }) {
  if (embed) return <div className="bg-white p-4 text-stone-800 sm:p-6">{children}</div>;
  return (
    <div className="min-h-screen bg-stone-50 text-stone-800">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-5 py-4">
          <span className="grid size-10 place-items-center rounded-xl bg-stone-900 text-sm font-bold text-white">{(company ?? "·").slice(0, 1)}</span>
          <div>
            <p className="text-base font-bold text-stone-900">{company ?? "Careers"}</p>
            <p className="text-xs text-stone-500">Careers</p>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-5 py-8">{children}</main>
      <p className="pb-8 text-center text-[11px] text-stone-400">Hiring powered by Qorvex</p>
    </div>
  );
}

function Meta({ j }: { j: PJob }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-stone-500">
      {j.location && <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" />{j.location}</span>}
      {(j.type || j.work_mode) && <span className="inline-flex items-center gap-1"><Briefcase className="size-3.5" />{[j.type, j.work_mode].filter(Boolean).join(" · ")}</span>}
      {j.experience && <span className="inline-flex items-center gap-1"><Clock className="size-3.5" />{j.experience}</span>}
      {j.openings > 1 && <span className="inline-flex items-center gap-1"><Users className="size-3.5" />{j.openings} openings</span>}
    </div>
  );
}

export default function Careers() {
  const { key = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const embed = params.get("embed") === "1";
  const jobId = Number(params.get("job")) || null;
  const [data, setData] = useState<{ company: string; site: string; jobs: PJob[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useAutoHeight(embed);

  useEffect(() => {
    fetch(`${BASE}/api/public/careers/${encodeURIComponent(key)}`)
      .then(async (r) => (r.ok ? setData(await r.json()) : setError(await apiError(r))))
      .catch(() => setError("Couldn't load the jobs. Please check your connection."));
  }, [key]);
  useEffect(() => {
    if (data) document.title = `Careers at ${data.company}`;
  }, [data]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data?.jobs ?? []).filter((j) => !t || [j.title, j.location, ...j.skills].join(" ").toLowerCase().includes(t));
  }, [data, q]);
  const open = (id: number | null) => {
    const n = new URLSearchParams(params);
    if (id) n.set("job", String(id));
    else n.delete("job");
    setParams(n);
    window.scrollTo({ top: 0 });
  };

  if (error) return <Shell embed={embed}><p className="rounded-2xl bg-white p-8 text-center text-stone-500 shadow-sm">{error}</p></Shell>;
  if (!data) return <Shell embed={embed}><div className="grid place-items-center py-20"><Loader2 className="size-6 animate-spin text-stone-400" /></div></Shell>;
  if (jobId) return <Shell embed={embed} company={data.company}><JobView siteKey={key} jobId={jobId} company={data.company} onBack={() => open(null)} embed={embed} /></Shell>;

  return (
    <Shell embed={embed} company={data.company}>
      <div className="space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-stone-900">Open positions</h1>
          <p className="mt-1 text-sm text-stone-500">
            {data.jobs.length ? `${data.jobs.length} role${data.jobs.length === 1 ? "" : "s"} at ${data.company}. Apply in two minutes.` : `No open roles at ${data.company} right now. Please check back soon.`}
          </p>
        </div>
        {data.jobs.length > 4 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="w-full rounded-xl border border-stone-200 bg-white py-2.5 pl-10 pr-4 text-sm outline-none focus:border-stone-400" value={q}
              onChange={(e) => setQ(e.target.value)} placeholder="Search by role, city or skill" aria-label="Search jobs" />
          </div>
        )}
        <ul className="space-y-3">
          {shown.map((j) => (
            <li key={j.id}>
              <button onClick={() => open(j.id)} className="group w-full rounded-2xl border border-stone-200 bg-white p-5 text-left shadow-sm transition hover:border-stone-400 hover:shadow">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-base font-bold text-stone-900 group-hover:underline">{j.title}</p>
                    <div className="mt-1.5"><Meta j={j} /></div>
                  </div>
                  <span className="shrink-0 rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white">Apply</span>
                </div>
                {j.skills.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {j.skills.slice(0, 6).map((s) => <span key={s} className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">{s}</span>)}
                  </div>
                )}
              </button>
            </li>
          ))}
        </ul>
        {data.jobs.length > 0 && !shown.length && <p className="py-6 text-center text-sm text-stone-500">No roles match “{q}”.</p>}
      </div>
    </Shell>
  );
}

function JobView({ siteKey, jobId, company, onBack, embed }: { siteKey: string; jobId: number; company: string; onBack: () => void; embed: boolean }) {
  const nav = useNavigate();
  const [job, setJob] = useState<PJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", email: "", phone: "", location: "", experience_years: "", current_company: "", notice_days: "", linkedin_url: "", note: "" });
  const [file, setFile] = useState<File | null>(null);
  const [trap, setTrap] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<null | "applied" | "already">(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch(`${BASE}/api/public/careers/${encodeURIComponent(siteKey)}/jobs/${jobId}`)
      .then(async (r) => (r.ok ? setJob((await r.json()).job) : setError(await apiError(r))))
      .catch(() => setError("Couldn't load this job."));
  }, [siteKey, jobId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (file && file.size > 5 * 1024 * 1024) return setFormError("Your resume can be up to 5 MB.");
    const fd = new FormData();
    Object.entries(f).forEach(([k, v]) => v.trim() && fd.append(k, v.trim()));
    if (trap) fd.append("company_website", trap);
    if (file) fd.append("resume", file);
    setBusy(true);
    try {
      const r = await fetch(`${BASE}/api/public/careers/${encodeURIComponent(siteKey)}/jobs/${jobId}/apply`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(await apiError(r));
      const out: { status: "applied" | "already" | "received"; booking_token: string | null } = await r.json();
      if (out.booking_token) {
        nav(`/book/${out.booking_token}?new=1${embed ? "&embed=1" : ""}`);
        return;
      }
      setDone(out.status === "already" ? "already" : "applied");
      window.scrollTo({ top: 0 });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="space-y-4"><BackBtn onBack={onBack} /><p className="rounded-2xl bg-white p-8 text-center text-stone-500 shadow-sm">{error}</p></div>;
  if (!job) return <div className="grid place-items-center py-20"><Loader2 className="size-6 animate-spin text-stone-400" /></div>;
  if (done)
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        <CheckCircle2 className="mx-auto size-12 text-emerald-500" />
        <h1 className="mt-3 text-xl font-bold text-stone-900">{done === "already" ? "You've already applied" : "Application sent!"}</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
          {done === "already"
            ? `We already have your application for ${job.title}. The ${company} team will contact you.`
            : `Thank you for applying for ${job.title}. The ${company} team will look at your profile and get back to you soon.`}
        </p>
        <button className="mt-6 text-sm font-semibold text-stone-700 underline" onClick={onBack}>See other jobs</button>
      </div>
    );

  const input = "w-full rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-200";
  const label = "mb-1 block text-[13px] font-semibold text-stone-700";
  return (
    <div className="space-y-5">
      <BackBtn onBack={onBack} />
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-stone-900">{job.title}</h1>
        <div className="mt-2"><Meta j={job} /></div>
        {job.skills.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{job.skills.map((s) => <span key={s} className="rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600">{s}</span>)}</div>}
        {job.description && <div className="mt-5 whitespace-pre-line text-[15px] leading-relaxed text-stone-700">{job.description}</div>}
        {job.closing_date && <p className="mt-4 text-xs text-stone-400">Apply by {new Date(job.closing_date + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</p>}
      </div>

      <form onSubmit={submit} className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm" id="apply">
        <div>
          <h2 className="text-lg font-bold text-stone-900">Apply for this job</h2>
          {job.self_book && <p className="mt-1 flex items-center gap-1.5 text-sm text-emerald-700"><CalendarCheck className="size-4" /> After applying you can pick your interview time straight away.</p>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className={label} htmlFor="ap-name">Full name *</label><input id="ap-name" className={input} required minLength={2} maxLength={150} autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className={label} htmlFor="ap-email">Email *</label><input id="ap-email" type="email" className={input} required autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div><label className={label} htmlFor="ap-phone">Mobile number *</label><input id="ap-phone" type="tel" className={input} required autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="98400 12345" /></div>
          <div><label className={label} htmlFor="ap-loc">Current city</label><input id="ap-loc" className={input} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></div>
          <div><label className={label} htmlFor="ap-exp">Experience (years)</label><input id="ap-exp" type="number" min={0} max={60} step={0.5} className={input} value={f.experience_years} onChange={(e) => setF({ ...f, experience_years: e.target.value })} placeholder="0 if fresher" /></div>
          <div><label className={label} htmlFor="ap-co">Current company</label><input id="ap-co" className={input} value={f.current_company} onChange={(e) => setF({ ...f, current_company: e.target.value })} /></div>
          <div><label className={label} htmlFor="ap-notice">Notice period (days)</label><input id="ap-notice" type="number" min={0} max={365} className={input} value={f.notice_days} onChange={(e) => setF({ ...f, notice_days: e.target.value })} /></div>
          <div className="sm:col-span-2"><label className={label} htmlFor="ap-li">LinkedIn profile</label><input id="ap-li" className={input} value={f.linkedin_url} onChange={(e) => setF({ ...f, linkedin_url: e.target.value })} placeholder="https://linkedin.com/in/…" /></div>
          <div className="sm:col-span-2">
            <span className={label}>Resume (PDF or Word, up to 5 MB)</span>
            {file ? (
              <div className="flex items-center gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-sm">
                <FileUp className="size-4 text-stone-500" /><span className="min-w-0 flex-1 truncate">{file.name}</span>
                <button type="button" onClick={() => setFile(null)} className="rounded p-1 text-stone-400 hover:text-stone-700" aria-label="Remove resume"><X className="size-4" /></button>
              </div>
            ) : (
              <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-stone-300 px-4 py-5 text-sm font-medium text-stone-600 hover:border-stone-500">
                <FileUp className="size-4" /> Upload your resume
              </button>
            )}
            <input ref={fileRef} type="file" accept=".pdf,.doc,.docx" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          </div>
          <div className="sm:col-span-2"><label className={label} htmlFor="ap-note">Anything you'd like us to know</label><textarea id="ap-note" className={cn(input, "min-h-[90px]")} maxLength={3000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
          {/* honeypot: hidden from people */}
          <div className="absolute -left-[9999px]" aria-hidden="true"><label>Company website<input tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} /></label></div>
        </div>
        {formError && <p className="rounded-xl bg-rose-50 px-4 py-2.5 text-sm text-rose-700" role="alert">{formError}</p>}
        <button className="flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-5 py-3 text-[15px] font-semibold text-white hover:bg-stone-800 disabled:opacity-60" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />} {job.self_book ? "Apply and pick interview time" : "Send application"}
        </button>
        <p className="text-center text-[11px] text-stone-400">Your details are shared only with {company}'s hiring team.</p>
      </form>
    </div>
  );
}

function BackBtn({ onBack }: { onBack: () => void }) {
  return (
    <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900">
      <ArrowLeft className="size-4" /> All jobs
    </button>
  );
}

