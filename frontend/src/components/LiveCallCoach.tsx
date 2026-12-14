import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Lightbulb, Loader2, MessageCircleQuestion, Mic, Radio, Save, ShieldAlert, Square, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, type Lead } from "@/lib/api";
import { PLAYBOOK, type PlaybookEntry } from "@/lib/playbook";
import { cn } from "@/lib/format";
import { useUploadCall } from "@/lib/queries";

/* Phone on speaker + laptop mic: the browser records short clips, local Whisper transcribes each one,
   and the AI coach watches the conversation for signs the lead is slipping away. */

const CLIP_MS = 8000; // shorter = faster transcript, but more AI calls (~7.5/min at 8 s)
const COACH_GAP_MS = 12000; // keeps Gemini free-tier usage low (~5 calls/min max)

export type Lang = "tanglish" | "tamil" | "english" | "hindi";
export const LANGS: { k: Lang; label: string; whisper: string }[] = [
  { k: "tanglish", label: "Tanglish", whisper: "" },
  { k: "tamil", label: "Tamil", whisper: "ta" },
  { k: "english", label: "English", whisper: "en" },
  { k: "hindi", label: "Hinglish", whisper: "hi" },
];

interface Coach {
  risk_level: "low" | "medium" | "high";
  risk_score: number;
  customer_mood: "positive" | "neutral" | "hesitant" | "negative";
  headline: string;
  signals: { type: string; evidence: string }[];
  say_now: string;
  say_now_english: string;
  ask_next: string;
  avoid: string[];
  still_missing: string[];
}

interface Line {
  at: number; // seconds from start
  text: string;
}

/** Instant (no-AI) loss-signal detection, so the rep gets a tip within seconds. */
const INSTANT: { re: RegExp; entry: number }[] = [
  { re: /(costly|expensive|too much|price.{0,20}(high|adhigam|jaasthi|jasthi|more)|rate.{0,15}(adhigam|jaasthi|high)|vilai|budget.{0,15}(illa|kammi|over)|விலை|அதிகம்)/i, entry: 0 },
  { re: /(family|wife|husband|veetla|veettula|amma|appa|parents|discuss pann|kettu solren|குடும்ப)/i, entry: 1 },
  { re: /(other project|vera project|vera builder|vera company|compar|competitor|already (seen|booked)|வேற)/i, entry: 2 },
  { re: /(later|aprom|apram|appuram|not now|ippo venaam|ippo illa|next month|next year|yosi|think (about|and)|call (me )?back|அப்புறம்|யோசி)/i, entry: 3 },
  { re: /(whatsapp.{0,20}(anupp|send|podu)|send (me )?(the )?details|details anupp)/i, entry: 4 },
  { re: /(loan|emi|bank)/i, entry: 5 },
  { re: /(too far|romba dooram|dhooram|distance|location.{0,15}(illa|not|far))/i, entry: 6 },
  { re: /(just enquir|summa|chumma|just asking|not interested|venaam|வேண்டாம்)/i, entry: 7 },
];

function detectInstant(text: string): PlaybookEntry | null {
  for (const r of INSTANT) if (r.re.test(text)) return PLAYBOOK[r.entry] ?? null;
  return null;
}

const RISK = {
  low: { label: "Low risk", cls: "border-emerald-200 bg-emerald-50 text-emerald-800", bar: "bg-emerald-500", icon: CheckCircle2 },
  medium: { label: "Lead slipping", cls: "border-amber-200 bg-amber-50 text-amber-800", bar: "bg-amber-500", icon: AlertTriangle },
  high: { label: "HIGH RISK: about to lose", cls: "border-rose-300 bg-rose-50 text-rose-800", bar: "bg-rose-500", icon: ShieldAlert },
};

function mmss(s: number) {
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
}

/** Dialer mode: listen to a CRM call's audio (both sides, no speaker needed) instead of the laptop mic. */
export interface CoachCall {
  /** Rep + customer mixed; null until the customer answers. */
  stream: MediaStream | null;
  /** True while the call is connected. */
  active: boolean;
  language: Lang;
}

export function LiveCallCoach({ lead, compact = false, bare = false, call }: { lead: Lead; compact?: boolean; bare?: boolean; call?: CoachCall }) {
  const [phase, setPhase] = useState<"idle" | "live" | "ended">("idle");
  const [pickedLang, setLang] = useState<Lang>("tanglish");
  const lang = call?.language ?? pickedLang;
  const [consent, setConsent] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [coach, setCoach] = useState<Coach | null>(null);
  const [instant, setInstant] = useState<PlaybookEntry | null>(null);
  const [coaching, setCoaching] = useState(false);
  const [pending, setPending] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [warn, setWarn] = useState<string | null>(null);
  const upload = useUploadCall(lead.id);

  // Mutable call state lives in refs so the recorder loop never reads stale React state.
  const stream = useRef<MediaStream | null>(null);
  const ownsStream = useRef(true); // false in dialer mode: the dialer owns the call audio and stops it
  const recorder = useRef<MediaRecorder | null>(null);
  const running = useRef(false);
  const startedAt = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const transcript = useRef("");
  const lastCoachAt = useRef(0);
  const coachBusy = useRef(false);
  const langRef = useRef(lang);
  langRef.current = lang;
  const transcriptBox = useRef<HTMLDivElement>(null);

  useEffect(() => () => stopAll(), []); // stop the mic if the rep navigates away mid-call

  // Dialer mode: start when the customer answers, stop when the call ends.
  const callStream = call?.stream ?? null;
  const callActive = call?.active ?? false;
  useEffect(() => {
    if (!call) return;
    if (callActive && callStream && !running.current) begin(callStream, false);
    else if (!callActive && running.current) end();
  }, [callActive, callStream]);

  useEffect(() => {
    if (phase !== "live") return;
    const t = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    transcriptBox.current?.scrollTo({ top: transcriptBox.current.scrollHeight, behavior: "smooth" });
  }, [lines]);

  function releaseStream() {
    if (ownsStream.current) stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }

  function stopAll() {
    running.current = false;
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseStream();
  }

  async function runCoach(force = false) {
    if (coachBusy.current || transcript.current.trim().length < 15) return;
    if (!force && Date.now() - lastCoachAt.current < COACH_GAP_MS) return;
    coachBusy.current = true;
    lastCoachAt.current = Date.now();
    setCoaching(true);
    try {
      const r = await api.post<Coach>(`/api/leads/${lead.id}/live/coach`, { transcript: transcript.current, language: langRef.current });
      setCoach(r.data);
    } catch (e) {
      setWarn(errorMessage(e, "AI coach could not respond. The instant tips still work."));
    } finally {
      coachBusy.current = false;
      setCoaching(false);
    }
  }

  async function sendClip(blob: Blob, at: number) {
    if (blob.size < 1000) return;
    const fd = new FormData();
    fd.append("file", blob, "clip.webm");
    fd.append("consent", "true");
    fd.append("language", LANGS.find((l) => l.k === langRef.current)?.whisper ?? "");
    fd.append("context", transcript.current.slice(-300));
    try {
      const r = await api.post<{ text: string }>(`/api/leads/${lead.id}/live/transcribe`, fd);
      const text = r.data.text.trim();
      if (!text) return;
      setWarn(null);
      transcript.current += (transcript.current ? "\n" : "") + `[${mmss(at)}] ${text}`;
      setLines((l) => [...l, { at, text }]);
      const hit = detectInstant(text);
      if (hit) setInstant(hit);
      void runCoach(!!hit); // a loss phrase skips the wait and asks the AI right away
    } catch (e) {
      setWarn(errorMessage(e, "A few seconds of audio could not be transcribed."));
    }
  }

  function recordClip() {
    if (!running.current || !stream.current) return;
    const mime = pickMime();
    const rec = new MediaRecorder(stream.current, mime ? { mimeType: mime } : undefined);
    const parts: Blob[] = [];
    const at = (Date.now() - startedAt.current) / 1000;
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = () => {
      if (running.current) recordClip(); // start the next clip immediately so no speech is missed
      else releaseStream();
      const blob = new Blob(parts, { type: rec.mimeType || "audio/webm" });
      setPending((p) => p + 1);
      // Upload in order, one at a time, so the transcript stays in sequence.
      queue.current = queue.current.then(() => sendClip(blob, at)).finally(() => setPending((p) => p - 1));
    };
    recorder.current = rec;
    rec.start();
    setTimeout(() => rec.state === "recording" && rec.stop(), CLIP_MS);
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("This browser can't use the microphone here. Use Chrome/Edge on http://localhost or an https:// address.");
      return;
    }
    let mic: MediaStream;
    try {
      // Echo cancellation off: we WANT the phone speaker's audio (the customer) in the recording.
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      toast.error("Microphone permission was blocked. Allow the mic for this site and try again.");
      return;
    }
    begin(mic, true);
  }

  function begin(source: MediaStream, owns: boolean) {
    stream.current = source;
    ownsStream.current = owns;
    transcript.current = "";
    lastCoachAt.current = Date.now();
    setLines([]);
    setCoach(null);
    setInstant(null);
    setWarn(null);
    setElapsed(0);
    startedAt.current = Date.now();
    running.current = true;
    setPhase("live");
    recordClip();
  }

  function end() {
    running.current = false;
    // Cut the current clip now; it is still transcribed, then the mic is released in onstop.
    if (recorder.current?.state === "recording") recorder.current.stop();
    setPhase("ended");
  }

  async function save() {
    await queue.current;
    const text = transcript.current.trim();
    if (text.length < 20) return toast.error("The transcript is too short to analyse.");
    try {
      await upload.mutateAsync({ transcript: text, consent: false });
      toast.success("Call saved. Full AI analysis is running below.", { description: "Review and apply the CRM updates when it's ready." });
      reset();
    } catch (e) {
      toast.error(errorMessage(e, "Could not save the call"));
    }
  }

  function reset() {
    stopAll();
    transcript.current = "";
    setLines([]);
    setCoach(null);
    setInstant(null);
    setConsent(false);
    setPhase("idle");
  }

  /* ---------------------------------------------------------------- idle */
  if (phase === "idle" && call) {
    return (
      <div className="rounded-xl border border-dashed border-stone-200 p-4 text-xs text-stone-500">
        <Radio className="mr-1.5 inline size-3.5 text-rose-500" />
        The live coach starts listening when the customer answers.
      </div>
    );
  }
  if (phase === "idle") {
    return (
      <div className={cn(!bare && "card p-5", !bare && compact && "p-4")}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {!bare && (
              <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-stone-900">
                <Radio className="size-4 text-rose-500" /> Live coach
              </h3>
            )}
            <p className="max-w-xl text-sm text-stone-600">
              Put the phone on <b>speaker</b> near the laptop and start. You'll see the conversation as it happens, a warning when the customer starts slipping, and
              what to say next.
            </p>
          </div>
          <div className="inline-flex rounded-xl bg-stone-100 p-1">
            {LANGS.map((l) => (
              <button
                key={l.k}
                onClick={() => setLang(l.k)}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-xs font-semibold transition",
                  lang === l.k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
                )}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl bg-stone-50 p-3 text-xs text-stone-600">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>
            <b className="text-stone-800">The customer knows this call is being assisted and agreed.</b> Short audio clips are sent for transcription (Google Gemini)
            and are not stored; only the text is kept if you save the call.
          </span>
        </label>
        <button className="btn-jade mt-4 w-full py-3" disabled={!consent} onClick={start}>
          <Mic className="size-4" /> Start coaching
        </button>
      </div>
    );
  }

  /* ---------------------------------------------------------------- live / ended */
  const risk = coach ? RISK[coach.risk_level] : null;
  return (
    <div className={cn("overflow-hidden", bare ? "rounded-xl border border-stone-200" : "card")}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-5 py-3">
        <div className="flex items-center gap-2 text-sm font-bold text-stone-900">
          {phase === "live" ? (
            <span className="relative flex size-2.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-400 opacity-75" />
              <span className="relative inline-flex size-2.5 rounded-full bg-rose-500" />
            </span>
          ) : (
            <Square className="size-3.5 text-stone-400" />
          )}
          {phase === "live" ? "Listening" : "Call ended"} · <span className="tabular-nums text-stone-500">{mmss(elapsed)}</span>
          {(pending > 0 || coaching) && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-stone-400">
              <Loader2 className="size-3 animate-spin" /> {coaching ? "AI thinking" : "transcribing"}
            </span>
          )}
        </div>
        {call ? null : phase === "live" ? (
          <button className="btn-outline border-rose-200 py-1.5 text-xs text-rose-700 hover:bg-rose-50" onClick={end}>
            <Square className="size-3.5" /> End call
          </button>
        ) : (
          <div className="flex gap-2">
            <button className="btn-ghost py-1.5 text-xs" onClick={reset}>
              <X className="size-3.5" /> Discard
            </button>
            <button className="btn-jade py-1.5 text-xs" disabled={upload.isPending || pending > 0} onClick={save}>
              {upload.isPending || pending > 0 ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              {pending > 0 ? "Finishing transcript…" : "Save & full analysis"}
            </button>
          </div>
        )}
      </div>

      <div className={cn("grid grid-cols-1 gap-0", !compact && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]")}>
        {/* Coach */}
        <div className="space-y-3 p-5">
          {risk && coach ? (
            <div className={cn("rounded-2xl border-2 p-4", risk.cls, coach.risk_level === "high" && "ring-4 ring-rose-200")}>
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-sm font-extrabold">
                  <risk.icon className="size-4" /> {risk.label}
                </p>
                <span className="text-xs font-bold tabular-nums">{coach.risk_score}% loss risk</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/70">
                <div className={cn("h-full rounded-full transition-all duration-700", risk.bar)} style={{ width: `${coach.risk_score}%` }} />
              </div>
              <p className="mt-2 text-sm font-semibold">{coach.headline}</p>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-stone-200 p-4 text-xs text-stone-500">
              {lines.length ? "AI is reading the conversation…" : "Start talking. The first coaching appears after a few sentences."}
            </div>
          )}

          {coach && (
            <div className="rounded-2xl border border-brand-200 bg-brand-50/50 p-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-brand-700">
                <Lightbulb className="size-3.5" /> Say this now
              </p>
              <p className="mt-1.5 text-base font-semibold leading-snug text-stone-900">{coach.say_now}</p>
              {lang !== "english" && <p className="mt-1 text-xs text-stone-500">{coach.say_now_english}</p>}
              <p className="mt-3 text-[11px] font-bold uppercase tracking-wide text-brand-700">Then ask</p>
              <p className="mt-1 text-sm font-medium text-stone-800">{coach.ask_next}</p>
            </div>
          )}

          {instant && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-700">
                <Zap className="size-3.5" /> Instant tip: {instant.objection}
              </p>
              <p className="mt-1.5 text-sm font-medium text-stone-800">{lang === "english" ? instant.english : instant.tanglish}</p>
              <p className="mt-1 text-xs text-stone-500">Ask: {instant.ask}</p>
            </div>
          )}

          {coach && (coach.signals.length > 0 || coach.avoid.length > 0 || coach.still_missing.length > 0) && (
            <div className="grid gap-3 text-xs sm:grid-cols-2">
              {coach.signals.length > 0 && (
                <div className="sm:col-span-2">
                  <p className="font-bold text-stone-700">Warning signs heard</p>
                  <ul className="mt-1 space-y-1">
                    {coach.signals.map((s, i) => (
                      <li key={i} className="text-stone-600">
                        <span className="mr-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-700">{s.type.replace("_", " ")}</span>
                        {s.evidence}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {coach.avoid.length > 0 && (
                <div>
                  <p className="font-bold text-stone-700">Don't</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-stone-600">
                    {coach.avoid.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </div>
              )}
              {coach.still_missing.length > 0 && (
                <div>
                  <p className="font-bold text-stone-700">Still find out</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-stone-600">
                    {coach.still_missing.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {warn && <p className="rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-600">{warn}</p>}
          {phase === "live" && (
            <button className="btn-outline w-full py-1.5 text-xs" disabled={coaching || lines.length === 0} onClick={() => runCoach(true)}>
              <MessageCircleQuestion className="size-3.5" /> Ask AI now
            </button>
          )}
        </div>

        {/* Transcript */}
        <div className={cn("border-t border-stone-100 p-5", !compact && "lg:border-l lg:border-t-0")}>
          <p className="text-[11px] font-bold uppercase tracking-wide text-stone-400">Live transcript</p>
          <div ref={transcriptBox} className="mt-2 max-h-80 space-y-1.5 overflow-y-auto pr-1 text-sm">
            {lines.length === 0 ? (
              <p className="text-xs text-stone-400">Words appear here every few seconds…</p>
            ) : (
              lines.map((l, i) => (
                <p key={i} className="text-stone-700">
                  <span className="mr-2 font-mono text-[11px] text-stone-400">{mmss(l.at)}</span>
                  {l.text}
                </p>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
