/* Public page: an applicant picks their own interview time from the panel's free slots. No login; the link is the key. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { CalendarCheck, CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, MapPin, Phone, Video } from "lucide-react";
import { cn } from "@/lib/format";
import { apiError, useAutoHeight } from "./Careers";

const BASE = import.meta.env.VITE_API_URL ?? "";

interface View {
  company: string; first_name: string; job: string; round: { name: string; mode: string; duration_min: number }; mode_label: string;
  timezone: string; closed: boolean; no_panel?: boolean;
  booked: { starts_at: string; when: string; mode: string; location: string | null; can_change: boolean } | null;
  days: { date: string; label: string; slots: { start: string; label: string }[] }[];
}

const MODE_ICON: Record<string, ReactNode> = { phone: <Phone className="size-4" />, video: <Video className="size-4" />, in_person: <MapPin className="size-4" /> };

export default function BookInterview() {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const embed = params.get("embed") === "1";
  const justApplied = params.get("new") === "1";
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [startDay, setStartDay] = useState<string | null>(null);
  useAutoHeight(embed);

  const load = useCallback(
    (from?: string | null) =>
      fetch(`${BASE}/api/public/careers/book/${encodeURIComponent(token)}${from ? `?start_day=${from}` : ""}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(await apiError(r));
          const v: View = await r.json();
          setView(v);
          setDay(Math.max(0, v.days.findIndex((d) => d.slots.length)));
          setPick(null);
        })
        .catch((e) => setError(e.message)),
    [token],
  );
  useEffect(() => {
    document.title = "Pick your interview time";
    load();
  }, [load]);

  async function confirm() {
    if (!pick) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${BASE}/api/public/careers/book/${encodeURIComponent(token)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ starts_at: pick }),
      });
      if (!r.ok) {
        setMsg(await apiError(r));
        await load(startDay);
        return;
      }
      setChanging(false);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const wrap = (c: ReactNode) =>
    embed ? <div className="bg-white p-4 text-stone-800 sm:p-6">{c}</div> : (
      <div className="min-h-screen bg-stone-50 px-4 py-10 text-stone-800"><div className="mx-auto max-w-2xl">{c}</div>
        <p className="mt-8 text-center text-[11px] text-stone-400">Scheduling by Qorvex</p></div>
    );

  if (error) return wrap(<p className="rounded-2xl bg-white p-8 text-center text-stone-500 shadow-sm">{error}</p>);
  if (!view) return wrap(<div className="grid place-items-center py-24"><Loader2 className="size-6 animate-spin text-stone-400" /></div>);

  const head = (
    <div className="mb-5">
      <p className="text-sm font-semibold text-stone-500">{view.company}</p>
      <h1 className="mt-0.5 text-2xl font-bold text-stone-900">{view.job}</h1>
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-stone-600">
        <span className="inline-flex items-center gap-1.5">{MODE_ICON[view.round.mode]} {view.round.name} · {view.mode_label}</span>
        <span className="inline-flex items-center gap-1.5"><Clock className="size-4" /> {view.round.duration_min} min</span>
      </p>
    </div>
  );

  if (view.closed)
    return wrap(<div className="rounded-2xl border border-stone-200 bg-white p-8 shadow-sm">{head}<p className="text-stone-600">This application is closed, so there's nothing to book. Thank you for your interest.</p></div>);

  if (view.booked && !changing)
    return wrap(
      <div className="rounded-2xl border border-stone-200 bg-white p-8 shadow-sm">
        {head}
        <div className="rounded-2xl bg-emerald-50 p-5 text-center">
          <CheckCircle2 className="mx-auto size-10 text-emerald-500" />
          <p className="mt-2 text-lg font-bold text-stone-900">You're booked, {view.first_name}!</p>
          <p className="mt-1 text-[15px] font-semibold text-emerald-800">{view.booked.when}</p>
          <p className="mt-1 text-sm text-stone-600">{view.booked.mode}{view.booked.location ? ` · ${view.booked.location}` : view.round.mode === "phone" ? " · we'll call you" : ""}</p>
          <p className="mt-3 text-xs text-stone-500">A calendar invite is on its way to your email.</p>
        </div>
        {view.booked.can_change ? (
          <button className="mt-5 w-full text-sm font-semibold text-stone-600 underline" onClick={() => setChanging(true)}>Need a different time?</button>
        ) : (
          <p className="mt-5 text-center text-xs text-stone-400">To change it now, please reply to the invite email.</p>
        )}
      </div>,
    );

  const d = view.days[day];
  return wrap(
    <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8">
      {justApplied && !changing && (
        <p className="mb-5 flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          <CheckCircle2 className="size-4 shrink-0" /> Application received. Now pick a time for your first interview.
        </p>
      )}
      {head}
      {view.no_panel || !view.days.length || view.days.every((x) => !x.slots.length) ? (
        <p className="rounded-xl bg-stone-50 p-6 text-center text-sm text-stone-600">
          {view.no_panel ? "Online booking isn't available right now. The team will contact you to fix a time." : "No free times in these days."}
          {!view.no_panel && view.days.length > 0 && (
            <button className="mt-3 block w-full font-semibold underline" onClick={() => { const n = nextDay(view); setStartDay(n); load(n); }}>See later dates</button>
          )}
        </p>
      ) : (
        <>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-stone-800"><CalendarCheck className="size-4" /> {changing ? "Pick a new time" : "Pick a time that suits you"}</p>
          <div className="flex items-center gap-2">
            <button className="grid size-9 shrink-0 place-items-center rounded-lg border border-stone-200 text-stone-500 disabled:opacity-30" disabled={!startDay}
              onClick={() => { setStartDay(null); load(null); }} aria-label="Earlier dates"><ChevronLeft className="size-4" /></button>
            <div className="flex flex-1 gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Day">
              {view.days.map((x, i) => (
                <button key={x.date} role="tab" aria-selected={i === day} disabled={!x.slots.length} onClick={() => { setDay(i); setPick(null); }}
                  className={cn("min-w-[78px] shrink-0 rounded-xl border px-2 py-2 text-center text-xs font-semibold transition disabled:opacity-35",
                    i === day ? "border-stone-900 bg-stone-900 text-white" : "border-stone-200 text-stone-700 hover:border-stone-400")}>
                  {x.label.split(", ")[0]}<span className="block text-[13px]">{x.label.split(", ")[1]}</span>
                </button>
              ))}
            </div>
            <button className="grid size-9 shrink-0 place-items-center rounded-lg border border-stone-200 text-stone-500" onClick={() => { const n = nextDay(view); setStartDay(n); load(n); }} aria-label="Later dates">
              <ChevronRight className="size-4" />
            </button>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4">
            {d?.slots.map((s) => (
              <button key={s.start} onClick={() => setPick(s.start)} aria-pressed={pick === s.start}
                className={cn("rounded-xl border py-2.5 text-sm font-semibold tabular-nums transition",
                  pick === s.start ? "border-emerald-600 bg-emerald-600 text-white" : "border-stone-200 text-stone-700 hover:border-stone-500")}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="mt-3 text-[11px] text-stone-400">Times are in {view.timezone.replace("_", " ")}.</p>
          {msg && <p className="mt-3 rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-800" role="alert">{msg}</p>}
          <div className="mt-5 flex gap-2">
            {changing && <button className="rounded-xl border border-stone-200 px-4 py-3 text-sm font-semibold text-stone-600" onClick={() => setChanging(false)}>Keep my time</button>}
            <button className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-stone-900 px-5 py-3 text-[15px] font-semibold text-white disabled:opacity-40" disabled={!pick || busy} onClick={confirm}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {pick ? `Book ${d?.label} at ${d?.slots.find((s) => s.start === pick)?.label}` : "Pick a time above"}
            </button>
          </div>
        </>
      )}
    </div>,
  );
}

/** The day after the last one shown. */
function nextDay(v: View): string {
  const last = v.days[v.days.length - 1]?.date;
  const d = last ? new Date(last + "T00:00:00") : new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
