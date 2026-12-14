import { useEffect, useRef, useState } from "react";
import { AlertTriangle, AudioLines, CheckCircle2, Copy, CornerDownLeft, Flame, Mic, Pause, Play, RotateCcw, Square, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import { fetchWaVoiceAudio, useWaVoiceRetry, type WaMessage, type WaVoice } from "@/lib/whatsapp";

/* Voice Note Intelligence: a customer's WhatsApp voice note shown as a player + transcript + AI insight
   (summary, mood, lead details filled, next step, suggested reply in the customer's language). */

const dur = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");

const INTEREST: Record<string, string> = {
  hot: "bg-rose-50 text-rose-700 ring-rose-200",
  warm: "bg-amber-50 text-amber-800 ring-amber-200",
  cold: "bg-sky-50 text-sky-700 ring-sky-200",
};
const MOOD: Record<string, { label: string; cls: string }> = {
  positive: { label: "😊 Positive", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  neutral: { label: "😐 Neutral", cls: "bg-stone-50 text-stone-600 ring-stone-200" },
  concerned: { label: "😟 Concerned", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
  upset: { label: "😠 Upset", cls: "bg-rose-50 text-rose-700 ring-rose-200" },
};

function Chip({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ring-1", className)}>{children}</span>;
}

function Player({ m, seconds }: { m: WaMessage; seconds?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  async function toggle() {
    if (!url) {
      setLoading(true);
      try {
        setUrl(await fetchWaVoiceAudio(m.id));
      } catch (e) {
        toast.error(errorMessage(e));
      } finally {
        setLoading(false);
      }
      return; // autoPlay starts it
    }
    const a = audio.current;
    if (a) (a.paused ? a.play() : a.pause());
  }
  const total = seconds || audio.current?.duration || 0;
  return (
    <div className="flex w-60 max-w-full items-center gap-2.5 py-1">
      <button
        onClick={toggle}
        disabled={!m.has_audio || loading}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-500 text-ink-950 shadow-sm transition hover:bg-brand-400 disabled:opacity-40"
        aria-label={playing ? "Pause voice note" : "Play voice note"}
      >
        {loading ? <Spinner className="size-4" /> : playing ? <Pause className="size-4" /> : <Play className="ml-0.5 size-4" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="h-1.5 overflow-hidden rounded-full bg-stone-200">
          <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: total ? `${Math.min(100, (pos / total) * 100)}%` : "0%" }} />
        </div>
        <p className="mt-1 flex items-center gap-1 text-[10.5px] font-medium text-stone-500">
          <Mic className="size-3" /> Voice note {total ? `· ${dur(playing || pos ? pos : total)}` : ""}
        </p>
      </div>
      {url && (
        <audio
          ref={audio}
          src={url}
          autoPlay
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPos(0);
          }}
          onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        />
      )}
    </div>
  );
}

function Insight({ v, onUseReply }: { v: WaVoice; onUseReply?: (text: string) => void }) {
  const mood = v.sentiment ? MOOD[v.sentiment] : null;
  const applied = new Set(v.applied ?? []);
  return (
    <div className="mt-2 rounded-lg border border-brand-100 bg-gradient-to-b from-brand-50/70 to-white p-2.5">
      <p className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wide text-brand-800">
        <AudioLines className="size-3" /> Voice Intelligence
      </p>
      {v.summary && <p className="mt-1 text-[13px] font-semibold leading-snug text-stone-900">{v.summary}</p>}
      <div className="mt-1.5 flex flex-wrap gap-1">
        {v.intent && <Chip className="bg-white text-stone-700 ring-stone-200">{v.intent}</Chip>}
        {v.interest && v.interest !== "unknown" && (
          <Chip className={INTEREST[v.interest]}>
            {v.interest === "hot" && <Flame className="size-3" />}
            {v.interest[0].toUpperCase() + v.interest.slice(1)} lead
          </Chip>
        )}
        {mood && <Chip className={mood.cls}>{mood.label}</Chip>}
        {v.language && <Chip className="bg-white text-stone-600 ring-stone-200">{v.language}</Chip>}
      </div>
      {!!v.captured?.length && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[12px]">
          {v.captured.map((c) => (
            <div key={c.field} className="contents">
              <dt className="text-stone-500">{c.label}</dt>
              <dd className="flex items-center gap-1 font-semibold text-stone-800">
                <span className="min-w-0 truncate">{c.value}</span>
                {applied.has(c.label) && <CheckCircle2 className="size-3 shrink-0 text-emerald-600" aria-label="Saved to lead" />}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!!v.applied?.length && <p className="mt-1 text-[10.5px] font-medium text-emerald-700">✓ Saved to the lead: {v.applied.join(", ")}</p>}
      {v.needs_human && (
        <p className="mt-1.5 flex items-start gap-1 text-[11.5px] font-medium text-rose-700">
          <UserRound className="mt-px size-3 shrink-0" /> Needs a person{v.reason ? `: ${v.reason}` : ""}
        </p>
      )}
      {v.next_step && (
        <p className="mt-1.5 text-[11.5px] text-stone-600">
          <span className="font-semibold text-stone-800">Next step:</span> {v.next_step}
        </p>
      )}
      {v.suggested_reply && (
        <div className="mt-2 rounded-md bg-white p-2 ring-1 ring-stone-200">
          <p className="text-[10.5px] font-semibold text-stone-500">Suggested reply</p>
          <p className="mt-0.5 whitespace-pre-wrap text-[12.5px] text-stone-800">{v.suggested_reply}</p>
          <div className="mt-1.5 flex gap-1.5">
            {onUseReply && (
              <button className="chip border-brand-200 bg-brand-50 py-0.5 text-[11px] text-brand-800 hover:bg-brand-100" onClick={() => onUseReply(v.suggested_reply!)}>
                <CornerDownLeft className="size-3" /> Use reply
              </button>
            )}
            <button
              className="chip border-stone-200 bg-white py-0.5 text-[11px] text-stone-600 hover:border-stone-300"
              onClick={() => navigator.clipboard.writeText(v.suggested_reply!).then(() => toast.success("Copied"))}
            >
              <Copy className="size-3" /> Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function VoiceNoteBubble({ m, onUseReply }: { m: WaMessage; onUseReply?: (text: string) => void }) {
  const retry = useWaVoiceRetry();
  const v = m.voice;
  const again = () => retry.mutateAsync(m.id).then(() => toast.success("Analysing the voice note again…"), (e) => toast.error(errorMessage(e)));
  return (
    <div className="w-[min(340px,70vw)]">
      <Player m={m} seconds={v?.duration} />
      {(!v || v.status === "processing") && (
        <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-brand-800">
          <Spinner className="size-3.5" /> Listening and understanding…
        </p>
      )}
      {v?.transcript && <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-stone-200 pl-2 text-[13px] italic text-stone-700">“{v.transcript}”</p>}
      {v?.status === "done" && v.summary && <Insight v={v} onUseReply={onUseReply} />}
      {v && (v.status === "failed" || (v.status === "done" && v.error)) && (
        <div className="mt-1.5 flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-[11.5px] text-amber-900">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          <p className="min-w-0 flex-1">{v.error}</p>
          <button className="shrink-0 font-semibold underline disabled:opacity-50" onClick={again} disabled={retry.isPending}>
            Retry
          </button>
        </div>
      )}
      {v?.status === "done" && !v.error && (
        <button className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-medium text-stone-400 hover:text-stone-600 disabled:opacity-50" onClick={again} disabled={retry.isPending}>
          <RotateCcw className="size-2.5" /> Re-analyse
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ recorder (simulator)
const MAX_REC_SEC = 120;

export function VoiceRecorder({ value, onChange }: { value: { blob: Blob; name: string } | null; onChange: (v: { blob: Blob; name: string } | null) => void }) {
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!value) return setPreview(null);
    const u = URL.createObjectURL(value.blob);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);
  useEffect(() => () => window.clearInterval(timer.current), []);

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        window.clearInterval(timer.current);
        const mime = r.mimeType || "audio/webm";
        const blob = new Blob(chunks, { type: mime });
        onChange({ blob, name: `voice-note.${mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm"}` });
        setRec(null);
      };
      r.start();
      setRec(r);
      setSecs(0);
      onChange(null);
      timer.current = window.setInterval(() => {
        setSecs((s) => {
          if (s + 1 >= MAX_REC_SEC) r.state === "recording" && r.stop();
          return s + 1;
        });
      }, 1000);
    } catch {
      toast.error("Microphone not available. Allow mic access in the browser, or choose an audio file.");
    }
  }

  return (
    <div className="space-y-2">
      {rec ? (
        <button type="button" onClick={() => rec.stop()} className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white">
          <span className="size-2 animate-pulse rounded-full bg-white" />
          Recording {dur(secs) || "0:00"} · <Square className="size-3.5 fill-white" /> Stop
        </button>
      ) : value && preview ? (
        <div className="flex items-center gap-2 rounded-xl bg-white p-2 ring-1 ring-stone-200">
          <audio src={preview} controls className="h-9 min-w-0 flex-1" />
          <button type="button" className="rounded-lg p-2 text-stone-400 hover:bg-stone-100 hover:text-rose-600" onClick={() => onChange(null)} aria-label="Remove recording">
            <Trash2 className="size-4" />
          </button>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          <button type="button" onClick={start} className="btn-outline justify-center bg-white py-2">
            <Mic className="size-4 text-rose-600" /> Record now
          </button>
          <label className="btn-outline cursor-pointer justify-center bg-white py-2">
            Choose audio file
            <input
              type="file"
              accept="audio/*,.ogg,.opus,.m4a,.mp3,.amr,.wav,.webm"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onChange({ blob: f, name: f.name });
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}
      <p className="text-[11px] text-stone-500">Speak like a customer would, in Tamil, Tanglish or English: what you want, your budget and location.</p>
    </div>
  );
}
