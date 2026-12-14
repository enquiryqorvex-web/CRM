/* Book or move an interview. Smart Slot Finder shows times when every interviewer and the candidate are free. */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarCheck, CalendarClock, ChevronLeft, ChevronRight, Mail, MapPin, Video } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Modal } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cn, fromLocalInput, toLocalInput } from "@/lib/format";
import { MODE_LABEL, useHiringAction, useHiringMeta, type Clash, type EmailResult, type IMode, type InterviewT, type Round, type Slots } from "@/lib/hiring";
import { useUsers } from "@/lib/queries";
import { useQuery } from "@tanstack/react-query";

const DURATIONS = [15, 30, 45, 60, 90, 120];

export function reportEmails(emails: EmailResult[] | undefined) {
  if (!emails?.length) return;
  const sent = emails.filter((e) => e.ok).length;
  const failed = emails.filter((e) => !e.ok);
  if (sent) toast.success(`Invite emailed to ${sent} ${sent === 1 ? "person" : "people"}`);
  if (failed.length) toast.warning(failed[0].error ?? "Some emails couldn't be sent");
}

export function ScheduleModal({ appId, candidate, rounds, suggest, existing, onClose }: {
  appId: number; candidate: string; rounds: Round[]; suggest?: Round | null; existing?: InterviewT; onClose: () => void;
}) {
  const meta = useHiringMeta();
  const users = useUsers();
  const act = useHiringAction();
  const first = existing ? null : suggest ?? rounds[0] ?? null;
  const [name, setName] = useState(existing?.name ?? first?.name ?? "First round");
  const [mode, setMode] = useState<IMode>(existing?.mode ?? first?.mode ?? "video");
  const [duration, setDuration] = useState(existing?.duration_min ?? first?.duration_min ?? 45);
  const [panel, setPanel] = useState<number[]>(existing?.panel.map((p) => p.user_id) ?? []);
  const [location, setLocation] = useState(existing?.location ?? "");
  const [pick, setPick] = useState<string | null>(existing?.starts_at ?? null);
  const [manual, setManual] = useState(false);
  const [startDay, setStartDay] = useState<string | null>(null);
  const [emailC, setEmailC] = useState(true);
  const [emailP, setEmailP] = useState(true);
  const [clashes, setClashes] = useState<Clash[] | null>(null);

  useEffect(() => {
    if (meta.data) {
      setEmailC(meta.data.email_candidate);
      setEmailP(meta.data.email_panel);
    }
  }, [meta.data]);

  const slots = useQuery({
    queryKey: ["hiring", "slots", appId, panel, duration, startDay, existing?.id],
    queryFn: async () => (await api.post<Slots>("/api/hiring/slots", {
      interviewer_ids: panel, duration_min: duration, application_id: appId, start_day: startDay ?? undefined, days: 5, exclude_interview: existing?.id,
    })).data,
    enabled: panel.length > 0,
  });

  const active = useMemo(() => (users.data ?? []).filter((u) => u.is_active), [users.data]);
  const roundNames = rounds.map((r) => r.name);

  function chooseRound(n: string) {
    setName(n);
    const r = rounds.find((x) => x.name === n);
    if (r) {
      setMode(r.mode);
      setDuration(r.duration_min);
    }
  }

  function shiftDays(dir: 1 | -1) {
    const days = slots.data?.days ?? [];
    if (!days.length) return;
    const base = new Date((dir === 1 ? days[days.length - 1].date : days[0].date) + "T00:00:00");
    base.setDate(base.getDate() + (dir === 1 ? 1 : -7));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    setStartDay((base < today ? today : base).toISOString().slice(0, 10));
  }

  async function book(force = false) {
    if (!name.trim()) return toast.error("Name the round");
    if (!panel.length) return toast.error("Pick at least one interviewer");
    if (!pick) return toast.error("Pick a time");
    const body = { name: name.trim(), mode, starts_at: pick, duration_min: duration, interviewer_ids: panel, location: location.trim() || null,
      email_candidate: emailC, email_panel: emailP, force };
    try {
      const r = existing
        ? await act.mutateAsync({ method: "put", url: `/api/hiring/interviews/${existing.id}`, body })
        : await act.mutateAsync({ method: "post", url: `/api/hiring/applications/${appId}/interviews`, body });
      toast.success(existing ? "Interview updated" : `${name} booked for ${candidate}`);
      reportEmails(r.emails);
      onClose();
    } catch (e) {
      const d = (e as { response?: { status?: number; data?: { detail?: { code?: string; clashes?: Clash[] } } } }).response;
      if (d?.status === 409 && d.data?.detail?.code === "clash") setClashes(d.data.detail.clashes ?? []);
      else toast.error(errorMessage(e, "Couldn't book the interview"));
    }
  }

  const pickedLabel = pick ? new Date(pick).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null;

  return (
    <Modal open onClose={onClose} title={existing ? `Change interview · ${candidate}` : `Book interview · ${candidate}`} width="max-w-4xl">
      <div className="grid gap-6 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
        {/* the round */}
        <div className="space-y-4">
          <div>
            <label className="label" htmlFor="iv-name">Round</label>
            {roundNames.length > 0 && !existing ? (
              <select id="iv-name" className="input" value={roundNames.includes(name) ? name : "__other"} onChange={(e) => chooseRound(e.target.value === "__other" ? "" : e.target.value)}>
                {roundNames.map((n) => <option key={n} value={n}>{n}</option>)}
                <option value="__other">Something else…</option>
              </select>
            ) : null}
            {(!roundNames.length || existing || !roundNames.includes(name)) && (
              <input id={roundNames.length && !existing ? "iv-name-text" : "iv-name"} className={cn("input", roundNames.length > 0 && !existing && "mt-2")}
                placeholder="e.g. HR round" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            )}
          </div>
          <div>
            <span className="label">How</span>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-stone-100 p-1">
              {(Object.keys(MODE_LABEL) as IMode[]).map((m) => (
                <button key={m} type="button" onClick={() => setMode(m)}
                  className={cn("rounded-lg px-2 py-1.5 text-xs font-semibold transition", mode === m ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800")}>
                  {MODE_LABEL[m].replace(" call", "")}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="iv-dur">Length</label>
            <select id="iv-dur" className="input" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {[...new Set([...DURATIONS, duration])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d} minutes</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="iv-loc">{mode === "video" ? "Meeting link" : mode === "in_person" ? "Place" : "Number to call (optional)"}</label>
            <div className="relative">
              {mode === "video" ? <Video className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" /> : <MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />}
              <input id="iv-loc" className="input pl-9" maxLength={500} value={location} onChange={(e) => setLocation(e.target.value)}
                placeholder={mode === "video" ? "Google Meet / Zoom link" : mode === "in_person" ? "Office address, room" : "We'll call the candidate"} />
            </div>
          </div>
          <div>
            <span className="label">Interviewers</span>
            <div className="max-h-52 space-y-1 overflow-y-auto rounded-xl p-1 ring-1 ring-stone-200">
              {active.map((u) => {
                const on = panel.includes(u.id);
                return (
                  <button key={u.id} type="button" onClick={() => { setPanel(on ? panel.filter((x) => x !== u.id) : [...panel, u.id]); setPick(existing ? pick : null); setClashes(null); }}
                    className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition", on ? "bg-brand-50 text-brand-900 ring-1 ring-brand-200" : "hover:bg-stone-50")}
                    aria-pressed={on}>
                    <Avatar name={u.name} size="sm" className="size-6 text-[10px]" />
                    <span className="min-w-0 flex-1 truncate font-medium">{u.name}</span>
                    {on && <span className="text-xs font-bold text-brand-700">✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* the time */}
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-bold text-stone-900"><CalendarCheck className="size-4 text-brand-600" /> Free times for everyone</p>
            <div className="flex items-center gap-1">
              <button type="button" className="btn-ghost p-1.5" aria-label="Earlier days" onClick={() => shiftDays(-1)} disabled={!startDay}><ChevronLeft className="size-4" /></button>
              <button type="button" className="btn-ghost p-1.5" aria-label="Later days" onClick={() => shiftDays(1)}><ChevronRight className="size-4" /></button>
            </div>
          </div>
          {!panel.length ? (
            <div className="grid h-64 place-items-center rounded-2xl border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500">
              Pick the interviewers. Qorvex checks their leave, holidays, working hours and other interviews, and shows only times that work for everyone.
            </div>
          ) : slots.isLoading ? (
            <div className="h-64 animate-pulse rounded-2xl bg-stone-100" />
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {slots.data?.days.map((d) => (
                <div key={d.date} className="min-w-0 rounded-xl bg-stone-50 p-2 ring-1 ring-stone-200/70">
                  <p className="mb-2 text-center text-xs font-bold text-stone-700">{d.label}</p>
                  <div className="space-y-1">
                    {d.slots.map((s) => (
                      <button key={s.start} type="button" onClick={() => { setPick(s.start); setManual(false); setClashes(null); }}
                        className={cn("w-full rounded-lg px-1 py-1.5 text-xs font-semibold tabular-nums transition",
                          pick === s.start ? "bg-qorvex text-white shadow-sm" : "bg-white text-stone-700 ring-1 ring-stone-200 hover:ring-brand-300")}>
                        {s.label}
                      </button>
                    ))}
                    {d.more > 0 && <p className="text-center text-[10px] text-stone-400">+{d.more} more</p>}
                    {!d.slots.length && (
                      <p className="px-1 py-2 text-center text-[11px] leading-snug text-stone-400" title={d.blocked.join("\n")}>
                        {d.blocked.length ? d.blocked[0] : "No common free time"}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          {slots.data?.work_start && (
            <p className="mt-2 text-[11px] text-stone-400">Working hours {slots.data.work_start}–{slots.data.work_end}. A {duration}-minute gap is kept clear, with a short buffer around other interviews.</p>
          )}
          <div className="mt-3">
            <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setManual(!manual)}>
              {manual ? "Use the free times" : "Pick my own time instead"}
            </button>
            {manual && (
              <input type="datetime-local" className="input mt-2 w-auto" aria-label="Interview time" value={pick ? toLocalInput(pick) : ""}
                onChange={(e) => { setPick(e.target.value ? fromLocalInput(e.target.value) : null); setClashes(null); }} />
            )}
          </div>

          {clashes && (
            <div className="mt-4 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
              <p className="flex items-center gap-1.5 text-sm font-bold text-amber-900"><AlertTriangle className="size-4" /> Not everyone can make it</p>
              <ul className="mt-1 space-y-0.5 text-xs text-amber-900">{clashes.map((c, i) => <li key={i}><b>{c.name}</b>: {c.reason}</li>)}</ul>
              <button type="button" className="btn-outline mt-2 px-3 py-1.5 text-xs" onClick={() => book(true)} disabled={act.isPending}>Book anyway</button>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4">
            <div className="space-y-1 text-xs text-stone-600">
              <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={emailC} onChange={(e) => setEmailC(e.target.checked)} /> Email the candidate a calendar invite</label>
              <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={emailP} onChange={(e) => setEmailP(e.target.checked)} /> Email the interviewers</label>
              {meta.data && !meta.data.email_ready && (emailC || emailP) && (
                <p className="flex items-center gap-1 text-amber-700"><Mail className="size-3" /> Email isn't connected yet, so nothing will be sent.</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              {pickedLabel && <span className="flex items-center gap-1 text-sm font-semibold text-stone-800"><CalendarClock className="size-4 text-brand-600" /> {pickedLabel}</span>}
              <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary" disabled={act.isPending || !pick || !panel.length} onClick={() => book(false)}>
                {existing ? "Save" : "Book"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
