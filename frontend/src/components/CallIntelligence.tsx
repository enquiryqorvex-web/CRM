import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Copy,
  FileAudio,
  Flame,
  Lightbulb,
  Loader2,
  MessageCircle,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, PROCESSING, type CallAnalysis, type CallInsights, type Lead } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { OUTCOME_LABEL } from "@/lib/constants";
import { cn, dateTime, duration, fromLocalInput, inr, relTime, toLocalInput } from "@/lib/format";
import { useAIStatus, useApplyCall, useDeleteCall, useLeadCalls, useRetryCall, useUploadCall } from "@/lib/queries";
import { StagePill } from "./ui";

/* ------------------------------------------------------------------ upload */

function UploadBox({ lead, disabled }: { lead: Lead; disabled: boolean }) {
  const ai = useAIStatus();
  const upload = useUploadCall(lead.id);
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"audio" | "text">("audio");
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [consent, setConsent] = useState(false);
  const [drag, setDrag] = useState(false);
  const maxMb = ai.data?.max_upload_mb ?? 60;
  const exts = ai.data?.audio_extensions ?? [".mp3", ".m4a", ".wav", ".ogg", ".amr"];
  const sttOn = ai.data?.stt.configured !== false;

  function pick(f?: File) {
    if (!f) return;
    const ext = "." + (f.name.split(".").pop() ?? "").toLowerCase();
    if (!exts.includes(ext)) return toast.error(`Unsupported file type ${ext}. Use ${exts.join(", ")}`);
    if (f.size > maxMb * 1024 * 1024) return toast.error(`File is larger than ${maxMb} MB`);
    setFile(f);
  }

  const canSubmit = !disabled && !upload.isPending && (mode === "audio" ? !!file && consent : text.trim().length >= 20);

  async function submit() {
    try {
      await upload.mutateAsync(mode === "audio" ? { file: file!, consent } : { transcript: text.trim(), consent: false });
      toast.success(mode === "audio" ? "Recording uploaded. AI is analysing it…" : "Transcript sent for analysis…");
      setFile(null);
      setText("");
      setConsent(false);
    } catch (e) {
      toast.error(errorMessage(e, "Upload failed"));
    }
  }

  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-xl bg-stone-100 p-1">
        {[
          { k: "audio" as const, label: "Upload recording", icon: FileAudio, show: sttOn },
          { k: "text" as const, label: "Paste transcript", icon: ClipboardPaste, show: true },
        ]
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.k}
              onClick={() => setMode(t.k)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
                mode === t.k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
              )}
            >
              <t.icon className="size-3.5" /> {t.label}
            </button>
          ))}
      </div>

      {mode === "audio" ? (
        <>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              pick(e.dataTransfer.files[0]);
            }}
            onClick={() => input.current?.click()}
            className={cn(
              "flex cursor-pointer items-center gap-4 rounded-2xl border-2 border-dashed px-5 py-5 transition",
              drag ? "border-brand-400 bg-brand-50" : file ? "border-brand-300 bg-brand-50/50" : "border-stone-200 hover:border-brand-300 hover:bg-stone-50",
            )}
          >
            <input ref={input} type="file" accept={exts.join(",")} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-white text-brand-600 shadow-card">
              {file ? <FileAudio className="size-5" /> : <UploadCloud className="size-5" />}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-stone-800">{file ? file.name : "Drop the call recording here, or click to browse"}</p>
              <p className="text-xs text-stone-500">
                {file ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `MP3, M4A, WAV, AMR, OGG… up to ${maxMb} MB. Tamil, English and Tanglish are supported.`}
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-stone-50 p-3 text-xs text-stone-600">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              <b className="text-stone-800">The customer was informed and agreed that this call is recorded.</b> Required under India's DPDP Act before AI can
              process a recording.
            </span>
          </label>
        </>
      ) : (
        <textarea
          rows={6}
          className="input resize-y font-mono text-xs"
          placeholder={"Paste the call transcript or detailed notes here…\n\nExample:\nCustomer: Naan 3BHK OMR side paakren, budget 75 lakhs varaikkum…"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}

      <button className="btn-jade w-full py-3" disabled={!canSubmit} onClick={submit}>
        {upload.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
        {upload.isPending ? "Uploading…" : "Analyse with AI"}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ processing */

const STEPS = [
  { key: "queued", label: "Queued" },
  { key: "transcribing", label: "Transcribing (Whisper)" },
  { key: "analyzing", label: "Analysing (AI)" },
] as const;

function Processing({ call }: { call: CallAnalysis }) {
  const steps = call.source === "transcript" ? STEPS.filter((s) => s.key !== "transcribing") : STEPS;
  const idx = steps.findIndex((s) => s.key === call.status);
  return (
    <div className="rounded-2xl border border-brand-100 bg-brand-50/40 p-5">
      <div className="flex items-center gap-2 text-sm font-semibold text-brand-800">
        <Loader2 className="size-4 animate-spin" /> Working on {call.original_filename ?? "the transcript"}…
      </div>
      <ol className="mt-4 flex flex-wrap gap-2">
        {steps.map((s, i) => (
          <li
            key={s.key}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold",
              i < idx ? "bg-brand-500 text-white" : i === idx ? "bg-white text-brand-700 ring-1 ring-brand-300" : "bg-white/60 text-stone-400",
            )}
          >
            {i < idx ? <Check className="size-3" /> : i === idx ? <Loader2 className="size-3 animate-spin" /> : null}
            {s.label}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-stone-500">
        {call.status === "transcribing"
          ? "Local Whisper is converting speech to text. A 5-minute call takes about 1-3 minutes on a laptop CPU, faster on a GPU."
          : "You can keep working. This updates automatically."}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ insights */

const INTEREST = {
  hot: { label: "Hot", cls: "bg-rose-50 text-rose-700 ring-rose-200" },
  warm: { label: "Warm", cls: "bg-amber-50 text-amber-700 ring-amber-200" },
  cold: { label: "Cold", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
  not_interested: { label: "Not interested", cls: "bg-stone-100 text-stone-600 ring-stone-200" },
};

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">{label}</dt>
      <dd className={cn("mt-0.5 text-sm", value ? "font-medium text-stone-800" : "text-stone-400")}>{value || "Not discussed"}</dd>
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 22;
  const c = 2 * Math.PI * r;
  const tone = score >= 75 ? "#00b484" : score >= 50 ? "#f2a600" : "#ec4647";
  return (
    <div className="relative grid size-16 shrink-0 place-items-center" title={`Call score ${score}/100`}>
      <svg viewBox="0 0 56 56" className="absolute inset-0 -rotate-90">
        <circle cx="28" cy="28" r={r} fill="none" stroke="#ece8df" strokeWidth="5" />
        <circle cx="28" cy="28" r={r} fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(c * score) / 100} ${c}`} />
      </svg>
      <span className="text-lg font-extrabold tabular-nums text-stone-900">{score}</span>
    </div>
  );
}

function AudioPlayer({ callId }: { callId: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (url) return <audio controls autoPlay src={url} className="h-9 w-full" />;
  return (
    <button
      className="btn-outline py-1.5 text-xs"
      disabled={loading}
      onClick={async () => {
        setLoading(true);
        try {
          const r = await api.get(`/api/calls/${callId}/audio`, { responseType: "blob" });
          setUrl(URL.createObjectURL(r.data));
        } catch (e) {
          toast.error(errorMessage(e, "Could not load the recording"));
        } finally {
          setLoading(false);
        }
      }}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} Play recording
    </button>
  );
}

function WhatsAppDraft({ lead, text }: { lead: Lead; text: string }) {
  const digits = (lead.phone ?? "").replace(/\D/g, "");
  return (
    <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4">
      <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-800">
        <MessageCircle className="size-3.5" /> WhatsApp follow-up draft
      </p>
      <p className="mt-2 whitespace-pre-wrap text-sm text-stone-800">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className="btn-outline py-1.5 text-xs"
          onClick={() => navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Copy failed"))}
        >
          <Copy className="size-3.5" /> Copy
        </button>
        {digits && (
          <a className="btn-outline py-1.5 text-xs" href={`https://wa.me/${digits}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">
            <MessageCircle className="size-3.5 text-emerald-600" /> Open in WhatsApp
          </a>
        )}
      </div>
    </div>
  );
}

/** The heart of the feature: AI suggests, the rep ticks what's right, one click updates the CRM. */
function Suggestions({ call, ins, lead }: { call: CallAnalysis; ins: CallInsights; lead: Lead }) {
  const apply = useApplyCall(lead.id);
  const rows = useMemo(() => {
    const list: { key: "requirement" | "budget" | "deal_value" | "stage"; label: string; from: React.ReactNode; to: React.ReactNode }[] = [];
    if (ins.requirement && ins.requirement !== lead.requirement)
      list.push({ key: "requirement", label: "Requirement", from: lead.requirement || "—", to: ins.requirement });
    if (ins.budget && ins.budget !== lead.budget) list.push({ key: "budget", label: "Budget", from: lead.budget || "—", to: ins.budget });
    if (ins.budget_value_inr && ins.budget_value_inr !== lead.deal_value)
      list.push({ key: "deal_value", label: "Deal value", from: lead.deal_value ? inr(lead.deal_value) : "—", to: inr(ins.budget_value_inr) });
    if (ins.suggested_stage && ins.suggested_stage !== lead.stage)
      list.push({
        key: "stage",
        label: "Stage",
        from: <StagePill stage={lead.stage} />,
        to: (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StagePill stage={ins.suggested_stage} />
            {ins.lost_reason && <span className="text-xs font-semibold text-rose-600">({ins.lost_reason})</span>}
          </span>
        ),
      });
    return list;
  }, [ins, lead]);

  const [checked, setChecked] = useState<Record<string, boolean>>(() => Object.fromEntries(rows.map((r) => [r.key, true])));
  const closing = ins.suggested_stage === "won" || ins.suggested_stage === "lost";
  const [useFollowup, setUseFollowup] = useState(!!ins.followup_at_utc && !closing);
  const [followup, setFollowup] = useState(ins.followup_at_utc ? toLocalInput(ins.followup_at_utc) : "");
  const [hot, setHot] = useState(ins.interest_level === "hot" && !lead.tags.includes("hot"));
  const [notes, setNotes] = useState("");
  const willClose = checked.stage && closing;

  async function submit() {
    if (useFollowup && !willClose && (!followup || new Date(followup) <= new Date())) {
      toast.error("Pick a follow-up time in the future, or untick it");
      return;
    }
    try {
      await apply.mutateAsync({
        id: call.id,
        apply_requirement: !!checked.requirement,
        apply_budget: !!checked.budget,
        apply_deal_value: !!checked.deal_value,
        apply_stage: !!checked.stage,
        apply_followup: useFollowup && !willClose,
        followup_override: useFollowup && !willClose && followup ? fromLocalInput(followup) : null,
        mark_hot: hot,
        notes: notes.trim() || null,
      });
      toast.success("CRM updated from the call", { description: "Call logged with the AI summary." });
    } catch (e) {
      toast.error(errorMessage(e, "Could not apply the updates"));
    }
  }

  return (
    <div className="rounded-2xl border-2 border-brand-200 bg-white p-5">
      <p className="flex items-center gap-2 text-sm font-bold text-stone-900">
        <Sparkles className="size-4 text-brand-600" /> Suggested CRM updates
      </p>
      <p className="mt-0.5 text-xs text-stone-500">Untick anything the AI got wrong. Nothing changes until you click Apply.</p>
      <ul className="mt-4 divide-y divide-stone-100">
        {rows.map((r) => (
          <li key={r.key} className="flex items-start gap-3 py-3">
            <input
              type="checkbox"
              aria-label={`Apply ${r.label}`}
              className="mt-1 size-4 accent-brand-600"
              checked={!!checked[r.key]}
              onChange={(e) => setChecked((c) => ({ ...c, [r.key]: e.target.checked }))}
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-stone-500">{r.label}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-stone-400 line-through decoration-stone-300">{r.from}</span>
                <ArrowRight className="size-3.5 shrink-0 text-stone-400" />
                <span className="font-semibold text-stone-900">{r.to}</span>
              </div>
            </div>
          </li>
        ))}
        {!willClose && (
          <li className="flex items-start gap-3 py-3">
            <input type="checkbox" aria-label="Schedule follow-up" className="mt-1 size-4 accent-brand-600" checked={useFollowup} onChange={(e) => setUseFollowup(e.target.checked)} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-stone-500">Next follow-up {ins.followup_reason && <span className="font-normal">· {ins.followup_reason}</span>}</p>
              <input type="datetime-local" className="input mt-1.5 w-auto py-1.5 text-sm" value={followup} onChange={(e) => setFollowup(e.target.value)} disabled={!useFollowup} />
              {lead.next_followup_at && <p className="mt-1 text-xs text-stone-400">Currently: {dateTime(lead.next_followup_at)}</p>}
            </div>
          </li>
        )}
        {ins.interest_level === "hot" && !lead.tags.includes("hot") && (
          <li className="flex items-center gap-3 py-3">
            <input type="checkbox" aria-label="Tag as hot" className="size-4 accent-brand-600" checked={hot} onChange={(e) => setHot(e.target.checked)} />
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-rose-600">
              <Flame className="size-4" /> Tag this lead as hot
            </span>
          </li>
        )}
      </ul>
      <textarea rows={2} className="input mt-2 resize-none" placeholder="Anything to add to the call note? (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      <button className="btn-primary mt-4 w-full py-3" disabled={apply.isPending} onClick={submit}>
        {apply.isPending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Apply & log this call
      </button>
    </div>
  );
}

function InsightsView({ call, lead }: { call: CallAnalysis; lead: Lead }) {
  const ins = call.insights!;
  const [showTranscript, setShowTranscript] = useState(false);
  const it = INTEREST[ins.interest_level];
  const sc = ins.scorecard;
  const checks: [string, boolean][] = [
    ["Asked requirement", sc.asked_requirement],
    ["Asked budget", sc.asked_budget],
    ["Asked timeline", sc.asked_timeline],
    ["Handled objections", sc.handled_objections],
    ["Set next step", sc.set_next_step],
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-bold ring-1 ring-inset", it.cls)}>
          {ins.interest_level === "hot" && <Flame className="size-3" />} {it.label}
        </span>
        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-semibold capitalize text-stone-600">{ins.sentiment}</span>
        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-semibold text-stone-600">{OUTCOME_LABEL[ins.call_outcome]}</span>
        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-semibold text-stone-600">{ins.customer_language}</span>
        {call.duration_sec ? <span className="rounded-full bg-stone-100 px-2.5 py-0.5 font-semibold text-stone-600">{duration(call.duration_sec)}</span> : null}
      </div>

      <p className="text-[15px] leading-relaxed text-stone-800">{ins.summary}</p>

      <div className="rounded-xl bg-ink-950 px-4 py-3 text-sm text-white">
        <span className="font-bold text-brand-400">Next action: </span>
        {ins.next_action}
      </div>

      <dl className="grid gap-4 rounded-xl bg-stone-50 p-4 sm:grid-cols-2">
        <Field label="Requirement" value={ins.requirement} />
        <Field label="Budget" value={ins.budget} />
        <Field label="Timeline" value={ins.timeline} />
        <Field label="Decision makers" value={ins.decision_makers} />
      </dl>

      {(ins.competitors.length > 0 || ins.customer_questions.length > 0) && (
        <div className="grid gap-4 sm:grid-cols-2">
          {ins.competitors.length > 0 && (
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-stone-700">
                <Swords className="size-3.5 text-rose-500" /> Competitors mentioned
              </p>
              <div className="flex flex-wrap gap-1.5">
                {ins.competitors.map((c) => (
                  <span key={c} className="rounded-lg bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700">{c}</span>
                ))}
              </div>
            </div>
          )}
          {ins.customer_questions.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-bold text-stone-700">Customer asked</p>
              <ul className="list-disc space-y-1 pl-4 text-sm text-stone-700">
                {ins.customer_questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {ins.objections.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-bold text-stone-700">Objections</p>
          <ul className="space-y-2">
            {ins.objections.map((o) => (
              <li key={o.objection} className="rounded-xl border border-stone-200 p-3">
                <p className="flex items-start gap-2 text-sm font-semibold text-stone-800">
                  {o.handled_well ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-600" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-rose-500" />}
                  {o.objection}
                </p>
                <p className="mt-1.5 pl-6 text-sm text-stone-600">
                  <span className="font-semibold text-brand-700">Try: </span>
                  {o.suggested_response}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-stone-200 p-4">
        <div className="flex items-start gap-4">
          <ScoreRing score={sc.score} />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-stone-900">Call scorecard</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {checks.map(([label, yes]) => (
                <span key={label} className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold", yes ? "bg-brand-50 text-brand-700" : "bg-rose-50 text-rose-600")}>
                  {yes ? <Check className="size-3" /> : <XCircle className="size-3" />} {label}
                </span>
              ))}
            </div>
          </div>
        </div>
        {(sc.strengths.length > 0 || sc.coaching_tips.length > 0) && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {sc.strengths.length > 0 && (
              <ul className="space-y-1 text-sm text-stone-700">
                {sc.strengths.map((s) => (
                  <li key={s} className="flex gap-2">
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-600" /> {s}
                  </li>
                ))}
              </ul>
            )}
            {sc.coaching_tips.length > 0 && (
              <ul className="space-y-1 text-sm text-stone-700">
                {sc.coaching_tips.map((s) => (
                  <li key={s} className="flex gap-2">
                    <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-amber-500" /> {s}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <WhatsAppDraft lead={lead} text={ins.whatsapp_message} />

      {call.status === "ready" && <Suggestions key={call.id} call={call} ins={ins} lead={lead} />}

      <div className="space-y-3">
        {call.has_audio && <AudioPlayer callId={call.id} />}
        {call.transcript && (
          <div>
            <button className="inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setShowTranscript((s) => !s)}>
              <ChevronDown className={cn("size-3.5 transition", showTranscript && "rotate-180")} /> {showTranscript ? "Hide" : "Show"} transcript
            </button>
            {showTranscript && (
              <pre className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl bg-stone-50 p-3 font-sans text-xs leading-relaxed text-stone-700">{call.transcript}</pre>
            )}
          </div>
        )}
        <p className="text-[11px] text-stone-400">
          {[call.stt_model, call.llm_model].filter(Boolean).join(" · ")} · AI can make mistakes. Check before applying.
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ list item */

function CallItem({ call, lead, defaultOpen }: { call: CallAnalysis; lead: Lead; defaultOpen: boolean }) {
  const { user, isManager } = useAuth();
  const retry = useRetryCall();
  const del = useDeleteCall();
  const [open, setOpen] = useState(defaultOpen);
  const processing = PROCESSING.includes(call.status);
  const canDelete = !processing && (isManager || call.user_id === user?.id);
  // Open the result automatically when processing finishes.
  const prev = useRef(call.status);
  useEffect(() => {
    if (PROCESSING.includes(prev.current) && call.status === "ready") setOpen(true);
    prev.current = call.status;
  }, [call.status]);

  return (
    <div className="rounded-2xl border border-stone-200">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setOpen((o) => !o)} disabled={processing}>
          <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", call.status === "failed" ? "bg-rose-50 text-rose-600" : "bg-brand-50 text-brand-600")}>
            {call.source === "audio" ? <FileAudio className="size-4" /> : <ClipboardPaste className="size-4" />}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-stone-800">{call.original_filename ?? "Pasted transcript"}</p>
            <p className="text-xs text-stone-500">
              {relTime(call.created_at)}
              {call.user_name && ` · ${call.user_name}`}
              {call.insights && ` · score ${call.insights.scorecard.score}`}
            </p>
          </div>
        </button>
        {call.status === "applied" && (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-bold text-brand-700">
            <CheckCircle2 className="size-3.5" /> Applied
          </span>
        )}
        {call.status === "ready" && <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700">Needs review</span>}
        {processing && <Loader2 className="size-4 animate-spin text-brand-600" />}
        {call.insights && !processing && (
          <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse" : "Expand"}>
            <ChevronDown className={cn("size-4 transition", open && "rotate-180")} />
          </button>
        )}
        {canDelete && (
          <button
            className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
            aria-label="Delete analysis"
            onClick={async () => {
              if (!confirm("Delete this analysis and its recording? The logged call note stays.")) return;
              try {
                await del.mutateAsync(call.id);
                toast.success("Deleted");
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            <Trash2 className="size-4" />
          </button>
        )}
      </div>

      {(processing || call.status === "failed" || open) && (
        <div className="border-t border-stone-100 p-4">
          {processing && <Processing call={call} />}
          {call.status === "failed" && (
            <div className="flex flex-wrap items-start gap-3 rounded-xl bg-rose-50 p-4">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-600" />
              <p className="min-w-0 flex-1 text-sm text-rose-800">{call.error ?? "Processing failed."}</p>
              <button
                className="btn-outline py-1.5 text-xs"
                disabled={retry.isPending}
                onClick={() => retry.mutateAsync(call.id).catch((e) => toast.error(errorMessage(e)))}
              >
                <RotateCcw className="size-3.5" /> Retry
              </button>
            </div>
          )}
          {open && call.insights && !processing && <InsightsView call={call} lead={lead} />}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ panel */

export function CallIntelligence({ lead }: { lead: Lead }) {
  const ai = useAIStatus();
  const calls = useLeadCalls(lead.id);
  const llmReady = !!ai.data?.llm.configured;
  const list = calls.data ?? [];
  const firstReviewable = list.find((c) => c.status === "ready")?.id;

  return (
    <section id="ai" className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 bg-ink-950 px-5 py-4 text-white">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-xl bg-white/10">
            <AudioLines className="size-5 text-brand-400" />
          </span>
          <div>
            <h3 className="text-sm font-bold">AI Call Intelligence</h3>
            <p className="text-xs text-stone-400">Upload a call. AI extracts the details and suggests the CRM updates for you.</p>
          </div>
        </div>
        {ai.data && (
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className={cn("rounded-md px-2 py-1", ai.data.stt.configured ? "bg-white/10 text-stone-200" : "bg-amber-500/20 text-amber-300")}>
              STT: {ai.data.stt.configured ? `Whisper ${ai.data.stt.model}` : "off"}
            </span>
            <span className={cn("rounded-md px-2 py-1", llmReady ? "bg-brand-500/20 text-brand-300" : "bg-amber-500/20 text-amber-300")}>
              AI: {llmReady ? ai.data.llm.model : "not configured"}
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <div className="space-y-4">
          {ai.data && !llmReady && (
            <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <p>
                <b>AI analysis isn't set up yet.</b> {ai.data.llm.hint}
              </p>
            </div>
          )}
          {ai.data?.llm.free_tier && llmReady && (
            <div className="flex gap-2.5 rounded-xl bg-stone-50 p-3 text-xs text-stone-600">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-amber-500" />
              <p>
                Free AI tier: Google may use uploaded content to improve its products. Use demo or test calls only, not confidential client calls.
              </p>
            </div>
          )}
          <UploadBox lead={lead} disabled={!llmReady} />
        </div>

        <div className="min-w-0 space-y-3">
          {calls.isLoading ? (
            <div className="grid h-32 place-items-center">
              <Loader2 className="size-6 animate-spin text-brand-500" />
            </div>
          ) : list.length === 0 ? (
            <div className="flex h-full min-h-40 flex-col items-center justify-center rounded-2xl border border-dashed border-stone-200 p-6 text-center">
              <Sparkles className="size-6 text-brand-500" />
              <p className="mt-2 text-sm font-semibold text-stone-800">No calls analysed for {lead.name.split(" ")[0]} yet</p>
              <p className="mt-1 max-w-sm text-xs text-stone-500">
                Upload the recording right after a call. You'll get the summary, budget, objections, a WhatsApp draft and suggested CRM updates.
              </p>
            </div>
          ) : (
            list.map((c) => <CallItem key={c.id} call={c} lead={lead} defaultOpen={c.id === firstReviewable} />)
          )}
        </div>
      </div>
    </section>
  );
}
