import { useState, type FormEvent } from "react";
import { Ban, Copy, HelpCircle, Loader2, MessageSquareQuote, MessageSquareReply, Send, Target } from "lucide-react";
import { toast } from "sonner";
import { errorMessage, type CopilotAnswer, type CopilotLanguage } from "@/lib/api";
import { cn } from "@/lib/format";
import { PLAYBOOK } from "@/lib/playbook";
import { useAIStatus, useCopilot } from "@/lib/queries";

const LANGS: { key: CopilotLanguage; label: string }[] = [
  { key: "tanglish", label: "Tanglish" },
  { key: "tamil", label: "தமிழ்" },
  { key: "english", label: "English" },
  { key: "hindi", label: "Hinglish" },
];
const STYLE = {
  empathise: { label: "Empathise", cls: "bg-sky-50 text-sky-700" },
  value: { label: "Show value", cls: "bg-brand-50 text-brand-700" },
  question: { label: "Ask & guide", cls: "bg-amber-50 text-amber-700" },
};

function copy(text: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Copy failed"),
  );
}

function Answer({ a }: { a: CopilotAnswer }) {
  return (
    <div className="animate-fade-in space-y-3">
      <p className="rounded-xl bg-stone-50 px-3 py-2 text-sm text-stone-700">
        <span className="font-semibold text-stone-900">What they mean: </span>
        {a.what_customer_means}
      </p>
      {a.responses.map((r) => (
        <div key={r.style} className="group rounded-xl border border-stone-200 p-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-bold", STYLE[r.style].cls)}>{STYLE[r.style].label}</span>
            <button className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700" onClick={() => copy(r.script)} aria-label="Copy script">
              <Copy className="size-3.5" />
            </button>
          </div>
          <p className="text-[15px] font-medium leading-relaxed text-stone-900">“{r.script}”</p>
          {r.script_english !== r.script && <p className="mt-1 text-xs text-stone-500">{r.script_english}</p>}
        </div>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-amber-50/70 p-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-amber-800">
            <HelpCircle className="size-3.5" /> Ask next
          </p>
          <p className="text-stone-800">{a.follow_up_question}</p>
        </div>
        <div className="rounded-xl bg-brand-50/70 p-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-brand-800">
            <Target className="size-3.5" /> Next step
          </p>
          <p className="text-stone-800">{a.next_step}</p>
        </div>
      </div>
      {a.avoid.length > 0 && (
        <div className="rounded-xl bg-rose-50/60 p-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-rose-700">
            <Ban className="size-3.5" /> Avoid
          </p>
          <ul className="list-disc space-y-0.5 pl-4 text-stone-700">
            {a.avoid.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Type what the customer said; get 3 honest replies to say right now. Playbook answers show instantly. */
export function CopilotBox({ leadId, compact = false }: { leadId?: number | null; compact?: boolean }) {
  const ai = useAIStatus();
  const ask = useCopilot();
  const [text, setText] = useState("");
  const [lang, setLang] = useState<CopilotLanguage>("tanglish");
  const [playIdx, setPlayIdx] = useState<number | null>(null);
  const [answer, setAnswer] = useState<CopilotAnswer | null>(null);
  const ready = !!ai.data?.llm.configured;

  async function submit(e?: FormEvent, msg?: string) {
    e?.preventDefault();
    const message = (msg ?? text).trim();
    if (message.length < 2) return;
    setPlayIdx(null);
    try {
      setAnswer(await ask.mutateAsync({ message, lead_id: leadId ?? null, language: lang }));
    } catch (err) {
      toast.error(errorMessage(err, "Copilot could not answer"));
    }
  }

  const play = playIdx !== null ? PLAYBOOK[playIdx] : null;

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`copilot-${leadId ?? "x"}`} className="text-xs font-semibold text-stone-600">
            What did the customer say?
          </label>
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5">
            {LANGS.map((l) => (
              <button
                key={l.key}
                type="button"
                onClick={() => setLang(l.key)}
                className={cn("rounded-md px-2 py-1 text-[11px] font-semibold transition", lang === l.key ? "bg-white text-stone-900 shadow-sm" : "text-stone-500")}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          <input
            id={`copilot-${leadId ?? "x"}`}
            className="input pr-12"
            placeholder="e.g. Price romba adhigam, Casagrand-la kammi"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={1000}
          />
          <button
            className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg bg-qorvex text-white transition hover:brightness-125 disabled:opacity-40"
            disabled={!ready || ask.isPending || text.trim().length < 2}
            aria-label="Ask Copilot"
          >
            {ask.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </button>
        </div>
        {ai.data && !ready && <p className="text-xs text-amber-700">AI isn't configured yet. The playbook below still works.</p>}
      </form>

      <div>
        <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-stone-400">
          <MessageSquareQuote className="size-3.5" /> Quick playbook {!compact && "· tap for an instant answer"}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {PLAYBOOK.slice(0, compact ? 5 : PLAYBOOK.length).map((p, i) => (
            <button
              key={p.objection}
              onClick={() => {
                setPlayIdx(playIdx === i ? null : i);
                setAnswer(null);
              }}
              className={cn("chip py-1", playIdx === i ? "border-transparent bg-qorvex text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
            >
              {p.objection}
            </button>
          ))}
        </div>
      </div>

      {play && (
        <div className="animate-fade-in space-y-2 rounded-xl border border-stone-200 p-3">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[15px] font-medium leading-relaxed text-stone-900">“{lang === "english" ? play.english : play.tanglish}”</p>
            <button className="rounded-md p-1 text-stone-400 hover:bg-stone-100" onClick={() => copy(lang === "english" ? play.english : play.tanglish)} aria-label="Copy">
              <Copy className="size-3.5" />
            </button>
          </div>
          {lang !== "english" && <p className="text-xs text-stone-500">{play.english}</p>}
          <p className="text-sm text-stone-700">
            <span className="font-semibold text-amber-700">Ask next: </span>
            {play.ask}
          </p>
          {ready && (
            <button className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline" onClick={() => submit(undefined, play.objection)}>
              <MessageSquareReply className="size-3.5" /> Get AI replies tailored to this lead
            </button>
          )}
        </div>
      )}

      {ask.isPending && (
        <div className="flex items-center gap-2 rounded-xl bg-stone-50 p-4 text-sm text-stone-500">
          <Loader2 className="size-4 animate-spin text-brand-600" /> Thinking of the best replies…
        </div>
      )}
      {answer && !ask.isPending && <Answer a={answer} />}
    </div>
  );
}
