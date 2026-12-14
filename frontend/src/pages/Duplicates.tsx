/* Duplicate Prevention Lock: approvals waiting for a manager, and every blocked / overridden attempt. */
import { useState } from "react";
import { Link } from "react-router";
import { Check, CopyX, FileSpreadsheet, Hand, PenLine, ShieldCheck, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, PageHeader, PageLoader, StatTile } from "@/components/ui";
import { Seg, Tabs } from "@/components/hrui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, phoneDisplay, relTime } from "@/lib/format";
import { useApproveDup, useDupAttempts, useDupStats, useRejectDup, useRequestApproval, type DupAttempt, type DupStatus } from "@/lib/duplicates";

type Tab = "pending" | "history";

const STATUS: Record<DupStatus, { label: string; pill: string }> = {
  blocked: { label: "Blocked", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  pending: { label: "Waiting for approval", pill: "bg-amber-50 text-amber-800 ring-amber-200" },
  approved: { label: "Approved", pill: "bg-brand-50 text-brand-700 ring-brand-200" },
  rejected: { label: "Rejected", pill: "bg-stone-100 text-stone-600 ring-stone-200" },
  overridden: { label: "Added anyway", pill: "bg-violet-50 text-violet-700 ring-violet-200" },
};
const SOURCE = { manual: { label: "New lead", icon: UserPlus }, edit: { label: "Edit", icon: PenLine }, import: { label: "Excel import", icon: FileSpreadsheet } };
const FIELD = { phone: "mobile", email: "email", name: "name" };

function AttemptCard({ a }: { a: DupAttempt }) {
  const approve = useApproveDup();
  const reject = useRejectDup();
  const ask = useRequestApproval();
  const [note, setNote] = useState("");
  const st = STATUS[a.status];
  const Src = SOURCE[a.source];
  const busy = approve.isPending || reject.isPending || ask.isPending;

  async function act(kind: "approve" | "reject" | "request") {
    try {
      const fn = kind === "approve" ? approve : kind === "reject" ? reject : ask;
      await fn.mutateAsync({ id: a.id, note: note.trim() || undefined });
      toast.success(kind === "approve" ? `${a.name} added` : kind === "reject" ? "Request rejected" : "Sent for approval");
      setNote("");
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  }

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start gap-3">
        <Avatar name={a.user_name} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-stone-700">
            <b className="text-stone-900">{a.user_name}</b> tried to add <b className="text-stone-900">{a.name ?? "a lead"}</b>
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-stone-500">
            <span title={dateTime(a.created_at)}>{relTime(a.created_at)}</span>
            <span className="inline-flex items-center gap-1"><Src.icon className="size-3.5" /> {Src.label}</span>
            {a.phone && <span className="tabular-nums">{phoneDisplay(a.phone)}</span>}
            {a.email && <span>{a.email}</span>}
          </p>
        </div>
        <span className={cn("rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset", st.pill)}>{st.label}</span>
      </div>

      {a.matches.length > 0 && (
        <div className="mt-3 rounded-xl bg-stone-50 px-4 py-2.5 text-sm ring-1 ring-stone-200/70">
          {a.matches.map((m) => (
            <p key={m.id} className="py-0.5 text-stone-600">
              Matches{" "}
              {a.status === "approved" || a.status === "overridden" || m.owner_id === null ? <b className="text-stone-900">{m.name}</b> : (
                <Link to={`/leads/${m.id}`} className="font-bold text-stone-900 hover:text-brand-700">{m.name}</Link>
              )}{" "}
              by {m.match.map((f) => FIELD[f]).join(" + ")}, owner <b className="text-stone-900">{m.owner_name ?? "nobody"}</b>
            </p>
          ))}
        </div>
      )}

      {(a.note || a.decision_note || a.decided_by_name) && (
        <div className="mt-3 space-y-1 text-sm">
          {a.note && <p className="text-stone-600"><span className="font-semibold text-stone-800">{a.status === "overridden" ? "Reason" : "Asked"}:</span> {a.note}</p>}
          {a.decided_by_name && (
            <p className="text-stone-600">
              <span className="font-semibold text-stone-800">{a.status === "approved" ? "Approved" : "Rejected"} by {a.decided_by_name}</span> {relTime(a.decided_at)}
              {a.decision_note && <>: {a.decision_note}</>}
            </p>
          )}
        </div>
      )}
      {a.lead_id && (a.status === "approved" || a.status === "overridden") && (
        <Link to={`/leads/${a.lead_id}`} className="mt-2 inline-block text-xs font-semibold text-brand-700 hover:underline">Open the new lead</Link>
      )}

      {(a.can_decide || a.can_request) && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-4">
          <input className="input min-w-52 flex-1 py-2 text-sm" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={a.can_decide ? "Note for the rep (optional)" : "Why is it a different customer?"} aria-label="Note" />
          {a.can_decide ? (
            <>
              <button className="btn-outline px-3 py-2 text-xs" disabled={busy} onClick={() => act("reject")}><X className="size-3.5" /> Reject</button>
              <button className="btn-primary px-3 py-2 text-xs" disabled={busy} onClick={() => act("approve")}><Check className="size-3.5" /> Approve &amp; add</button>
            </>
          ) : (
            <button className="btn-primary px-3 py-2 text-xs" disabled={busy} onClick={() => act("request")}><Hand className="size-3.5" /> Ask for approval</button>
          )}
        </div>
      )}
    </div>
  );
}

export default function DuplicatesPage() {
  const { isManager } = useAuth();
  const [tab, setTab] = useState<Tab>("pending");
  const [days, setDays] = useState("30");
  const [status, setStatus] = useState("");
  const [source, setSource] = useState("");
  const stats = useDupStats(Number(days));
  const pending = useDupAttempts({ status: "pending", days: 365 });
  const hist = useDupAttempts({ status: status || undefined, source: source || undefined, days: Number(days) });
  if (!stats.data || !pending.data) return <PageLoader />;
  const s = stats.data;
  const by = s.by_status;

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Duplicate Lock"
        subtitle={isManager
          ? "The same customer can't be added twice. See who tried, and approve the real exceptions."
          : "When a customer is already in the CRM, you'll see who owns them. Ask your manager if it really is someone new."}
        actions={<Seg value={days} options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} onChange={setDays} />}
      />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Waiting for approval" value={s.pending} tone={s.pending ? "text-amber-600" : undefined} icon={<Hand />} hint={isManager ? "Need your decision" : "Your requests"} onClick={() => setTab("pending")} active={tab === "pending"} />
        <StatTile label="Duplicates stopped" value={(by.blocked ?? 0) + (by.pending ?? 0) + (by.rejected ?? 0)} icon={<CopyX />} hint={`Last ${days} days`} onClick={() => { setTab("history"); setStatus(""); }} active={tab === "history"} />
        <StatTile label="Approved" value={by.approved ?? 0} icon={<ShieldCheck />} hint="Real exceptions let through" />
        <StatTile label="Added anyway" value={by.overridden ?? 0} icon={<UserPlus />} hint="Manager override, with reason" />
      </div>

      <div className={cn("grid gap-6", isManager && s.top_users.length > 0 && "xl:grid-cols-[1fr_280px]")}>
        <div>
          <Tabs<Tab> tabs={[["pending", <>Approvals{pending.data.length ? <span className="rounded-full bg-amber-400 px-1.5 text-[11px] text-ink-900">{pending.data.length}</span> : null}</>], ["history", "All attempts"]]} value={tab} onChange={setTab} />
          {tab === "pending" ? (
            pending.data.length ? (
              <div className="space-y-4">{pending.data.map((a) => <AttemptCard key={a.id} a={a} />)}</div>
            ) : (
              <div className="card"><EmptyState icon={<ShieldCheck className="size-6" />} title="No requests waiting" hint={isManager ? "When a rep asks to add a duplicate, it shows up here." : "Requests you send to your manager show up here."} /></div>
            )
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <select className="input w-auto py-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Outcome">
                  <option value="">Every outcome</option>
                  {(Object.keys(STATUS) as DupStatus[]).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
                </select>
                <select className="input w-auto py-2 text-sm" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Where">
                  <option value="">Everywhere</option>
                  {Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              </div>
              {hist.data?.length ? (
                hist.data.map((a) => <AttemptCard key={a.id} a={a} />)
              ) : (
                <div className="card"><EmptyState icon={<CopyX className="size-6" />} title="No duplicate attempts" hint={`Nobody tried to add an existing customer in the last ${days} days.`} /></div>
              )}
            </div>
          )}
        </div>

        {isManager && s.top_users.length > 0 && (
          <div className="card h-fit p-5">
            <h3 className="mb-1 text-sm font-bold text-stone-900">Who hits it most</h3>
            <p className="mb-4 text-xs text-stone-500">Typed by hand, last {days} days. A high count can mean they're not searching first.</p>
            <ul className="space-y-2.5">
              {s.top_users.map((u) => (
                <li key={u.user_id ?? 0} className="flex items-center gap-3">
                  <Avatar name={u.user_name} size="sm" />
                  <span className="flex-1 truncate text-sm font-semibold text-stone-800">{u.user_name}</span>
                  <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-bold tabular-nums text-rose-700">{u.count}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
