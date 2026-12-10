/* Late check-in: the employee's banner, and the TL / admin approvals list. */
import { useState } from "react";
import { Check, Hourglass, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Seg } from "@/components/hrui";
import { Avatar, EmptyState, Modal, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import { fmtDate, fmtTime, useHRMutation, useLateRequests, type LateRequest, type MyDay } from "@/lib/hr";

const lateText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m late` : `${m} min late`);

/** Shown on the attendance dashboard while today's late check-in waits, or after it was rejected. */
export function LateBanner({ d }: { d: MyDay }) {
  const r = d.record;
  if (!r?.approval_status || r.approval_status === "approved") return null;
  if (r.approval_status === "pending")
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <Hourglass className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div>
          <p className="font-semibold">Late check-in at {fmtTime(r.check_in_at)} · waiting for {d.approver}</p>
          <p className="mt-0.5 text-amber-800">Your reason: “{r.late_reason}”. Your day starts counting once it's approved.</p>
        </div>
      </div>
    );
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
      <XCircle className="mt-0.5 size-5 shrink-0 text-rose-600" />
      <div>
        <p className="font-semibold">Late check-in rejected{d.approval_by ? ` by ${d.approval_by}` : ""}. Today is marked absent.</p>
        {r.approval_note && <p className="mt-0.5 text-rose-800">“{r.approval_note}”</p>}
      </div>
    </div>
  );
}

const STATUS_TONE = {
  pending: "bg-amber-50 text-amber-700 ring-amber-200",
  approved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  rejected: "bg-rose-50 text-rose-700 ring-rose-200",
} as const;

/** Attendance tab for team leads and admins. */
export function LateApprovals({ all }: { all: boolean }) {
  const [view, setView] = useState<"pending" | "decided">("pending");
  const list = useLateRequests({ scope: all ? "all" : "approvals", status_: view });
  const decide = useHRMutation(async (b: { id: number; approve: boolean; note?: string }) => (await api.post(`/api/hr/attendance/late-requests/${b.id}/decision`, b)).data);
  const [rejecting, setRejecting] = useState<LateRequest | null>(null);
  const [note, setNote] = useState("");

  const approve = (r: LateRequest) =>
    decide.mutate({ id: r.id, approve: true }, { onSuccess: () => toast.success(`${r.name}'s check-in approved`), onError: (e) => toast.error(errorMessage(e)) });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-500">Late check-ins wait here until their team lead or an admin decides. Approved = the day counts from now; rejected = absent.</p>
        <Seg value={view} onChange={setView} options={[["pending", "Waiting"], ["decided", "Decided"]]} />
      </div>
      <div className="card overflow-hidden">
        {list.isLoading ? (
          <div className="grid place-items-center py-14"><Spinner /></div>
        ) : !list.data?.length ? (
          <EmptyState icon={<Check className="size-6" />} title={view === "pending" ? "Nobody is waiting" : "Nothing decided yet"} hint="Late check-ins from your team show up here." />
        ) : (
          <div className="divide-y divide-stone-100">
            {list.data.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <Avatar name={r.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-stone-900">
                    {r.name} <span className="font-normal text-stone-500">· {fmtDate(r.day, { weekday: "short", day: "numeric", month: "short" })} · in at {fmtTime(r.check_in_at)}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-stone-700">“{r.reason}”</p>
                  <p className="mt-0.5 text-xs text-stone-400">
                    <span className="font-semibold text-amber-700">{lateText(r.late_min)}</span>
                    {r.team_lead ? ` · TL ${r.team_lead}` : " · no TL set"}
                    {r.decided_by && ` · ${r.status} by ${r.decided_by}`}
                    {r.note && ` · “${r.note}”`}
                  </p>
                </div>
                {r.can_decide ? (
                  <div className="flex gap-2">
                    <button className="btn-outline py-1.5 text-sm text-rose-700" onClick={() => setRejecting(r)} disabled={decide.isPending}><X className="size-4" /> Reject</button>
                    <button className="btn-jade py-1.5 text-sm" onClick={() => approve(r)} disabled={decide.isPending}><Check className="size-4" /> Approve</button>
                  </div>
                ) : (
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset", STATUS_TONE[r.status])}>{r.status}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject late check-in">
        {rejecting && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              decide.mutate(
                { id: rejecting.id, approve: false, note: note.trim() },
                {
                  onSuccess: () => {
                    toast.success("Rejected · marked absent");
                    setRejecting(null);
                    setNote("");
                  },
                  onError: (err) => toast.error(errorMessage(err)),
                },
              );
            }}
          >
            <p className="text-sm text-stone-600">
              {rejecting.name} · {lateText(rejecting.late_min)} · “{rejecting.reason}”. Rejecting marks the day <b>absent</b>.
            </p>
            <div>
              <label className="label" htmlFor="late-rj">Note (shown to {rejecting.name.split(" ")[0]})</label>
              <textarea id="late-rj" rows={3} required className="input resize-none" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Third late day this week" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setRejecting(null)}>Cancel</button>
              <button className="btn bg-rose-600 text-white hover:bg-rose-700" disabled={decide.isPending || !note.trim()}>Reject</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
