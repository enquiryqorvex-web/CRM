import { useState } from "react";
import { LifeBuoy, Search } from "lucide-react";
import { Seg } from "@/components/hrui";
import { TicketPanel, TicketRow } from "@/components/tickets";
import { EmptyState, Spinner } from "@/components/ui";
import type { OrgRow } from "@/lib/owner";
import { useOwnerTickets, type TicketFilter, type TicketType } from "@/lib/tickets";

/** Owner portal: every company's tickets in one queue. */
export default function OwnerTickets({ orgs }: { orgs: OrgRow[] }) {
  const [status, setStatus] = useState<TicketFilter | "all">("active");
  const [kind, setKind] = useState<"all" | TicketType>("all");
  const [orgId, setOrgId] = useState<number | "">("");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const list = useOwnerTickets({
    status_: status === "all" ? undefined : status,
    type: kind === "all" ? undefined : kind,
    org_id: orgId === "" ? undefined : orgId,
    q: q.trim() || undefined,
  });

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3">
        <Seg
          value={status}
          onChange={setStatus}
          options={[["active", "Active"], ["overdue", "Overdue"], ["resolved", "Resolved"], ["closed", "Closed"], ["all", "All"]]}
        />
        <Seg value={kind} onChange={setKind} options={[["all", "All"], ["support", "Tickets"], ["request", "Requests"]]} />
        <select className="input w-auto py-2" value={orgId} onChange={(e) => setOrgId(e.target.value ? Number(e.target.value) : "")}>
          <option value="">All companies</option>
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <div className="relative ml-auto w-full sm:w-60">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className="input py-2 pl-9" placeholder="Search or #number" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {list.isLoading ? (
        <div className="grid place-items-center py-16"><Spinner /></div>
      ) : list.data?.length ? (
        <div className="divide-y divide-stone-100">
          {list.data.map((t) => <TicketRow key={t.id} t={t} showOrg onOpen={() => setOpenId(t.id)} />)}
        </div>
      ) : (
        <EmptyState icon={<LifeBuoy className="size-6" />} title="No tickets here" hint="Tickets raised by any company show up in this queue." />
      )}
      {openId && <TicketPanel id={openId} side="owner" onClose={() => setOpenId(null)} />}
    </div>
  );
}
