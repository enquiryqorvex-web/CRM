import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Check, MessageCircle, Phone, StickyNote } from "lucide-react";
import { toast } from "sonner";
import { errorMessage, type ActivityType, type Lead, type Outcome, type Stage } from "@/lib/api";
import { followupPresets, LOST_REASONS, OUTCOMES, STAGES } from "@/lib/constants";
import { cn, fromLocalInput, toLocalInput } from "@/lib/format";
import { useLogActivity } from "@/lib/queries";
import { Spinner } from "./ui";

const TONE: Record<string, string> = {
  emerald: "border-emerald-500 bg-emerald-50 text-emerald-700",
  slate: "border-stone-500 bg-stone-100 text-stone-700",
  amber: "border-amber-500 bg-amber-50 text-amber-700",
  rose: "border-rose-500 bg-rose-50 text-rose-700",
};

const TYPES: { key: ActivityType; label: string; icon: typeof Phone }[] = [
  { key: "call", label: "Call", icon: Phone },
  { key: "note", label: "Note", icon: StickyNote },
  { key: "whatsapp", label: "WhatsApp", icon: MessageCircle },
];

export function LogCallPanel({ lead, onDone, submitLabel = "Save", initialMinutes, requireNextStep = false }: {
  lead: Lead;
  onDone?: () => void;
  submitLabel?: string;
  initialMinutes?: number;
  /** Call Desk: an open lead can't be saved without a follow-up date, so it can never be forgotten. */
  requireNextStep?: boolean;
}) {
  const startMinutes = initialMinutes ? String(Math.max(0.5, Math.round(initialMinutes * 2) / 2)) : "";
  const [type, setType] = useState<ActivityType>("call");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [notes, setNotes] = useState("");
  const [minutes, setMinutes] = useState(startMinutes);
  const [stage, setStage] = useState<Stage>(lead.stage);
  const [lostReason, setLostReason] = useState("");
  const [followup, setFollowup] = useState<string>(""); // datetime-local value
  const presets = useMemo(followupPresets, []);
  const log = useLogActivity(lead.id);

  // Reset when the lead changes (call queue moves to the next lead).
  useEffect(() => {
    setType("call");
    setOutcome(null);
    setNotes("");
    setMinutes(startMinutes);
    setStage(lead.stage);
    setLostReason("");
    setFollowup("");
  }, [lead.id, lead.stage]);

  // Smart defaults from the outcome — fewer taps for the rep.
  function pickOutcome(o: Outcome) {
    setOutcome(o);
    if (o === "not_interested") {
      setStage("lost");
      setFollowup("");
    } else if (o === "wrong_number") {
      setStage("lost");
      setLostReason("Wrong number / fake lead");
      setFollowup("");
    } else {
      if (stage === "lost") setStage(lead.stage === "lost" ? "contacted" : lead.stage);
      if ((o === "no_answer" || o === "busy") && !followup && presets[0]) setFollowup(toLocalInput(presets[0].at));
      if (o === "connected" && lead.stage === "new") setStage("contacted");
    }
  }

  const needsReason = stage === "lost" && lead.stage !== "lost";
  const missingNextStep = requireNextStep && stage !== "won" && stage !== "lost" && !followup;
  const canSubmit = (type !== "call" || outcome) && (!needsReason || lostReason) && !missingNextStep && !log.isPending;

  async function submit() {
    try {
      await log.mutateAsync({
        type,
        outcome: type === "call" ? outcome : null,
        duration_sec: type === "call" && minutes ? Math.round(parseFloat(minutes) * 60) : null,
        content: notes.trim() || null,
        new_stage: stage !== lead.stage ? stage : null,
        lost_reason: needsReason ? lostReason : null,
        next_followup_at: followup ? fromLocalInput(followup) : null,
      });
      toast.success(type === "call" ? "Call logged" : "Saved", {
        description: followup ? "Follow-up reminder scheduled" : undefined,
      });
      setNotes("");
      setOutcome(null);
      setMinutes("");
      onDone?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="space-y-5">
      <div className="inline-flex rounded-xl bg-stone-100 p-1">
        {TYPES.map((t) => (
          <button
            key={t.key}
            onClick={() => setType(t.key)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
              type === t.key ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
            )}
          >
            <t.icon className="size-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {type === "call" && (
        <div>
          <p className="label">Call outcome</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {OUTCOMES.map((o) => (
              <button
                key={o.key}
                onClick={() => pickOutcome(o.key)}
                className={cn(
                  "rounded-xl border px-3 py-2 text-xs font-semibold transition",
                  outcome === o.key ? TONE[o.tone] : "border-stone-200 bg-white text-stone-600 hover:border-stone-300",
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <label className="label" htmlFor="notes">
          {type === "call" ? "What did the customer say?" : "Notes"}
        </label>
        <textarea
          id="notes"
          rows={3}
          className="input resize-none"
          placeholder={type === "call" ? "Requirement, budget, objections, next step…" : "Add a note…"}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="stage">
            Stage
          </label>
          <select id="stage" className="input" value={stage} onChange={(e) => setStage(e.target.value as Stage)}>
            {STAGES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {type === "call" ? (
          <div>
            <label className="label" htmlFor="mins">
              Talk time (min)
            </label>
            <input id="mins" className="input" inputMode="decimal" placeholder="e.g. 4.5" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/[^\d.]/g, ""))} />
          </div>
        ) : (
          <div />
        )}
      </div>

      {needsReason && (
        <div className="animate-fade-in">
          <p className="label">Why was it lost? (feeds Lost Deal Intelligence)</p>
          <div className="flex flex-wrap gap-2">
            {LOST_REASONS.map((r) => (
              <button
                key={r}
                onClick={() => setLostReason(r)}
                className={cn("chip", lostReason === r ? "border-rose-400 bg-rose-50 text-rose-700" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      {stage !== "won" && stage !== "lost" && (
        <div>
          <p className="label flex items-center gap-1.5">
            <CalendarClock className="size-3.5" /> Next follow-up
          </p>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => {
              const v = toLocalInput(p.at);
              return (
                <button
                  key={p.label}
                  onClick={() => setFollowup(followup === v ? "" : v)}
                  className={cn("chip", followup === v ? "border-brand-400 bg-brand-50 text-brand-700" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
                >
                  {p.label}
                </button>
              );
            })}
            <input
              type="datetime-local"
              aria-label="Custom follow-up time"
              className="input w-auto py-1.5 text-xs"
              value={followup}
              onChange={(e) => setFollowup(e.target.value)}
            />
          </div>
          {missingNextStep && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Pick when to talk next. Every lead leaves the call with a date, so none get forgotten. (Or mark it Won / Lost.)
            </p>
          )}
        </div>
      )}

      <button className="btn-primary w-full py-3" disabled={!canSubmit} onClick={submit}>
        {log.isPending ? <Spinner className="size-4 text-white" /> : <Check className="size-4" />}
        {submitLabel}
      </button>
    </div>
  );
}
