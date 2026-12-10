import { useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, AudioLines, CheckCircle2, ClipboardPaste, FileAudio, Flame, Loader2 } from "lucide-react";
import { EmptyState, PageHeader, PageLoader, StatTile } from "@/components/ui";
import { PROCESSING, type CallAnalysis } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, duration, relTime } from "@/lib/format";
import { useAIStatus, useRecentCalls } from "@/lib/queries";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "ready", label: "Needs review" },
  { key: "applied", label: "Applied" },
  { key: "processing", label: "Processing" },
  { key: "failed", label: "Failed" },
] as const;

function StatusBadge({ c }: { c: CallAnalysis }) {
  if (PROCESSING.includes(c.status))
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-bold text-brand-700">
        <Loader2 className="size-3 animate-spin" /> {c.status === "transcribing" ? "Transcribing" : c.status === "analyzing" ? "Analysing" : "Queued"}
      </span>
    );
  if (c.status === "ready") return <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-700">Needs review</span>;
  if (c.status === "applied")
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-bold text-brand-700">
        <CheckCircle2 className="size-3" /> Applied
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-700">
      <AlertTriangle className="size-3" /> Failed
    </span>
  );
}

export default function CallsPage() {
  const { isManager } = useAuth();
  const ai = useAIStatus();
  const { data, isLoading } = useRecentCalls();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  if (isLoading) return <PageLoader />;
  const rows = (data ?? []).filter((c) =>
    filter === "all" ? true : filter === "processing" ? PROCESSING.includes(c.status) : c.status === filter,
  );
  const count = (k: string) => (data ?? []).filter((c) => (k === "processing" ? PROCESSING.includes(c.status) : c.status === k)).length;
  const scored = (data ?? []).filter((c) => c.insights);
  const avgScore = scored.length ? Math.round(scored.reduce((s, c) => s + c.insights!.scorecard.score, 0) / scored.length) : null;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Call Insights"
        subtitle={`Every analysed call ${isManager ? "across the team" : "you uploaded or own"}. To analyse a new call, open the lead and upload the recording.`}
        actions={
          ai.data && (
            <span className={cn("rounded-xl px-3 py-2 text-xs font-semibold", ai.data.llm.configured ? "bg-brand-50 text-brand-700" : "bg-amber-50 text-amber-800")}>
              {ai.data.llm.configured
                ? `AI ready · ${ai.data.llm.model} · ${
                    ai.data.stt.provider === "gemini" ? "Gemini speech-to-text" : ai.data.stt.provider === "none" ? "speech-to-text off" : `Whisper ${ai.data.stt.model}`
                  }`
                : "AI not configured: add GEMINI_API_KEY"}
            </span>
          )
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          { label: "Calls analysed", value: scored.length },
          { label: "Waiting for review", value: count("ready") },
          { label: "Applied to CRM", value: count("applied") },
          { label: "Average call score", value: avgScore ?? "—" },
        ].map((s) => (
          <StatTile key={s.label} label={s.label} value={s.value} />
        ))}
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={cn("chip", filter === f.key ? "border-transparent bg-qorvex text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
          >
            {f.label}
            {f.key !== "all" && <span className="opacity-70">{count(f.key)}</span>}
          </button>
        ))}
      </div>

      <div className="card overflow-hidden">
        {!rows.length ? (
          <EmptyState
            icon={<AudioLines className="size-6" />}
            title="No calls here yet"
            hint="Open any lead and upload a call recording (or paste a transcript) in the AI Call Intelligence section."
            action={<Link to="/leads" className="btn-primary">Go to leads</Link>}
          />
        ) : (
          <ul className="divide-y divide-stone-100">
            {rows.map((c) => (
              <li key={c.id}>
                <Link to={`/leads/${c.lead_id}#ai`} className="flex flex-wrap items-center gap-4 px-5 py-4 transition hover:bg-stone-50">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600">
                    {c.source === "audio" ? <FileAudio className="size-5" /> : <ClipboardPaste className="size-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-semibold text-stone-800">
                      {c.lead_name}
                      {c.insights?.interest_level === "hot" && <Flame className="size-4 text-rose-500" />}
                    </p>
                    <p className="truncate text-sm text-stone-500">
                      {c.insights?.summary ?? c.error ?? c.original_filename ?? "Transcript"}
                    </p>
                    <p className="mt-0.5 text-xs text-stone-400">
                      {relTime(c.created_at)}
                      {c.user_name && ` · ${c.user_name}`}
                      {c.duration_sec ? ` · ${duration(c.duration_sec)}` : ""}
                    </p>
                  </div>
                  {c.insights && (
                    <span
                      className={cn(
                        "rounded-lg px-2 py-1 text-sm font-extrabold tabular-nums",
                        c.insights.scorecard.score >= 75 ? "bg-brand-50 text-brand-700" : c.insights.scorecard.score >= 50 ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700",
                      )}
                      title="Call score"
                    >
                      {c.insights.scorecard.score}
                    </span>
                  )}
                  <StatusBadge c={c} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
