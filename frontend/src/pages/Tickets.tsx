import { useState } from "react";
import { useSearchParams } from "react-router";
import { LifeBuoy, Lightbulb, Plus, Search, Star } from "lucide-react";
import { Seg } from "@/components/hrui";
import { NewTicketModal, TicketPanel, TicketRow } from "@/components/tickets";
import { EmptyState, PageHeader, Spinner, StatTile } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { useTicketStats, useTickets, type TicketFilter, type TicketType } from "@/lib/tickets";

type Kind = "all" | TicketType;
type Scope = "all" | "mine" | "assigned";

const TILES: [Exclude<TicketFilter, "active">, string, string][] = [
  ["open", "Open", "text-sky-700"],
  ["in_progress", "In progress", "text-amber-700"],
  ["overdue", "Overdue", "text-rose-600"],
  ["resolved", "Resolved", "text-emerald-700"],
  ["closed", "Closed", "text-stone-600"],
];

export default function Tickets() {
  const { isManager } = useAuth();
  const [params, setParams] = useSearchParams();
  const [kind, setKind] = useState<Kind>("all");
  const [scope, setScope] = useState<Scope>("all");
  const [status, setStatus] = useState<TicketFilter | undefined>(undefined);
  const [q, setQ] = useState("");
  const [newType, setNewType] = useState<TicketType | null>(null);
  const stats = useTicketStats();
  const list = useTickets({ type: kind === "all" ? undefined : kind, status_: status, scope, q: q.trim() || undefined });
  const openId = Number(params.get("id")) || null;
  const open = (id: number | null) => setParams(id ? { id: String(id) } : {}, { replace: true });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Support Desk"
        subtitle={isManager ? "Problems and requests from your team. Qorvex support sees them too." : "Stuck on something, or need something new? Raise it here."}
        actions={
          <>
            <button className="btn-outline" onClick={() => setNewType("request")}><Lightbulb className="size-4" /> New request</button>
            <button className="btn-primary" onClick={() => setNewType("support")}><Plus className="size-4" /> New ticket</button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {TILES.map(([k, label, tone]) => (
          <StatTile key={k} label={label} value={stats.data?.[k] ?? "–"} tone={tone} active={status === k} onClick={() => setStatus((s) => (s === k ? undefined : k))} />
        ))}
      </div>
      {isManager && stats.data?.avg_rating != null && (
        <p className="-mt-3 flex items-center gap-1.5 text-xs text-stone-500">
          <Star className="size-3.5 fill-amber-400 text-amber-400" />
          <span className="font-semibold text-stone-700">{stats.data.avg_rating.toFixed(1)} / 5</span> average from {stats.data.rated} rated ticket{stats.data.rated === 1 ? "" : "s"}
        </p>
      )}

      <div className="card">
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3">
          <Seg value={kind} onChange={setKind} options={[["all", "All"], ["support", "Tickets"], ["request", "Requests"]]} />
          {isManager && <Seg value={scope} onChange={setScope} options={[["all", "Everyone's"], ["assigned", "Assigned to me"], ["mine", "Raised by me"]]} />}
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="input py-2 pl-9" placeholder="Search or #number" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {list.isLoading ? (
          <div className="grid place-items-center py-16"><Spinner /></div>
        ) : list.data?.length ? (
          <div className="divide-y divide-stone-100">
            {list.data.map((t) => <TicketRow key={t.id} t={t} onOpen={() => open(t.id)} />)}
          </div>
        ) : (
          <EmptyState
            icon={<LifeBuoy className="size-6" />}
            title={status || q || kind !== "all" ? "No tickets match" : "No tickets yet"}
            hint={status || q || kind !== "all" ? "Try another filter." : "When something goes wrong, raise a ticket and track it here."}
          />
        )}
      </div>

      {newType && <NewTicketModal open type={newType} onClose={() => setNewType(null)} onCreated={(id) => open(id)} />}
      {openId && <TicketPanel id={openId} onClose={() => open(null)} />}
    </div>
  );
}
