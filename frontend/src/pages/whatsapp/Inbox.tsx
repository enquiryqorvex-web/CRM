import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Ban, Bot, CheckCircle2, ChevronRight, Clock, FileText, FlaskConical, ImageIcon, Lock, Megaphone, MessageCircle, Mic, PanelRightClose, PanelRightOpen, Pause, Play, Plug, RotateCcw, ScanText, Search, Send, UserPlus, UserRound, Workflow, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Modal, Spinner, StagePill } from "@/components/ui";
import { HandoffBanner, MediaBubble } from "@/components/whatsapp/MediaBubble";
import { VoiceNoteBubble, VoiceRecorder } from "@/components/whatsapp/VoiceNote";
import { TemplateBubble, Ticks, WA_WALL, WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import { useLeadFields, useUsers } from "@/lib/queries";
import {
  useWaAccount,
  useWaApplyExtract,
  useWaApproveDraft,
  useWaDiscardDraft,
  useWaExtract,
  useWaInbox,
  useWaLeadFromConv,
  useWaSend,
  useWaSendTemplate,
  useWaSimulate,
  useWaSimulateMedia,
  useWaSimulateVoice,
  useWaTemplates,
  useWaThread,
  useWaUpdateConv,
  waPhone,
  type InboxFilter,
  type WaConversation,
  type WaExtraction,
  type WaMessage,
  type WaTemplate,
} from "@/lib/whatsapp";

/* WhatsApp inbox: chat list | thread | AI extract panel. The selected chat lives in ?c=<id>
   so other pages can link straight to a conversation. Polls every few seconds (no websockets). */

const FILTERS: { key: InboxFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "needs_human", label: "Needs human" },
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
  { key: "closed", label: "Closed" },
];

const convTitle = (c: Pick<WaConversation, "name" | "wa_id">) => c.name || waPhone(c.wa_id);
const firstName = (c: WaConversation) => {
  const n = c.lead_name || c.name || "";
  return n && !n.startsWith("+") ? n.split(/\s+/)[0] : "";
};

function hoursLeft(iso: string | null): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "";
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? `${h}h` : `${Math.max(1, Math.round(ms / 60_000))}m`;
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

// ================================================================== page
export default function WaInboxPage() {
  const [params, setParams] = useSearchParams();
  const selected = Number(params.get("c")) || null;
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [showPanel, setShowPanel] = useState(true);
  const [simOpen, setSimOpen] = useState(false);
  const acc = useWaAccount();
  const testMode = acc.data?.mode === "test";

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const inbox = useWaInbox(filter, q);
  const select = (id: number | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("c", String(id));
    else next.delete("c");
    setParams(next, { replace: !id });
  };

  return (
    <div className="flex min-h-[520px] flex-col animate-fade-in h-[calc(100dvh-6rem)] sm:h-[calc(100dvh-7rem)] lg:h-[calc(100dvh-12rem)]">
      <WaModeBanner />
      <div className="card flex min-h-0 flex-1 overflow-hidden">
        {/* ---------------- list */}
        <aside className={cn("flex min-h-0 w-full flex-col border-r border-stone-100 lg:w-[340px] lg:shrink-0", selected && "hidden lg:flex")}>
          <div className="space-y-3 border-b border-stone-100 p-3">
            <div className="flex items-center gap-2">
              <h1 className="flex items-center gap-2 text-base font-bold text-stone-900">
                <MessageCircle className="size-4 text-brand-600" /> Inbox
              </h1>
              <div className="flex-1" />
              {testMode && (
                <button className="btn-outline px-2.5 py-1.5 text-xs" onClick={() => setSimOpen(true)} title="Pretend a customer messaged you">
                  <FlaskConical className="size-3.5" /> Simulate
                </button>
              )}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
              <input className="input py-2 pl-9" placeholder="Search name, number, message…" value={text} onChange={(e) => setText(e.target.value)} />
            </div>
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
              {FILTERS.map((f) => {
                const n = f.key === "closed" ? undefined : inbox.data?.counts[f.key];
                return (
                  <button
                    key={f.key}
                    onClick={() => setFilter(f.key)}
                    className={cn(
                      "chip shrink-0 whitespace-nowrap py-1",
                      filter === f.key ? "border-transparent bg-qorvex text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300",
                    )}
                  >
                    {f.label}
                    {!!n && <span className={cn("rounded-full px-1.5 text-[10px]", filter === f.key ? "bg-white/20" : f.key === "needs_human" ? "bg-rose-100 text-rose-700" : "bg-stone-100")}>{n}</span>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {inbox.isLoading ? (
              <div className="grid h-40 place-items-center"><Spinner className="size-5" /></div>
            ) : !inbox.data?.items.length ? (
              <EmptyList filter={filter} searching={!!q} testMode={testMode} onSimulated={(id) => select(id)} />
            ) : (
              <ul className="divide-y divide-stone-50">
                {inbox.data.items.map((c) => (
                  <ConvRow key={c.id} c={c} active={c.id === selected} onClick={() => select(c.id)} />
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* ---------------- thread + panel */}
        {selected ? (
          <Thread key={selected} convId={selected} onBack={() => select(null)} showPanel={showPanel} setShowPanel={setShowPanel} />
        ) : (
          <div className={cn("hidden min-w-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center lg:flex", WA_WALL)}>
            <span className="grid size-14 place-items-center rounded-2xl bg-white shadow-sm">
              <MessageCircle className="size-7 text-brand-600" />
            </span>
            <p className="font-semibold text-stone-800">Pick a chat to start replying</p>
            <p className="max-w-sm text-sm text-stone-500">
              Customer messages land here. The AI assistant can reply automatically and hands over to your team when a person is needed.
            </p>
          </div>
        )}
      </div>

      <Modal open={simOpen} onClose={() => setSimOpen(false)} title="Simulate an incoming message">
        <SimulateForm
          onDone={(id) => {
            setSimOpen(false);
            select(id);
          }}
        />
      </Modal>
    </div>
  );
}

// ================================================================== list
function ConvRow({ c, active, onClick }: { c: WaConversation; active: boolean; onClick: () => void }) {
  return (
    <li>
      <button onClick={onClick} className={cn("flex w-full gap-3 px-3 py-3 text-left transition", active ? "bg-brand-50/70" : "hover:bg-stone-50")}>
        <Avatar name={convTitle(c)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p className={cn("min-w-0 flex-1 truncate text-sm", c.unread ? "font-bold text-stone-900" : "font-semibold text-stone-800")}>{convTitle(c)}</p>
            <span className={cn("shrink-0 text-[11px]", c.unread ? "font-semibold text-brand-700" : "text-stone-400")}>{relTime(c.last_message_at)}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-2">
            <p className={cn("min-w-0 flex-1 truncate text-xs", c.unread ? "text-stone-700" : "text-stone-500")}>{c.last_preview ?? "No messages yet"}</p>
            {c.unread > 0 && <span className="grid min-w-5 shrink-0 place-items-center rounded-full bg-brand-500 px-1.5 text-[10px] font-bold text-ink-950">{c.unread}</span>}
          </div>
          {(c.needs_human || c.bot_paused || c.opted_out || c.lead_stage || c.status === "closed") && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {c.needs_human && <Flag className="bg-rose-50 text-rose-700">Needs human</Flag>}
              {c.bot_paused && <Flag className="bg-stone-100 text-stone-600">AI paused</Flag>}
              {c.opted_out && <Flag className="bg-stone-800 text-white">Opted out</Flag>}
              {c.status === "closed" && <Flag className="bg-stone-100 text-stone-500">Closed</Flag>}
              {c.lead_stage && <StagePill stage={c.lead_stage} className="scale-90 origin-left" />}
            </div>
          )}
        </div>
      </button>
    </li>
  );
}

function Flag({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={cn("rounded-full px-1.5 py-px text-[10px] font-bold", className)}>{children}</span>;
}

function EmptyList({ filter, searching, testMode, onSimulated }: { filter: InboxFilter; searching: boolean; testMode: boolean; onSimulated: (id: number) => void }) {
  if (searching || filter !== "all")
    return <p className="p-8 text-center text-sm text-stone-500">{searching ? "No chats match your search." : "Nothing here right now."}</p>;
  return (
    <div className="p-5">
      <div className="text-center">
        <MessageCircle className="mx-auto size-8 text-stone-300" />
        <p className="mt-2 text-sm font-semibold text-stone-700">No WhatsApp chats yet</p>
        <p className="mt-1 text-xs text-stone-500">
          {testMode
            ? "You're in test mode. Send yourself a pretend customer message to see the inbox and AI assistant work."
            : "When a customer messages your WhatsApp number, the chat appears here."}
        </p>
      </div>
      {testMode && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
          <SimulateForm compact onDone={onSimulated} />
        </div>
      )}
    </div>
  );
}

function SimulateForm({ onDone, compact }: { onDone: (id: number) => void; compact?: boolean }) {
  const sim = useWaSimulate();
  const simVoice = useWaSimulateVoice();
  const simMedia = useWaSimulateMedia();
  const [kind, setKind] = useState<"text" | "voice" | "photo">("text");
  const [audio, setAudio] = useState<{ blob: Blob; name: string } | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [caption, setCaption] = useState("");
  const [f, setF] = useState({ phone: "98400 12345", name: "Test Customer", text: "Hi, I saw your ad. Can you share the price details?" });
  const pending = sim.isPending || simVoice.isPending || simMedia.isPending;
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      if (kind === "voice") {
        if (!audio) return void toast.error("Record a voice note or choose an audio file first.");
        const c = await simVoice.mutateAsync({ phone: f.phone, name: f.name || undefined, file: audio.blob, filename: audio.name });
        toast.success("Voice note received", { description: "AI is transcribing it. Open the chat to watch." });
        setAudio(null);
        return onDone(c.id);
      }
      if (kind === "photo") {
        if (!photo) return void toast.error("Choose a photo or PDF first.");
        const c = await simMedia.mutateAsync({ phone: f.phone, name: f.name || undefined, caption: caption || undefined, file: photo });
        toast.success("Photo received", { description: "Open the chat to see it." });
        setPhoto(null);
        setCaption("");
        return onDone(c.id);
      }
      const c = await sim.mutateAsync({ phone: f.phone, name: f.name || undefined, text: f.text });
      toast.success("Message received", { description: "Open the chat to see the reply." });
      onDone(c.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <form onSubmit={submit} className="space-y-2.5">
      {!compact && <p className="text-sm text-stone-500">Pretend a customer sent a WhatsApp message. Works in test mode only; nothing reaches real WhatsApp.</p>}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="sim-phone">Customer mobile</label>
          <input id="sim-phone" className="input bg-white py-2" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required />
        </div>
        <div>
          <label className="label" htmlFor="sim-name">Name</label>
          <input id="sim-name" className="input bg-white py-2" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <div className="flex gap-1 rounded-xl bg-stone-100 p-1" role="tablist">
        {(["text", "voice", "photo"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            onClick={() => setKind(k)}
            className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition", kind === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
          >
            {k === "text" ? <MessageCircle className="size-3.5" /> : k === "voice" ? <Mic className="size-3.5" /> : <ImageIcon className="size-3.5" />}{" "}
            {k === "text" ? "Text" : k === "voice" ? "Voice note" : "Photo"}
          </button>
        ))}
      </div>
      {kind === "text" ? (
        <div>
          <label className="label" htmlFor="sim-text">Message</label>
          <textarea id="sim-text" rows={compact ? 2 : 3} className="input resize-none bg-white" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} required />
        </div>
      ) : kind === "voice" ? (
        <VoiceRecorder value={audio} onChange={setAudio} />
      ) : (
        <div className="space-y-2">
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stone-300 bg-white px-3 py-3 text-xs text-stone-600 hover:border-brand-300">
            <ImageIcon className="size-4 text-brand-600" />
            <span className="min-w-0 flex-1 truncate">{photo ? photo.name : "Choose a photo (JPG, PNG, WEBP) or a PDF"}</span>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="sr-only"
              onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          </label>
          <input className="input bg-white py-2" placeholder="Caption (optional)" value={caption} onChange={(e) => setCaption(e.target.value)} />
        </div>
      )}
      <button className="btn-primary w-full py-2" disabled={pending || (kind === "voice" && !audio) || (kind === "photo" && !photo)}>
        {pending ? <Spinner className="size-4 text-white" /> : kind === "voice" ? <Mic className="size-4" /> : kind === "photo" ? <ImageIcon className="size-4" /> : <FlaskConical className="size-4" />}{" "}
        {kind === "voice" ? "Receive voice note" : kind === "photo" ? "Receive photo" : "Receive message"}
      </button>
    </form>
  );
}

// ================================================================== thread
function Thread({ convId, onBack, showPanel, setShowPanel }: { convId: number; onBack: () => void; showPanel: boolean; setShowPanel: (v: boolean) => void }) {
  const thread = useWaThread(convId);
  const [drawer, setDrawer] = useState(false);
  const [draft, setDraft] = useState<{ text: string; n: number; conv: number } | null>(null);
  const c = thread.data?.conversation;
  const msgs = thread.data?.messages ?? [];

  if (thread.isLoading) return <div className="grid min-w-0 flex-1 place-items-center"><Spinner className="size-6" /></div>;
  if (!c)
    return (
      <div className="grid min-w-0 flex-1 place-items-center p-8 text-center">
        <div>
          <p className="font-semibold text-stone-800">Chat not found</p>
          <button className="btn-outline mt-3" onClick={onBack}>Back to inbox</button>
        </div>
      </div>
    );

  return (
    <>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ThreadHeader c={c} onBack={onBack} onPanel={() => (window.matchMedia("(min-width: 1280px)").matches ? setShowPanel(!showPanel) : setDrawer(true))} panelOpen={showPanel} />
        {thread.data?.handoff && <HandoffBanner h={thread.data.handoff} needsHuman={c.needs_human} />}
        <Messages msgs={msgs} onUseReply={(text) => setDraft((d) => ({ text, n: (d?.n ?? 0) + 1, conv: convId }))} />
        <Composer key={c.id} c={c} draft={draft} />
      </section>
      {showPanel && (
        <aside className="hidden w-[320px] shrink-0 flex-col border-l border-stone-100 xl:flex">
          <SidePanel c={c} />
        </aside>
      )}
      {drawer && (
        <div className="fixed inset-0 z-50 xl:hidden">
          <div className="absolute inset-0 bg-stone-900/40 animate-fade-in" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 right-0 flex w-full max-w-sm flex-col bg-white shadow-pop animate-slide-in">
            <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
              <p className="text-sm font-bold text-stone-900">Lead & AI extract</p>
              <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" onClick={() => setDrawer(false)} aria-label="Close"><X className="size-4" /></button>
            </div>
            <SidePanel c={c} />
          </aside>
        </div>
      )}
    </>
  );
}

function ThreadHeader({ c, onBack, onPanel, panelOpen }: { c: WaConversation; onBack: () => void; onPanel: () => void; panelOpen: boolean }) {
  const { user, isManager } = useAuth();
  const users = useUsers();
  const update = useWaUpdateConv(c.id);
  const mkLead = useWaLeadFromConv();

  const patch = async (body: Parameters<typeof update.mutateAsync>[0], ok?: string) => {
    try {
      await update.mutateAsync(body);
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="border-b border-stone-100 bg-white">
      <div className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
        <button className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 lg:hidden" onClick={onBack} aria-label="Back to chats">
          <ArrowLeft className="size-5" />
        </button>
        <Avatar name={convTitle(c)} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-stone-900">{convTitle(c)}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-stone-500">
            <span className="whitespace-nowrap tabular-nums">{waPhone(c.wa_id)}</span>
            {c.lead_id ? (
              <Link to={`/leads/${c.lead_id}`} className="inline-flex items-center gap-0.5 font-semibold text-brand-700 hover:underline">
                Lead: {c.lead_name} <ChevronRight className="size-3" />
              </Link>
            ) : (
              <button
                className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline disabled:opacity-50"
                disabled={mkLead.isPending}
                onClick={() =>
                  mkLead.mutateAsync(c.id).then(
                    () => toast.success("Lead created"),
                    (e) => toast.error(errorMessage(e)),
                  )
                }
              >
                <UserPlus className="size-3" /> Create lead
              </button>
            )}
          </p>
        </div>
        <button className="btn-ghost hidden px-2.5 lg:inline-flex" onClick={onPanel} title={panelOpen ? "Hide side panel" : "Lead & AI extract"}>
          {panelOpen ? <PanelRightClose className="size-4 xl:block" /> : <PanelRightOpen className="size-4" />}
          <span className="sr-only">Lead & AI extract</span>
        </button>
        <button className="btn-ghost px-2.5 lg:hidden" onClick={onPanel} title="Lead & AI extract">
          <ScanText className="size-4 text-brand-600" />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-stone-50 px-3 py-2 sm:px-4">
        {isManager ? (
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-stone-500">
            <UserRound className="size-3.5 shrink-0" />
            <select
              className="max-w-40 truncate rounded-lg border border-stone-200 bg-white py-1 pl-2 pr-6 text-xs font-semibold text-stone-700"
              value={c.assigned_to ?? ""}
              onChange={(e) => patch({ assigned_to: e.target.value ? Number(e.target.value) : null }, "Chat assigned")}
              aria-label="Assign chat"
            >
              <option value="">Unassigned</option>
              {users.data?.filter((u) => u.is_active).map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </label>
        ) : c.assigned_to === user?.id ? (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-stone-600"><UserRound className="size-3.5" /> Assigned to you</span>
        ) : (
          <button className="chip border-stone-200 bg-white py-1 text-stone-700 hover:border-stone-300" onClick={() => patch({ assigned_to: user?.id ?? null }, "Assigned to you")}>
            <UserRound className="size-3.5" /> {c.assignee_name ? `${c.assignee_name} · take over` : "Assign to me"}
          </button>
        )}
        <button
          className={cn("chip py-1", c.bot_paused ? "border-amber-200 bg-amber-50 text-amber-800" : "border-stone-200 bg-white text-stone-700 hover:border-stone-300")}
          onClick={() => patch({ bot_paused: !c.bot_paused }, c.bot_paused ? "AI assistant resumed" : "AI assistant paused for this chat")}
          title="Stop or start AI auto-replies in this chat"
        >
          {c.bot_paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {c.bot_paused ? "Resume AI" : "Pause AI"}
        </button>
        {c.needs_human && (
          <button className="chip border-rose-200 bg-rose-50 py-1 text-rose-700 hover:bg-rose-100" onClick={() => patch({ needs_human: false }, "Marked as handled; AI can reply again")}>
            <CheckCircle2 className="size-3.5" /> Needs human · mark handled
          </button>
        )}
        <div className="flex-1" />
        {c.status === "open" ? (
          <button className="chip border-stone-200 bg-white py-1 text-stone-600 hover:border-stone-300" onClick={() => patch({ status: "closed" }, "Chat closed")}>
            <Lock className="size-3.5" /> Close
          </button>
        ) : (
          <button className="chip border-stone-200 bg-white py-1 text-stone-600 hover:border-stone-300" onClick={() => patch({ status: "open" }, "Chat reopened")}>
            <RotateCcw className="size-3.5" /> Reopen
          </button>
        )}
      </div>
    </div>
  );
}

function SenderLabel({ m }: { m: WaMessage }) {
  if (m.direction === "in") return null;
  const map: Record<WaMessage["sender"], React.ReactNode> = {
    assistant: <><Bot className="size-3" /> Auto-Reply AI</>,
    campaign: <><Megaphone className="size-3" /> Campaign</>,
    api: <><Plug className="size-3" /> API</>,
    flow: <><Workflow className="size-3" /> Flow bot</>,
    user: <>{m.user_name ?? "You"}</>,
    customer: null,
  };
  return <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-brand-800/80">{map[m.sender]}</span>;
}

function Messages({ msgs, onUseReply }: { msgs: WaMessage[]; onUseReply: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = msgs[msgs.length - 1]?.id;

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [last, msgs.length]);

  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className={cn("min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6", WA_WALL)}
    >
      {!msgs.length && <p className="mt-10 text-center text-sm text-stone-500">No messages yet. Send a template to start the conversation.</p>}
      <div className="space-y-1.5">
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
          const out = m.direction === "out";
          if (m.status === "draft") return <DraftBubble key={m.id} m={m} />;
          return (
            <div key={m.id}>
              {newDay && (
                <div className="my-3 flex justify-center">
                  <span className="rounded-lg bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-stone-500 shadow-sm">{dayLabel(m.created_at)}</span>
                </div>
              )}
              <div className={cn("flex", out ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[85%] rounded-xl px-3 py-1.5 text-[13.5px] leading-snug shadow-sm sm:max-w-[70%]",
                    out ? "rounded-tr-sm bg-brand-50 text-stone-800" : "rounded-tl-sm bg-white text-stone-800",
                    m.status === "failed" && "ring-1 ring-rose-300",
                  )}
                >
                  {(out || m.type === "template") && (
                    <div className="mb-0.5 flex items-center gap-1.5">
                      <SenderLabel m={m} />
                      {m.type === "template" && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-white/80 px-1 text-[10px] font-semibold text-stone-500 ring-1 ring-stone-200">
                          <FileText className="size-2.5" /> {m.template_name ?? "Template"}
                        </span>
                      )}
                    </div>
                  )}
                  {m.type === "audio" && !out ? (
                    <VoiceNoteBubble m={m} onUseReply={onUseReply} />
                  ) : !out && ["image", "video", "document", "sticker"].includes(m.type) ? (
                    <MediaBubble m={m} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{m.body || `[${m.type}]`}</p>
                  )}
                  {m.status === "failed" && m.error && <p className="mt-1 text-xs font-medium text-rose-600">Not sent: {m.error}</p>}
                  <p className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-stone-400">
                    {timeOf(m.created_at)}
                    {out && <Ticks status={m.status} />}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Approve mode: the AI's reply waits here until a person sends, edits or discards it. */
function DraftBubble({ m }: { m: WaMessage }) {
  const approve = useWaApproveDraft();
  const discard = useWaDiscardDraft();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.body ?? "");
  const busy = approve.isPending || discard.isPending;
  const send = () =>
    approve.mutateAsync({ id: m.id, text: editing ? text : undefined }).then(
      () => toast.success("Sent"),
      (e) => toast.error(errorMessage(e)),
    );
  return (
    <div className="flex justify-end">
      <div className="w-full max-w-[85%] rounded-xl rounded-tr-sm border-2 border-dashed border-amber-300 bg-amber-50/90 px-3 py-2 text-[13.5px] shadow-sm sm:max-w-[70%]">
        <p className="mb-1 flex items-center gap-1 text-[10.5px] font-bold text-amber-800"><Bot className="size-3" /> AI draft · not sent yet</p>
        {editing ? (
          <textarea className="input min-h-20 resize-y bg-white text-[13.5px]" value={text} maxLength={4096} onChange={(e) => setText(e.target.value)} autoFocus />
        ) : (
          <p className="whitespace-pre-wrap break-words text-stone-800">{m.body}</p>
        )}
        <div className="mt-2 flex flex-wrap justify-end gap-1.5">
          <button className="chip border-stone-200 bg-white py-1 text-stone-600" disabled={busy}
            onClick={() => discard.mutateAsync(m.id).then(() => toast.success("Draft discarded"), (e) => toast.error(errorMessage(e)))}>
            <X className="size-3.5" /> Discard
          </button>
          {!editing && (
            <button className="chip border-stone-200 bg-white py-1 text-stone-600" disabled={busy} onClick={() => setEditing(true)}>
              <ScanText className="size-3.5" /> Edit
            </button>
          )}
          <button className="btn-primary px-3 py-1 text-xs" disabled={busy || !text.trim()} onClick={send}>
            {approve.isPending ? <Spinner className="size-3.5 text-white" /> : <Send className="size-3.5" />} {editing ? "Send edited" : "Approve & send"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ================================================================== composer
function Composer({ c, draft }: { c: WaConversation; draft: { text: string; n: number; conv: number } | null }) {
  const send = useWaSend(c.id);
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!draft || draft.conv !== c.id) return;
    setText(draft.text);
    box.current?.focus();
  }, [draft, c.id]);
  const [tplOpen, setTplOpen] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const left = hoursLeft(c.window_closes_at);
  const open = c.window_open && !!left;
  const blocked = c.opted_out ? "This customer opted out (sent STOP). You can't message them unless they write to you again." : !open ? "24-hour reply window closed. Meta only allows an approved template now." : null;

  async function submit() {
    const t = text.trim();
    if (!t || blocked) return;
    try {
      await send.mutateAsync(t);
      setText("");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="border-t border-stone-100 bg-white p-3">
      {blocked ? (
        <div className="flex flex-col gap-2 rounded-xl bg-stone-50 px-3 py-2.5 text-xs text-stone-600 sm:flex-row sm:items-center">
          {c.opted_out ? <Ban className="size-4 shrink-0 text-stone-500" /> : <Clock className="size-4 shrink-0 text-amber-600" />}
          <p className="min-w-0 flex-1">{blocked}</p>
          {!c.opted_out && (
            <button className="btn-jade shrink-0 px-3 py-1.5 text-xs" onClick={() => setTplOpen(true)}>
              <FileText className="size-3.5" /> Send template
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-end gap-2">
            <button className="btn-outline shrink-0 px-2.5" onClick={() => setTplOpen(true)} title="Send a template">
              <FileText className="size-4" />
            </button>
            <textarea
              ref={box}
              className="input max-h-40 min-h-[42px] flex-1 resize-none py-2.5"
              rows={Math.min(5, Math.max(1, text.split("\n").length))}
              placeholder="Type a reply…"
              title="Enter to send, Shift+Enter for a new line"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              maxLength={4096}
            />
            <button className="btn-jade shrink-0 px-3" onClick={submit} disabled={!text.trim() || send.isPending} aria-label="Send">
              {send.isPending ? <Spinner className="size-4 text-white" /> : <Send className="size-4" />}
            </button>
          </div>
          <p className="mt-1.5 flex items-center gap-1 text-[11px] text-stone-400">
            <Clock className="size-3" /> Reply window closes in {left}
            {c.bot_paused ? " · AI paused in this chat" : ""}
          </p>
        </>
      )}
      <TemplateModal c={c} open={tplOpen} onClose={() => setTplOpen(false)} />
    </div>
  );
}

function TemplateModal({ c, open, onClose }: { c: WaConversation; open: boolean; onClose: () => void }) {
  const tpls = useWaTemplates();
  const sendTpl = useWaSendTemplate(c.id);
  const approved = useMemo(() => (tpls.data ?? []).filter((t) => t.status === "APPROVED"), [tpls.data]);
  const [id, setId] = useState<number | null>(null);
  const [vals, setVals] = useState<string[]>([]);
  const tpl: WaTemplate | undefined = approved.find((t) => t.id === id) ?? approved[0];

  useEffect(() => {
    if (!tpl) return;
    setVals(Array.from({ length: tpl.variables }, (_, i) => (i === 0 ? firstName(c) : "")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tpl?.id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!tpl) return;
    try {
      await sendTpl.mutateAsync({ template_id: tpl.id, params: vals });
      toast.success("Template sent");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Send a template" width="max-w-3xl">
      {tpls.isLoading ? (
        <div className="grid h-32 place-items-center"><Spinner className="size-5" /></div>
      ) : !approved.length ? (
        <div className="py-6 text-center">
          <p className="font-semibold text-stone-800">No approved templates yet</p>
          <p className="mt-1 text-sm text-stone-500">Create one and wait for Meta's approval (instant in test mode).</p>
          <Link to="/whatsapp/templates" className="btn-primary mt-4">Create a template</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-5 md:grid-cols-[1fr_300px]">
          <div className="min-w-0 space-y-4">
            <div>
              <label className="label" htmlFor="tpl-pick">Template</label>
              <select id="tpl-pick" className="input" value={tpl?.id ?? ""} onChange={(e) => setId(Number(e.target.value))}>
                {approved.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} · {t.language} · {t.category.toLowerCase()}</option>
                ))}
              </select>
            </div>
            {tpl && tpl.variables > 0 ? (
              <div className="space-y-3">
                {vals.map((v, i) => (
                  <div key={i}>
                    <label className="label" htmlFor={`tpl-v${i}`}>{`{{${i + 1}}}`}{tpl.examples[i] ? <span className="font-normal text-stone-400"> · e.g. {tpl.examples[i]}</span> : null}</label>
                    <input
                      id={`tpl-v${i}`}
                      className="input"
                      value={v}
                      required
                      maxLength={500}
                      onChange={(e) => setVals((s) => s.map((x, j) => (j === i ? e.target.value : x)))}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-stone-500">This template has no variables.</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button className="btn-jade" disabled={!tpl || sendTpl.isPending || vals.some((v) => !v.trim())}>
                {sendTpl.isPending ? <Spinner className="size-4 text-white" /> : <Send className="size-4" />} Send template
              </button>
            </div>
          </div>
          {tpl && (
            <div className={cn("rounded-xl p-4", WA_WALL)}>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-stone-500">Preview</p>
              <TemplateBubble header={tpl.header} body={tpl.body} footer={tpl.footer} buttons={tpl.buttons} params={vals} />
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}

// ================================================================== side panel
const STD: { key: keyof Pick<WaExtraction, "name" | "email" | "city" | "company" | "requirement" | "budget">; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "city", label: "City" },
  { key: "company", label: "Company" },
  { key: "requirement", label: "Requirement" },
  { key: "budget", label: "Budget" },
];

const INTEREST_TONE: Record<WaExtraction["interest"], string> = {
  hot: "bg-rose-50 text-rose-700",
  warm: "bg-amber-50 text-amber-700",
  cold: "bg-sky-50 text-sky-700",
  unknown: "bg-stone-100 text-stone-500",
};

function SidePanel({ c }: { c: WaConversation }) {
  const extract = useWaExtract();
  const apply = useWaApplyExtract();
  const fields = useLeadFields();
  const [res, setRes] = useState<WaExtraction | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [vals, setVals] = useState<Record<string, string>>({});
  const [overwrite, setOverwrite] = useState(false);
  const [withNote, setWithNote] = useState(true);

  const labelOf = (k: string) => fields.data?.fields.find((f) => f.key === k)?.label ?? k.replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase());

  const rows = useMemo(() => {
    if (!res) return [];
    const std = STD.filter((s) => res[s.key]?.trim()).map((s) => ({ key: s.key as string, label: s.label }));
    const custom = res.custom.filter((x) => x.value.trim()).map((x) => ({ key: x.field, label: labelOf(x.field) }));
    return [...std, ...custom];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res, fields.data]);

  async function run() {
    try {
      const r = await extract.mutateAsync(c.id);
      setRes(r);
      const v: Record<string, string> = {};
      STD.forEach((s) => r[s.key]?.trim() && (v[s.key] = r[s.key].trim()));
      r.custom.forEach((x) => x.value.trim() && (v[x.field] = x.value.trim()));
      setVals(v);
      setPicked(Object.fromEntries(Object.keys(v).map((k) => [k, true])));
    } catch (e) {
      toast.error(errorMessage(e, "AI couldn't read this chat"));
    }
  }

  async function save() {
    const values = Object.fromEntries(Object.entries(vals).filter(([k, v]) => picked[k] && v.trim()));
    try {
      const r = await apply.mutateAsync({ convId: c.id, values, overwrite, note: withNote && res?.summary ? res.summary : undefined });
      toast.success(r.changed.length ? `Saved to lead: ${r.changed.join(", ")}` : "Lead already had these details", {
        description: !r.changed.length && !overwrite ? "Turn on “Replace existing values” to overwrite." : undefined,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-500">Lead</p>
        {c.lead_id ? (
          <Link to={`/leads/${c.lead_id}`} className="flex items-center gap-3 rounded-xl border border-stone-200 p-3 hover:border-brand-300 hover:bg-brand-50/40">
            <Avatar name={c.lead_name ?? convTitle(c)} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-stone-800">{c.lead_name}</p>
              {c.lead_stage && <StagePill stage={c.lead_stage} className="mt-1" />}
            </div>
            <ChevronRight className="size-4 text-stone-400" />
          </Link>
        ) : (
          <p className="rounded-xl bg-stone-50 p-3 text-xs text-stone-500">Not linked to a lead yet. Use “Create lead” above, or save the AI extract below (it creates one).</p>
        )}
        <dl className="mt-3 space-y-1.5 text-xs">
          <div className="flex justify-between gap-2"><dt className="text-stone-500">WhatsApp</dt><dd className="font-medium tabular-nums text-stone-700">{waPhone(c.wa_id)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-stone-500">Assigned</dt><dd className="truncate font-medium text-stone-700">{c.assignee_name ?? "Nobody"}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-stone-500">Last customer message</dt><dd className="font-medium text-stone-700">{relTime(c.last_inbound_at)}</dd></div>
        </dl>
      </div>

      <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-3">
        <div className="flex items-center gap-2">
          <ScanText className="size-4 text-brand-600" />
          <p className="flex-1 text-sm font-bold text-stone-900">AI extract</p>
          {res && <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase", INTEREST_TONE[res.interest])}>{res.interest}</span>}
        </div>
        <p className="mt-1 text-xs text-stone-500">Reads this chat and pulls out name, requirement, budget and your business fields for the lead.</p>
        <button className="btn-outline mt-3 w-full bg-white py-2" onClick={run} disabled={extract.isPending}>
          {extract.isPending ? <Spinner className="size-4" /> : <ScanText className="size-4 text-brand-600" />}
          {res ? "Read chat again" : "Extract details"}
        </button>

        {res && (
          <div className="mt-4 space-y-3">
            {res.summary && <p className="rounded-lg bg-white p-2.5 text-xs leading-relaxed text-stone-700">{res.summary}</p>}
            {res.next_step && <p className="text-xs text-stone-600"><b>Next step:</b> {res.next_step}</p>}
            {rows.length === 0 ? (
              <p className="text-xs text-stone-500">No clear details in this chat yet.</p>
            ) : (
              <ul className="space-y-2">
                {rows.map((r) => (
                  <li key={r.key} className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-2 size-4 accent-brand-600"
                      checked={!!picked[r.key]}
                      onChange={(e) => setPicked((p) => ({ ...p, [r.key]: e.target.checked }))}
                      aria-label={`Save ${r.label}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-semibold text-stone-500">{r.label}</p>
                      <input className="input bg-white px-2.5 py-1.5 text-xs" value={vals[r.key] ?? ""} onChange={(e) => setVals((s) => ({ ...s, [r.key]: e.target.value }))} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <label className="flex items-center gap-2 text-xs text-stone-600">
              <input type="checkbox" className="size-4 accent-brand-600" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
              Replace existing values on the lead
            </label>
            {res.summary && (
              <label className="flex items-center gap-2 text-xs text-stone-600">
                <input type="checkbox" className="size-4 accent-brand-600" checked={withNote} onChange={(e) => setWithNote(e.target.checked)} />
                Add the summary as a note
              </label>
            )}
            <button className="btn-jade w-full py-2" onClick={save} disabled={apply.isPending || (!Object.values(picked).some(Boolean) && !(withNote && res.summary))}>
              {apply.isPending ? <Spinner className="size-4 text-white" /> : <CheckCircle2 className="size-4" />}
              {c.lead_id ? "Save to lead" : "Create lead & save"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
