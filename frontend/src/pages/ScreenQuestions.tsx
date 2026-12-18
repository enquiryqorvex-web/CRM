/* Public page: a candidate answers the job's screening questions (salary, notice, city + the job's own). No login; the link is the key. */
import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { CheckCircle2, ClipboardList, Loader2, MapPin } from "lucide-react";
import { cn } from "@/lib/format";
import { apiError } from "./Careers";

const BASE = import.meta.env.VITE_API_URL ?? "";

interface Q { id: string; text: string; kind: "number" | "text" | "yesno" }
interface View { company: string; job: string; location: string | null; first_name: string; questions: Q[]; done: boolean; closed: boolean }

const REQUIRED = new Set(["experience", "expected_ctc", "notice_days"]);

export default function ScreenQuestions() {
  const { token = "" } = useParams();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [hp, setHp] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    document.title = "A few quick questions";
    fetch(`${BASE}/api/public/screen/${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(await apiError(r));
        setView(await r.json());
      })
      .catch((e) => setError(e.message));
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${BASE}/api/public/screen/${encodeURIComponent(token)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers, website: hp || null }),
      });
      if (!r.ok) setMsg(await apiError(r));
      else setSent(true);
    } finally {
      setBusy(false);
    }
  }

  const wrap = (c: React.ReactNode) => (
    <div className="min-h-screen bg-stone-50 px-4 py-10 text-stone-800">
      <div className="mx-auto max-w-xl">{c}</div>
      <p className="mt-8 text-center text-[11px] text-stone-400">Screening by Qorvex</p>
    </div>
  );
  if (error) return wrap(<p className="rounded-2xl bg-white p-8 text-center text-stone-500 shadow-sm">{error}</p>);
  if (!view) return wrap(<div className="grid place-items-center py-24"><Loader2 className="size-6 animate-spin text-stone-400" /></div>);

  const head = (
    <div className="mb-6">
      <p className="text-sm font-semibold text-stone-500">{view.company}</p>
      <h1 className="mt-0.5 text-2xl font-bold text-stone-900">{view.job}</h1>
      {view.location && <p className="mt-1 flex items-center gap-1.5 text-sm text-stone-600"><MapPin className="size-4" /> {view.location}</p>}
    </div>
  );
  if (sent || view.done)
    return wrap(
      <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
        {head}
        <CheckCircle2 className="mx-auto size-10 text-emerald-500" />
        <p className="mt-2 text-lg font-bold text-stone-900">Thank you, {view.first_name}!</p>
        <p className="mt-1 text-sm text-stone-600">We've got your answers. The team will get back to you soon.</p>
      </div>,
    );
  if (view.closed)
    return wrap(<div className="rounded-2xl border border-stone-200 bg-white p-8 shadow-sm">{head}<p className="text-stone-600">This application is closed. Thank you for your interest.</p></div>);

  return wrap(
    <form onSubmit={submit} className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8">
      {head}
      <p className="mb-5 flex items-center gap-2 rounded-xl bg-stone-50 px-4 py-3 text-sm text-stone-700">
        <ClipboardList className="size-4 shrink-0 text-stone-500" /> Hi {view.first_name}, please answer these {view.questions.length} quick questions. It takes about 2 minutes.
      </p>
      <div className="space-y-5">
        {view.questions.map((q, i) => (
          <div key={q.id}>
            <label className="mb-1.5 block text-[15px] font-semibold text-stone-800" htmlFor={`sq-${q.id}`}>
              {i + 1}. {q.text}{REQUIRED.has(q.id) && <span className="text-rose-600"> *</span>}
            </label>
            {q.kind === "yesno" ? (
              <div className="flex gap-2" role="radiogroup" aria-label={q.text}>
                {["Yes", "No"].map((o) => (
                  <button key={o} type="button" role="radio" aria-checked={answers[q.id] === o.toLowerCase()} onClick={() => setAnswers({ ...answers, [q.id]: o.toLowerCase() })}
                    className={cn("flex-1 rounded-xl border py-2.5 text-sm font-semibold transition",
                      answers[q.id] === o.toLowerCase() ? "border-stone-900 bg-stone-900 text-white" : "border-stone-200 text-stone-700 hover:border-stone-400")}>
                    {o}
                  </button>
                ))}
              </div>
            ) : q.kind === "number" ? (
              <input id={`sq-${q.id}`} inputMode="decimal" required={REQUIRED.has(q.id)} maxLength={20}
                className="w-full rounded-xl border border-stone-300 px-4 py-3 text-[15px] outline-none focus:border-stone-900"
                value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value.replace(/[^\d.,]/g, "") })} />
            ) : (
              <textarea id={`sq-${q.id}`} rows={q.id === "location" ? 1 : 2} maxLength={1000}
                className="w-full rounded-xl border border-stone-300 px-4 py-3 text-[15px] outline-none focus:border-stone-900"
                value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
            )}
          </div>
        ))}
      </div>
      <input type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={hp} onChange={(e) => setHp(e.target.value)} name="website" />
      {msg && <p className="mt-4 rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-800" role="alert">{msg}</p>}
      <button className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-5 py-3 text-[15px] font-semibold text-white disabled:opacity-40" disabled={busy}>
        {busy && <Loader2 className="size-4 animate-spin" />} Send my answers
      </button>
    </form>,
  );
}
