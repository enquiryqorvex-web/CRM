/* Qorvex Products → AI Accounts. Phase 1: the Order Taker reads a dealer's order, matches every line to your item master,
   checks price / stock / credit / GST and prepares the sales entry.
   The screen is a desk, not a set of tabs: paste an order on top, the queue on the left, and the dealer's message next to the
   bill the AI made from it. Anything the AI isn't sure about becomes a plain question with one-tap answers. When nothing is
   left to ask, the only button is Approve, and the next order opens. Items, parties, memory and settings live in Setup. */
import { ArrowRight, BookOpenCheck, Cable, Check, CheckCircle2, ChevronRight, Copy, Download, HelpCircle, History, Inbox, KeyRound, MessageCircle, MessageSquareText, Package, Pencil, Plus, RefreshCw, RotateCcw, Settings, Trash2, Unplug, Upload, Users, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Toggle } from "@/components/hrui";
import { EmptyState, Modal, PageHeader, Spinner } from "@/components/ui";
import {
  ACTION_LABEL, SOURCE_LABEL, downloadAcctTemplate, downloadTallyBridge, useAcctAction, useAcctItems, useAcctMemory, useAcctMeta, useAcctParties, useAcctSummary, useDraft, useDrafts,
  useTallyStatus, type AcctItem, type AcctParty, type AcctSettings, type Draft, type DraftFull, type DraftLine, type DraftStatus,
} from "@/lib/accounts";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, inr, relTime } from "@/lib/format";
import { useUsers } from "@/lib/queries";

type SetupTab = "tally" | "items" | "parties" | "memory" | "settings";
const rs = (n: number | null | undefined) => (n == null ? "—" : "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
const DOT: Partial<Record<DraftStatus, string>> = {
  ready: "bg-emerald-400", needs_review: "bg-amber-400", approved: "bg-sky-400", posting: "bg-sky-400", posted: "bg-brand-500", failed: "bg-rose-500",
};
const TALLY_WORD: Partial<Record<DraftStatus, string>> = { approved: "waiting", posting: "sending", posted: "in Tally", failed: "Tally said no" };
const typing = () => { const t = document.activeElement?.tagName; return t === "INPUT" || t === "TEXTAREA" || t === "SELECT"; };

export default function AiAccounts() {
  const { isManager } = useAuth();
  const meta = useAcctMeta();
  const ok = !!meta.data?.can_use;
  const sum = useAcctSummary(ok);
  const [view, setView] = useState<"todo" | "done">("todo");
  const [sel, setSel] = useState<number | null>(null);
  const [setup, setSetup] = useState<SetupTab | null>(null);
  const inbox = useDrafts("inbox", ok);
  const done = useDrafts("approved", ok && view === "done");
  const list = useMemo(() => (view === "todo" ? inbox.data : done.data) ?? [], [view, inbox.data, done.data]);

  // the desk always shows something: when the open order leaves the list (approved / rejected), the next one opens
  useEffect(() => {
    if (!list.length) { if (sel != null && view === "todo" && !inbox.isFetching) setSel(null); return; }
    if (sel == null || !list.some((d) => d.id === sel)) setSel(list[0].id);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps

  // J / K to move through the queue
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typing() || setup || e.ctrlKey || e.metaKey || e.altKey) return;
      const i = list.findIndex((d) => d.id === sel);
      if (e.key === "j" && i < list.length - 1) setSel(list[i + 1].id);
      if (e.key === "k" && i > 0) setSel(list[i - 1].id);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [list, sel, setup]);

  if (meta.isLoading) return <div className="grid place-items-center py-20"><Spinner /></div>;
  if (!ok)
    return (
      <div>
        <PageHeader title="AI Accounts" />
        <div className="card"><EmptyState icon={<BookOpenCheck className="size-7" />} title="Ask your manager for access" /></div>
      </div>
    );
  const s = sum.data;
  const noItems = (meta.data?.items ?? 0) === 0;
  return (
    <div>
      <PageHeader
        title="AI Accounts"
        actions={<><TallyPill onClick={() => setSetup("tally")} /><button className="btn-outline" onClick={() => setSetup("items")}><Settings className="size-4" /> Setup</button></>}
      />
      {s && (
        <div className="-mt-3 mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-stone-500">
          <span><b className="text-stone-800">{s.approved_today}</b> approved today{s.approved_today_value ? ` · ${inr(s.approved_today_value)}` : ""}</span>
          <span><b className="text-stone-800">{s.waiting_for_tally}</b> waiting for Tally</span>
          {s.in_tally_today > 0 && <span><b className="text-stone-800">{s.in_tally_today}</b> in Tally today</span>}
          {s.tally_failed > 0 && <button className="font-semibold text-rose-600 hover:underline" onClick={() => setView("done")}>{s.tally_failed} turned down by Tally</button>}
        </div>
      )}

      {noItems ? (
        <div className="card mb-4 flex flex-wrap items-center gap-4 border-amber-200 bg-amber-50/60 p-5">
          <span className="grid size-11 place-items-center rounded-2xl bg-amber-100 text-amber-700"><Package className="size-5" /></span>
          <p className="min-w-0 flex-1 text-sm font-semibold text-stone-800">Add your items and customers first</p>
          <button className="btn-primary" onClick={() => setSetup("items")}><Upload className="size-4" /> Import items</button>
        </div>
      ) : (
        <PasteBar onCreated={(id) => { setView("todo"); setSel(id); }} />
      )}

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <Queue view={view} setView={setView} rows={list} loading={view === "todo" ? inbox.isLoading : done.isLoading} sel={sel} onSel={setSel} />
        {sel != null ? <Desk key={sel} id={sel} /> : (
          <div className="card">
            <EmptyState icon={view === "todo" ? <CheckCircle2 className="size-7" /> : <History className="size-7" />}
              title={view === "todo" ? "No orders waiting" : "Nothing approved yet"}
/>
          </div>
        )}
      </div>

      {setup && <SetupDrawer tab={setup} onTab={setSetup} onClose={() => setSetup(null)} isManager={isManager} settings={meta.data?.settings} />}
    </div>
  );
}

// ================================================================ paste bar
function PasteBar({ onCreated }: { onCreated: (id: number) => void }) {
  const [text, setText] = useState("");
  const [party, setParty] = useState<number | null>(null);
  const [focus, setFocus] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const act = useAcctAction();
  const big = focus || text.length > 0;
  const go = () => {
    if (text.trim().length < 2 || act.isPending) return;
    act.mutate({ method: "post", url: "/api/accounts/drafts", body: { text, party_id: party } }, {
      onSuccess: (d: DraftFull) => {
        toast.success(`${d.code} created`);
        setText(""); setParty(null); box.current?.blur(); setFocus(false); onCreated(d.id);
      },
      onError: (e) => toast.error(errorMessage(e)),
    });
  };
  return (
    <div className={cn("card mb-4 p-3 transition", big && "ring-2 ring-brand-200")}>
      <div className="flex items-start gap-3">
        <span className="mt-1 grid size-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"><MessageSquareText className="size-4" /></span>
        <textarea
          ref={box}
          className={cn("min-h-10 flex-1 resize-none bg-transparent py-2 text-sm outline-none placeholder:text-stone-400", big && "min-h-24 font-mono text-[13px]")}
          placeholder="Paste the order here"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } }}
        />
      </div>
      {big && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-stone-100 pt-3">
          <div className="w-64"><PartyPicker value={party} onChange={setParty} placeholder="Customer (optional)" /></div>
          <button className="btn-primary" disabled={text.trim().length < 2 || act.isPending} onMouseDown={(e) => e.preventDefault()} onClick={go}>
            {act.isPending && <Spinner className="size-4" />} Create bill
          </button>
        </div>
      )}
    </div>
  );
}

function PartyPicker({ value, onChange, className, placeholder = "— Pick a customer —" }: { value: number | null; onChange: (id: number | null) => void; className?: string; placeholder?: string }) {
  const parties = useAcctParties();
  return (
    <select className={cn("input py-2", className)} value={value ?? ""} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {(parties.data ?? []).filter((p) => p.kind === "customer").map((p) => (
        <option key={p.id} value={p.id}>{p.name}{p.city ? ` · ${p.city}` : ""}</option>
      ))}
    </select>
  );
}

// ================================================================ queue
function Queue({ view, setView, rows, loading, sel, onSel }: { view: "todo" | "done"; setView: (v: "todo" | "done") => void; rows: Draft[]; loading: boolean; sel: number | null; onSel: (id: number) => void }) {
  const need = rows.filter((d) => d.status === "needs_review");
  const ready = rows.filter((d) => d.status === "ready");
  const Item = ({ d }: { d: Draft }) => {
    const qs = d.needs + d.flags.filter((f) => f.code !== "stock").length;
    return (
      <button onClick={() => onSel(d.id)} className={cn("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition",
        d.id === sel ? "bg-qorvex text-white shadow-md" : "hover:bg-stone-100")}>
        <span className={cn("size-2.5 shrink-0 rounded-full", DOT[d.status] ?? "bg-sky-400", d.status === "posting" && "animate-pulse")} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 truncate text-sm font-semibold">
            {d.source === "whatsapp" && <MessageCircle className={cn("size-3.5 shrink-0", d.id === sel ? "text-emerald-300" : "text-emerald-600")} aria-label="WhatsApp" />}
            <span className="truncate">{d.party?.name ?? d.party_text ?? "Unknown customer"}</span>
          </span>
          <span className={cn("block truncate text-[11px]", d.id === sel ? "text-white/60" : "text-stone-400")}>
            {view === "done" ? `${d.code} · ${TALLY_WORD[d.status] ?? relTime(d.approved_at)}` : d.status === "ready" ? `${d.code} · ready` : `${d.code} · ${qs} to check`}
          </span>
        </span>
        <span className="text-sm font-bold">{inr(d.total)}</span>
      </button>
    );
  };
  return (
    <div className="card h-fit p-2 lg:sticky lg:top-4">
      <div className="mb-2 grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1">
        {(["todo", "done"] as const).map((v) => (
          <button key={v} onClick={() => setView(v)} className={cn("rounded-lg py-1.5 text-xs font-bold transition", view === v ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800")}>
            {v === "todo" ? <><Inbox className="mr-1 inline size-3.5" />To do{view === "todo" && rows.length ? ` (${rows.length})` : ""}</> : <><Check className="mr-1 inline size-3.5" />Approved</>}
          </button>
        ))}
      </div>
      {loading ? <div className="grid place-items-center py-8"><Spinner /></div> : !rows.length ? (
        <p className="px-3 py-6 text-center text-xs text-stone-400">{view === "todo" ? "No orders waiting" : "Nothing yet"}</p>
      ) : view === "done" ? (
        <div className="max-h-[65vh] space-y-0.5 overflow-y-auto">{rows.map((d) => <Item key={d.id} d={d} />)}</div>
      ) : (
        <div className="max-h-[65vh] space-y-3 overflow-y-auto">
          {need.length > 0 && <div><p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-amber-700">Needs you · {need.length}</p><div className="space-y-0.5">{need.map((d) => <Item key={d.id} d={d} />)}</div></div>}
          {ready.length > 0 && <div><p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">Ready · {ready.length}</p><div className="space-y-0.5">{ready.map((d) => <Item key={d.id} d={d} />)}</div></div>}
        </div>
      )}
    </div>
  );
}

// ================================================================ the desk: message ↔ bill, AI questions, approve
interface Question { key: string; tone: "amber" | "rose"; text: ReactNode; body: ReactNode }

function Desk({ id }: { id: number }) {
  const q = useDraft(id);
  const d = q.data;
  const open = d?.status === "ready" || d?.status === "needs_review";
  const items = useAcctItems("", !!open);
  const act = useAcctAction();
  const [acks, setAcks] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const all = items.data ?? [];

  if (!d) return <div className="card grid place-items-center py-20"><Spinner /></div>;

  const url = `/api/accounts/drafts/${d.id}`;
  const fail = (e: unknown) => toast.error(errorMessage(e));
  // every existing line is sent; item_id only for the line staff answered about (that marks it sure and teaches the AI)
  const sendLines = (fn: (l: DraftLine) => Record<string, unknown> | null) =>
    act.mutate({ method: "patch", url, body: { lines: d.lines.map((l) => { const c = fn(l); return c === null ? null : { id: l.id, item_id: null, qty: null, rate: null, ...c }; }).filter(Boolean) } }, { onError: fail });
  const pick = (lid: string, item_id: number) => sendLines((l) => (l.id === lid ? { item_id } : {}));
  const setQty = (lid: string, qty: number) => sendLines((l) => (l.id === lid ? { qty } : {}));
  const setRate = (lid: string, rate: number) => sendLines((l) => (l.id === lid ? { rate } : {}));
  const remove = (lid: string) => sendLines((l) => (l.id === lid ? null : {}));
  const addItem = (item_id: number) =>
    act.mutate({ method: "patch", url, body: { lines: [...d.lines.map((l) => ({ id: l.id })), { item_id, qty: 1 }] } }, { onError: fail });
  const setParty = (party_id: number) => act.mutate({ method: "patch", url, body: { party_id } }, { onError: fail });
  const ack = (k: string) => setAcks((s) => new Set(s).add(k));
  const reject = (why: string) =>
    act.mutate({ method: "post", url: `${url}/reject`, body: { reason: why } }, { onSuccess: () => toast.success(`${d.code} rejected`), onError: fail });
  const approve = () =>
    act.mutate({ method: "post", url: `${url}/approve`, body: { acknowledge: true } }, { onSuccess: () => toast.success(`${d.code} approved · next order`), onError: fail });

  // ---- the AI's questions
  const qs: Question[] = [];
  if (open) {
    const pf = d.flags.find((f) => f.code === "party");
    if (pf && !d.party)
      qs.push({ key: "party", tone: "amber", text: <>Who sent this order?{d.party_text && <span className="text-stone-500"> The message says "{d.party_text}".</span>}</>,
        body: <div className="w-72"><PartyPicker value={null} onChange={(v) => v && setParty(v)} /></div> });
    else if (pf && d.party)
      qs.push({ key: "party", tone: "amber", text: <>Is this order from <b>{d.party.name}</b>?{d.party_text && <span className="text-stone-500"> The message says "{d.party_text}".</span>}</>,
        body: <><Ans primary onClick={() => setParty(d.party!.id)}>Yes, {d.party.name}</Ans><div className="w-60"><PartyPicker value={null} onChange={(v) => v && setParty(v)} placeholder="No, someone else…" /></div></> });
    d.lines.forEach((l, i) => {
      const n = i + 1;
      const other = (label = "Other item…") => <ItemSelect items={all} onPick={(v) => pick(l.id, v)} label={label} />;
      if (!l.item_id && l.options.length)
        qs.push({ key: l.id + "i", tone: "amber", text: <><Num n={n} />Dealer wrote <b>"{l.text}"</b>. Which item?</>,
          body: <>{l.options.slice(0, 3).map((o) => <Ans key={o.item_id} onClick={() => pick(l.id, o.item_id)}>{o.name}</Ans>)}{other()}</> });
      else if (!l.item_id)
        qs.push({ key: l.id + "i", tone: "rose", text: <><Num n={n} /><b>"{l.text}"</b> isn't in your items.</>,
          body: <><Ans onClick={() => remove(l.id)}><Trash2 className="size-3.5" /> Remove this line</Ans>{other("It's actually…")}</> });
      else if (!l.sure)
        qs.push({ key: l.id + "i", tone: "amber", text: <><Num n={n} /><b>"{l.text}"</b> means <b>{l.item_name}</b>?</>,
          body: <><Ans primary onClick={() => pick(l.id, l.item_id!)}><Check className="size-3.5" /> Yes</Ans>
            {l.options.filter((o) => o.item_id !== l.item_id).slice(0, 2).map((o) => <Ans key={o.item_id} onClick={() => pick(l.id, o.item_id)}>{o.name}</Ans>)}{other("No, it's…")}</> });
      if (l.item_id && !l.qty)
        qs.push({ key: l.id + "q", tone: "amber", text: <><Num n={n} />How many <b>{l.item_name}</b>?</>, body: <NumAnswer unit={l.unit ?? ""} onSave={(v) => setQty(l.id, v)} /> });
      else if (l.item_id && l.issue === "No rate for this item")
        qs.push({ key: l.id + "r", tone: "amber", text: <><Num n={n} />No rate saved for <b>{l.item_name}</b>. What rate?</>, body: <NumAnswer unit="₹" onSave={(v) => setRate(l.id, v)} /> });
      else if (l.issue?.startsWith("Only ") && !acks.has("stock:" + l.id)) {
        const m = l.issue.match(/Only ([\d.]+)/);
        const have = m ? Number(m[1]) : 0;
        qs.push({ key: l.id + "s", tone: "rose", text: <><Num n={n} />Only <b>{have} {l.unit}</b> of {l.item_name} in stock, order is <b>{l.qty}</b>.</>,
          body: <>{have > 0 && <Ans primary onClick={() => setQty(l.id, have)}>Make it {have}</Ans>}<Ans onClick={() => ack("stock:" + l.id)}>Keep {l.qty}</Ans></> });
      }
    });
    const cf = d.flags.find((f) => f.code === "credit");
    if (cf && !acks.has("credit")) qs.push({ key: "credit", tone: "rose", text: <>{cf.text}.</>, body: <><Ans onClick={() => ack("credit")}>OK, allow it</Ans><Ans onClick={() => reject("Over credit limit")}>Hold the order</Ans></> });
    const df = d.flags.find((f) => f.code === "duplicate");
    if (df && !acks.has("duplicate")) qs.push({ key: "dup", tone: "rose", text: <>{df.text}.</>, body: <><Ans onClick={() => ack("duplicate")}>Not a repeat</Ans><Ans onClick={() => reject("Duplicate order")}>Reject as duplicate</Ans></> });
    if (d.flags.some((f) => f.code === "empty")) qs.push({ key: "empty", tone: "rose", text: <>No items found in this message.</>, body: <Ans onClick={() => reject("No items in the message")}>Reject</Ans> });
  }

  return (
    <div className="card overflow-hidden">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold text-stone-900">{d.party?.name ?? "Unknown customer"}</p>
          <p className="text-xs text-stone-500">{d.code} · {SOURCE_LABEL[d.source] ?? d.source}{d.sender ? ` ${d.sender}` : ""} · {relTime(d.created_at)}
            {d.party && (d.party.city || d.party.credit_limit) ? ` · ${[d.party.city, d.party.credit_limit ? `owes ${inr(d.party.outstanding)} / ${inr(d.party.credit_limit)}` : ""].filter(Boolean).join(" · ")}` : ""}</p>
        </div>
        <StatusChip d={d} questions={qs.length} />
      </div>

      {/* questions + the one action */}
      {open && (
        <div className="border-b border-stone-100 bg-stone-50/60 px-5 py-4">
          {qs.length > 0 && (
            <div className="mb-4 space-y-2.5">
              {qs.map((x) => (
                <div key={x.key} className={cn("rounded-2xl bg-white p-3.5 ring-1", x.tone === "rose" ? "ring-rose-200" : "ring-amber-200")}>
                  <p className="text-sm text-stone-800">{x.text}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">{x.body}</div>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!rejecting ? (
              <>
                <button className="mr-auto text-xs font-semibold text-stone-400 hover:text-rose-600" onClick={() => setRejecting(true)}>Reject order</button>
                <button className={cn("btn px-6 py-3 text-base", qs.length ? "bg-stone-200 text-stone-500" : "bg-emerald-600 text-white shadow-lg shadow-emerald-600/30 hover:bg-emerald-700")}
                  disabled={qs.length > 0 || act.isPending} onClick={approve}>
                  {act.isPending ? <Spinner className="size-4" /> : <Check className="size-5" />}
                  {qs.length ? `Check ${qs.length} item${qs.length === 1 ? "" : "s"} above` : <>Approve {rs(d.total)} <ArrowRight className="size-4" /></>}
                </button>
              </>
            ) : (
              <>
                <input className="input max-w-sm" autoFocus placeholder="Why? (dealer cancelled, wrong order…)" value={reason} onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && reason.trim().length > 1 && reject(reason)} />
                <button className="btn-ghost" onClick={() => setRejecting(false)}>Cancel</button>
                <button className="btn bg-rose-600 text-white hover:bg-rose-700" disabled={reason.trim().length < 2} onClick={() => reject(reason)}>Reject</button>
              </>
            )}
          </div>
        </div>
      )}
      {/* message ↔ bill */}
      <div className="grid md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)]">
        <Message d={d} />
        <Bill d={d} open={!!open} all={all} onQty={setQty} onRate={setRate} onRemove={remove} onAdd={addItem} busy={act.isPending} />
      </div>

      {!open && (
        <div className="border-t border-stone-100 bg-stone-50/60 px-5 py-3 text-sm text-stone-600">
          {d.approved_by && <p><Check className="mr-1 inline size-4 text-emerald-600" />Approved by <b>{d.approved_by}</b> · {dateTime(d.approved_at)}
            {d.status === "approved" && " · waiting for Tally"}{d.status === "posting" && " · sending to Tally"}
            {d.status === "posted" && <> · <b className="text-brand-700">in Tally</b>{d.tally_voucher_no && ` as voucher ${d.tally_voucher_no}`}{d.posted_at && ` · ${dateTime(d.posted_at)}`}</>}</p>}
          {d.approved_by && d.confirm_status && <Confirmation d={d} />}
          {d.status === "failed" && (
            <div className="mt-2 flex flex-wrap items-center gap-3 rounded-xl bg-rose-50 px-4 py-3 ring-1 ring-rose-200">
              <p className="min-w-0 flex-1 text-rose-800"><b>Tally said:</b> {d.error}</p>
              <button className="btn-primary py-1.5 text-xs" disabled={act.isPending}
                onClick={() => act.mutate({ method: "post", url: `/api/accounts/tally/drafts/${d.id}/retry` }, { onSuccess: () => toast.success("Sending to Tally again"), onError: (e) => toast.error(errorMessage(e)) })}>
                <RotateCcw className="size-3.5" /> Send again
              </button>
            </div>
          )}
          {d.reject_reason && <p><X className="mr-1 inline size-4 text-rose-600" />Rejected: {d.reject_reason}</p>}
        </div>
      )}
      <details className="border-t border-stone-100 px-5 py-2.5 text-xs text-stone-500">
        <summary className="cursor-pointer font-semibold">History ({d.history.length})</summary>
        <ul className="mt-2 space-y-1 pb-1">
          {d.history.map((h, i) => (
            <li key={i}><span className="text-stone-400">{dateTime(h.at)}</span> · <b className="text-stone-700">{ACTION_LABEL[h.action] ?? h.action}</b>{h.user ? ` by ${h.user}` : ""}
              {Array.isArray(h.detail?.changes) && (h.detail.changes as string[]).length > 0 && `: ${(h.detail.changes as string[]).join(", ")}`}
              {typeof h.detail?.reason === "string" && `: ${h.detail.reason}`}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function StatusChip({ d, questions }: { d: DraftFull; questions: number }) {
  if (d.status === "approved") return <Chip cls="bg-sky-50 text-sky-700 ring-sky-200"><Check className="size-3.5" />Approved</Chip>;
  if (d.status === "posted") return <Chip cls="bg-brand-50 text-brand-700 ring-brand-200"><Check className="size-3.5" />In Tally</Chip>;
  if (d.status === "rejected") return <Chip cls="bg-stone-100 text-stone-600 ring-stone-200">Rejected</Chip>;
  if (d.status === "posting") return <Chip cls="bg-sky-50 text-sky-700 ring-sky-200"><RefreshCw className="size-3.5 animate-spin" />Sending</Chip>;
  if (d.status === "failed") return <Chip cls="bg-rose-50 text-rose-700 ring-rose-200">Tally said no</Chip>;
  return questions ? <Chip cls="bg-amber-50 text-amber-800 ring-amber-200"><HelpCircle className="size-3.5" />{questions} to check</Chip>
    : <Chip cls="bg-emerald-50 text-emerald-700 ring-emerald-200"><CheckCircle2 className="size-3.5" />Ready</Chip>;
}
const Chip = ({ cls, children }: { cls: string; children: ReactNode }) => <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ring-1", cls)}>{children}</span>;
const Num = ({ n }: { n: number }) => <span className="mr-1.5 inline-grid size-5 place-items-center rounded-full bg-stone-800 align-[1px] text-[10px] font-bold text-white">{n}</span>;

function Ans({ children, onClick, primary }: { children: ReactNode; onClick: () => void; primary?: boolean }) {
  return (
    <button onClick={onClick} className={cn("key3d inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold ring-1",
      primary ? "bg-qorvex text-white ring-transparent" : "bg-white text-stone-700 ring-stone-200 hover:bg-brand-50 hover:text-brand-800 hover:ring-brand-200")}>
      {children}
    </button>
  );
}

function ItemSelect({ items, onPick, label }: { items: AcctItem[]; onPick: (id: number) => void; label: string }) {
  return (
    <select className="input w-auto max-w-56 py-2 text-sm" value="" onChange={(e) => e.target.value && onPick(Number(e.target.value))}>
      <option value="">{label}</option>
      {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </select>
  );
}

function NumAnswer({ unit, onSave }: { unit: string; onSave: (v: number) => void }) {
  const [v, setV] = useState("");
  const ok = Number(v) > 0;
  return (
    <div className="flex items-center gap-2">
      <input className="input w-28 py-2" inputMode="decimal" autoFocus value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))}
        onKeyDown={(e) => e.key === "Enter" && ok && onSave(Number(v))} placeholder={unit} />
      <Ans primary onClick={() => ok && onSave(Number(v))}>Save</Ans>
    </div>
  );
}

/** The dealer's message as a chat bubble; each line that became a bill line gets the same number badge. */
function Message({ d }: { d: DraftFull }) {
  const marks = useMemo(() => {
    const used = new Set<number>();
    return d.raw_text.split(/\r?\n/).map((raw) => {
      const low = raw.toLowerCase().replace(/(\d)\s*("|”|'')/g, "$1 inch");
      const i = d.lines.findIndex((l, j) => !used.has(j) && l.text.split(" ").filter((w) => w.length > 1).every((w) => low.includes(w)));
      if (i >= 0) used.add(i);
      return { raw, n: i >= 0 ? i + 1 : null };
    });
  }, [d.raw_text, d.lines]);
  return (
    <div className="border-b border-stone-100 bg-[#efeae2]/60 p-5 md:border-r md:border-b-0">
      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-stone-500">
        {d.source === "whatsapp" ? <><MessageCircle className="size-3.5 text-emerald-600" />WhatsApp{d.sender && <span className="font-semibold normal-case tracking-normal text-stone-400">· +{d.sender}</span>}</> : "Order"}
      </p>
      <div className="relative max-w-full rounded-2xl rounded-tl-sm bg-white p-3.5 text-sm leading-relaxed text-stone-800 shadow-sm">
        {marks.map((m, i) => (
          <p key={i} className={cn("min-h-[1.4em] break-words", m.n && "rounded-md bg-emerald-50/80 -mx-1 px-1")}>
            {m.n && <Num n={m.n} />}{m.raw}
          </p>
        ))}
        <p className="mt-1.5 text-right text-[10px] text-stone-400">{dateTime(d.created_at)}</p>
      </div>
      {d.narration && <p className="mt-3 text-xs text-stone-600"><b>Note:</b> {d.narration}</p>}
    </div>
  );
}

/** The bill the AI made. Quantity and rate are click-to-edit; nothing else needs a button. */
function Bill({ d, open, all, onQty, onRate, onRemove, onAdd, busy }: {
  d: DraftFull; open: boolean; all: AcctItem[]; busy: boolean;
  onQty: (id: string, v: number) => void; onRate: (id: string, v: number) => void; onRemove: (id: string) => void; onAdd: (itemId: number) => void;
}) {
  return (
    <div className={cn("p-5", busy && "opacity-70")}>
      <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-stone-500">Bill</p>
      <div className="divide-y divide-dashed divide-stone-200">
        {d.lines.map((l, i) => (
          <div key={l.id} className="group flex items-start gap-2 py-2.5">
            <Num n={i + 1} />
            <div className="min-w-0 flex-1">
              {l.item_id ? <p className={cn("truncate text-sm font-semibold", l.sure ? "text-stone-900" : "text-amber-700")}>{l.item_name}</p>
                : <p className="truncate text-sm italic text-rose-600">"{l.text}": not matched</p>}
              <p className="text-xs text-stone-500">
                <EditNum value={l.qty} edit={open} onSave={(v) => onQty(l.id, v)} /> {l.unit ?? ""} × <EditNum value={l.rate} edit={open && !!l.item_id} money onSave={(v) => onRate(l.id, v)} />
                {l.gst_rate != null && <span className="text-stone-400"> · GST {l.gst_rate}%</span>}
                {l.rate_set && <span className="text-sky-700"> · rate changed</span>}
              </p>
            </div>
            <p className="pt-0.5 text-sm font-semibold tabular-nums text-stone-800">{l.amount ? rs(l.amount) : "—"}</p>
            {open && <button className="rounded-md p-1 text-stone-300 opacity-0 transition group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-600" aria-label="Remove line" onClick={() => onRemove(l.id)}><X className="size-3.5" /></button>}
          </div>
        ))}
      </div>
      {open && (
        <select className="mt-1 w-full rounded-lg border border-dashed border-stone-300 bg-transparent px-2 py-1.5 text-xs text-stone-500 hover:border-brand-300" value=""
          onChange={(e) => e.target.value && onAdd(Number(e.target.value))}>
          <option value="">+ Add item</option>
          {all.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      )}
      <div className="mt-4 space-y-1 border-t-2 border-stone-800 pt-3 text-sm tabular-nums">
        <Row k="Taxable value" v={rs(d.subtotal)} />
        {d.gst_mode === "igst" ? <Row k="IGST (other state)" v={rs(d.igst)} /> : <><Row k="CGST" v={rs(d.cgst)} /><Row k="SGST" v={rs(d.sgst)} /></>}
        <Row k="Total" v={rs(d.total)} strong />
      </div>
    </div>
  );
}

function EditNum({ value, edit, money, onSave }: { value: number | null; edit: boolean; money?: boolean; onSave: (v: number) => void }) {
  const [on, setOn] = useState(false);
  const [v, setV] = useState("");
  const shown = value == null ? "?" : money ? rs(value) : value.toLocaleString("en-IN");
  if (!edit) return <b className="text-stone-700">{shown}</b>;
  if (!on) return <button className="rounded px-0.5 font-bold text-stone-700 underline decoration-stone-300 decoration-dotted underline-offset-2 hover:bg-brand-50 hover:text-brand-800" title="Click to change" onClick={() => { setV(value?.toString() ?? ""); setOn(true); }}>{shown}</button>;
  const save = () => { setOn(false); const n = Number(v); if (v !== "" && n >= 0 && n !== value) onSave(n); };
  return <input className="w-20 rounded border border-brand-300 px-1 py-0.5 text-xs" autoFocus inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setOn(false); }} />;
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return <div className={cn("flex justify-between gap-6", strong ? "pt-1 text-lg font-bold text-stone-900" : "text-stone-600")}><span>{k}</span><span>{v}</span></div>;
}

// ================================================================ setup drawer (items, parties, memory, settings)
function SetupDrawer({ tab, onTab, onClose, isManager, settings }: { tab: SetupTab; onTab: (t: SetupTab) => void; onClose: () => void; isManager: boolean; settings?: AcctSettings }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("[role=dialog]") && onClose();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  const tabs: [SetupTab, ReactNode, string][] = [
    ["tally", <Cable className="size-4" />, "Tally"],
    ["items", <Package className="size-4" />, "Items"],
    ["parties", <Users className="size-4" />, "Parties"],
    ["memory", <History className="size-4" />, "Saved matches"],
    ...(isManager ? [["settings", <Settings className="size-4" />, "Settings"] as [SetupTab, ReactNode, string]] : []),
  ];
  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-5xl flex-col bg-paper shadow-2xl animate-fade-in">
        <div className="flex items-center gap-3 border-b border-stone-200 bg-white px-6 py-4">
          <Settings className="size-5 text-brand-700" />
          <h2 className="text-lg font-bold text-stone-900">Setup</h2>
          <button className="ml-auto rounded-lg p-2 text-stone-400 hover:bg-stone-100" aria-label="Close" onClick={onClose}><X className="size-5" /></button>
        </div>
        <div className="flex gap-1 border-b border-stone-200 bg-white px-4">
          {tabs.map(([k, icon, label]) => (
            <button key={k} onClick={() => onTab(k)} className={cn("flex items-center gap-1.5 border-b-2 px-4 py-3 text-sm font-semibold transition",
              tab === k ? "border-brand-600 text-brand-800" : "border-transparent text-stone-500 hover:text-stone-800")}>{icon}{label}<ChevronRight className={cn("size-3 transition", tab === k ? "opacity-100" : "opacity-0")} /></button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-6">
          {tab === "tally" && <TallyTab isManager={isManager} />}
          {tab === "items" && <ItemsTab />}
          {tab === "parties" && <PartiesTab />}
          {tab === "memory" && <MemoryTab />}
          {tab === "settings" && isManager && settings && <SettingsTab initial={settings} />}
        </div>
      </aside>
    </div>
  );
}

// ================================================================ masters
function ImportButton({ kind }: { kind: "items" | "parties" }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ created: number; updated: number; errors: { row: number; error: string }[]; error_count: number } | null>(null);
  const qc = useQueryClient();
  const up = async (f: File) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const r = (await api.post(`/api/accounts/import/${kind}`, fd)).data;
      setRes(r);
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success(`${r.created} added, ${r.updated} updated`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  };
  return (
    <>
      <button className="btn-ghost" onClick={() => downloadAcctTemplate(kind)}><Download className="size-4" /> Template</button>
      <button className="btn-outline" disabled={busy} onClick={() => ref.current?.click()}>{busy ? <Spinner className="size-4" /> : <Upload className="size-4" />} Import Excel</button>
      <input ref={ref} type="file" accept=".xlsx,.csv" hidden onChange={(e) => e.target.files?.[0] && up(e.target.files[0])} />
      {res && <ImportResultModal res={res} onClose={() => { setRes(null); window.dispatchEvent(new Event("acct-refresh")); }} />}
    </>
  );
}

function ImportResultModal({ res, onClose }: { res: { created: number; updated: number; errors: { row: number; error: string }[]; error_count: number }; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title="Import finished">
      <p className="text-sm"><b>{res.created}</b> added · <b>{res.updated}</b> updated · <b className={res.error_count ? "text-rose-600" : ""}>{res.error_count}</b> skipped</p>
      {res.errors.length > 0 && (
        <ul className="mt-3 max-h-64 space-y-1 overflow-auto rounded-xl bg-rose-50 p-3 text-xs text-rose-800">
          {res.errors.map((e, i) => <li key={i}>Row {e.row}: {e.error}</li>)}
        </ul>
      )}
      <div className="mt-4 flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
}

function useRefetchOnImport(refetch: () => void) {
  useEffect(() => {
    window.addEventListener("acct-refresh", refetch);
    return () => window.removeEventListener("acct-refresh", refetch);
  }, [refetch]);
}

function ItemsTab() {
  const [q, setQ] = useState("");
  const items = useAcctItems(q);
  useRefetchOnImport(items.refetch);
  const [edit, setEdit] = useState<AcctItem | "new" | null>(null);
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 p-3">
        <input className="input max-w-xs" placeholder="Search items" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-xs text-stone-400">{items.data?.length ?? 0} items</span>
        <div className="ml-auto flex flex-wrap gap-2"><ImportButton kind="items" /><button className="btn-primary" onClick={() => setEdit("new")}><Plus className="size-4" /> Item</button></div>
      </div>
      {items.data?.length === 0 ? <EmptyState icon={<Package className="size-7" />} title="No items yet" /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-[11px] font-bold uppercase tracking-wide text-stone-500"><tr><th className="px-4 py-2">Item</th><th className="px-4 py-2">Unit</th><th className="px-4 py-2 text-right">Rate</th><th className="px-4 py-2 text-right">GST</th><th className="px-4 py-2">HSN</th><th className="px-4 py-2 text-right">Stock</th><th /></tr></thead>
            <tbody className="divide-y divide-stone-100">
              {(items.data ?? []).map((i) => (
                <tr key={i.id} className="hover:bg-stone-50/60">
                  <td className="px-4 py-2"><p className="font-medium text-stone-800">{i.name}</p>{i.aliases.length > 0 && <p className="text-[11px] text-stone-400">also: {i.aliases.join(", ")}</p>}</td>
                  <td className="px-4 py-2">{i.unit}</td><td className="px-4 py-2 text-right">{rs(i.rate)}</td><td className="px-4 py-2 text-right">{i.gst_rate}%</td>
                  <td className="px-4 py-2 text-stone-500">{i.hsn ?? "—"}</td><td className="px-4 py-2 text-right">{i.stock_qty ?? "—"}</td>
                  <td className="px-2"><button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Edit" onClick={() => setEdit(i)}><Pencil className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ItemModal item={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ItemModal({ item, onClose }: { item: AcctItem | null; onClose: () => void }) {
  const [f, setF] = useState({ name: item?.name ?? "", aliases: item?.aliases.join(", ") ?? "", code: item?.code ?? "", unit: item?.unit ?? "Nos", rate: item?.rate?.toString() ?? "",
    gst_rate: item?.gst_rate?.toString() ?? "18", hsn: item?.hsn ?? "", stock_qty: item?.stock_qty?.toString() ?? "", group: item?.group ?? "" });
  const act = useAcctAction();
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const save = () =>
    act.mutate({ method: item ? "put" : "post", url: item ? `/api/accounts/items/${item.id}` : "/api/accounts/items",
      body: { ...f, aliases: f.aliases.split(",").map((s) => s.trim()).filter(Boolean), code: f.code || null, hsn: f.hsn || null, group: f.group || null,
        rate: num(f.rate), gst_rate: Number(f.gst_rate || 0), stock_qty: num(f.stock_qty), active: true } }, {
      onSuccess: () => { toast.success("Saved"); onClose(); },
      onError: (e) => toast.error(errorMessage(e)),
    });
  const F = (k: keyof typeof f, label: string, cls = "") => (
    <div className={cls}><label className="label">{label}</label><input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>
  );
  return (
    <Modal open onClose={onClose} title={item ? "Edit item" : "New item"}>
      <div className="grid grid-cols-2 gap-3">
        {F("name", "Name (as in Tally)", "col-span-2")}
        {F("aliases", "Other names dealers use (comma separated)", "col-span-2")}
        {F("unit", "Unit")}{F("rate", "Rate ₹")}{F("gst_rate", "GST %")}{F("hsn", "HSN")}{F("stock_qty", "Stock")}{F("code", "Code")}
      </div>
      <div className="mt-5 flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.name.trim() || act.isPending} onClick={save}>Save</button></div>
    </Modal>
  );
}

function PartiesTab() {
  const [q, setQ] = useState("");
  const parties = useAcctParties(q);
  useRefetchOnImport(parties.refetch);
  const [edit, setEdit] = useState<AcctParty | "new" | null>(null);
  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 p-3">
        <input className="input max-w-xs" placeholder="Search name, phone, city" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-xs text-stone-400">{parties.data?.length ?? 0} parties</span>
        <div className="ml-auto flex flex-wrap gap-2"><ImportButton kind="parties" /><button className="btn-primary" onClick={() => setEdit("new")}><Plus className="size-4" /> Party</button></div>
      </div>
      {parties.data?.length === 0 ? <EmptyState icon={<Users className="size-7" />} title="No parties yet" /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-[11px] font-bold uppercase tracking-wide text-stone-500"><tr><th className="px-4 py-2">Party</th><th className="px-4 py-2">Phone</th><th className="px-4 py-2">GSTIN</th><th className="px-4 py-2">State</th><th className="px-4 py-2 text-right">Outstanding</th><th className="px-4 py-2 text-right">Credit limit</th><th /></tr></thead>
            <tbody className="divide-y divide-stone-100">
              {(parties.data ?? []).map((p) => (
                <tr key={p.id} className="hover:bg-stone-50/60">
                  <td className="px-4 py-2"><p className="font-medium text-stone-800">{p.name}</p><p className="text-[11px] text-stone-400">{p.kind === "supplier" ? "Supplier" : "Customer"}{p.city ? ` · ${p.city}` : ""}</p></td>
                  <td className="px-4 py-2">{p.phone ?? <span className="text-amber-600">add for WhatsApp</span>}</td><td className="px-4 py-2 font-mono text-xs">{p.gstin ?? "—"}</td><td className="px-4 py-2">{p.state ?? "—"}</td>
                  <td className={cn("px-4 py-2 text-right", p.credit_limit && p.outstanding > p.credit_limit * 0.9 && "font-semibold text-rose-600")}>{rs(p.outstanding)}</td>
                  <td className="px-4 py-2 text-right">{rs(p.credit_limit)}</td>
                  <td className="px-2"><button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Edit" onClick={() => setEdit(p)}><Pencil className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <PartyModal party={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PartyModal({ party, onClose }: { party: AcctParty | null; onClose: () => void }) {
  const [f, setF] = useState({ name: party?.name ?? "", kind: party?.kind ?? "customer", phone: party?.phone ?? "", email: party?.email ?? "", gstin: party?.gstin ?? "",
    state: party?.state ?? "", city: party?.city ?? "", credit_limit: party?.credit_limit?.toString() ?? "", credit_days: party?.credit_days?.toString() ?? "", outstanding: party?.outstanding?.toString() ?? "0" });
  const act = useAcctAction();
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const save = () =>
    act.mutate({ method: party ? "put" : "post", url: party ? `/api/accounts/parties/${party.id}` : "/api/accounts/parties",
      body: { ...f, phone: f.phone || null, email: f.email || null, gstin: f.gstin || null, state: f.state || null, city: f.city || null,
        credit_limit: num(f.credit_limit), credit_days: num(f.credit_days), outstanding: Number(f.outstanding || 0), active: true } }, {
      onSuccess: () => { toast.success("Saved"); onClose(); },
      onError: (e) => toast.error(errorMessage(e)),
    });
  const F = (k: keyof typeof f, label: string, cls = "") => (
    <div className={cls}><label className="label">{label}</label><input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>
  );
  return (
    <Modal open onClose={onClose} title={party ? "Edit party" : "New party"}>
      <div className="grid grid-cols-2 gap-3">
        {F("name", "Name (ledger name in Tally)", "col-span-2")}
        <div><label className="label">Type</label><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as "customer" | "supplier" })}><option value="customer">Customer</option><option value="supplier">Supplier</option></select></div>
        {F("phone", "WhatsApp / phone")}{F("gstin", "GSTIN")}{F("state", "State")}{F("city", "City")}{F("email", "Email")}
        {F("credit_limit", "Credit limit ₹")}{F("credit_days", "Credit days")}{F("outstanding", "Outstanding ₹")}
      </div>
      <div className="mt-5 flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.name.trim() || act.isPending} onClick={save}>Save</button></div>
    </Modal>
  );
}

// ================================================================ memory & settings
function MemoryTab() {
  const mem = useAcctMemory();
  const act = useAcctAction();
  if (mem.isLoading) return <div className="grid place-items-center py-14"><Spinner /></div>;
  if (!mem.data?.length) return <div className="card"><EmptyState icon={<History className="size-7" />} title="No saved matches yet" /></div>;
  return (
    <div className="card overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-stone-50 text-left text-[11px] font-bold uppercase tracking-wide text-stone-500"><tr><th className="px-4 py-2">When the dealer writes</th><th className="px-4 py-2">It means</th><th className="px-4 py-2">Dealer</th><th className="px-4 py-2 text-right">Used</th><th /></tr></thead>
        <tbody className="divide-y divide-stone-100">
          {mem.data.map((m) => (
            <tr key={m.id}>
              <td className="px-4 py-2 font-medium">"{m.phrase}"</td><td className="px-4 py-2">{m.item}</td><td className="px-4 py-2 text-stone-500">{m.party ?? "Everyone"}</td><td className="px-4 py-2 text-right">{m.uses}</td>
              <td className="px-2"><button className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600" aria-label="Forget" title="Forget this"
                onClick={() => act.mutate({ method: "delete", url: `/api/accounts/memory/${m.id}` }, { onSuccess: () => toast.success("Forgotten"), onError: (e) => toast.error(errorMessage(e)) })}><Trash2 className="size-4" /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettingsTab({ initial }: { initial: AcctSettings }) {
  const [f, setF] = useState<AcctSettings>(initial);
  const users = useUsers();
  const act = useAcctAction();
  const T = (k: keyof AcctSettings, label: string, hint?: string) => (
    <div><label className="label">{label}</label><input className="input" value={f[k] as string} onChange={(e) => setF({ ...f, [k]: e.target.value })} />{hint && <p className="mt-1 text-[11px] text-stone-400">{hint}</p>}</div>
  );
  const save = () => act.mutate({ method: "put", url: "/api/accounts/settings", body: f }, { onSuccess: () => toast.success("Settings saved"), onError: (e) => toast.error(errorMessage(e)) });
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="card space-y-4 p-5">
        <p className="font-semibold text-stone-800">Company & GST</p>
        {T("our_state", "Your GST state")}
        {T("tally_company", "Company name in Tally")}
        <Toggle checked={f.rates_include_gst} onChange={(v) => setF({ ...f, rates_include_gst: v })} label="Item rates include GST" />
      </div>
      <div className="card space-y-4 p-5">
        <p className="font-semibold text-stone-800">Tally ledgers</p>
        <div className="grid grid-cols-2 gap-3">
          {T("sales_voucher_type", "Voucher type")}{T("sales_ledger", "Sales ledger")}{T("cgst_ledger", "CGST ledger")}{T("sgst_ledger", "SGST ledger")}{T("igst_ledger", "IGST ledger")}{T("godown", "Godown")}
        </div>
      </div>
      <div className="card space-y-4 p-5 lg:col-span-2">
        <p className="flex items-center gap-2 font-semibold text-stone-800"><MessageCircle className="size-4 text-emerald-600" />WhatsApp</p>
        <div className="grid gap-4 md:grid-cols-3">
          <Toggle checked={f.wa_orders} onChange={(v) => setF({ ...f, wa_orders: v })} label="Take dealers' orders" />
          <Toggle checked={f.wa_ack} onChange={(v) => setF({ ...f, wa_ack: v })} label="Reply “order received”" />
          <Toggle checked={f.confirm_to_dealer} onChange={(v) => setF({ ...f, confirm_to_dealer: v })} label="Send the confirmed bill" />
        </div>
        <div className="max-w-sm">{T("confirm_template", "Template after 24 hours", "Approved template with {{1}} order no. and {{2}} total")}</div>
      </div>
      <div className="card space-y-3 p-5 lg:col-span-2">
        <p className="font-semibold text-stone-800">Accounts staff</p>
        <div className="flex flex-wrap gap-2">
          {(users.data ?? []).filter((u) => u.role === "rep").map((u) => {
            const on = f.user_ids.includes(u.id);
            return (
              <button key={u.id} onClick={() => setF({ ...f, user_ids: on ? f.user_ids.filter((x) => x !== u.id) : [...f.user_ids, u.id] })}
                className={cn("chip", on ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-brand-200")}>
                {on && <Check className="size-3" />}{u.name}
              </button>
            );
          })}
        </div>
      </div>
      <div className="lg:col-span-2 flex justify-end"><button className="btn-primary" disabled={act.isPending} onClick={save}>Save settings</button></div>
    </div>
  );
}

function Confirmation({ d }: { d: DraftFull }) {
  const act = useAcctAction();
  const st = d.confirm_status ?? "";
  if (st === "sent") return <p className="mt-1 flex items-center gap-1.5 text-emerald-700"><MessageCircle className="size-4" />Confirmed bill sent to the dealer on WhatsApp</p>;
  if (st === "no_chat") return <p className="mt-1 flex items-center gap-1.5 text-stone-400"><MessageCircle className="size-4" />No WhatsApp chat with this dealer</p>;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-2 text-amber-800">
      <MessageCircle className="size-4" />Not sent on WhatsApp: {st.replace(/^failed:\s*/, "")}
      <button className="font-semibold text-brand-700 hover:underline" disabled={act.isPending}
        onClick={() => act.mutate({ method: "post", url: `/api/accounts/drafts/${d.id}/confirm` }, { onSuccess: () => toast.success("Sent to the dealer"), onError: (e) => toast.error(errorMessage(e)) })}>
        Send again
      </button>
    </p>
  );
}

// ================================================================ Tally
function TallyPill({ onClick }: { onClick: () => void }) {
  const s = useTallyStatus().data;
  if (!s) return null;
  const [dot, text] = !s.connected ? ["bg-stone-300", "Connect Tally"] : !s.online ? ["bg-stone-400", "Tally offline"]
    : !s.tally_ok ? ["bg-amber-400", "Tally closed"] : ["bg-emerald-500", "Tally"];
  return (
    <button className="btn-outline" onClick={onClick} title="Tally connection">
      <span className={cn("size-2 rounded-full", dot, s.online && s.tally_ok && "shadow-[0_0_0_3px_rgb(16_185_129/0.2)]")} />{text}
      {s.failed > 0 && <span className="rounded-full bg-rose-100 px-1.5 text-[11px] font-bold text-rose-700">{s.failed}</span>}
    </button>
  );
}

const TASK_WORD: Record<string, string> = { items: "Items read", parties: "Customers read", post: "Bill sent", verify: "Checked a bill" };

function TallyTab({ isManager }: { isManager: boolean }) {
  const st = useTallyStatus(true);
  const act = useAcctAction();
  const [key, setKey] = useState<string | null>(null);
  const s = st.data;
  if (!s) return <div className="grid place-items-center py-16"><Spinner /></div>;
  const fail = (e: unknown) => toast.error(errorMessage(e));
  const download = () => downloadTallyBridge().catch(fail);
  const makeKey = (replace: boolean) => {
    if (replace && !window.confirm("Make a new key? The bridge stops until you paste the new key on the Tally PC.")) return;
    act.mutate({ method: "post", url: "/api/accounts/tally/key" }, { onSuccess: (r: { key: string }) => setKey(r.key), onError: fail });
  };
  const disconnect = () => {
    if (!window.confirm("Disconnect Tally? Approved bills will wait here until you connect again.")) return;
    act.mutate({ method: "delete", url: "/api/accounts/tally/key" }, { onSuccess: () => setKey(null), onError: fail });
  };
  const keyBox = key && (
    <div className="space-y-2">
      <div className="break-all rounded-xl bg-stone-900 px-3 py-2.5 font-mono text-[11.5px] text-emerald-300">{key}</div>
      <div className="flex items-center gap-2">
        <button className="btn-outline py-1.5 text-xs" onClick={() => navigator.clipboard?.writeText(key).then(() => toast.success("Key copied"))}><Copy className="size-3.5" /> Copy</button>
        <span className="text-[11px] font-semibold text-rose-600">Shown only now</span>
      </div>
    </div>
  );

  if (!s.connected || !s.last_seen_at) {
    const Step = ({ n, title, children }: { n: number; title: string; children?: ReactNode }) => (
      <li className="tilt3d rounded-2xl border border-stone-200 bg-white p-5 shadow-card">
        <span className="mb-3 grid size-8 place-items-center rounded-full bg-brand-600 text-sm font-bold text-white shadow-[0_6px_14px_-6px_rgb(0_154_113/0.7)]">{n}</span>
        <p className="mb-3 font-semibold text-stone-900">{title}</p>
        {children}
      </li>
    );
    return (
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex items-center gap-4">
          <span className="fx-gem tile3d grid size-12 place-items-center rounded-2xl bg-linear-to-br from-brand-400 via-brand-500 to-brand-700 text-white"><Cable className="size-6" /></span>
          <div>
            <p className="text-lg font-bold text-stone-900">Connect Tally</p>
            <p className="text-sm text-stone-500">Items, customers and dues come from Tally. Approved bills go into Tally.</p>
          </div>
        </div>
        <ol className="grid gap-4 md:grid-cols-3">
          <Step n={1} title="Download the bridge"><button className="btn-outline" onClick={download}><Download className="size-4" /> Download</button></Step>
          <Step n={2} title="Open it on the Tally PC"><p className="text-xs leading-relaxed text-stone-500">Double-click it. Keep Tally open with its XML port 9000 on.</p></Step>
          <Step n={3} title="Paste the key">
            {keyBox || (!isManager ? <p className="text-xs text-stone-500">Ask your manager for the key.</p>
              : s.connected ? <button className="btn-outline" disabled={act.isPending} onClick={() => makeKey(true)}><KeyRound className="size-4" /> New key</button>
              : <button className="btn-primary" disabled={act.isPending} onClick={() => makeKey(false)}><KeyRound className="size-4" /> Get key</button>)}
          </Step>
        </ol>
        {s.connected && (
          <p className="flex items-center justify-center gap-2 text-sm text-stone-500"><span className="size-2 animate-pulse rounded-full bg-amber-400" />Waiting for the bridge to start…</p>
        )}
      </div>
    );
  }

  const sync = s.last_sync;
  const counts = sync?.items || sync?.parties
    ? [sync.items && `${sync.items.added + sync.items.updated} items`, sync.parties && `${sync.parties.added + sync.parties.updated} customers`].filter(Boolean).join(" · ")
    : null;
  const Card = ({ label, ok, text, hint, children }: { label: string; ok: boolean | null; text: string; hint?: string | null; children?: ReactNode }) => (
    <div className="stat-tile">
      <p className="stat-label flex items-center gap-2"><span className={cn("size-2 rounded-full", ok == null ? "bg-stone-300" : ok ? "bg-emerald-500" : "bg-amber-400")} />{label}</p>
      <p className="mt-2 text-lg font-bold text-stone-900">{text}</p>
      {hint && <p className="mt-1 text-xs text-stone-500">{hint}</p>}
      {children}
    </div>
  );
  return (
    <div className="space-y-5">
      <div className="grid gap-4 md:grid-cols-3">
        <Card label="Bridge" ok={!!s.online} text={s.online ? "Running" : `Last seen ${relTime(s.last_seen_at)}`} hint={s.online ? null : "Start it on the Tally PC"} />
        <Card label="Tally" ok={s.online ? !!s.tally_ok : null} text={!s.online ? "—" : s.tally_ok ? "Open" : "Not answering"} hint={s.online && !s.tally_ok ? s.tally_error : null} />
        <Card label="Last sync" ok={sync?.error ? false : s.last_sync_at ? true : null} text={sync?.pending || s.sync_requested ? "Syncing…" : s.last_sync_at ? relTime(s.last_sync_at) : "Not yet"}
          hint={sync?.error ?? counts}>
          <button className="btn-outline mt-3 py-1.5 text-xs" disabled={act.isPending || s.sync_requested}
            onClick={() => act.mutate({ method: "post", url: "/api/accounts/tally/sync" }, { onSuccess: () => toast.success("Sync asked"), onError: fail })}>
            <RefreshCw className={cn("size-3.5", (s.sync_requested || sync?.pending) && "animate-spin")} /> Sync now
          </button>
        </Card>
      </div>

      <div className="card flex flex-wrap items-center gap-x-8 gap-y-2 px-5 py-4 text-sm">
        <span><b className="text-stone-900">{s.waiting}</b> <span className="text-stone-500">waiting</span></span>
        <span><b className="text-stone-900">{s.posting}</b> <span className="text-stone-500">sending</span></span>
        <span className={s.failed ? "text-rose-600" : ""}><b>{s.failed}</b> <span className={s.failed ? "" : "text-stone-500"}>turned down</span></span>
      </div>

      {keyBox && <div className="card p-5">{keyBox}</div>}

      {!!s.recent?.length && (
        <div className="card divide-y divide-stone-100">
          {s.recent.map((r, i) => (
            <div key={i} className="flex items-center gap-3 px-5 py-2.5 text-sm">
              <span className={cn("size-2 rounded-full", r.status === "done" ? "bg-emerald-500" : r.status === "sent" ? "animate-pulse bg-sky-400" : "bg-rose-400")} />
              <span className="font-medium text-stone-800">{TASK_WORD[r.kind] ?? r.kind}</span>
              {r.error && <span className="min-w-0 flex-1 truncate text-xs text-rose-600">{r.error}</span>}
              <span className="ml-auto text-xs text-stone-400">{relTime(r.at)}</span>
            </div>
          ))}
        </div>
      )}

      {isManager && (
        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn-ghost" onClick={download}><Download className="size-4" /> Bridge file</button>
          <button className="btn-ghost" disabled={act.isPending} onClick={() => makeKey(true)}><KeyRound className="size-4" /> New key</button>
          <button className="btn-ghost text-rose-600 hover:bg-rose-50" disabled={act.isPending} onClick={disconnect}><Unplug className="size-4" /> Disconnect</button>
        </div>
      )}
    </div>
  );
}
