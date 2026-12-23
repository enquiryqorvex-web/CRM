/* AI Support → Overview: how many chats the AI handled, how many went to staff, reply speed, and the staff time and
   money it saved. Also the quick status of everything AI Support needs (assistant on, knowledge, open questions). */
import { useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, BookOpen, Bot, CheckCircle2, Clock, HelpCircle, IndianRupee, MessagesSquare, Moon, PencilLine, Timer, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Modal, PageHeader, PageLoader, Spinner, StatTile } from "@/components/ui";
import { WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useAiOverview, type AiOverview } from "@/lib/aiSupport";
import { useSaveWaAssistant, useWaAssistant } from "@/lib/whatsapp";

const rupee = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
const num = (n: number) => n.toLocaleString("en-IN");
const secs = (s: number | null) => (s === null ? "–" : s < 60 ? `${Math.round(s)} sec` : `${Math.round(s / 60)} min`);

export default function AiSupportOverview() {
  const [days, setDays] = useState(30);
  const q = useAiOverview(days);
  const [editing, setEditing] = useState(false);
  const { isManager } = useAuth();
  const o = q.data;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="AI Support"
        subtitle="Your 24/7 WhatsApp support staff: AI answers common questions in seconds and passes the hard chats to your team with a summary."
        actions={
          <div className="flex gap-1 rounded-xl bg-stone-100 p-1">
            {[7, 30, 90].map((d) => (
              <button key={d} onClick={() => setDays(d)} className={cn("rounded-lg px-3 py-1 text-xs font-semibold", days === d ? "bg-white text-stone-900 shadow-sm" : "text-stone-500")}>
                {d} days
              </button>
            ))}
          </div>
        }
      />
      <WaModeBanner />
      {!o ? (
        <PageLoader />
      ) : (
        <div className="space-y-5">
          <Checklist o={o} />

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Chats" value={num(o.chats)} hint={`${num(o.ai_only_chats)} fully handled by AI`} icon={<MessagesSquare />} />
            <StatTile label="AI replies" value={num(o.ai_replies)} hint={`Staff replies: ${num(o.staff_replies)}`} icon={<Bot />} />
            <StatTile label="Avg AI reply time" value={secs(o.avg_ai_reply_seconds)} hint="From customer message to AI reply" icon={<Timer />} />
            <StatTile label="Night & Sunday replies" value={num(o.after_hours_replies)} hint="Outside 9 AM – 7 PM, or Sunday" icon={<Moon />} />
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            <div className="card relative overflow-hidden p-5 lg:col-span-2">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-stone-500">Staff time saved</p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-emerald-700">{o.hours_saved.toLocaleString("en-IN")} hours</p>
                  <p className="mt-0.5 flex items-center gap-1 text-lg font-bold tabular-nums text-stone-800"><IndianRupee className="size-4" />{rupee(o.money_saved).slice(1)} saved</p>
                  <p className="mt-1 text-xs text-stone-500">
                    {num(o.ai_replies)} AI replies × {o.minutes_per_reply} min each, at {rupee(o.staff_hourly_cost)} per staff hour. Estimate.
                  </p>
                </div>
                {isManager && (
                  <button className="btn-ghost shrink-0 px-2 py-1 text-xs" onClick={() => setEditing(true)}><PencilLine className="size-3.5" /> Change</button>
                )}
              </div>
            </div>
            <div className="card p-5">
              <p className="text-xs font-semibold text-stone-500">Passed to your team</p>
              <p className="mt-1 text-3xl font-extrabold tabular-nums text-stone-900">{num(o.handed_chats)}</p>
              <p className="text-xs text-stone-500">chats ({num(o.handoffs)} hand-offs)</p>
              <ul className="mt-3 space-y-1">
                {Object.entries(o.handoff_reasons).slice(0, 5).map(([r, n]) => (
                  <li key={r} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-stone-600">{r}</span>
                    <span className="font-semibold tabular-nums text-stone-800">{n}</span>
                  </li>
                ))}
                {!Object.keys(o.handoff_reasons).length && <li className="text-xs text-stone-400">None in this period.</li>}
              </ul>
            </div>
          </div>

          <Daily rows={o.daily} />
        </div>
      )}
      {o && <SavedModal open={editing} onClose={() => setEditing(false)} o={o} />}
    </div>
  );
}

function Checklist({ o }: { o: AiOverview }) {
  const items = [
    { ok: o.assistant_enabled, label: o.assistant_enabled ? "AI assistant is ON" : "AI assistant is OFF", to: "/whatsapp/assistant", icon: Bot, fix: "Turn on" },
    { ok: o.knowledge_items > 0, label: `${o.knowledge_items} knowledge item${o.knowledge_items === 1 ? "" : "s"}`, to: "/whatsapp/assistant#knowledge", icon: BookOpen, fix: "Add price list" },
    { ok: o.open_questions === 0, label: o.open_questions ? `${o.open_questions} question${o.open_questions === 1 ? "" : "s"} the AI couldn't answer` : "No unanswered questions", to: "/whatsapp/assistant#knowledge", icon: HelpCircle, fix: "Answer" },
    ...(o.approve_mode
      ? [{ ok: o.pending_drafts === 0, label: o.pending_drafts ? `Approve mode: ${o.pending_drafts} draft${o.pending_drafts === 1 ? "" : "s"} waiting` : "Approve mode: no drafts waiting", to: "/whatsapp", icon: UserRound, fix: "Review" }]
      : []),
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((i) => (
        <Link key={i.label} to={i.to} className={cn("card flex items-center gap-2.5 px-3 py-2.5 hover:border-brand-200", !i.ok && "border-amber-200 bg-amber-50/50")}>
          {i.ok ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600" /> : <AlertTriangle className="size-4 shrink-0 text-amber-600" />}
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-stone-700">{i.label}</span>
          {!i.ok && <span className="shrink-0 text-[11px] font-bold text-brand-700">{i.fix} →</span>}
        </Link>
      ))}
    </div>
  );
}

function Daily({ rows }: { rows: AiOverview["daily"] }) {
  const max = Math.max(...rows.map((r) => r.ai_replies + r.staff_replies), 1);
  const total = rows.reduce((n, r) => n + r.ai_replies + r.staff_replies, 0);
  return (
    <section className="card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-stone-800">Replies per day</h2>
        <p className="flex items-center gap-3 text-[11px] text-stone-500">
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-brand-500" /> AI</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-stone-400" /> Staff</span>
        </p>
      </div>
      {total === 0 ? (
        <p className="py-10 text-center text-sm text-stone-400">No replies in this period yet.</p>
      ) : (
        <>
          <div className="mt-3 flex h-36 items-end gap-0.5 border-b border-stone-200" role="img" aria-label="AI and staff replies per day">
            {rows.map((r) => (
              <div key={r.date} className="group relative flex h-full min-w-1 flex-1 flex-col justify-end gap-[2px]">
                <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg bg-stone-900 px-2 py-1 text-[11px] text-white shadow group-hover:block">
                  {r.date}: AI {r.ai_replies} · Staff {r.staff_replies} · Hand-offs {r.handoffs}
                </div>
                {r.staff_replies > 0 && <div className="w-full rounded-t-[3px] bg-stone-400" style={{ height: `${(r.staff_replies / max) * 100}%` }} />}
                {r.ai_replies > 0 && <div className={cn("w-full bg-brand-500", r.staff_replies ? "" : "rounded-t-[3px]")} style={{ height: `${(r.ai_replies / max) * 100}%` }} />}
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-stone-400">
            <span>{rows[0].date}</span>
            <span>{rows[rows.length - 1].date}</span>
          </div>
        </>
      )}
    </section>
  );
}

function SavedModal({ open, onClose, o }: { open: boolean; onClose: () => void; o: AiOverview }) {
  const cfg = useWaAssistant();
  const save = useSaveWaAssistant();
  const [mins, setMins] = useState(String(o.minutes_per_reply));
  const [cost, setCost] = useState(String(o.staff_hourly_cost));
  async function submit() {
    if (!cfg.data) return;
    try {
      await save.mutateAsync({ ...cfg.data, minutes_per_reply: Number(mins) || 0, staff_hourly_cost: Number(cost) || 0 });
      toast.success("Saved");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="How savings are worked out">
      <div className="space-y-3">
        <div>
          <label className="label" htmlFor="sv-mins"><Clock className="mr-1 inline size-3.5" />Staff minutes one AI reply saves</label>
          <input id="sv-mins" type="number" min={0} max={60} className="input" value={mins} onChange={(e) => setMins(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="sv-cost"><IndianRupee className="mr-1 inline size-3.5" />Staff cost per hour (₹)</label>
          <input id="sv-cost" type="number" min={0} className="input" value={cost} onChange={(e) => setCost(e.target.value)} />
          <p className="mt-1 text-xs text-stone-500">e.g. ₹24,000 salary ÷ 160 hours ≈ ₹150 an hour.</p>
        </div>
        <div className="flex justify-end gap-2">
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={save.isPending || !cfg.data}>{save.isPending && <Spinner className="size-4 text-white" />} Save</button>
        </div>
      </div>
    </Modal>
  );
}
