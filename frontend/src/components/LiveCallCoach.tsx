import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Lightbulb, Loader2, MessageCircleQuestion, Mic, Radio, Save, ShieldAlert, Square, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { isAxiosError } from "axios";
import { api, errorMessage, type Lead } from "@/lib/api";
import { PLAYBOOK, type PlaybookEntry } from "@/lib/playbook";
import { cn } from "@/lib/format";
import { useUploadCall } from "@/lib/queries";
import { openLiveStream, streamCoach, type CoachEvent, type LiveStream, type StreamEvent } from "@/lib/liveStream";

/* Phone on speaker + laptop mic. Two modes:
   - Real time (Sarvam key set on the server): the mic streams continuously, words arrive in about a second, a personal
     tip card (prepared when the call starts) shows the moment a common worry is heard, and the AI advice is written
     word by word after each sentence.
   - Clips (fallback): the browser records 8-second clips, each is transcribed, and the AI coach runs every ~12 s. */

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
  heard: string; // the customer's latest words, quoted from the transcript ("" = nothing clear yet)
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

/** Instant (no-AI) loss-signal detection, so the rep gets a tip within seconds.
    Whole words only (so "premium" never matches "emi"), and only on what the customer says, never the rep's own lines. */
const INSTANT: { re: RegExp; entry: number }[] = [
  { re: /\b(too costly|costly|expensive|too much|price (is )?(too )?(high|adhigam|jaasthi|jasthi)|rate (romba )?(adhigam|jaasthi|jasthi|high)|vilai (adhigam|jaasthi)|budget (illa|kammi|over|exceed)|out of (my )?budget)\b|விலை அதிகம்/i, entry: 0 },
  { re: /\b(discuss (with|panni|pannitu)|(wife|husband|family|amma|appa|parents|veetla|veettula) (kitta|kooda|with)?\s*(kettu|ketu|discuss|pesi|solli)|kettu solren|ketu solren)\b|குடும்ப/i, entry: 1 },
  { re: /\b(other project|vera project|vera builder|vera company|another builder|another project|already (seen|booked)|better (offer|deal|price) (somewhere|elsewhere|there))\b/i, entry: 2 },
  { re: /\b(call (me )?(back )?later|later (pesalam|paakalam|call)|aprom (pesalam|paakalam|call)|apram (pesalam|paakalam|call)|appuram (pesalam|paakalam)|not now|ippo (venaam|vendam|illa)|next (month|year) (paakalam|pesalam|than|tha)|yosichu (solren|soldren)|think (about it|and (tell|say|let))|let me think)\b|அப்புறம்|யோசிச்சு/i, entry: 3 },
  { re: /\b(whatsapp (la|le|il|-?la)? ?(anuppunga|anupunga|send pannunga|podunga)|send (me )?(the )?details|details anuppunga|details anupunga)\b/i, entry: 4 },
  { re: /\b(loan (kidaikuma|kidaikkuma|approve|approval|eligib)|emi (evlo|evvalavu|how much|romba)|bank loan)\b/i, entry: 5 },
  { re: /\b(too far|romba (dooram|dhooram|thooram)|distance (adhigam|jaasthi|romba)|location (pidikala|sari illa|not good))\b/i, entry: 6 },
  { re: /\b(just enquir\w*|summa (than|tha|kettaen|ketten)|chumma (than|tha|kettaen|ketten)|just asking|not interested|interest illa|venaam sir|vendam sir)\b|வேண்டாம்/i, entry: 7 },
];

/** The customer's lines in one transcribed clip: "Customer:" lines and unlabelled lines, never "Rep:" lines. */
/**
 * The same worries in Tamil script. With Tamil selected, Sarvam's live (partial) words always arrive in Tamil
 * script, English words included ("ப்ரைஸ் இஸ் டூ ஹை"); only the finished sentence comes back in English letters.
 * Matching these lets the tip show while the customer is still talking. (No \b: it doesn't work on Tamil letters.)
 */
const W = "[^.?!]{0,30}"; // a few words in between, same sentence
const INSTANT_TAMIL: { re: RegExp; entry: number }[] = [
  { re: new RegExp(`(ப்ரைஸ்|ப்ரைஸ|விலை|ரேட்|காஸ்ட்)${W}(அதிகம்|ஜாஸ்தி|ஹை|டூ மச்)|காஸ்ட்லி|எக்ஸ்பென்சிவ்|பட்ஜெட்${W}(இல்ல|கம்மி|ஓவர்|எக்ஸீட்)|அவுட் ஆஃப்${W}பட்ஜெட்`), entry: 0 },
  { re: new RegExp(`(வைஃப்|வைப்|ஹஸ்பண்ட்|ஃபேமிலி|அம்மா|அப்பா|வீட்டுல|வீட்ல|பேரண்ட்ஸ்)${W}(கிட்ட|கூட|டாக்|டிஸ்கஸ்|கேட்டு|பேசி|சொல்லி)|(டாக் டு|டிஸ்கஸ் வித்|ஆஸ்க்)${W}(வைஃப்|வைப்|ஹஸ்பண்ட்|ஃபேமிலி|பேரண்ட்ஸ்|மதர்|ஃபாதர்)|டிஸ்கஸ்|கேட்டு சொல்ற|குடும்ப`), entry: 1 },
  { re: new RegExp(`(வேற|அதர்|அனதர்) ?(ப்ராஜெக்ட்|ப்ராஜக்ட்|பில்டர்|கம்பெனி)|ஆல்ரெடி ?(புக்|சீன்|பார்த்)|பெட்டர் (ஆஃபர்|டீல்)`), entry: 2 },
  { re: new RegExp(`லேட்டர்|அப்புறம்|அப்றம்|அப்ரம்|யோசிச்சு|நாட் நவ்|இப்போ ?(வேண்டாம்|வேணாம்|இல்ல)|லெட் மீ திங்க்|திங்க் அபவுட்|திங்க் அபௌட்`), entry: 3 },
  { re: new RegExp(`(வாட்ஸ்அப்|வாட்ஸப்|வாட்சப்|வாட்ஸ் அப்)${W}(அனுப்பு|போடு|சென்ட்)|டீடெயில்ஸ்${W}(அனுப்பு|சென்ட் பண்ணு)|சென்ட் மீ`), entry: 4 },
  { re: new RegExp(`லோன்|இஎம்ஐ|ஈஎம்ஐ|இ எம் ஐ`), entry: 5 },
  { re: new RegExp(`டூ ஃபார்|ரொம்ப (தூரம்|தொலைவு)|லொகேஷன்${W}(பிடிக்கல|சரி இல்ல|நாட் குட்)`), entry: 6 },
  { re: new RegExp(`நாட் இன்ட|நாட் இண்ட|இன்ட்ரஸ்ட் இல்ல|இன்டரஸ்ட் இல்ல|சும்மா (தான்|கேட்டேன்)|ஜஸ்ட் (என்கொயர்|என்குயர்|ஆஸ்கிங்)|வேண்டாம்`), entry: 7 },
];

function customerText(text: string): string {
  return text
    .split(/\n+/)
    .filter((l) => !/^\s*rep\s*:/i.test(l))
    .map((l) => l.replace(/^\s*customer\s*:\s*/i, ""))
    .join(" ");
}

/** INSTANT entry -> key of the personal tip card the AI prepares at the start of a real-time call. */
const DECK_KEY = ["price", "family", "competitor", "later", "whatsapp", "loan", "location", "not_interested"];

interface Instant {
  entry: PlaybookEntry;
  quote: string;
  key: string;
}

function detectInstant(text: string): Instant | null {
  const said = customerText(text);
  for (const r of [...INSTANT, ...INSTANT_TAMIL]) {
    const m = said.match(r.re);
    if (m && PLAYBOOK[r.entry]) return { entry: PLAYBOOK[r.entry], quote: m[0], key: DECK_KEY[r.entry] };
  }
  return null;
}

interface DeckCard {
  key: string;
  say: string;
  say_english: string;
  ask: string;
}

const EMPTY_COACH: Coach = {
  heard: "", risk_level: "low", risk_score: 0, customer_mood: "neutral", headline: "", signals: [],
  say_now: "", say_now_english: "", ask_next: "", avoid: [], still_missing: [],
};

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

export function LiveCallCoach({ lead, compact = false, bare = false, call, autoStart = false, initialLang, stop = false, autoSave = false }: {
  lead: Lead;
  compact?: boolean;
  bare?: boolean;
  call?: CoachCall;
  /** Speaker call: consent was given on the call screen, so start listening straight away. */
  autoStart?: boolean;
  initialLang?: Lang;
  /** Becomes true when the rep presses "Call ended": stop listening. */
  stop?: boolean;
  /** Send the transcript for the full AI analysis as soon as the call ends (no extra button). */
  autoSave?: boolean;
}) {
  const [phase, setPhase] = useState<"idle" | "live" | "ended">("idle");
  const [pickedLang, setLang] = useState<Lang>(initialLang ?? "tanglish");
  const [saved, setSaved] = useState<false | "sent" | "short" | "failed">(false); // auto-save result
  const lang = call?.language ?? pickedLang;
  const [consent, setConsent] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [coach, setCoach] = useState<Coach | null>(null);
  const [instant, setInstant] = useState<Instant | null>(null);
  const [partial, setPartial] = useState(""); // real time: words of the sentence being spoken right now
  const [realtime, setRealtime] = useState(false);
  const [speed, setSpeed] = useState<{ tip?: string; ai?: number }>({}); // how fast the last tip / advice appeared
  const [deck, setDeck] = useState<Record<string, DeckCard>>({});
  const [coaching, setCoaching] = useState(false);
  const [pending, setPending] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [warn, setWarn] = useState<string | null>(null);
  const [noCredits, setNoCredits] = useState<string | null>(null); // AI wallet empty: the coach can't run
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
  const live = useRef<LiveStream | null>(null); // real-time stream, when used
  // Real-time advice requests in flight, by request number. Each new sentence starts its own request at once; the
  // newest one that has started writing is shown, and older ones are dropped then (not before: on a slow Gemini an
  // older answer arriving first is still better than an empty box).
  const coachCtls = useRef(new Map<number, AbortController>());
  const coachGen = useRef(0);
  const shownGen = useRef(0);
  const speechEndAt = useRef(0);
  const transcriptBox = useRef<HTMLDivElement>(null);

  // Bumped whenever the screen closes, so a start that is still connecting knows it must not keep running.
  const generation = useRef(0);
  useEffect(() => () => {
    generation.current += 1;
    stopAll(); // stop the mic if the rep navigates away mid-call
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (autoStart && !call) void start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!stop || !running.current) return;
    end();
    if (autoSave) void save(true);
  }, [stop]); // eslint-disable-line react-hooks/exhaustive-deps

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
    live.current?.close();
    live.current = null;
    running.current = false;
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseStream();
  }

  async function runCoach(force = false) {
    if (live.current) return runCoachStream();
    if (coachBusy.current || transcript.current.trim().length < 15) return;
    if (!force && Date.now() - lastCoachAt.current < COACH_GAP_MS) return;
    coachBusy.current = true;
    lastCoachAt.current = Date.now();
    setCoaching(true);
    try {
      const r = await api.post<Coach>(`/api/leads/${lead.id}/live/coach`, { transcript: transcript.current, language: langRef.current });
      setCoach(r.data);
      setInstant(null); // the AI has read the whole call now; the quick keyword tip would only be out of date
    } catch (e) {
      if (outOfCredits(e)) return;
      setWarn(errorMessage(e, "AI coach could not respond. The instant tips still work."));
    } finally {
      coachBusy.current = false;
      setCoaching(false);
    }
  }

  /** Real time: the coach writes its advice word by word; every finished sentence starts a request (see coachCtls). */
  async function runCoachStream() {
    if (transcript.current.trim().length < 15) return;
    const ctls = coachCtls.current;
    if (ctls.size >= 2) {
      // at most two in flight: drop the oldest one that hasn't shown anything yet
      const oldest = Math.min(...ctls.keys());
      if (oldest > shownGen.current) {
        ctls.get(oldest)?.abort();
        ctls.delete(oldest);
      }
    }
    const ctl = new AbortController();
    const gen = ++coachGen.current;
    ctls.set(gen, ctl);
    coachBusy.current = true;
    setCoaching(true);
    const t0 = performance.now();
    const spokeEnd = speechEndAt.current && t0 - speechEndAt.current < 10_000 ? speechEndAt.current : t0; // when they stopped talking
    let first = true;
    try {
      await streamCoach(lead.id, transcript.current, langRef.current, (ev: CoachEvent) => {
        if (gen < shownGen.current) return; // a newer answer is already on screen
        if (gen > shownGen.current) {
          shownGen.current = gen;
          for (const [g, c] of ctls) if (g < gen) { c.abort(); ctls.delete(g); } // older answers are out of date now
        }
        if (first && ev.f !== "error") {
          first = false;
          setSpeed((s) => ({ ...s, ai: (performance.now() - spokeEnd) / 1000 }));
          // new advice: clear the old lines, keep the risk meter until the new one arrives
          setCoach((c) => ({ ...(c ?? EMPTY_COACH), heard: "", say_now: "", say_now_english: "", ask_next: "", signals: [], avoid: [], still_missing: [] }));
        }
        if (ev.f === "done") {
          setCoach(ev.v as Coach);
          if (gen === coachGen.current) setInstant(null); // the AI has read the whole call now (an older answer may not cover the newest tip)
        } else if (ev.f === "error") setWarn(String(ev.v));
        else if (ev.f === "risk") setCoach((c) => ({ ...(c ?? EMPTY_COACH), ...(ev.v as Pick<Coach, "risk_level" | "risk_score">) }));
        else setCoach((c) => ({ ...(c ?? EMPTY_COACH), [ev.f]: ev.v }));
      }, ctl.signal);
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 402) {
        setNoCredits(err.message);
        end();
      } else if (!ctl.signal.aborted && gen >= shownGen.current && gen === coachGen.current) {
        setWarn(err.message || "AI coach could not respond. The quick tips still work."); // only the newest request's failure matters
      }
    } finally {
      ctls.delete(gen);
      if (ctls.size === 0) {
        coachBusy.current = false;
        setCoaching(false);
      }
    }
  }

  /** A worry was heard: show the personal card prepared for it (or the general playbook line) straight away. */
  function showTip(text: string, finished: boolean) {
    const hit = detectInstant(text);
    if (!hit) return;
    setInstant((cur) => (cur && cur.key === hit.key ? cur : hit));
    // read the clock now: a state updater runs later, after speechEndAt has been reset for the next sentence
    const tip = finished && speechEndAt.current
      ? `${Math.max(0, (performance.now() - speechEndAt.current) / 1000).toFixed(1)} s after they stopped`
      : "while they were still talking";
    setSpeed((s) => ({ ...s, tip }));
  }

  function onStream(ev: StreamEvent) {
    if (ev.type === "speech_start") speechEndAt.current = 0; // a new sentence: its own pause will be timed
    else if (ev.type === "speech_end") speechEndAt.current = performance.now();
    else if (ev.type === "partial") {
      setPartial(ev.text);
      showTip(ev.text, false);
    } else if (ev.type === "final") {
      if (!speechEndAt.current) speechEndAt.current = performance.now(); // no pause event: time from now
      const at = (Date.now() - startedAt.current) / 1000;
      setPartial("");
      transcript.current += (transcript.current ? "\n" : "") + `[${mmss(at)}] ${ev.text}`;
      setLines((l) => [...l, { at, text: ev.text }]);
      showTip(ev.text, true);
      void runCoachStream(); // every finished sentence gets fresh advice
      setTimeout(() => (speechEndAt.current = 0), 0); // after this sentence's tip and advice timings are taken
    } else if (ev.type === "error") {
      if (ev.code === "no_credits") {
        setNoCredits(ev.message);
        if (running.current) end();
      } else setWarn(ev.message);
    }
  }

  /** 402 = the company's AI wallet is empty. Stop listening (every clip would fail) and say clearly what to do. */
  function outOfCredits(e: unknown) {
    if (!isAxiosError(e) || e.response?.status !== 402) return false;
    setNoCredits(errorMessage(e, "AI credits are finished."));
    if (running.current) end();
    return true;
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
      if (outOfCredits(e)) return;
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
    const gen = generation.current;
    const gone = () => gen !== generation.current; // the screen closed while we were waiting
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
    if (gone()) return mic.getTracks().forEach((t) => t.stop());
    const streaming = await api.get<{ live_streaming?: boolean }>("/api/ai/status").then((r) => !!r.data.live_streaming, () => false);
    if (gone()) return mic.getTracks().forEach((t) => t.stop());
    if (streaming) {
      begin(mic, true, true);
      try {
        const s = await openLiveStream(lead.id, langRef.current, mic, onStream);
        if (gone()) {
          s.close();
          mic.getTracks().forEach((t) => t.stop());
          return;
        }
        live.current = s;
        setRealtime(true);
        // the personal tip cards, written while the phone rings
        api.post<{ cards: DeckCard[] }>(`/api/leads/${lead.id}/live/deck`, { language: langRef.current })
          .then((r) => setDeck(Object.fromEntries(r.data.cards.map((c) => [c.key, c]))), () => undefined);
        return;
      } catch {
        setWarn("Real-time mode isn't available in this browser, so the coach uses short clips.");
        setRealtime(false);
        live.current = null;
        recordClip(); // fall back to clips on the same mic
        return;
      }
    }
    begin(mic, true);
  }

  function begin(source: MediaStream, owns: boolean, streaming = false) {
    stream.current = source;
    ownsStream.current = owns;
    transcript.current = "";
    lastCoachAt.current = Date.now();
    setLines([]);
    setCoach(null);
    setInstant(null);
    setWarn(null);
    setElapsed(0);
    setPartial("");
    setSpeed({});
    speechEndAt.current = 0;
    startedAt.current = Date.now();
    running.current = true;
    setPhase("live");
    if (!streaming) recordClip();
  }

  function end() {
    if (live.current) {
      live.current.finish(); // last words still arrive for ~2 s
      live.current = null;
      running.current = false;
      setPartial("");
      setTimeout(releaseStream, 2600);
      setPhase("ended");
      return;
    }
    running.current = false;
    // Cut the current clip now; it is still transcribed, then the mic is released in onstop.
    if (recorder.current?.state === "recording") recorder.current.stop();
    setPhase("ended");
  }

  async function save(auto = false) {
    if (auto) await new Promise((r) => setTimeout(r, realtime ? 1800 : 400)); // let the last words arrive
    await queue.current;
    const text = transcript.current.trim();
    if (text.length < 20) {
      if (auto) setSaved("short");
      else toast.error("The transcript is too short to analyse.");
      return;
    }
    try {
      await upload.mutateAsync({ transcript: text, consent: false });
      toast.success(auto ? "Conversation sent for full AI analysis" : "Call saved. Full AI analysis is running below.", {
        description: "The AI fills in the lead's details from the call. Approve them on the lead's page (AI tab).",
      });
      if (auto) setSaved("sent");
      else reset();
    } catch (e) {
      toast.error(errorMessage(e, "Could not save the call"));
      if (auto) setSaved("failed");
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
          {realtime && <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold text-brand-700"><Zap className="mr-0.5 inline size-3" />Real time</span>}
          {(pending > 0 || coaching) && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-stone-400">
              <Loader2 className="size-3 animate-spin" /> {coaching ? "AI thinking" : "transcribing"}
            </span>
          )}
        </div>
        {call ? null : saved === "sent" ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><CheckCircle2 className="size-4" /> Sent for full AI analysis</span>
        ) : saved === "short" || saved === "failed" || noCredits ? (
          <span className="text-xs font-semibold text-stone-500">{noCredits ? "Not analysed: no AI credits" : saved === "short" ? "Too little speech to analyse. Just log the call below." : "Couldn't send for analysis. Log the call below."}</span>
        ) : autoSave && phase === "ended" ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-500"><Loader2 className="size-3.5 animate-spin" /> Saving the conversation…</span>
        ) : phase === "live" && autoStart ? null /* the call screen has its own "Call ended" button */ : phase === "live" ? (
          <button className="btn-outline border-rose-200 py-1.5 text-xs text-rose-700 hover:bg-rose-50" onClick={end}>
            <Square className="size-3.5" /> End call
          </button>
        ) : (
          <div className="flex gap-2">
            <button className="btn-ghost py-1.5 text-xs" onClick={reset}>
              <X className="size-3.5" /> Discard
            </button>
            <button className="btn-jade py-1.5 text-xs" disabled={upload.isPending || pending > 0} onClick={() => void save()}>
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
              {coach.heard ? (
                <p className="mb-3 rounded-lg bg-white/80 px-3 py-2 text-xs text-stone-600">
                  <span className="font-bold text-stone-800">Customer said:</span> “{coach.heard}”
                </p>
              ) : (
                <p className="mb-3 text-xs text-stone-500">The customer hasn't said anything clear yet. Keep it open:</p>
              )}
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-brand-700">
                <Lightbulb className="size-3.5" /> Say this now
              </p>
              <p className="mt-1.5 text-base font-semibold leading-snug text-stone-900">{coach.say_now}</p>
              {lang !== "english" && <p className="mt-1 text-xs text-stone-500">{coach.say_now_english}</p>}
              {coach.ask_next && (
                <>
                  <p className="mt-3 text-[11px] font-bold uppercase tracking-wide text-brand-700">Then ask</p>
                  <p className="mt-1 text-sm font-medium text-stone-800">{coach.ask_next}</p>
                </>
              )}
            </div>
          )}

          {realtime && (speed.tip || speed.ai !== undefined) && (
            <p className="text-[11px] text-stone-400">
              {speed.tip && <>Last quick tip: {speed.tip}. </>}
              {speed.ai !== undefined && <>AI advice started {speed.ai.toFixed(1)} s after the sentence ended.</>}
            </p>
          )}

          {instant && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-700">
                <Zap className="size-3.5" /> Quick tip: {instant.entry.objection}
                {deck[instant.key] && <span className="rounded bg-amber-100 px-1 normal-case tracking-normal">for {lead.name.split(" ")[0]}</span>}
              </p>
              <p className="mt-1 text-xs text-stone-500">Heard: “{instant.quote}”</p>
              <p className="mt-1.5 text-sm font-medium text-stone-800">
                {deck[instant.key] ? deck[instant.key].say : lang === "english" ? instant.entry.english : instant.entry.tanglish}
              </p>
              {deck[instant.key] && lang !== "english" && <p className="mt-0.5 text-xs text-stone-500">{deck[instant.key].say_english}</p>}
              <p className="mt-1 text-xs text-stone-500">Ask: {deck[instant.key]?.ask ?? instant.entry.ask}</p>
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

          {noCredits ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <p className="flex items-center gap-1.5 font-bold"><AlertTriangle className="size-4" /> Live coach stopped: no AI credits</p>
              <p className="mt-1 text-xs">{noCredits} Keep talking to the customer as normal and log the call below. The coach works again once the wallet is topped up.</p>
            </div>
          ) : (
            warn && <p className="rounded-lg bg-stone-100 px-3 py-2 text-xs text-stone-600">{warn}</p>
          )}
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
            {lines.length === 0 && !partial ? (
              <p className="text-xs text-stone-400">{realtime ? "Words appear here as they are spoken…" : "Words appear here every few seconds…"}</p>
            ) : (
              lines.map((l, i) => (
                <p key={i} className="text-stone-700">
                  <span className="mr-2 font-mono text-[11px] text-stone-400">{mmss(l.at)}</span>
                  {l.text}
                </p>
              ))
            )}
            {partial && <p className="italic text-stone-400">{partial}…</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
