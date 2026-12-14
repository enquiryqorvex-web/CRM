import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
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
  Smartphone,
  Swords,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage, PROCESSING, type CallAnalysis, type CallInsights, type Lead, type LeadFieldDef } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { OUTCOME_LABEL } from "@/lib/constants";
import { cn, dateTime, duration, fromLocalInput, inr, relTime, toLocalInput } from "@/lib/format";
import { useAIStatus, useApplyCall, useDeleteCall, useLeadCalls, useLeadFields, useRetryCall, useUploadCall } from "@/lib/queries";
import { CustomFieldInput } from "./CustomFields";
import { TemperaturePill } from "./Temperature";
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
              <b className="text-stone-800">The customer was informed and agreed that this call is recorded.</b> Required under India's DPDP Act before a recording can
              be processed.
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
        {upload.isPending ? <Loader2 className="size-4 animate-spin" /> : <AudioLines className="size-4" />}
        {upload.isPending ? "Uploading…" : "Analyse call"}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ processing */

const STEPS = [
  { key: "queued", label: "Queued" },
  { key: "transcribing", label: "Transcribing" },
  { key: "analyzing", label: "Analysing (AI)" },
] as const;

function Processing({ call }: { call: CallAnalysis }) {
  const ai = useAIStatus();
  const cloudStt = ai.data?.stt.provider === "gemini";
  const steps = call.source === "transcript" ? STEPS.filter((s) => s.key !== "transcribing") : STEPS;
  const idx = steps.findIndex((s) => s.key === call.status);
  return (
    <div className="rounded-2xl border border-brand-100 bg-brand-50/40 p-5">
      <div className="flex items-center gap-2 text-sm font-semibold text-brand-800">
        <Loader2 className="size-4 animate-spin" /> Working on {call.origin === "phone" ? "the phone call" : (call.original_filename ?? "the transcript")}…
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
        {call.status !== "transcribing"
          ? "You can keep working. This updates automatically."
          : cloudStt
            ? "Converting speech to text. A 5-minute call usually takes under a minute."
            : "Local Whisper is converting speech to text. A 5-minute call takes about 1-3 minutes on a laptop CPU, faster on a GPU."}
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

const CORE_LABELS: Record<string, string> = { name: "Name", email: "Email", company: "Company", city: "City", requirement: "Requirement", budget: "Budget" };

function Row({ k, label, children, checked, onTick }: { k: string; label: ReactNode; children: ReactNode; checked: Record<string, boolean>; onTick: (k: string, on: boolean) => void }) {
  return (
    <li className={cn("flex items-start gap-3 py-3 transition-opacity", !checked[k] && "opacity-55")}>
      <input type="checkbox" aria-label={`Apply ${k}`} className="mt-1 size-4 accent-brand-600" checked={!!checked[k]} onChange={(e) => onTick(k, e.target.checked)} />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-stone-500">{label}</p>
        {children}
      </div>
    </li>
  );
}

interface FieldRow {
  key: string; // name / email / company / city / requirement / budget / "cf:<key>"
  label: string;
  current: string;
  suggested: string;
  evidence?: string;
  def?: LeadFieldDef;
}

/** The heart of the feature: AI suggests, the rep checks/edits each value, one click updates the CRM. */
function Suggestions({ call, ins, lead }: { call: CallAnalysis; ins: CallInsights; lead: Lead }) {
  const apply = useApplyCall(lead.id);
  const defs = useLeadFields().data?.fields;

  // Lead fields the call gave values for, even ones that already have data (the rep approves each).
  const fieldRows = useMemo(() => {
    const list: FieldRow[] = [];
    const add = (key: string, suggested: string | null | undefined, evidence?: string) => {
      const current = key.startsWith("cf:") ? (lead.custom_fields?.[key.slice(3)] ?? "") : String((lead as unknown as Record<string, unknown>)[key] ?? "");
      if (!suggested || suggested.trim() === current.trim() || list.some((r) => r.key === key)) return;
      const def = key.startsWith("cf:") ? defs?.find((d) => d.key === key.slice(3)) : undefined;
      list.push({ key, label: def?.label ?? CORE_LABELS[key] ?? key.replace(/^cf:/, "").replace(/_/g, " "), current, suggested, evidence, def });
    };
    for (const u of ins.field_updates ?? []) add(u.field, u.value, u.evidence);
    add("requirement", ins.requirement);
    add("budget", ins.budget);
    return list;
  }, [ins, lead, defs]);

  const temp = ins.interest_level === "not_interested" ? null : ins.interest_level;
  const showTemp = !!temp && temp !== lead.temperature;
  const showValue = !!ins.budget_value_inr && ins.budget_value_inr !== lead.deal_value;
  const showStage = !!ins.suggested_stage && ins.suggested_stage !== lead.stage;

  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fieldRows.map((r) => [r.key, r.suggested])));
  const [checked, setChecked] = useState<Record<string, boolean>>(() => ({
    ...Object.fromEntries(fieldRows.map((r) => [r.key, true])),
    deal_value: true,
    stage: true,
    temperature: true,
  }));
  const tick = (k: string, on: boolean) => setChecked((c) => ({ ...c, [k]: on }));
  const closing = ins.suggested_stage === "won" || ins.suggested_stage === "lost";
  const [useFollowup, setUseFollowup] = useState(!!ins.followup_at_utc && !closing);
  const [followup, setFollowup] = useState(ins.followup_at_utc ? toLocalInput(ins.followup_at_utc) : "");
  const [notes, setNotes] = useState("");
  const willClose = showStage && checked.stage && closing;
  const replacing = fieldRows.filter((r) => checked[r.key] && r.current).length;

  async function submit() {
    if (useFollowup && !willClose && (!followup || new Date(followup) <= new Date())) {
      toast.error("Pick a follow-up time in the future, or untick it");
      return;
    }
    const field_values: Record<string, string> = {};
    for (const r of fieldRows) {
      const v = (values[r.key] ?? "").trim();
      if (checked[r.key] && v) field_values[r.key] = v;
    }
    try {
      await apply.mutateAsync({
        id: call.id,
        field_values,
        apply_deal_value: showValue && !!checked.deal_value,
        apply_stage: showStage && !!checked.stage,
        apply_followup: useFollowup && !willClose,
        followup_override: useFollowup && !willClose && followup ? fromLocalInput(followup) : null,
        temperature: showTemp && checked.temperature ? temp : null,
        notes: notes.trim() || null,
      });
      toast.success("CRM updated from the call", { description: "Call logged with the AI summary." });
    } catch (e) {
      toast.error(errorMessage(e, "Could not apply the updates"));
    }
  }

  const row = { checked, onTick: tick };

  return (
    <div className="rounded-2xl border-2 border-brand-200 bg-white p-5">
      <p className="flex items-center gap-2 text-sm font-bold text-stone-900">
        <ClipboardCheck className="size-4 text-brand-600" /> AI captured from the call
      </p>
      <p className="mt-0.5 text-xs text-stone-500">
        Check each value, fix it if needed, untick anything wrong. Nothing is saved to the lead until you click Approve.
      </p>

      {fieldRows.length > 0 && (
        <>
          <p className="mt-4 text-[11px] font-bold uppercase tracking-wider text-stone-400">Lead details from the call</p>
          <ul className="divide-y divide-stone-100">
            {fieldRows.map((r) => {
              const id = `cf-apply-${call.id}-${r.key}`;
              const set = (v: string) => setValues((x) => ({ ...x, [r.key]: v }));
              return (
                <Row
                  key={r.key}
                  {...row}
                  k={r.key}
                  label={
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <label htmlFor={id}>{r.label}</label>
                      {r.current ? (
                        <span className="rounded bg-amber-50 px-1.5 py-px text-[10px] font-bold text-amber-700 ring-1 ring-inset ring-amber-200">REPLACES</span>
                      ) : (
                        <span className="rounded bg-brand-50 px-1.5 py-px text-[10px] font-bold text-brand-700 ring-1 ring-inset ring-brand-200">NEW</span>
                      )}
                    </span>
                  }
                >
                  <div className="mt-1.5 grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.4fr)]">
                    <span className="truncate text-sm text-stone-400" title={r.current}>
                      <span className={cn(r.current && "line-through decoration-stone-300")}>{r.current || "Empty"}</span>
                    </span>
                    <ArrowRight className="hidden size-3.5 text-stone-400 sm:block" />
                    {r.def ? (
                      <CustomFieldInput id={id} field={r.def} value={values[r.key] ?? ""} onChange={set} />
                    ) : (
                      <input
                        id={id}
                        className="input bg-white py-1.5 text-sm font-semibold text-stone-900"
                        value={values[r.key] ?? ""}
                        onChange={(e) => set(e.target.value)}
                        disabled={!checked[r.key]}
                      />
                    )}
                  </div>
                  {r.evidence && <p className="mt-1 text-[11px] italic text-stone-400">“{r.evidence}”</p>}
                </Row>
              );
            })}
          </ul>
        </>
      )}

      <p className="mt-4 text-[11px] font-bold uppercase tracking-wider text-stone-400">Deal</p>
      <ul className="divide-y divide-stone-100">
        {showTemp && (
          <Row {...row} k="temperature" label="Lead type">
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              {lead.temperature ? <TemperaturePill value={lead.temperature} /> : <span className="text-stone-400">Not set</span>}
              <ArrowRight className="size-3.5 shrink-0 text-stone-400" />
              <TemperaturePill value={temp} />
            </div>
          </Row>
        )}
        {showValue && (
          <Row {...row} k="deal_value" label="Deal value">
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-stone-400 line-through decoration-stone-300">{lead.deal_value ? inr(lead.deal_value) : "—"}</span>
              <ArrowRight className="size-3.5 shrink-0 text-stone-400" />
              <span className="font-semibold text-stone-900">{inr(ins.budget_value_inr!)}</span>
            </div>
          </Row>
        )}
        {showStage && (
          <Row {...row} k="stage" label="Stage">
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <StagePill stage={lead.stage} />
              <ArrowRight className="size-3.5 shrink-0 text-stone-400" />
              <StagePill stage={ins.suggested_stage!} />
              {ins.lost_reason && <span className="text-xs font-semibold text-rose-600">({ins.lost_reason})</span>}
            </div>
          </Row>
        )}
        {!willClose && (
          <li className={cn("flex items-start gap-3 py-3", !useFollowup && "opacity-55")}>
            <input type="checkbox" aria-label="Schedule follow-up" className="mt-1 size-4 accent-brand-600" checked={useFollowup} onChange={(e) => setUseFollowup(e.target.checked)} />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-stone-500">Next follow-up {ins.followup_reason && <span className="font-normal">· {ins.followup_reason}</span>}</p>
              <input type="datetime-local" className="input mt-1.5 w-auto py-1.5 text-sm" value={followup} onChange={(e) => setFollowup(e.target.value)} disabled={!useFollowup} />
              {lead.next_followup_at && <p className="mt-1 text-xs text-stone-400">Currently: {dateTime(lead.next_followup_at)}</p>}
            </div>
          </li>
        )}
      </ul>
      <textarea rows={2} className="input mt-2 resize-none" placeholder="Anything to add to the call note? (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      {replacing > 0 && (
        <p className="mt-2 text-xs text-amber-700">
          {replacing} existing {replacing === 1 ? "value" : "values"} will be replaced. The old values are kept in the call note.
        </p>
      )}
      <button className="btn-primary mt-4 w-full py-3" disabled={apply.isPending} onClick={submit}>
        {apply.isPending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Approve & update lead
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

      <div className="rounded-xl bg-qorvex-deep px-4 py-3 text-sm text-white">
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
            {call.origin === "phone" ? (
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-stone-800">
                {call.direction === "incoming" ? "Incoming" : "Outgoing"} call · {dateTime(call.call_at)}
                <span className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-px text-[10px] font-bold text-stone-600">
                  <Smartphone className="size-3" /> PHONE
                </span>
              </p>
            ) : (
              <p className="truncate text-sm font-semibold text-stone-800">{call.original_filename ?? "Pasted transcript"}</p>
            )}
            <p className="text-xs text-stone-500">
              {call.origin === "phone" ? (call.duration_sec ? duration(call.duration_sec) : "") : relTime(call.created_at)}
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

export function CallIntelligence({ lead, bare = false }: { lead: Lead; bare?: boolean }) {
  const ai = useAIStatus();
  const calls = useLeadCalls(lead.id);
  const llmReady = !!ai.data?.llm.configured;
  const list = calls.data ?? [];
  const firstReviewable = list.find((c) => c.status === "ready")?.id;

  return (
    <section id="ai" className={cn(!bare && "card overflow-hidden")}>
      {!bare && (
        <div className="flex items-center gap-3 border-b border-stone-100 px-5 py-4">
          <AudioLines className="size-4 text-brand-600" />
          <div>
            <h3 className="text-sm font-bold text-stone-900">Call review</h3>
            <p className="text-xs text-stone-500">
              Recorded calls appear here by themselves, or upload a recording. The details are pulled out for you to check and save.
            </p>
          </div>
        </div>
      )}
      <div className={cn("grid grid-cols-1 gap-6 2xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)]", !bare && "p-5")}>
        <div className="space-y-4">
          {ai.data && !llmReady && (
            <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <p>
                <b>Call review isn't set up yet.</b> {ai.data.llm.hint}
              </p>
            </div>
          )}
          <UploadBox lead={lead} disabled={!llmReady} />
          {ai.data?.llm.free_tier && llmReady && (
            <p className="flex gap-1.5 text-[11px] leading-relaxed text-stone-400">
              <ShieldCheck className="mt-px size-3.5 shrink-0" />
              Trial plan: uploads may be used by the provider to improve its service. Use test calls, not confidential client calls.
            </p>
          )}
        </div>

        <div className="min-w-0 space-y-3">
          {calls.isLoading ? (
            <div className="grid h-32 place-items-center">
              <Loader2 className="size-6 animate-spin text-brand-500" />
            </div>
          ) : list.length === 0 ? (
            <div className="flex h-full min-h-40 flex-col items-center justify-center rounded-2xl border border-dashed border-stone-200 p-6 text-center">
              <AudioLines className="size-6 text-stone-300" />
              <p className="mt-2 text-sm font-semibold text-stone-800">No call recordings for {lead.name.split(" ")[0]} yet</p>
              <p className="mt-1 max-w-sm text-xs text-stone-500">
                Upload the recording right after a call to get the summary, budget, objections, a WhatsApp draft and the lead details to update.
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
