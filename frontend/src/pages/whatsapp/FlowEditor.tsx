import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  Bot,
  Braces,
  Copy,
  CircleHelp,
  CircleStop,
  ClipboardList,
  Eye,
  FileText,
  GripVertical,
  Headset,
  LayoutGrid,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquareText,
  Play,
  Plus,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  TriangleAlert,
  Unlock,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Modal, PageLoader, Spinner } from "@/components/ui";
import { WA_WALL } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import {
  MAX_LABEL,
  MAX_NODES,
  MAX_OPTIONS,
  MAX_TEXT,
  NODE_META,
  NODE_W,
  SAVE_FIELDS,
  autoAlign,
  emptyFlow,
  estHeight,
  flowIssues,
  labelMap,
  makeNode,
  newId,
  removeNode,
} from "@/lib/flows";
import { useLeadFields } from "@/lib/queries";
import {
  FLOW_CATEGORIES,
  flowToJson,
  useGenerateWaFlow,
  useWaFlowFromJson,
  useSaveWaFlow,
  useTestWaFlow,
  useWaFlow,
  type FlowNode,
  type FlowNodeType,
  type WaFlowIn,
  type WaFlowMaster,
  type WaFlowTestOut,
} from "@/lib/whatsapp";

/* Flow editor: basic info (name, category, trigger keywords, live/standby) and a node graph
   (visual canvas or form list) with AI drafting, checks and a chat simulator. */

const ICONS: Record<FlowNodeType, typeof Zap> = { start: Zap, message: MessageSquareText, question: CircleHelp, handoff: Headset, end: CircleStop, fallback: TriangleAlert };
const ADDABLE: FlowNodeType[] = ["message", "question", "handoff", "end"];
/** Flows from AI / master templates may come without positions. */
const laidOut = (ns: FlowNode[]) => (ns.length > 1 && ns.every((n) => !n.x && !n.y) ? autoAlign(ns) : ns);

type Anchors = Record<string, { h: number; opts: Record<string, number>; next?: number }>;

// ------------------------------------------------------------------ node card
interface CardProps {
  node: FlowNode;
  nodes: FlowNode[];
  labels: Map<string, string>;
  saveFields: { value: string; label: string }[];
  ro: boolean;
  visual: boolean;
  onChange: (p: Partial<FlowNode>) => void;
  onDelete: () => void;
  onAddConnect: () => void;
  grip?: ReactNode;
}

function GoTo({ value, onChange, nodes, self, labels, ro, label }: { value: string | null; onChange: (v: string | null) => void; nodes: FlowNode[]; self: string; labels: Map<string, string>; ro: boolean; label: string }) {
  return (
    <select
      className={cn("input min-w-0 px-2 py-1.5 text-xs", !value && "text-stone-400")}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      disabled={ro}
      aria-label={label}
    >
      <option value="">End flow</option>
      {nodes
        .filter((n) => n.id !== self && n.type !== "fallback")
        .map((n) => (
          <option key={n.id} value={n.id}>
            → {labels.get(n.id)}
          </option>
        ))}
    </select>
  );
}

function NodeCard({ node, nodes, labels, saveFields, ro, visual, onChange, onDelete, onAddConnect, grip }: CardProps) {
  const meta = NODE_META[node.type];
  const Icon = ICONS[node.type];
  const hasOptions = node.type === "start" || node.type === "message";
  const textLabel = { start: "Welcome message (first message sent)", message: "Message", question: "Question to ask", handoff: "Message before hand-off", end: "Closing message", fallback: "Fallback message" }[node.type];
  const setOpt = (id: string, p: Partial<FlowNode["options"][number]>) => onChange({ options: node.options.map((o) => (o.id === id ? { ...o, ...p } : o)) });

  return (
    <div
      data-node={node.id}
      className={cn("rounded-2xl border border-stone-200 bg-white shadow-sm", visual ? "absolute" : "relative w-full", node.type === "start" && "ring-2 ring-brand-200")}
      style={visual ? { left: node.x, top: node.y, width: NODE_W } : undefined}
    >
      {visual && node.type !== "start" && <span className={cn("absolute -left-1.5 top-[22px] size-3 rounded-full ring-2 ring-white", meta.dot)} aria-hidden />}
      <div className={cn("flex items-center gap-1.5 rounded-t-2xl border-b px-3 py-2.5", meta.head)}>
        {grip}
        <Icon className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide">{meta.label}</span>
        {node.type === "start" && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-brand-700 ring-1 ring-brand-200">Start node</span>}
        {!ro && node.type !== "start" && node.type !== "fallback" && (
          <button type="button" className="rounded p-1 opacity-60 hover:bg-white hover:text-rose-600 hover:opacity-100" onClick={onDelete} title="Delete node" aria-label="Delete node">
            <Trash2 className="size-3.5" />
          </button>
        )}
      </div>
      <div className="space-y-3 p-3">
        <input
          className="w-full rounded-lg border border-transparent bg-stone-50 px-2 py-1 text-xs font-semibold text-stone-700 outline-none placeholder:font-normal placeholder:text-stone-400 focus:border-brand-300 focus:bg-white"
          value={node.title}
          maxLength={60}
          disabled={ro}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder={`Name this node (${labels.get(node.id)})`}
          aria-label="Node name"
        />
        <div>
          <p className="mb-1 text-[11px] font-semibold text-stone-500">{textLabel}</p>
          <textarea
            className="input min-h-[72px] resize-y px-2.5 py-2 text-[13px] leading-snug"
            rows={3}
            maxLength={MAX_TEXT}
            value={node.text}
            disabled={ro}
            onChange={(e) => onChange({ text: e.target.value })}
            placeholder={node.type === "start" ? "Hi! 👋 Welcome to Sky Homes. How can we help you today?" : "Type a message…"}
            aria-label={textLabel}
          />
          <p className="mt-0.5 text-right text-[10.5px] tabular-nums text-stone-400">
            {node.text.length}/{MAX_TEXT}
          </p>
        </div>

        {hasOptions && (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[11px] font-semibold text-stone-500">Reply options ({node.options.length})</p>
              {!ro && (
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-brand-700 hover:underline disabled:opacity-40"
                  disabled={node.options.length >= MAX_OPTIONS}
                  onClick={() => onChange({ options: [...node.options, { id: newId("o"), label: "", next: null }], next: null })}
                >
                  <Plus className="size-3" /> Add option
                </button>
              )}
            </div>
            {node.options.length > 0 ? (
              <div className="space-y-1.5">
                {node.options.map((o, i) => (
                  <div key={o.id} data-opt={o.id} className="flex items-center gap-1.5">
                    <span className="w-4 shrink-0 text-center text-[11px] font-bold text-stone-400">{i + 1}</span>
                    <input
                      className="input min-w-0 flex-1 px-2 py-1.5 text-xs"
                      value={o.label}
                      maxLength={MAX_LABEL}
                      disabled={ro}
                      onChange={(e) => setOpt(o.id, { label: e.target.value })}
                      placeholder="Button text"
                      aria-label={`Option ${i + 1} text`}
                    />
                    <div className="w-[104px] shrink-0">
                      <GoTo value={o.next} onChange={(v) => setOpt(o.id, { next: v })} nodes={nodes} self={node.id} labels={labels} ro={ro} label={`Option ${i + 1} goes to`} />
                    </div>
                    {!ro && (
                      <button type="button" className="shrink-0 rounded p-0.5 text-stone-400 hover:text-rose-600" onClick={() => onChange({ options: node.options.filter((x) => x.id !== o.id) })} aria-label={`Remove option ${i + 1}`}>
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div data-next className="flex items-center gap-2">
                <span className="shrink-0 text-[11px] font-semibold text-stone-500">Then go to</span>
                <GoTo value={node.next} onChange={(v) => onChange({ next: v })} nodes={nodes} self={node.id} labels={labels} ro={ro} label="Then go to" />
              </div>
            )}
          </div>
        )}

        {node.type === "question" && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-[72px] shrink-0 text-[11px] font-semibold text-stone-500">Save answer to</span>
              <select
                className={cn("input min-w-0 px-2 py-1.5 text-xs", !node.save_to && "text-stone-400")}
                value={node.save_to ?? ""}
                disabled={ro}
                onChange={(e) => onChange({ save_to: e.target.value || null })}
                aria-label="Save answer to"
              >
                <option value="">Choose a lead field…</option>
                {saveFields.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
              </select>
            </div>
            <div data-next className="flex items-center gap-2">
              <span className="w-[72px] shrink-0 text-[11px] font-semibold text-stone-500">Then go to</span>
              <GoTo value={node.next} onChange={(v) => onChange({ next: v })} nodes={nodes} self={node.id} labels={labels} ro={ro} label="Then go to" />
            </div>
          </div>
        )}

        {node.type === "handoff" && <p className="rounded-lg bg-orange-50 px-2.5 py-1.5 text-[11px] text-orange-800">The chat is flagged "Needs human" in the Inbox and the flow stops.</p>}
        {node.type === "end" && <p className="rounded-lg bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-600">The flow stops here. The AI assistant (if on) handles later messages.</p>}
        {node.type === "fallback" && <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">Sent when a reply matches no option; the same options are shown again.</p>}

        {!ro && (hasOptions || node.type === "question") && (
          <button
            type="button"
            className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-brand-300 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-50"
            onClick={onAddConnect}
          >
            <Plus className="size-3.5" /> Add & connect node
          </button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ keywords
function KeywordInput({ value, onChange, ro }: { value: string[]; onChange: (v: string[]) => void; ro: boolean }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
    if (parts.length) onChange([...new Set([...value, ...parts])].slice(0, 30));
    setDraft("");
  };
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-2">
      <div className="flex flex-wrap gap-1.5">
        {value.map((k) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800">
            {k}
            {!ro && (
              <button type="button" onClick={() => onChange(value.filter((x) => x !== k))} aria-label={`Remove ${k}`} className="text-brand-400 hover:text-rose-600">
                <X className="size-3" />
              </button>
            )}
          </span>
        ))}
        {!ro && (
          <input
            className="min-w-40 flex-1 bg-transparent px-1 py-1 text-sm outline-none"
            placeholder={value.length ? "Add another…" : "hi, hello, price, catalog — press Enter"}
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
            aria-label="Trigger keyword"
          />
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ JSON
function JsonPanel({ flow, ro, onApply }: { flow: WaFlowIn; ro: boolean; onApply: (f: WaFlowIn) => void }) {
  const parse = useWaFlowFromJson();
  const current = flowToJson(flow);
  const [text, setText] = useState(current);
  const [err, setErr] = useState<string | null>(null);
  const dirty = text !== current;

  async function apply() {
    setErr(null);
    try {
      const r = await parse.mutateAsync(text);
      onApply(r);
      setText(flowToJson({ ...flow, ...r, name: r.name && r.name !== "Imported flow" ? r.name : flow.name }));
      toast.success("JSON applied", { description: `${r.nodes.length} nodes on the canvas. Save to keep it.` });
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  return (
    <div className="space-y-3 bg-stone-50/60 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-xs text-stone-500">Edit the whole flow as JSON, or paste a flow JSON here and apply it. Node ids link options to nodes.</p>
        <button className="btn-ghost py-1.5 text-xs" onClick={() => navigator.clipboard.writeText(text).then(() => toast.success("JSON copied"), () => toast.error("Couldn't copy"))}>
          <Copy className="size-3.5" /> Copy
        </button>
        {dirty && (
          <button className="btn-ghost py-1.5 text-xs" onClick={() => { setText(current); setErr(null); }}>
            <RotateCcw className="size-3.5" /> Reset
          </button>
        )}
        {!ro && (
          <button className="btn-primary py-1.5 text-xs" onClick={apply} disabled={!dirty || parse.isPending}>
            {parse.isPending ? <Spinner className="size-3.5 text-white" /> : <Braces className="size-3.5" />} Apply JSON
          </button>
        )}
      </div>
      <textarea
        className="input min-h-[480px] resize-y bg-white font-mono text-[12.5px] leading-relaxed"
        value={text}
        onChange={(e) => setText(e.target.value)}
        readOnly={ro}
        spellCheck={false}
        aria-label="Flow JSON"
      />
      {err && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ test chat
type ChatLine = { who: "bot" | "you"; text: string; options?: string[] } | { who: "effect"; text: string };

function TestFlow({ nodes, onClose }: { nodes: FlowNode[]; onClose: () => void }) {
  const test = useTestWaFlow();
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);

  const apply = (r: WaFlowTestOut) => {
    setLines((ls) => [...ls, ...r.replies.map((x) => ({ who: "bot" as const, text: x.text, options: x.options })), ...r.effects.map((e) => ({ who: "effect" as const, text: e }))]);
    setNodeId(r.node_id);
    setEnded(r.ended);
  };
  const run = useRef(0);
  const start = useCallback(async () => {
    const me = ++run.current; // a newer start (restart, or React's double effect in dev) wins
    setLines([]);
    setEnded(false);
    try {
      const r = await test.mutateAsync({ nodes, node_id: null, text: "" });
      if (me !== run.current) return;
      setLines([]);
      apply(r);
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't run the flow"));
    }
  }, [nodes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lines, test.isPending]);

  async function send(t: string) {
    const v = t.trim();
    if (!v || test.isPending || ended) return;
    setLines((ls) => [...ls, { who: "you", text: v }]);
    setText("");
    try {
      apply(await test.mutateAsync({ nodes, node_id: nodeId, text: v }));
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't run the flow"));
    }
  }
  const lastBot = [...lines].reverse().find((l) => l.who === "bot") as { options?: string[] } | undefined;

  return (
    <Modal open onClose={onClose} title="Test flow" width="max-w-md">
      <div className="-mx-1 flex h-[60vh] max-h-[560px] flex-col overflow-hidden rounded-2xl border border-stone-200">
        <div className="flex items-center gap-3 bg-ink-950 px-4 py-2.5 text-white">
          <span className="grid size-8 place-items-center rounded-full bg-brand-500/20 text-brand-300">
            <Bot className="size-4" />
          </span>
          <p className="min-w-0 flex-1 truncate text-sm font-bold">Flow preview · you are the customer</p>
          <button className="rounded-lg p-1.5 text-stone-300 hover:bg-white/10" onClick={start} title="Restart" aria-label="Restart">
            <RotateCcw className="size-4" />
          </button>
        </div>
        <div className={cn("flex-1 space-y-2 overflow-y-auto p-3", WA_WALL)}>
          {lines.map((l, i) =>
            l.who === "effect" ? (
              <p key={i} className="mx-auto w-fit max-w-[90%] rounded-full bg-brand-100 px-2.5 py-0.5 text-center text-[11px] font-semibold text-brand-800">
                {l.text}
              </p>
            ) : (
              <div key={i} className={cn("flex", l.who === "you" ? "justify-end" : "justify-start")}>
                <div className="max-w-[85%]">
                  <div className={cn("whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-[13.5px] leading-snug text-stone-800 shadow-sm", l.who === "you" ? "rounded-tr-sm bg-[#d9fdd3]" : "rounded-tl-sm bg-white")}>
                    {l.text || <span className="italic text-stone-400">(empty message)</span>}
                  </div>
                  {l.who === "bot" && !!l.options?.length && (
                    <div className="mt-0.5 space-y-0.5">
                      {l.options.map((o) => (
                        <button
                          key={o}
                          type="button"
                          disabled={ended || test.isPending || l !== lastBot}
                          onClick={() => send(o)}
                          className="block w-full rounded-lg bg-white py-1.5 text-center text-[13px] font-medium text-sky-600 shadow-sm hover:bg-sky-50 disabled:cursor-default disabled:hover:bg-white"
                        >
                          {o}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ),
          )}
          {test.isPending && (
            <div className="w-fit rounded-xl rounded-tl-sm bg-white px-3 py-2 shadow-sm">
              <Spinner className="size-4" />
            </div>
          )}
          {ended && (
            <div className="mx-auto w-fit rounded-xl bg-white/90 px-3 py-2 text-center text-xs text-stone-600 shadow-sm">
              Flow ended.{" "}
              <button className="font-semibold text-brand-700 hover:underline" onClick={start}>
                Restart
              </button>
            </div>
          )}
          <div ref={end} />
        </div>
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send(text);
          }}
          className="flex items-center gap-2 border-t border-stone-200 bg-stone-50 p-2"
        >
          <input className="input bg-white" placeholder={ended ? "Flow ended — restart to try again" : "Reply as the customer…"} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} disabled={ended} />
          <button className="btn-jade shrink-0 px-3" disabled={!text.trim() || test.isPending || ended} aria-label="Send">
            <Send className="size-4" />
          </button>
        </form>
      </div>
      <p className="mt-2 text-xs text-stone-500">Uses the flow on screen, even unsaved changes. Nothing is sent or saved.</p>
    </Modal>
  );
}

// ------------------------------------------------------------------ canvas
function Canvas({
  nodes,
  setNodes,
  cardProps,
  ro,
  fitSignal,
}: {
  nodes: FlowNode[];
  setNodes: (fn: (ns: FlowNode[]) => FlowNode[]) => void;
  cardProps: (n: FlowNode) => Omit<CardProps, "grip" | "visual">;
  ro: boolean;
  fitSignal: number;
}) {
  const view = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [locked, setLocked] = useState(false);
  const [anchors, setAnchors] = useState<Anchors>({});
  const [, setTick] = useState(0);
  const drag = useRef<{ kind: "pan" | "node"; id?: string; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Measure option rows / "then go to" rows inside each card, for edge anchors.
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const next: Anchors = {};
    el.querySelectorAll<HTMLElement>("[data-node]").forEach((card) => {
      const id = card.dataset.node!;
      const opts: Record<string, number> = {};
      card.querySelectorAll<HTMLElement>("[data-opt]").forEach((r) => {
        opts[r.dataset.opt!] = r.offsetTop + r.offsetHeight / 2;
      });
      const nx = card.querySelector<HTMLElement>("[data-next]");
      next[id] = { h: card.offsetHeight, opts, ...(nx ? { next: nx.offsetTop + nx.offsetHeight / 2 } : {}) };
    });
    if (JSON.stringify(next) !== JSON.stringify(anchors)) setAnchors(next);
  });
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    el.querySelectorAll("[data-node]").forEach((c) => ro.observe(c));
    return () => ro.disconnect();
  }, [nodes.map((n) => n.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const fit = useCallback(() => {
    const v = view.current;
    if (!v || !nodes.length) return;
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxX = Math.max(...nodes.map((n) => n.x + NODE_W));
    const maxY = Math.max(...nodes.map((n) => n.y + (anchors[n.id]?.h ?? estHeight(n))));
    const z = Math.max(0.3, Math.min(1, (v.clientWidth - 48) / (maxX - minX), (v.clientHeight - 48) / (maxY - minY)));
    setZoom(z);
    setPan({ x: (v.clientWidth - (maxX - minX) * z) / 2 - minX * z, y: Math.max(24 - minY * z, (v.clientHeight - (maxY - minY) * z) / 2 - minY * z) });
  }, [nodes, anchors]);

  useEffect(() => {
    const t = setTimeout(fit, 30);
    return () => clearTimeout(t);
  }, [fitSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wheel: scroll pans, ctrl/⌘ + wheel zooms around the pointer.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = v.getBoundingClientRect();
        const px = e.clientX - r.left, py = e.clientY - r.top;
        const z0 = zoomRef.current;
        const z = Math.max(0.3, Math.min(1.6, z0 * (e.deltaY < 0 ? 1.1 : 0.9)));
        setZoom(z);
        setPan((p) => ({ x: px - ((px - p.x) / z0) * z, y: py - ((py - p.y) / z0) * z }));
      } else {
        setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      }
    };
    v.addEventListener("wheel", onWheel, { passive: false });
    return () => v.removeEventListener("wheel", onWheel);
  }, []);

  function onBgDown(e: RPointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-node]") || e.button !== 0) return;
    drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onMove(e: RPointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (d.kind === "pan") setPan({ x: d.ox + dx, y: d.oy + dy });
    else setNodes((ns) => ns.map((n) => (n.id === d.id ? { ...n, x: Math.max(0, Math.round(d.ox + dx / zoom)), y: Math.max(0, Math.round(d.oy + dy / zoom)) } : n)));
  }
  const onUp = () => {
    drag.current = null;
  };
  const grip = (n: FlowNode) =>
    ro || locked ? undefined : (
      <span
        className="-ml-1 cursor-grab touch-none rounded p-0.5 opacity-60 hover:bg-white hover:opacity-100 active:cursor-grabbing"
        title="Drag to move"
        onPointerDown={(e) => {
          e.stopPropagation();
          drag.current = { kind: "node", id: n.id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <GripVertical className="size-4" />
      </span>
    );

  const by = new Map(nodes.map((n) => [n.id, n]));
  const W = Math.max(1200, ...nodes.map((n) => n.x + NODE_W + 400));
  const H = Math.max(800, ...nodes.map((n) => n.y + (anchors[n.id]?.h ?? estHeight(n)) + 400));
  const edges: { key: string; d: string; dashed?: boolean }[] = [];
  for (const n of nodes) {
    const a = anchors[n.id];
    const from = (y: number) => ({ x: n.x + NODE_W, y: n.y + y });
    const link = (key: string, y: number | undefined, to: string | null, dashed?: boolean) => {
      const t = to ? by.get(to) : undefined;
      if (!t || y === undefined) return;
      const p = from(y);
      const q = { x: t.x, y: t.y + 28 };
      const dx = Math.max(50, Math.abs(q.x - p.x) / 2);
      edges.push({ key, d: `M ${p.x} ${p.y} C ${p.x + dx} ${p.y}, ${q.x - dx} ${q.y}, ${q.x} ${q.y}`, dashed });
    };
    n.options.forEach((o) => link(`${n.id}:${o.id}`, a?.opts[o.id], o.next));
    if (!n.options.length) link(`${n.id}:next`, a?.next, n.next, n.type !== "question");
  }

  return (
    <div className="relative">
      <div
        ref={view}
        className="relative h-[68vh] min-h-[420px] cursor-grab touch-none overflow-hidden bg-stone-50/60 active:cursor-grabbing"
        style={{ backgroundImage: "radial-gradient(circle, rgb(214 211 209) 1px, transparent 1px)", backgroundSize: `${20 * zoom}px ${20 * zoom}px`, backgroundPosition: `${pan.x}px ${pan.y}px` }}
        onPointerDown={onBgDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <div ref={inner} className="absolute left-0 top-0 origin-top-left cursor-default" style={{ width: W, height: H, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
          <svg className="pointer-events-none absolute left-0 top-0" width={W} height={H} aria-hidden>
            {edges.map((e) => (
              <g key={e.key}>
                <path d={e.d} fill="none" className="stroke-brand-500" strokeWidth={2} strokeDasharray={e.dashed ? "6 5" : undefined} />
                <circle cx={Number(e.d.split(" ")[1])} cy={Number(e.d.split(" ")[2])} r={4} className="fill-brand-500" />
              </g>
            ))}
          </svg>
          {nodes.map((n) => (
            <NodeCard key={n.id} {...cardProps(n)} visual grip={grip(n)} />
          ))}
        </div>
      </div>
      <div className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-xl border border-stone-200 bg-white p-1 shadow-sm">
        <button className="rounded-lg p-1.5 text-stone-600 hover:bg-stone-100" onClick={() => setZoom((z) => Math.max(0.3, +(z - 0.1).toFixed(2)))} aria-label="Zoom out" title="Zoom out">
          <ZoomOut className="size-4" />
        </button>
        <span className="w-11 text-center text-[11px] font-semibold tabular-nums text-stone-500">{Math.round(zoom * 100)}%</span>
        <button className="rounded-lg p-1.5 text-stone-600 hover:bg-stone-100" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))} aria-label="Zoom in" title="Zoom in">
          <ZoomIn className="size-4" />
        </button>
        <span className="mx-0.5 h-5 w-px bg-stone-200" />
        <button className="rounded-lg p-1.5 text-stone-600 hover:bg-stone-100" onClick={fit} aria-label="Fit to screen" title="Fit to screen">
          <Maximize2 className="size-4" />
        </button>
        {!ro && (
          <button className={cn("rounded-lg p-1.5 hover:bg-stone-100", locked ? "text-brand-700" : "text-stone-600")} onClick={() => setLocked(!locked)} aria-label={locked ? "Unlock nodes" : "Lock nodes"} title={locked ? "Unlock: nodes can be moved" : "Lock: stop nodes moving"}>
            {locked ? <Lock className="size-4" /> : <Unlock className="size-4" />}
          </button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ page
export default function FlowEditorPage() {
  const { id: idParam } = useParams();
  const id = idParam ? Number(idParam) : null;
  const nav = useNavigate();
  const loc = useLocation();
  const { isManager } = useAuth();
  const ro = !isManager;
  const q = useWaFlow(id);
  const save = useSaveWaFlow();
  const gen = useGenerateWaFlow();
  const lf = useLeadFields();

  const [flow, setFlow] = useState<WaFlowIn | null>(() => {
    if (id) return null;
    const m = (loc.state as { master?: WaFlowMaster } | null)?.master;
    if (m) {
      const { key: _k, ...rest } = m; // eslint-disable-line @typescript-eslint/no-unused-vars
      return { ...rest, status: "standby", nodes: laidOut(rest.nodes.map((n) => ({ ...n, options: n.options.map((o) => ({ ...o })) }))) };
    }
    return emptyFlow();
  });
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState<1 | 2>(id || (loc.state as { master?: unknown } | null)?.master ? 2 : 1);
  const [mode, setMode] = useState<"visual" | "form" | "json">("visual");
  const [prompt, setPrompt] = useState("");
  const [testing, setTesting] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [fitSignal, setFitSignal] = useState(0);

  useEffect(() => {
    if (id && q.data && (!flow || !dirty)) {
      const { name, description, category, status, keywords, nodes } = q.data;
      setFlow({ name, description, category, status, keywords, nodes: laidOut(nodes) });
      setFitSignal((s) => s + 1);
    }
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const update = useCallback((p: Partial<WaFlowIn>) => {
    setFlow((f) => (f ? { ...f, ...p } : f));
    setDirty(true);
  }, []);
  const setNodes = useCallback((fn: (ns: FlowNode[]) => FlowNode[]) => {
    setFlow((f) => (f ? { ...f, nodes: fn(f.nodes) } : f));
    setDirty(true);
  }, []);

  const labels = useMemo(() => labelMap(flow?.nodes ?? []), [flow?.nodes]);
  const issues = useMemo(() => (flow ? flowIssues(flow) : []), [flow]);
  const saveFields = useMemo(() => [...SAVE_FIELDS, ...(lf.data?.fields ?? []).map((f) => ({ value: f.key, label: f.label }))], [lf.data]);

  if (id && q.isError) return <div className="card p-8 text-center text-sm text-stone-500">{errorMessage(q.error, "Flow not found")}</div>;
  if (!flow) return <PageLoader />;

  const nodes = flow.nodes;
  const placeFree = (x: number, y: number) => {
    let yy = y;
    while (nodes.some((n) => Math.abs(n.x - x) < NODE_W && Math.abs(n.y - yy) < 160)) yy += 180;
    return yy;
  };

  function addNode(type: FlowNodeType) {
    setAddOpen(false);
    if (nodes.length >= MAX_NODES) return toast.error(`A flow can have up to ${MAX_NODES} nodes`);
    const maxX = Math.max(...nodes.map((n) => n.x));
    const n = makeNode(type, maxX + 380, 40);
    n.y = placeFree(n.x, 40);
    setNodes((ns) => [...ns, n]);
    toast.success(`${NODE_META[type].label} added`, { description: "Connect it from an option's “go to” menu." });
  }

  function addConnect(src: FlowNode) {
    if (nodes.length >= MAX_NODES) return toast.error(`A flow can have up to ${MAX_NODES} nodes`);
    const n = makeNode("message", src.x + 380, src.y);
    n.y = placeFree(n.x, src.y);
    setNodes((ns) => [
      ...ns.map((x) => {
        if (x.id !== src.id) return x;
        const free = [...x.options].reverse().find((o) => !o.next);
        if (free) return { ...x, options: x.options.map((o) => (o.id === free.id ? { ...o, next: n.id } : o)) };
        if (x.options.length) return { ...x, options: [...x.options, { id: newId("o"), label: "", next: n.id }] };
        return { ...x, next: n.id };
      }),
      n,
    ]);
  }

  const cardProps = (n: FlowNode) => ({
    node: n,
    nodes,
    labels,
    saveFields,
    ro,
    onChange: (p: Partial<FlowNode>) => setNodes((ns) => ns.map((x) => (x.id === n.id ? { ...x, ...p } : x))),
    onDelete: () => {
      if (confirm(`Delete ${labels.get(n.id)}? Options pointing to it will end the flow instead.`)) setNodes((ns) => removeNode(ns, n.id));
    },
    onAddConnect: () => addConnect(n),
  });

  async function generate() {
    const d = prompt.trim();
    if (d.length < 10) return toast.error("Describe the flow in a sentence or two");
    if (nodes.some((n) => n.text.trim() && n.type !== "fallback") && !confirm("Replace the current flow with the AI draft?")) return;
    try {
      const r = await gen.mutateAsync(d);
      const laid = laidOut(r.nodes);
      setFlow((f) => ({ ...f!, name: f!.name.trim() || r.name, category: r.category || f!.category, description: f!.description || r.description, keywords: r.keywords.length ? r.keywords : f!.keywords, nodes: laid }));
      setDirty(true);
      setFitSignal((s) => s + 1);
      toast.success("Draft ready", { description: "Review every message before making it live." });
    } catch (e) {
      toast.error(errorMessage(e, "AI couldn't draft the flow"));
    }
  }

  async function submit() {
    if (!flow!.name.trim()) {
      setStep(1);
      return toast.error("Give the flow a name");
    }
    if (flow!.status === "live" && issues.length) {
      setShowIssues(true);
      return toast.error("Fix the issues before making the flow live", { description: issues[0].text });
    }
    try {
      const d = await save.mutateAsync({ id, body: { ...flow!, name: flow!.name.trim(), description: flow!.description?.trim() || null } });
      setDirty(false);
      toast.success(id ? "Flow saved" : "Flow created", { description: d.status === "live" ? "It's live: matching WhatsApp messages start it." : "On standby: make it live when ready." });
      if (!id) nav(`/whatsapp/flows/${d.id}`, { replace: true });
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  }

  function leave() {
    if (dirty && !confirm("Leave without saving your changes?")) return;
    nav("/whatsapp/flows");
  }

  return (
    <div className="animate-fade-in">
      {/* header */}
      <div className="mb-5 flex flex-wrap items-center gap-3 border-b border-stone-200 pb-4">
        <button className="btn-ghost px-2" onClick={leave} aria-label="Back to flows" title="Back to flows">
          <ArrowLeft className="size-5" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-bold tracking-tight text-stone-900 sm:text-2xl">{id ? flow.name || "Edit flow" : "Create new flow"}</h1>
          <p className="text-sm text-stone-500">{ro ? "View only: ask a manager to change flows." : "Design a WhatsApp conversation flow."}</p>
        </div>
        {!ro && (
          <button className="btn-primary" onClick={submit} disabled={save.isPending}>
            {save.isPending ? <Spinner className="size-4 text-white" /> : <Save className="size-4" />} Save flow
          </button>
        )}
      </div>

      {/* steps */}
      <div className="mb-5 flex justify-center">
        <div className="inline-flex rounded-full border border-stone-200 bg-white p-1 shadow-sm" role="tablist">
          {([
            [1, "Basic info"],
            [2, "Design flow"],
          ] as const).map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={step === k}
              onClick={() => setStep(k)}
              className={cn("flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-semibold transition", step === k ? "bg-ink-950 text-white" : "text-stone-500 hover:text-stone-800")}
            >
              <span className={cn("grid size-5 place-items-center rounded-full text-[11px]", step === k ? "bg-brand-500 text-white" : "bg-stone-100 text-stone-500")}>{k}</span>
              {l}
            </button>
          ))}
        </div>
      </div>

      {step === 1 ? (
        <div className="card mx-auto max-w-3xl space-y-5 p-5 sm:p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="f-name">Flow name</label>
              <input id="f-name" className="input" value={flow.name} maxLength={120} disabled={ro} onChange={(e) => update({ name: e.target.value })} placeholder="e.g. New enquiry – property menu" />
            </div>
            <div>
              <label className="label" htmlFor="f-cat">Category</label>
              <select id="f-cat" className="input" value={flow.category} disabled={ro} onChange={(e) => update({ category: e.target.value })}>
                {FLOW_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <p className="label">Status</p>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1">
                {(["live", "standby"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={ro}
                    onClick={() => update({ status: s })}
                    className={cn("flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition", flow.status === s ? "bg-white text-stone-900 shadow-sm" : "text-stone-500")}
                  >
                    <span className={cn("size-1.5 rounded-full", s === "live" ? "bg-emerald-500" : "bg-amber-500")} />
                    {s === "live" ? "Live" : "Standby"}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="f-desc">Description <span className="font-normal text-stone-400">(optional)</span></label>
              <textarea id="f-desc" rows={2} className="input resize-none" maxLength={500} disabled={ro} value={flow.description ?? ""} onChange={(e) => update({ description: e.target.value })} placeholder="What this flow does, for your team" />
            </div>
          </div>
          <div>
            <p className="label">Trigger keywords</p>
            <KeywordInput value={flow.keywords} onChange={(v) => update({ keywords: v })} ro={ro} />
            <p className="mt-1.5 text-xs text-stone-500">When a customer's WhatsApp message contains one of these words, this flow starts (while it's live). Live flows run before the AI assistant.</p>
          </div>
          <div className="flex justify-end border-t border-stone-100 pt-4">
            <button className="btn-primary" onClick={() => setStep(2)}>
              Next: design flow
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* AI builder */}
          {!ro && (
            <div className="rounded-2xl border border-brand-200 bg-brand-50/50 p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
                <div className="min-w-0 flex-1">
                  <label className="flex items-center gap-1.5 text-sm font-bold text-stone-900" htmlFor="f-ai">
                    <Sparkles className="size-4 text-brand-600" /> AI Flow Builder
                  </label>
                  <p className="mb-2 text-xs text-stone-600">Describe the flow in plain English. It loads into the canvas for you to review and edit.</p>
                  <textarea
                    id="f-ai"
                    rows={2}
                    className="input resize-y bg-white text-sm"
                    maxLength={2000}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="e.g. Greet the customer, ask if they want to buy or rent, ask their budget and preferred area, then offer a site visit or a call from our team."
                  />
                </div>
                <button className="btn-jade shrink-0" onClick={generate} disabled={gen.isPending}>
                  {gen.isPending ? <Spinner className="size-4 text-white" /> : <Sparkles className="size-4" />} Generate with AI
                </button>
              </div>
            </div>
          )}

          {/* mode toggle */}
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-stone-100 p-1" role="tablist" aria-label="Editor mode">
            {([
              ["form", "Form mode", FileText],
              ["visual", "Visual mode", Eye],
              ["json", "JSON", Braces],
            ] as const).map(([k, l, I]) => (
              <button
                key={k}
                role="tab"
                aria-selected={mode === k}
                onClick={() => {
                  setMode(k);
                  if (k === "visual") setFitSignal((s) => s + 1);
                }}
                className={cn("flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition", mode === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
              >
                <I className="size-4" /> {l}
              </button>
            ))}
          </div>

          <div className="card overflow-hidden">
            {/* toolbar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-3 py-2.5 sm:px-4">
              <p className="text-xs font-bold uppercase tracking-wide text-stone-700">{mode === "visual" ? "Visual node graph" : "Flow nodes"}</p>
              <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-200">{nodes.length} nodes</span>
              {mode === "visual" && !ro && (
                <button
                  className="btn-ghost px-2 py-1 text-xs"
                  onClick={() => {
                    setNodes((ns) => autoAlign(ns));
                    setFitSignal((s) => s + 1);
                  }}
                >
                  <LayoutGrid className="size-3.5" /> Auto align
                </button>
              )}
              <button
                className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", issues.length ? "bg-amber-50 text-amber-700 ring-amber-200" : "bg-emerald-50 text-emerald-700 ring-emerald-200")}
                onClick={() => setShowIssues(!showIssues)}
                aria-expanded={showIssues}
              >
                <TriangleAlert className="size-3" /> {issues.length ? `${issues.length} issue${issues.length === 1 ? "" : "s"}` : "No issues"}
              </button>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button className="btn-outline py-1.5 text-xs" onClick={() => setTesting(true)}>
                  <Play className="size-3.5" /> Test flow
                </button>
                {!ro && (
                  <div className="relative">
                    <button className="btn-primary py-1.5 text-xs" onClick={() => setAddOpen(!addOpen)} aria-expanded={addOpen}>
                      <Plus className="size-3.5" /> Add node
                    </button>
                    {addOpen && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => setAddOpen(false)} />
                        <div className="absolute right-0 z-30 mt-1 w-64 overflow-hidden rounded-xl border border-stone-200 bg-white py-1 shadow-lg">
                          {ADDABLE.map((t) => {
                            const I = ICONS[t];
                            return (
                              <button key={t} className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-stone-50" onClick={() => addNode(t)}>
                                <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-lg border", NODE_META[t].head)}>
                                  <I className="size-3.5" />
                                </span>
                                <span className="min-w-0">
                                  <span className="block text-sm font-semibold text-stone-800">{NODE_META[t].label}</span>
                                  <span className="block text-xs text-stone-500">{NODE_META[t].hint}</span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            {issues.length > 0 && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
                {showIssues ? (
                  <ul className="list-disc space-y-0.5 pl-4">
                    {issues.map((i, k) => (
                      <li key={k}>{i.text}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="flex items-center gap-1.5">
                    <TriangleAlert className="size-3.5 shrink-0" />
                    <span className="min-w-0">
                      <b>Flow notice:</b> {issues[0].text}
                      {issues.length > 1 && (
                        <button className="ml-1.5 font-semibold underline underline-offset-2" onClick={() => setShowIssues(true)}>
                          +{issues.length - 1} more
                        </button>
                      )}
                    </span>
                  </p>
                )}
              </div>
            )}

            {mode === "json" ? (
              <JsonPanel
                flow={{ ...flow, nodes }}
                ro={ro}
                onApply={(r) => {
                  setFlow((f) => ({
                    ...f!,
                    name: r.name && r.name !== "Imported flow" ? r.name : f!.name,
                    description: r.description ?? f!.description,
                    category: r.category && r.category !== "Other" ? r.category : f!.category,
                    keywords: r.keywords.length ? r.keywords : f!.keywords,
                    nodes: r.nodes,
                  }));
                  setFitSignal((x) => x + 1);
                }}
              />
            ) : mode === "visual" ? (
              <Canvas nodes={nodes} setNodes={setNodes} cardProps={cardProps} ro={ro} fitSignal={fitSignal} />
            ) : (
              <div className="grid gap-4 bg-stone-50/60 p-3 sm:p-4 lg:grid-cols-2">
                {[...nodes]
                  .sort((a, b) => (a.type === "start" ? -1 : b.type === "start" ? 1 : a.type === "fallback" ? 1 : b.type === "fallback" ? -1 : 0))
                  .map((n) => (
                    <NodeCard key={n.id} {...cardProps(n)} visual={false} />
                  ))}
                {!ro && (
                  <div className="flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-dashed border-stone-300 p-4 lg:col-span-2">
                    <MessageSquare className="size-4 text-stone-400" />
                    {ADDABLE.map((t) => (
                      <button key={t} className="btn-outline py-1.5 text-xs" onClick={() => addNode(t)}>
                        <Plus className="size-3.5" /> {NODE_META[t].label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <p className="flex items-start gap-1.5 text-xs text-stone-500">
            <ClipboardList className="mt-0.5 size-3.5 shrink-0" />
            Customers can tap an option or type its number. Up to 3 options show as WhatsApp buttons, up to 10 as a list. Drag empty space to move around; Ctrl + scroll to zoom.
          </p>
        </div>
      )}

      {testing && <TestFlow nodes={nodes} onClose={() => setTesting(false)} />}
    </div>
  );
}
