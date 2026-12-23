import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bot, Eye, Info, Plus, RotateCcw, Save, Send, ShieldCheck, SquareTerminal, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { HandoffSettings } from "@/components/whatsapp/HandoffSettings";
import { KnowledgePanel } from "@/pages/aiSupport/Knowledge";
import { WA_WALL, WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useSaveWaAssistant, useTryWaAssistant, useWaAssistant, useWaFullPrompt, type WaAssistantCfg, type WaAssistantReply } from "@/lib/whatsapp";

const LANGS: { value: WaAssistantCfg["assistant_language"]; label: string }[] = [
  { value: "auto", label: "Same as the customer (auto)" },
  { value: "english", label: "English" },
  { value: "tanglish", label: "Tanglish" },
  { value: "tamil", label: "Tamil" },
  { value: "hindi", label: "Hindi / Hinglish" },
];

const INFO_PLACEHOLDER = `What we sell: 2 & 3 BHK apartments at Sky Residency, OMR, Chennai.
Price range: 2 BHK from ₹55 L, 3 BHK from ₹78 L (final price after site visit).
Location: Old Mahabalipuram Road, near Sholinganallur signal.
Timings: Site office open 9 AM - 7 PM, all days.
Offers: Free car parking till 31 Dec.
FAQs:
- Home loan: tie-ups with SBI, HDFC, ICICI.
- Possession: June 2027.
Next step we want: book a free site visit.`;

const MAX_INFO = 12000;
const MAX_PROMPT = 8000;

const PROMPT_EXAMPLE = `You are a friendly sales executive. Keep replies short.
Always try to book a free site visit; ask which day suits them.
Ask for their budget and preferred BHK before sharing prices.
If they ask for a discount, say our manager will call them.
Never talk about competitors.
End important replies with "– Team Sky Homes".`;

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-50", checked ? "bg-brand-500" : "bg-stone-300")}
    >
      <span className={cn("inline-block size-5 rounded-full bg-white shadow transition", checked ? "translate-x-5.5" : "translate-x-0.5")} />
    </button>
  );
}

function KeywordEditor({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const k = draft.trim().toLowerCase();
    if (k && !value.includes(k)) onChange([...value, k]);
    setDraft("");
  };
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-2">
      <div className="flex flex-wrap gap-1.5">
        {value.map((k) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700">
            {k}
            {!disabled && (
              <button type="button" onClick={() => onChange(value.filter((x) => x !== k))} aria-label={`Remove ${k}`} className="text-stone-400 hover:text-rose-600">
                <X className="size-3" />
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <input
            className="min-w-32 flex-1 bg-transparent px-1 py-1 text-sm outline-none"
            placeholder="Type a word and press Enter"
            value={draft}
            maxLength={40}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
        )}
      </div>
    </div>
  );
}

type Turn = { role: "customer" | "business"; text: string; meta?: WaAssistantReply };

function Playground({ config }: { config: WaAssistantCfg }) {
  const run = useTryWaAssistant();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [turns, run.isPending]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t || run.isPending) return;
    const next: Turn[] = [...turns, { role: "customer", text: t }];
    setTurns(next);
    setText("");
    try {
      const r = await run.mutateAsync({ messages: next.slice(-30).map(({ role, text }) => ({ role, text })), config });
      setTurns([...next, { role: "business", text: r.reply, meta: r }]);
    } catch (err) {
      toast.error(errorMessage(err, "Assistant couldn't reply"));
    }
  }

  return (
    <div className="card flex h-[640px] max-h-[80vh] flex-col overflow-hidden">
      <div className="flex items-center gap-3 bg-qorvex px-4 py-3 text-white">
        <span className="grid size-9 place-items-center rounded-full bg-brand-500/20 text-brand-300">
          <Bot className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold">{config.assistant_name || "Assistant"}</p>
          <p className="text-[11px] text-stone-400">Playground · you are the customer</p>
        </div>
        <button className="rounded-lg p-1.5 text-stone-300 hover:bg-white/10" onClick={() => setTurns([])} title="Reset chat" aria-label="Reset chat">
          <RotateCcw className="size-4" />
        </button>
      </div>
      <div className={cn("flex-1 space-y-2 overflow-y-auto p-3", WA_WALL)}>
        {turns.length === 0 && (
          <div className="mx-auto mt-8 max-w-xs rounded-xl bg-white/80 p-4 text-center text-xs text-stone-600 shadow-sm">
            Type a message like a customer would, e.g. <b>"Hi, 2BHK price enna?"</b> or <b>"Can I talk to someone?"</b>. Uses the settings on the left, even unsaved ones.
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={cn("flex flex-col", t.role === "customer" ? "items-end" : "items-start")}>
            <div
              className={cn(
                "max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-[13.5px] leading-snug text-stone-800 shadow-sm",
                t.role === "customer" ? "rounded-tr-sm bg-[#d9fdd3]" : "rounded-tl-sm bg-white",
              )}
            >
              {t.text}
            </div>
            {t.meta && (
              <div className="mt-1 flex max-w-[85%] flex-wrap gap-1">
                {t.meta.needs_human && (
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10.5px] font-bold text-rose-700" title={t.meta.reason}>
                    Needs human{t.meta.reason ? `: ${t.meta.reason}` : ""}
                  </span>
                )}
                {t.meta.interest !== "unknown" && (
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10.5px] font-bold",
                      t.meta.interest === "hot" ? "bg-orange-100 text-orange-700" : t.meta.interest === "warm" ? "bg-amber-100 text-amber-700" : "bg-sky-100 text-sky-700",
                    )}
                  >
                    {t.meta.interest}
                  </span>
                )}
                {t.meta.captured.map((c, j) => (
                  <span key={j} className="break-all rounded-full bg-brand-100 px-2 py-0.5 text-[10.5px] font-semibold text-brand-800">
                    {c.field}: {c.value}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {run.isPending && (
          <div className="flex items-start">
            <div className="rounded-xl rounded-tl-sm bg-white px-3 py-2 shadow-sm">
              <Spinner className="size-4" />
            </div>
          </div>
        )}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="flex items-center gap-2 border-t border-stone-200 bg-stone-50 p-2">
        <input className="input bg-white" placeholder="Message as the customer…" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
        <button className="btn-jade shrink-0 px-3" disabled={!text.trim() || run.isPending} aria-label="Send">
          <Send className="size-4" />
        </button>
      </form>
      <p className="bg-stone-50 px-3 pb-2 text-[11px] text-stone-500">Nothing is sent to WhatsApp or saved. Replies use your Gemini key.</p>
    </div>
  );
}

export default function WaAssistantPage() {
  const { isManager } = useAuth();
  const q = useWaAssistant();
  const save = useSaveWaAssistant();
  const [f, setF] = useState<WaAssistantCfg | null>(null);
  const full = useWaFullPrompt();
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    if (q.data && f === null) setF(q.data);
  }, [q.data, f]);

  const ready = f !== null;
  useEffect(() => {  // links to the knowledge base (#knowledge) scroll to it once the page is drawn
    if (ready && window.location.hash === "#knowledge") setTimeout(() => document.getElementById("knowledge")?.scrollIntoView({ behavior: "smooth" }), 50);
  }, [ready]);

  if (!f) return <PageLoader />;
  const ro = !isManager;
  const set = <K extends keyof WaAssistantCfg>(k: K, v: WaAssistantCfg[K]) => setF((s) => ({ ...s!, [k]: v }));
  const dirty = JSON.stringify(f) !== JSON.stringify(q.data);

  async function submit() {
    try {
      const d = await save.mutateAsync(f!);
      setF(d);
      toast.success(d.assistant_enabled ? "Assistant is on" : "Assistant settings saved");
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="AI Assistant"
        subtitle="Answers WhatsApp enquiries 24x7, collects lead details and hands over to your team."
        actions={
          isManager && (
            <button className="btn-primary" onClick={submit} disabled={!dirty || save.isPending}>
              {save.isPending ? <Spinner className="size-4 text-white" /> : <Save className="size-4" />} Save
            </button>
          )
        }
      />
      <WaModeBanner />
      {ro && <p className="mb-4 rounded-xl bg-stone-100 px-4 py-2.5 text-sm text-stone-600">Only admins and managers can change these settings. You can still try the playground.</p>}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-6">
          <div className={cn("card flex items-center gap-4 p-5", f.assistant_enabled && "ring-2 ring-brand-300")}>
            <span className={cn("grid size-12 shrink-0 place-items-center rounded-2xl", f.assistant_enabled ? "bg-brand-500 text-white" : "bg-stone-100 text-stone-400")}>
              <Bot className="size-6" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-bold text-stone-900">{f.assistant_enabled ? "Assistant is ON" : "Assistant is OFF"}</p>
              <p className="text-sm text-stone-500">
                {f.assistant_enabled ? "New WhatsApp messages get an instant AI reply until a person takes over." : "Turn on to reply to customers automatically."}
              </p>
            </div>
            <Toggle checked={f.assistant_enabled} onChange={(v) => set("assistant_enabled", v)} disabled={ro} label="Assistant on/off" />
          </div>

          <div className="card space-y-5 p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="as-name">Assistant name</label>
                <input id="as-name" className="input" value={f.assistant_name} maxLength={60} disabled={ro} onChange={(e) => set("assistant_name", e.target.value)} placeholder="e.g. Priya from Sky Homes" />
              </div>
              <div>
                <label className="label" htmlFor="as-lang">Reply language</label>
                <select id="as-lang" className="input" value={f.assistant_language} disabled={ro} onChange={(e) => set("assistant_language", e.target.value as WaAssistantCfg["assistant_language"])}>
                  {LANGS.map((l) => (
                    <option key={l.value} value={l.value}>{l.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-end justify-between gap-2">
                <label className="label" htmlFor="as-info">Business information</label>
                <span className={cn("mb-1.5 text-[11px] tabular-nums", (f.business_info?.length ?? 0) > MAX_INFO ? "text-rose-600" : "text-stone-400")}>
                  {(f.business_info?.length ?? 0).toLocaleString("en-IN")} / {MAX_INFO.toLocaleString("en-IN")}
                </span>
              </div>
              <textarea
                id="as-info"
                rows={11}
                className="input resize-y font-mono text-[13px] leading-relaxed"
                value={f.business_info ?? ""}
                maxLength={MAX_INFO}
                disabled={ro}
                placeholder={INFO_PLACEHOLDER}
                onChange={(e) => set("business_info", e.target.value)}
              />
              <p className="mt-1.5 text-xs text-stone-500">
                A short summary of your business. Put full price lists, FAQs and policies in the Knowledge base below; the assistant answers from both.
              </p>
            </div>

            <div className="rounded-xl border border-brand-200 bg-brand-50/30 p-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <label className="label mb-0 flex items-center gap-1.5" htmlFor="as-prompt">
                  <SquareTerminal className="size-4 text-brand-600" /> System prompt
                </label>
                <div className="flex items-center gap-3">
                  {!ro && !f.system_prompt && (
                    <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => set("system_prompt", PROMPT_EXAMPLE)}>
                      Use an example
                    </button>
                  )}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-stone-600 hover:text-stone-900"
                    disabled={full.isPending}
                    onClick={async () => {
                      try {
                        setShown(await full.mutateAsync(f));
                      } catch (e) {
                        toast.error(errorMessage(e));
                      }
                    }}
                  >
                    {full.isPending ? <Spinner className="size-3.5" /> : <Eye className="size-3.5" />} View full prompt
                  </button>
                </div>
              </div>
              <textarea
                id="as-prompt"
                rows={7}
                className="input mt-1.5 resize-y bg-white font-mono text-[13px] leading-relaxed"
                value={f.system_prompt ?? ""}
                maxLength={MAX_PROMPT}
                disabled={ro}
                placeholder={"Your own instructions for the assistant: tone, sales script, what to ask first, what never to say.\n\n" + PROMPT_EXAMPLE}
                onChange={(e) => set("system_prompt", e.target.value)}
              />
              <p className="mt-1.5 flex justify-between gap-3 text-xs text-stone-500">
                <span>How the assistant should talk and sell. Facts (prices, timings) go in Business information above. Safety rules (no made-up prices, hand-off) always stay on.</span>
                <span className="shrink-0 tabular-nums text-stone-400">{(f.system_prompt?.length ?? 0).toLocaleString("en-IN")} / {MAX_PROMPT.toLocaleString("en-IN")}</span>
              </p>
            </div>

            <div>
              <label className="label" htmlFor="as-welcome">Welcome message (first reply to a new contact, optional)</label>
              <textarea
                id="as-welcome"
                rows={2}
                className="input resize-none"
                value={f.welcome_message ?? ""}
                maxLength={1000}
                disabled={ro}
                placeholder="Vanakkam! Thanks for contacting Sky Homes 🙏"
                onChange={(e) => set("welcome_message", e.target.value)}
              />
            </div>

            <div>
              <p className="label">Hand-off keywords</p>
              <KeywordEditor value={f.handoff_keywords} onChange={(v) => set("handoff_keywords", v)} disabled={ro} />
              <p className="mt-1.5 text-xs text-stone-500">If a customer's message contains one of these, the assistant stops and hands the chat to your team (see Hand-off below).</p>
            </div>

            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200">
              {(
                [
                  ["auto_create_leads", "Create a lead for every new WhatsApp contact", "Source is set to WhatsApp so you can track it."],
                  ["auto_fill_leads", "Fill lead details from the chat", "City, budget, requirement and your lead fields. Only empty fields are filled; nothing is overwritten."],
                  ["approve_mode", "Approve mode", "AI replies wait as drafts in the Inbox until someone sends them. Good for the first week."],
                  ["auto_ticket", "Open a ticket for complaints", "When a customer complains, a high-priority Support Desk ticket is created with the chat."],
                ] as const
              ).map(([k, title, hint]) => (
                <div key={k} className="flex items-center gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-stone-800">{title}</p>
                    <p className="text-xs text-stone-500">{hint}</p>
                  </div>
                  <Toggle checked={f[k]} onChange={(v) => set(k, v)} disabled={ro} label={title} />
                </div>
              ))}
            </div>
          </div>

          <KnowledgePanel />

          <HandoffSettings f={f} set={set} ro={ro} Toggle={Toggle} />

          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-stone-900">
              <ShieldCheck className="size-4 text-brand-600" /> Safety rules (always on)
            </h3>
            <ul className="space-y-2 text-sm text-stone-600">
              {[
                "Customer asks for a person or a call, wants to book or pay, negotiates the price, complains, or asks something not in your business information.",
                "It never invents prices, discounts, offers or dates. When unsure it says a team member will confirm.",
                "On hand-off it tells the customer the team will contact them, alerts the rep on WhatsApp, flags the chat as Needs human and goes quiet. Mark it handled in the Inbox to let the AI reply again.",
                "Customers who send STOP are opted out: no assistant replies and no campaigns. START opts them back in.",
                "It never asks for OTPs, card or bank details.",
              ].map((t) => (
                <li key={t} className="flex gap-2">
                  <UserRound className="mt-0.5 size-3.5 shrink-0 text-stone-400" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="min-w-0 xl:sticky xl:top-6 xl:self-start">
          <Playground config={f} />
          <p className="mt-3 flex gap-2 text-xs text-stone-500">
            <Info className="mt-0.5 size-3.5 shrink-0" /> Tip: paste your price list and FAQs into Business information, then test tricky questions here before turning the assistant on.
            {isManager && !f.assistant_enabled && (
              <button className="ml-auto inline-flex shrink-0 items-center gap-1 font-semibold text-brand-700 hover:underline" onClick={() => set("assistant_enabled", true)}>
                <Plus className="size-3" /> Turn on
              </button>
            )}
          </p>
        </div>
      </div>
      <Modal open={shown !== null} onClose={() => setShown(null)} title="Full prompt the AI receives" width="max-w-3xl">
        <p className="mb-3 text-sm text-stone-500">Built from the settings on this page (including unsaved changes). The chat history and lead details are added for each reply.</p>
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-stone-50 p-4 font-mono text-xs leading-relaxed text-stone-700">{shown}</pre>
      </Modal>
    </div>
  );
}
