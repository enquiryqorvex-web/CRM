/* An interviewer's own scorecard: per-criterion stars, overall rating, verdict and notes. Other panelists' cards stay hidden until you submit. */
import { useState } from "react";
import { ListChecks, Star } from "lucide-react";
import { toast } from "sonner";
import { Modal } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { RESULT_LABEL, useHiringAction, useHiringMeta, type IResult, type InterviewT } from "@/lib/hiring";

export function Stars({ value, onChange, label, size = "size-5" }: { value: number; onChange?: (v: number) => void; label: string; size?: string }) {
  return (
    <div className="flex items-center gap-0.5" role={onChange ? "radiogroup" : "img"} aria-label={`${label}: ${value || "not rated"} of 5`}>
      {[1, 2, 3, 4, 5].map((n) =>
        onChange ? (
          <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} of 5`} onClick={() => onChange(n)} className="p-0.5">
            <Star className={cn(size, n <= value ? "fill-amber-400 text-amber-400" : "text-stone-300 hover:text-amber-300")} />
          </button>
        ) : (
          <Star key={n} className={cn(size, n <= value ? "fill-amber-400 text-amber-400" : "text-stone-200")} />
        ),
      )}
    </div>
  );
}

const VERDICT: { key: IResult; hint: string; on: string }[] = [
  { key: "pass", hint: "Move them forward", on: "bg-emerald-600 text-white ring-emerald-600" },
  { key: "hold", hint: "Not sure yet", on: "bg-amber-500 text-white ring-amber-500" },
  { key: "fail", hint: "Not a fit", on: "bg-rose-600 text-white ring-rose-600" },
];

export function ScorecardModal({ iv, candidate, questions, onClose }: { iv: InterviewT; candidate: string; questions: string[]; onClose: () => void }) {
  const meta = useHiringMeta();
  const act = useHiringAction();
  const { user } = useAuth();
  const mine = iv.panel.find((p) => p.user_id === user?.id && p.submitted) ?? null;
  const criteria = meta.data?.criteria ?? [];
  const [scores, setScores] = useState<Record<string, number>>(mine?.scores ?? {});
  const [rating, setRating] = useState(mine?.rating ?? 0);
  const [result, setResult] = useState<IResult | null>(mine?.result ?? null);
  const [feedback, setFeedback] = useState(mine?.feedback ?? "");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!result) return toast.error("Pick Pass, On hold or Fail");
    if (!rating) return toast.error("Give an overall rating");
    if (feedback.trim().length < 10) return toast.error("Write a few words on why");
    try {
      const r = await act.mutateAsync({ method: "post", url: `/api/hiring/interviews/${iv.id}/scorecard`, body: { result, rating, scores, feedback } });
      toast.success(r.status === "completed" ? `Every scorecard is in: ${RESULT_LABEL[r.result as IResult]}` : "Scorecard saved");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save the scorecard"));
    }
  }

  return (
    <Modal open onClose={onClose} title={`Scorecard · ${candidate} · ${iv.name}`} width="max-w-2xl">
      <form onSubmit={submit} className="space-y-5">
        {questions.length > 0 && (
          <details className="rounded-xl bg-brand-50/60 p-3 ring-1 ring-brand-100" open>
            <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-bold text-brand-900"><ListChecks className="size-4" /> Interview kit: questions for this round</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-stone-700">{questions.map((q, i) => <li key={i}>{q}</li>)}</ol>
          </details>
        )}
        {criteria.length > 0 && (
          <div className="divide-y divide-stone-100 rounded-2xl ring-1 ring-stone-200">
            {criteria.map((c) => (
              <div key={c} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="text-sm font-medium text-stone-700">{c}</span>
                <Stars label={c} value={scores[c] ?? 0} onChange={(v) => setScores({ ...scores, [c]: v })} />
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-bold text-stone-900">Overall</span>
          <Stars label="Overall rating" size="size-7" value={rating} onChange={setRating} />
        </div>
        <div>
          <span className="label">Your verdict</span>
          <div className="grid grid-cols-3 gap-2">
            {VERDICT.map((v) => (
              <button key={v.key} type="button" onClick={() => setResult(v.key)} aria-pressed={result === v.key}
                className={cn("rounded-xl px-3 py-2.5 text-center ring-1 transition", result === v.key ? v.on : "bg-white text-stone-700 ring-stone-200 hover:ring-stone-300")}>
                <span className="block text-sm font-bold">{RESULT_LABEL[v.key]}</span>
                <span className={cn("block text-[11px]", result === v.key ? "text-white/85" : "text-stone-500")}>{v.hint}</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="label" htmlFor="sc-fb">What stood out</label>
          <textarea id="sc-fb" className="input min-h-28" maxLength={5000} value={feedback} onChange={(e) => setFeedback(e.target.value)}
            placeholder="Strengths, concerns, anything the next interviewer should dig into" />
        </div>
        <p className="text-xs text-stone-500">The other interviewers can't see your scorecard until they submit theirs, so nobody is swayed.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={act.isPending}>Submit scorecard</button>
        </div>
      </form>
    </Modal>
  );
}
