import { useState } from "react";
import { Link } from "react-router";
import { CalendarClock, GripVertical } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Modal, PageHeader, PageLoader, ScoreBadge } from "@/components/ui";
import { errorMessage, type Lead, type Stage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { LOST_REASONS, STAGES } from "@/lib/constants";
import { cn, dateTime, inr } from "@/lib/format";
import { useLeads, useUpdateLead, useUsers } from "@/lib/queries";

function LeadCard({ lead, onDragStart }: { lead: Lead; onDragStart: (e: React.DragEvent) => void }) {
  const overdue = lead.next_followup_at && new Date(lead.next_followup_at) < new Date();
  return (
    <div
      draggable
      onDragStart={onDragStart}
      className="group cursor-grab rounded-xl border border-stone-200 bg-white p-3 shadow-card transition hover:border-brand-300 hover:shadow-pop active:cursor-grabbing"
    >
      <div className="flex items-start gap-2">
        <GripVertical className="mt-0.5 size-4 shrink-0 text-stone-300 group-hover:text-stone-400" />
        <Link to={`/leads/${lead.id}`} className="min-w-0 flex-1" draggable={false}>
          <p className="truncate text-sm font-semibold text-stone-800 hover:text-brand-700">{lead.name}</p>
          <p className="truncate text-xs text-stone-500">{lead.requirement ?? lead.city ?? "—"}</p>
        </Link>
        <ScoreBadge score={lead.score} />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 pl-6">
        <span className="text-sm font-bold tabular-nums text-stone-800">{inr(lead.deal_value)}</span>
        {lead.owner_name && <Avatar name={lead.owner_name} size="sm" className="size-6 text-[10px]" />}
      </div>
      {lead.next_followup_at && (
        <p className={cn("mt-2 flex items-center gap-1 pl-6 text-[11px] font-medium", overdue ? "text-rose-600" : "text-stone-500")}>
          <CalendarClock className="size-3" /> {dateTime(lead.next_followup_at)}
        </p>
      )}
      {lead.stage === "lost" && lead.lost_reason && <p className="mt-2 pl-6 text-[11px] font-medium text-rose-600">{lead.lost_reason}</p>}
    </div>
  );
}

export default function PipelinePage() {
  const { isManager } = useAuth();
  const users = useUsers();
  const [owner, setOwner] = useState("");
  const { data, isLoading } = useLeads({ page_size: 500, sort: "score", owner_id: owner ? Number(owner) : undefined });
  const update = useUpdateLead();
  const [overrides, setOverrides] = useState<Record<number, Stage>>({});
  const [dragOver, setDragOver] = useState<Stage | null>(null);
  const [pendingLost, setPendingLost] = useState<Lead | null>(null);
  const [reason, setReason] = useState("");

  if (isLoading || !data) return <PageLoader />;
  const leads = data.items.map((l) => (overrides[l.id] ? { ...l, stage: overrides[l.id] } : l));

  async function move(lead: Lead, stage: Stage, lost_reason?: string) {
    setOverrides((o) => ({ ...o, [lead.id]: stage }));
    try {
      await update.mutateAsync({ id: lead.id, stage, lost_reason });
      toast.success(`${lead.name} → ${STAGES.find((s) => s.key === stage)?.label}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setOverrides((o) => {
        const { [lead.id]: _, ...rest } = o;
        return rest;
      });
    }
  }

  function onDrop(e: React.DragEvent, stage: Stage) {
    e.preventDefault();
    setDragOver(null);
    const id = Number(e.dataTransfer.getData("text/lead-id"));
    const lead = leads.find((l) => l.id === id);
    if (!lead || lead.stage === stage) return;
    if (stage === "lost") {
      setReason("");
      setPendingLost(lead);
    } else move(lead, stage);
  }

  const openValue = leads.filter((l) => !["won", "lost"].includes(l.stage)).reduce((s, l) => s + l.deal_value, 0);

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Deal Board"
        subtitle={`${inr(openValue)} open across ${leads.filter((l) => !["won", "lost"].includes(l.stage)).length} deals · drag cards to move stages`}
        actions={
          isManager && (
            <select className="input w-auto" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Filter by owner">
              <option value="">Whole team</option>
              {users.data?.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          )
        }
      />

      <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex min-w-max gap-4">
          {STAGES.map((s) => {
            const col = leads.filter((l) => l.stage === s.key);
            const total = col.reduce((a, l) => a + l.deal_value, 0);
            const closed = s.key === "won" || s.key === "lost";
            return (
              <div
                key={s.key}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(s.key);
                }}
                onDragLeave={() => setDragOver((d) => (d === s.key ? null : d))}
                onDrop={(e) => onDrop(e, s.key)}
                className={cn(
                  "flex w-72 flex-col rounded-2xl border bg-stone-100/70 transition",
                  dragOver === s.key ? "border-brand-400 bg-brand-50 ring-4 ring-brand-100" : "border-transparent",
                )}
              >
                <div className="flex items-center justify-between px-3.5 pb-2 pt-3.5">
                  <div className="flex items-center gap-2">
                    <span className={cn("size-2 rounded-full", s.dot)} />
                    <span className="text-sm font-bold text-stone-800">{s.label}</span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-stone-500">{col.length}</span>
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-stone-500">{inr(total)}</span>
                </div>
                <div className="flex max-h-[calc(100vh-260px)] lg:max-h-[calc(100vh-324px)] min-h-32 flex-col gap-2.5 overflow-y-auto p-2.5">
                  {(closed ? col.slice(0, 30) : col).map((l) => (
                    <LeadCard key={l.id} lead={l} onDragStart={(e) => e.dataTransfer.setData("text/lead-id", String(l.id))} />
                  ))}
                  {closed && col.length > 30 && (
                    <Link to={`/leads?stage=${s.key}`} className="py-2 text-center text-xs font-semibold text-brand-600 hover:underline">
                      View all {col.length}
                    </Link>
                  )}
                  {!col.length && <p className="py-6 text-center text-xs text-stone-400">Drop leads here</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Modal open={!!pendingLost} onClose={() => setPendingLost(null)} title={`Why was ${pendingLost?.name ?? "this deal"} lost?`}>
        <div className="flex flex-wrap gap-2">
          {LOST_REASONS.map((r) => (
            <button
              key={r}
              onClick={() => setReason(r)}
              className={cn("chip", reason === r ? "border-rose-400 bg-rose-50 text-rose-700" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
            >
              {r}
            </button>
          ))}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button className="btn-ghost" onClick={() => setPendingLost(null)}>Cancel</button>
          <button
            className="btn bg-rose-600 text-white hover:bg-rose-700"
            disabled={!reason}
            onClick={() => {
              if (pendingLost) move(pendingLost, "lost", reason);
              setPendingLost(null);
            }}
          >
            Mark as lost
          </button>
        </div>
      </Modal>
    </div>
  );
}
