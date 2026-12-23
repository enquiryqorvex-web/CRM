/* Knowledge base, shown inside the AI Assistant page: what the WhatsApp AI answers from (price list PDFs, FAQs, text,
   web pages), the questions it couldn't answer (answer once, the AI learns), and a box to check what the AI knows. */
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { BookOpen, Check, CircleHelp, EyeOff, FileText, Globe, HelpCircle, Link2, MessageSquareText, Pencil, Plus, Search, Trash2, Upload, Eye } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Modal, PageLoader, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import {
  useAddKnowledge,
  useAddWebsite,
  useAiQuestions,
  useAnswerQuestion,
  useDeleteKnowledge,
  useEditKnowledge,
  useKnowledge,
  useQuestionStatus,
  useSearchKnowledge,
  useUploadKnowledge,
  type AiQuestion,
  type Knowledge,
  type QuestionStatus,
} from "@/lib/aiSupport";

const KIND: Record<Knowledge["kind"], { label: string; icon: typeof FileText }> = {
  file: { label: "Document", icon: FileText },
  text: { label: "Text", icon: MessageSquareText },
  faq: { label: "FAQ", icon: CircleHelp },
  website: { label: "Web page", icon: Globe },
};

type Tab = "docs" | "questions" | "check";

/** The old /ai-support/knowledge address: the knowledge base now lives in the AI Assistant page. */
export default function KnowledgeRedirect() {
  return <Navigate to="/whatsapp/assistant#knowledge" replace />;
}

export function KnowledgePanel() {
  const [tab, setTab] = useState<Tab>("docs");
  const open = useAiQuestions("open");
  const n = open.data?.counts.open ?? 0;
  return (
    <div id="knowledge" className="card scroll-mt-6 space-y-4 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900"><BookOpen className="size-4 text-brand-600" /> Knowledge base</h3>
        <p className="mt-1 text-xs text-stone-500">
          When a customer asks for details, the assistant answers from here: price list, FAQs, policies, your website. It never makes up prices or
          offers; anything not written here goes to your team.
        </p>
      </div>
      <div className="flex gap-1 rounded-xl bg-stone-100 p-1 sm:w-fit" role="tablist">
        {(
          [
            ["docs", "Documents & FAQs", BookOpen],
            ["questions", "Questions to answer", HelpCircle],
            ["check", "Check what AI knows", Search],
          ] as const
        ).map(([k, label, Icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:flex-none",
              tab === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}>
            <Icon className="size-3.5" /> {label}
            {k === "questions" && n > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">{n}</span>}
          </button>
        ))}
      </div>
      {tab === "docs" ? <Docs /> : tab === "questions" ? <Questions /> : <CheckKnowledge />}
    </div>
  );
}

// ================================================================== documents
function Docs() {
  const { isManager } = useAuth();
  const q = useKnowledge();
  const upload = useUploadKnowledge();
  const del = useDeleteKnowledge();
  const edit = useEditKnowledge();
  const file = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<"text" | "faq" | "website" | null>(null);
  const [editing, setEditing] = useState<Knowledge | null>(null);
  const [viewing, setViewing] = useState<Knowledge | null>(null);

  if (q.isLoading) return <PageLoader />;
  const d = q.data!;
  const pct = Math.min(100, Math.round((d.total_chars / d.max_chars) * 100));

  async function onFile(f: File | undefined) {
    if (!f) return;
    try {
      const k = await upload.mutateAsync(f);
      toast.success(`Added "${k.title}"`, { description: `${k.chars.toLocaleString("en-IN")} characters read` });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      if (file.current) file.current.value = "";
    }
  }

  return (
    <div className="space-y-4">
      {isManager && (
        <div className="grid gap-3 sm:grid-cols-2">
          <AddCard icon={Upload} title="Upload file" hint="Price list, catalogue, policy (PDF, TXT, CSV)" busy={upload.isPending} onClick={() => file.current?.click()} />
          <AddCard icon={CircleHelp} title="Add FAQ" hint="One question and its answer" onClick={() => setAdding("faq")} />
          <AddCard icon={MessageSquareText} title="Paste text" hint="Timings, address, offers, rules" onClick={() => setAdding("text")} />
          <AddCard icon={Link2} title="Add web page" hint="Your website's price or FAQ page" onClick={() => setAdding("website")} />
          <input ref={file} type="file" accept=".pdf,.txt,.csv,.md,application/pdf,text/plain,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-stone-200">
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-4 py-3">
          <p className="text-sm font-bold text-stone-800">{d.items.length} item{d.items.length === 1 ? "" : "s"}</p>
          <div className="ml-auto flex items-center gap-2 text-[11px] text-stone-500">
            <span className="tabular-nums">{d.total_chars.toLocaleString("en-IN")} / {d.max_chars.toLocaleString("en-IN")} characters</span>
            <span className="h-1.5 w-24 overflow-hidden rounded-full bg-stone-100"><span className="block h-full bg-brand-500" style={{ width: `${pct}%` }} /></span>
          </div>
        </div>
        {d.items.length === 0 ? (
          <EmptyState icon={<BookOpen className="size-7" />} title="No knowledge yet"
            hint="Upload your price list and add your common questions. Until then the AI uses only the business information in AI Assistant settings." />
        ) : (
          <ul className="divide-y divide-stone-100">
            {d.items.map((k) => {
              const K = KIND[k.kind];
              return (
                <li key={k.id} className={cn("flex items-start gap-3 px-4 py-3", !k.enabled && "opacity-55")}>
                  <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><K.icon className="size-4" /></span>
                  <button className="min-w-0 flex-1 text-left" onClick={() => setViewing(k)}>
                    <p className="truncate text-sm font-semibold text-stone-800">{k.title}</p>
                    <p className="line-clamp-1 text-xs text-stone-500">{k.content.replace(/\s+/g, " ").slice(0, 160)}</p>
                    <p className="mt-0.5 text-[11px] text-stone-400">
                      {K.label} · {k.chars.toLocaleString("en-IN")} chars · updated {relTime(k.updated_at)}
                      {k.created_by_name ? ` by ${k.created_by_name}` : ""}
                      {!k.enabled && " · switched off"}
                    </p>
                  </button>
                  {isManager && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <IconBtn title={k.enabled ? "Switch off (AI won't use it)" : "Switch on"}
                        onClick={() => edit.mutateAsync({ id: k.id, enabled: !k.enabled }).catch((e) => toast.error(errorMessage(e)))}>
                        {k.enabled ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                      </IconBtn>
                      <IconBtn title="Edit" onClick={() => setEditing(k)}><Pencil className="size-4" /></IconBtn>
                      <IconBtn title="Delete" danger
                        onClick={() => confirm(`Delete "${k.title}"? The AI will stop using it.`) &&
                          del.mutateAsync(k.id).then(() => toast.success("Deleted"), (e) => toast.error(errorMessage(e)))}>
                        <Trash2 className="size-4" />
                      </IconBtn>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AddModal kind={adding} onClose={() => setAdding(null)} />
      <EditModal item={editing} onClose={() => setEditing(null)} />
      <Modal open={!!viewing} onClose={() => setViewing(null)} title={viewing?.title ?? ""} width="max-w-3xl">
        {viewing?.source && <p className="mb-2 break-all text-xs text-stone-500">Source: {viewing.source}</p>}
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-stone-50 p-4 font-sans text-sm leading-relaxed text-stone-700">{viewing?.content}</pre>
      </Modal>
    </div>
  );
}

function AddCard({ icon: Icon, title, hint, onClick, busy }: { icon: typeof Upload; title: string; hint: string; onClick: () => void; busy?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={busy} className="card key3d flex items-center gap-3 p-4 text-left hover:border-brand-200 disabled:opacity-60">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-500 text-white">{busy ? <Spinner className="size-4 text-white" /> : <Icon className="size-5" />}</span>
      <span className="min-w-0">
        <span className="block text-sm font-bold text-stone-800">{title}</span>
        <span className="block text-xs text-stone-500">{hint}</span>
      </span>
    </button>
  );
}

function IconBtn({ title, onClick, children, danger }: { title: string; onClick: () => void; children: React.ReactNode; danger?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick}
      className={cn("rounded-lg p-1.5 text-stone-400 hover:bg-stone-100", danger ? "hover:text-rose-600" : "hover:text-stone-700")}>
      {children}
    </button>
  );
}

function AddModal({ kind, onClose }: { kind: "text" | "faq" | "website" | null; onClose: () => void }) {
  const add = useAddKnowledge();
  const web = useAddWebsite();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const busy = add.isPending || web.isPending;
  const close = () => {
    setTitle("");
    setBody("");
    onClose();
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      if (kind === "website") {
        const k = await web.mutateAsync(title.trim());
        toast.success(`Added "${k.title}"`, { description: `${k.chars.toLocaleString("en-IN")} characters read` });
      } else if (kind === "faq") {
        await add.mutateAsync({ kind: "faq", title: title.trim(), content: `Q: ${title.trim()}\nA: ${body.trim()}` });
        toast.success("FAQ added");
      } else {
        await add.mutateAsync({ kind: "text", title: title.trim(), content: body });
        toast.success("Added");
      }
      close();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const heading = kind === "website" ? "Add a web page" : kind === "faq" ? "Add an FAQ" : "Paste text";
  return (
    <Modal open={!!kind} onClose={close} title={heading} width="max-w-2xl">
      <form onSubmit={submit} className="space-y-3">
        {kind === "website" ? (
          <>
            <label className="label" htmlFor="kb-url">Web address</label>
            <input id="kb-url" className="input" placeholder="https://yourcompany.com/prices" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
            <p className="text-xs text-stone-500">The page's text is read once and saved. Add it again later if the page changes.</p>
          </>
        ) : (
          <>
            <div>
              <label className="label" htmlFor="kb-title">{kind === "faq" ? "Question" : "Title"}</label>
              <input id="kb-title" className="input" maxLength={200} required autoFocus value={title} onChange={(e) => setTitle(e.target.value)}
                placeholder={kind === "faq" ? "Is car parking free?" : "Timings and address"} />
            </div>
            <div>
              <label className="label" htmlFor="kb-body">{kind === "faq" ? "Answer" : "Text"}</label>
              <textarea id="kb-body" className="input resize-y" rows={kind === "faq" ? 4 : 10} required value={body} onChange={(e) => setBody(e.target.value)}
                placeholder={kind === "faq" ? "Yes, one covered car park is free with every flat." : "Office: 9 AM - 7 PM, all days.\nAddress: …"} />
            </div>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={busy}>{busy ? <Spinner className="size-4 text-white" /> : <Plus className="size-4" />} Add</button>
        </div>
      </form>
    </Modal>
  );
}

function EditModal({ item, onClose }: { item: Knowledge | null; onClose: () => void }) {
  const edit = useEditKnowledge();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [loaded, setLoaded] = useState<number | null>(null);
  if (item && loaded !== item.id) {
    setLoaded(item.id);
    setTitle(item.title);
    setContent(item.content);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await edit.mutateAsync({ id: item!.id, title, content });
      toast.success("Saved");
      setLoaded(null);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open={!!item} onClose={() => { setLoaded(null); onClose(); }} title="Edit knowledge" width="max-w-3xl">
      <form onSubmit={submit} className="space-y-3">
        <input className="input" value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
        <textarea className="input resize-y font-mono text-[13px]" rows={16} required value={content} onChange={(e) => setContent(e.target.value)} aria-label="Content" />
        <p className="text-xs text-stone-500">Changed a price? Edit it here and the AI uses the new price from the next message.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={() => { setLoaded(null); onClose(); }}>Cancel</button>
          <button className="btn-primary" disabled={edit.isPending}>{edit.isPending ? <Spinner className="size-4 text-white" /> : <Check className="size-4" />} Save</button>
        </div>
      </form>
    </Modal>
  );
}

// ================================================================== questions the AI couldn't answer
function Questions() {
  const [status, setStatus] = useState<QuestionStatus>("open");
  const q = useAiQuestions(status);
  const counts = q.data?.counts;
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-500">Customers asked these and the AI didn't know. Answer once: the answer is saved as an FAQ and the AI uses it from the next chat.</p>
      <div className="flex gap-2">
        {(["open", "answered", "ignored"] as const).map((s) => (
          <button key={s} onClick={() => setStatus(s)}
            className={cn("chip py-1", status === s ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600")}>
            {s === "open" ? "To answer" : s === "answered" ? "Answered" : "Ignored"} {counts ? `(${counts[s]})` : ""}
          </button>
        ))}
      </div>
      {q.isLoading ? (
        <PageLoader />
      ) : !q.data?.items.length ? (
        <div className="rounded-xl border border-stone-200">
          <EmptyState icon={<HelpCircle className="size-7" />} title={status === "open" ? "Nothing to answer" : "Nothing here"}
            hint={status === "open" ? "When the AI can't answer a customer's question, it shows up here." : undefined} />
        </div>
      ) : (
        <ul className="space-y-3">
          {q.data.items.map((x) => <QuestionRow key={x.id} q={x} />)}
        </ul>
      )}
    </div>
  );
}

function QuestionRow({ q }: { q: AiQuestion }) {
  const { isManager } = useAuth();
  const answer = useAnswerQuestion();
  const setStatus = useQuestionStatus();
  const [text, setText] = useState(q.answer ?? "");
  const [open, setOpen] = useState(q.status === "open");
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await answer.mutateAsync({ id: q.id, answer: text });
      toast.success("Saved. The AI knows this now.");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <li className="rounded-xl border border-stone-200 p-4">
      <div className="flex flex-wrap items-start gap-2">
        <p className="min-w-0 flex-1 text-sm font-semibold text-stone-800">{q.question}</p>
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700">Asked {q.asked}×</span>
      </div>
      <p className="mt-0.5 text-[11px] text-stone-400">
        Last asked {relTime(q.last_asked_at)}
        {q.conversation_id && <> · <Link to={`/whatsapp?c=${q.conversation_id}`} className="font-semibold text-brand-700 hover:underline">open chat</Link></>}
      </p>
      {q.status !== "open" && !open ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {q.answer && <p className="min-w-0 flex-1 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{q.answer}</p>}
          {isManager && <button className="btn-ghost py-1 text-xs" onClick={() => setOpen(true)}><Pencil className="size-3.5" /> {q.answer ? "Change" : "Answer"}</button>}
          {isManager && q.status === "ignored" && (
            <button className="btn-ghost py-1 text-xs" onClick={() => setStatus.mutate({ id: q.id, status: "open" })}>Move back</button>
          )}
        </div>
      ) : isManager ? (
        <form onSubmit={save} className="mt-2 flex flex-col gap-2 sm:flex-row">
          <textarea className="input min-h-10 flex-1 resize-y py-2" rows={2} placeholder="Type the answer the AI should give" required value={text}
            onChange={(e) => setText(e.target.value)} />
          <div className="flex gap-2 sm:flex-col">
            <button className="btn-primary py-2" disabled={answer.isPending}>{answer.isPending ? <Spinner className="size-4 text-white" /> : <Check className="size-4" />} Teach AI</button>
            {q.status === "open" && (
              <button type="button" className="btn-ghost py-2 text-xs" onClick={() => setStatus.mutate({ id: q.id, status: "ignored" })}>Ignore</button>
            )}
          </div>
        </form>
      ) : (
        <p className="mt-2 text-xs text-stone-500">A manager can answer this.</p>
      )}
    </li>
  );
}

// ================================================================== check what the AI knows
function CheckKnowledge() {
  const search = useSearchKnowledge();
  const [q, setQ] = useState("");
  const [res, setRes] = useState<string | null>(null);
  async function go(e: FormEvent) {
    e.preventDefault();
    try {
      setRes(await search.mutateAsync(q));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-500">Type a customer question to see which parts of your knowledge the AI gets for it. Nothing is sent to anyone.</p>
      <form onSubmit={go} className="flex gap-2">
        <input className="input" placeholder="e.g. 2BHK price evlo?" value={q} onChange={(e) => setQ(e.target.value)} required maxLength={500} />
        <button className="btn-primary shrink-0" disabled={search.isPending}>{search.isPending ? <Spinner className="size-4 text-white" /> : <Search className="size-4" />} Check</button>
      </form>
      {res !== null &&
        (res ? (
          <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-stone-50 p-4 font-sans text-sm leading-relaxed text-stone-700">{res}</pre>
        ) : (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            Nothing in your knowledge matches. The AI would say a team member will confirm, and the question would show up in "Questions to answer".
          </p>
        ))}
    </div>
  );
}
