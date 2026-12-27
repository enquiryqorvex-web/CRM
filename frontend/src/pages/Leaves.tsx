import { useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, CalendarPlus, Check, Clock, Palmtree, Pencil, X } from "lucide-react";
import { toast } from "sonner";
import { MonthPicker, Seg, Stat, Tabs } from "@/components/hrui";
import { GLASS_SUB, GlassModal, STUDIO_INPUT } from "@/components/MoneyGlass";
import { FLOAT_GLASS, LeaveRingGrid, PeopleStage } from "@/components/PeopleVisuals";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { invalidInputCls } from "@/lib/moneyValidation";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, relTime } from "@/lib/format";
import {
  addDays,
  fmtDate,
  fmtRange,
  LEAVE_LABEL,
  LEAVE_STATUS,
  monthRange,
  parseDate,
  useApprovers,
  useHRMutation,
  useHRSettings,
  useHRSummary,
  useLeaveBalance,
  useLeaves,
  type Leave,
  type LeaveQuery,
  type LeaveStatus,
  type LeaveType,
} from "@/lib/hr";

type Tab = "mine" | "approvals" | "team";
const TYPES: LeaveType[] = ["casual", "sick", "earned", "comp_off", "unpaid", "wfh", "permission"];

const TYPE_TONE: Record<LeaveType, string> = {
  casual: "bg-sky-50 text-sky-700",
  sick: "bg-rose-50 text-rose-700",
  earned: "bg-emerald-50 text-emerald-700",
  comp_off: "bg-indigo-50 text-indigo-700",
  unpaid: "bg-stone-100 text-stone-600",
  wfh: "bg-teal-50 text-teal-700",
  permission: "bg-amber-50 text-amber-700",
};

const span = (l: Leave) =>
  l.leave_type === "permission" ? `${fmtDate(l.start_date, { day: "numeric", month: "short", year: "numeric" })} · ${l.from_time}–${l.to_time}` : fmtRange(l.start_date, l.end_date);
const length = (l: Leave) => (l.leave_type === "permission" ? "Permission" : l.half_day ? "Half day" : `${l.days} day${l.days === 1 ? "" : "s"}`);

function Balance() {
  const bal = useLeaveBalance();
  if (!bal.data) return null;
  const meta = bal.data._meta;
  const show = (["casual", "sick", "earned", "comp_off"] as LeaveType[]).filter((t) => (t === "comp_off" ? meta.comp_off_enabled : meta.balance_enabled));
  if (!show.length) return null;
  const colors: Record<string, string> = { casual: "#0ea5e9", sick: "#e11d48", earned: "#00b484", comp_off: "#4f46e5" };
  return (
    <LeaveRingGrid
      items={show.map((k) => {
        const b = bal.data[k];
        const quota = b.quota ?? 0;
        const left = b.available ?? 0;
        return {
          key: k,
          label: b.label,
          tag: LEAVE_LABEL[k],
          available: left,
          quota,
          used: b.used,
          pending: b.pending,
          color: colors[k] ?? "#00b484",
          hint: k === "comp_off" ? `${meta.comp_off_earned} earned` : undefined,
        };
      })}
    />
  );
}

export function Away() {
  const sm = useHRSummary().data;
  const today = useHRSettings().data?.today ?? "";
  if (!sm || (!sm.on_leave_today.length && !sm.upcoming_leave.length)) return null;
  const upcoming = sm.upcoming_leave.filter((l) => l.start_date > today);
  return (
    <div className={cn(FLOAT_GLASS, "p-5")}>
      <h3 className="mb-3 text-sm font-bold text-stone-900">Who's away</h3>
      <div className="flex flex-wrap gap-2">
        {sm.on_leave_today.map((p) => (
          <span key={p.user_id} className="inline-flex items-center gap-2 rounded-full bg-sky-50 py-1 pl-1 pr-3 text-xs font-semibold text-sky-800">
            <Avatar name={p.name} size="sm" /> {p.name} · today{p.half_day ? " (half)" : ""} till {fmtDate(p.end_date)}
          </span>
        ))}
        {upcoming.map((l) => (
          <span key={l.id} className="inline-flex items-center gap-2 rounded-full bg-stone-100 py-1 pl-1 pr-3 text-xs font-medium text-stone-700">
            <Avatar name={l.user_name ?? "?"} size="sm" /> {l.user_name} · {fmtRange(l.start_date, l.end_date)}
          </span>
        ))}
      </div>
    </div>
  );
}

function Approvals({ l }: { l: Leave }) {
  if (!l.approvals.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {l.approvals.map((a) => (
        <span
          key={a.approver_id}
          title={`${a.name}: ${a.status}${a.comment ? ` — “${a.comment}”` : ""}`}
          className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
            a.status === "approved" ? "bg-emerald-50 text-emerald-700" : a.status === "rejected" ? "bg-rose-50 text-rose-700" : "bg-stone-100 text-stone-500")}
        >
          {a.status === "approved" ? <Check className="size-3" /> : a.status === "rejected" ? <X className="size-3" /> : <Clock className="size-3" />}
          {a.name?.split(" ")[0]}
        </span>
      ))}
    </span>
  );
}

function LeaveRow({ l, showName, actions, onOpen }: { l: Leave; showName?: boolean; actions?: React.ReactNode; onOpen: () => void }) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-4 hover:bg-stone-50/60">
      {showName && <Avatar name={l.user_name ?? "?"} />}
      <button className="min-w-0 flex-1 text-left" onClick={onOpen}>
        <div className="flex flex-wrap items-center gap-2">
          {showName && <span className="font-semibold text-stone-900">{l.user_name}</span>}
          <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-bold", TYPE_TONE[l.leave_type])}>{LEAVE_LABEL[l.leave_type]}</span>
          <span className="text-sm font-semibold text-stone-800">{span(l)}</span>
          <span className="text-xs text-stone-500">· {length(l)}</span>
        </div>
        {l.reason && <p className="mt-1 line-clamp-2 text-sm text-stone-600">{l.reason}</p>}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-400">
          Applied {relTime(l.created_at)}
          {l.decided_by && <span>· {l.status === "approved" ? "Approved" : "Rejected"} by {l.decided_by}</span>}
          {l.decision_note && <span className="text-stone-500">· “{l.decision_note}”</span>}
          <Approvals l={l} />
        </p>
      </button>
      <div className="flex items-center gap-2">
        <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset", LEAVE_STATUS[l.status])}>{l.status}</span>
        {actions}
      </div>
    </li>
  );
}

function List({ items, empty, render }: { items: Leave[] | undefined; empty: string; render: (l: Leave) => React.ReactNode }) {
  if (!items) return <PageLoader />;
  if (!items.length) return <EmptyState icon={<Palmtree className="size-6" />} title={empty} />;
  return <ul className="divide-y divide-stone-100">{items.map(render)}</ul>;
}

function Stats({ items }: { items: Leave[] | undefined }) {
  const l = items ?? [];
  const taken = l.filter((x) => x.status === "approved" && !["wfh", "permission"].includes(x.leave_type)).reduce((a, x) => a + x.days, 0);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      <Stat label="Total applied" value={l.length} />
      <Stat label="Approved" value={l.filter((x) => x.status === "approved").length} tone="text-emerald-700" />
      <Stat label="Pending" value={l.filter((x) => x.status === "pending").length} tone="text-amber-700" />
      <Stat label="Rejected" value={l.filter((x) => x.status === "rejected").length} tone="text-rose-600" />
      <Stat label="Days taken" value={taken} />
    </div>
  );
}

type Form = { leave_type: LeaveType; start_date: string; end_date: string; half_day: boolean; from_time: string; to_time: string; reason: string; approver_ids: number[] };

function ApplyModal({ open, onClose, editing }: { open: boolean; onClose: () => void; editing: Leave | null }) {
  const settings = useHRSettings().data;
  const bal = useLeaveBalance().data;
  const approvers = useApprovers().data ?? [];
  const today = settings?.today ?? new Date().toISOString().slice(0, 10);
  const [f, setF] = useState<Form>(() =>
    editing
      ? { leave_type: editing.leave_type, start_date: editing.start_date, end_date: editing.end_date, half_day: editing.half_day, from_time: editing.from_time ?? "10:00", to_time: editing.to_time ?? "12:00", reason: editing.reason ?? "", approver_ids: editing.approvals.map((a) => a.approver_id) }
      : { leave_type: "casual", start_date: addDays(today, 1), end_date: addDays(today, 1), half_day: false, from_time: "09:30", to_time: "11:30", reason: "", approver_ids: [] },
  );
  const [touchedApprovers, setTouched] = useState(!!editing);
  const approverIds = touchedApprovers ? f.approver_ids : approvers.filter((a) => a.reports_to).map((a) => a.id);
  const save = useHRMutation(async (body: object) => (editing ? (await api.put<Leave>(`/api/hr/leaves/${editing.id}`, body)).data : (await api.post<Leave>("/api/hr/leaves", body)).data));
  const perm = f.leave_type === "permission";
  const single = f.start_date === f.end_date;
  const enabledTypes = TYPES.filter((t) => t !== "comp_off" || settings?.comp_off_enabled);

  // Same rule as the server: weekly offs and (company-wide) holidays don't count.
  const days = useMemo(() => {
    if (!settings || !f.start_date || !f.end_date || f.end_date < f.start_date) return 0;
    const hol = new Set(settings.holidays.filter((h) => h.scope === "org").map((h) => h.date));
    let n = 0;
    for (let d = f.start_date; d <= (perm ? f.start_date : f.end_date); d = addDays(d, 1)) {
      const wd = (parseDate(d).getDay() + 6) % 7;
      if (!settings.weekly_off.includes(wd) && !hol.has(d)) n++;
      if (n > 400) break;
    }
    return f.half_day && single && n ? 0.5 : n;
  }, [settings, f, single, perm]);
  const avail = bal?.[f.leave_type]?.available;
  const sm = useHRSummary().data;
  const targetEnd = perm ? f.start_date : f.end_date;
  const timeErr = perm && f.from_time && f.to_time && f.to_time <= f.from_time ? "End time must be after start time" : null;
  const dateErr = !perm && f.start_date && f.end_date && f.end_date < f.start_date ? "End date can't be before start date" : null;
  const overBalance = avail != null && days > avail && !perm;
  const overlaps = useMemo(() => {
    if (!sm || !f.start_date || !targetEnd) return [];
    const names = new Set<string>();
    for (const p of sm.on_leave_today) {
      if (p.end_date >= f.start_date && today <= targetEnd) names.add(p.name);
    }
    for (const l of sm.upcoming_leave) {
      if (l.start_date <= targetEnd && l.end_date >= f.start_date && l.user_name) names.add(l.user_name);
    }
    return [...names];
  }, [sm, f.start_date, targetEnd, today]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (timeErr) return toast.error(timeErr);
    if (dateErr) return toast.error(dateErr);
    try {
      await save.mutateAsync({
        leave_type: f.leave_type,
        start_date: f.start_date,
        end_date: perm ? f.start_date : f.end_date,
        half_day: !perm && f.half_day && single,
        from_time: perm ? f.from_time : null,
        to_time: perm ? f.to_time : null,
        reason: f.reason.trim(),
        approver_ids: approverIds,
      });
      toast.success(editing ? "Request updated" : "Request sent", { description: approverIds.length ? "Waiting for the approvers you picked." : "Waiting for a manager's approval." });
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <GlassModal open={open} onClose={onClose} title={editing ? "Edit request" : "Apply for leave"} subtitle="Live balance impact & team overlap check" width="max-w-4xl">
      <form onSubmit={submit} className="grid gap-5 md:grid-cols-[1fr_270px]">
        <div className={cn(GLASS_SUB, "space-y-4 p-4")}>
          <div>
            <label className="label">Type</label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {enabledTypes.map((t) => {
                const a = bal?.[t]?.available;
                return (
                  <button type="button" key={t} onClick={() => setF({ ...f, leave_type: t })}
                    className={cn("rounded-xl border px-3 py-2 text-left text-sm transition", f.leave_type === t ? "border-transparent bg-qorvex text-white shadow-xs" : "border-white/80 bg-white/70 hover:bg-white")}>
                    <span className="block font-semibold">{LEAVE_LABEL[t]}</span>
                    <span className={cn("text-[11px]", f.leave_type === t ? "text-stone-300" : "text-stone-400")}>
                      {t === "permission" ? "A few hours" : t === "wfh" ? "Counts as worked" : a == null ? "No limit" : `${a} left`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {perm ? (
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="label" htmlFor="lv-day">Date</label>
                <input id="lv-day" type="date" className={STUDIO_INPUT} required value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="lv-ft">From</label>
                <input id="lv-ft" type="time" className={STUDIO_INPUT} required value={f.from_time} onChange={(e) => setF({ ...f, from_time: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="lv-tt">To</label>
                <input id="lv-tt" type="time" className={cn(STUDIO_INPUT, invalidInputCls(!!timeErr))} required value={f.to_time} onChange={(e) => setF({ ...f, to_time: e.target.value })} />
                {timeErr && <span className="mt-1 block text-[11px] text-rose-600">{timeErr}</span>}
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="label" htmlFor="lv-from">From</label>
                  <input id="lv-from" type="date" className={STUDIO_INPUT} required value={f.start_date}
                    onChange={(e) => setF({ ...f, start_date: e.target.value, end_date: f.end_date < e.target.value ? e.target.value : f.end_date })} />
                </div>
                <div>
                  <label className="label" htmlFor="lv-to">To</label>
                  <input id="lv-to" type="date" className={cn(STUDIO_INPUT, invalidInputCls(!!dateErr))} required min={f.start_date} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} />
                  {dateErr && <span className="mt-1 block text-[11px] text-rose-600">{dateErr}</span>}
                </div>
              </div>
              <label className={cn("flex items-center gap-2 text-sm", single ? "text-stone-700" : "text-stone-300")}>
                <input type="checkbox" className="size-4 accent-brand-600" disabled={!single} checked={f.half_day && single} onChange={(e) => setF({ ...f, half_day: e.target.checked })} />
                Half day
              </label>
            </>
          )}
          <div>
            <label className="label">Approvers</label>
            {approvers.length === 0 ? <p className="text-xs text-stone-500">No managers to pick. An admin will decide.</p> : (
              <div className="flex flex-wrap gap-2">
                {approvers.map((a) => {
                  const on = approverIds.includes(a.id);
                  return (
                    <button type="button" key={a.id}
                      onClick={() => { setTouched(true); setF({ ...f, approver_ids: on ? approverIds.filter((x) => x !== a.id) : [...approverIds, a.id] }); }}
                      className={cn("inline-flex items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-xs font-semibold ring-1 transition", on ? "bg-qorvex text-white ring-stone-900" : "bg-white/80 text-stone-600 ring-stone-200 hover:ring-stone-300")}>
                      <Avatar name={a.name} size="sm" /> {a.name}{a.reports_to && <span className={on ? "text-stone-300" : "text-stone-400"}>· your manager</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div>
            <label className="label" htmlFor="lv-reason">Reason</label>
            <textarea id="lv-reason" rows={2} className={cn(STUDIO_INPUT, "resize-none")} maxLength={1000} placeholder={perm ? "e.g. Bank work in the morning" : "e.g. Family function in Madurai"} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          </div>
        </div>

        {/* Live Balance Impact & Overlap Preview */}
        <aside className="flex flex-col justify-between overflow-hidden rounded-3xl border border-white/80 bg-white/80 shadow-[0_18px_45px_-18px_rgb(3_45_35/0.25)] backdrop-blur-xl">
          <div>
            <div className="bg-qorvex px-4 py-3.5 text-white">
              <p className="text-[10px] font-bold uppercase tracking-wider text-brand-200">{LEAVE_LABEL[f.leave_type]}</p>
              <p className="mt-0.5 text-base font-bold">
                {perm ? `${f.from_time} – ${f.to_time}` : `${days} working day${days === 1 ? "" : "s"}`}
              </p>
              <p className="text-[11px] text-stone-300">{fmtRange(f.start_date, targetEnd)}</p>
            </div>
            <div className="space-y-3 p-4 text-xs">
              {avail != null && !perm && (
                <div className={cn("rounded-2xl p-3", overBalance ? "bg-rose-50 text-rose-800" : "bg-brand-50/80 text-brand-900")}>
                  <p className="text-[10px] font-bold uppercase tracking-wide opacity-70">Balance impact</p>
                  <p className="mt-1 text-sm font-bold tabular-nums">
                    {avail} → {Math.max(0, avail - days)} left
                  </p>
                  {overBalance && <p className="mt-1 text-[11px]">Exceeds available quota by {days - avail} day(s)</p>}
                </div>
              )}
              {days === 0 && (
                <p className="rounded-xl bg-amber-50 p-2.5 text-[11px] text-amber-800">Selected date is a weekly off or holiday.</p>
              )}
              {overlaps.length > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-3 text-amber-900">
                  <p className="flex items-center gap-1.5 text-[11px] font-bold">
                    <AlertTriangle className="size-3.5 shrink-0" /> Team overlap
                  </p>
                  <p className="mt-1 text-[11px]">Also away: {overlaps.join(", ")}</p>
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-stone-200/60 bg-white/60 p-3">
            <button type="button" className="btn-ghost py-1.5 text-xs" onClick={onClose}>Cancel</button>
            <button className="btn-primary py-1.5 text-xs" disabled={save.isPending || days === 0 || !!timeErr || !!dateErr}>{save.isPending && <Spinner className="size-3.5 text-white" />} {editing ? "Save" : "Send request"}</button>
          </div>
        </aside>
      </form>
    </GlassModal>
  );
}

function Details({ leave, onClose, onReject, onApprove }: { leave: Leave | null; onClose: () => void; onReject: (l: Leave) => void; onApprove: (l: Leave) => void }) {
  return (
    <Modal open={!!leave} onClose={onClose} title="Request details">
      {leave && (
        <div className="space-y-4 text-sm">
          <div className="flex items-center gap-3">
            <Avatar name={leave.user_name ?? "?"} />
            <div className="flex-1">
              <p className="font-semibold text-stone-900">{leave.user_name}</p>
              <p className="text-xs text-stone-500">Applied {dateTime(leave.created_at)}</p>
            </div>
            <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ring-1 ring-inset", LEAVE_STATUS[leave.status])}>{leave.status}</span>
          </div>
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-stone-50 p-4">
            <div><dt className="text-xs text-stone-500">Type</dt><dd className="font-semibold">{LEAVE_LABEL[leave.leave_type]}</dd></div>
            <div><dt className="text-xs text-stone-500">Length</dt><dd className="font-semibold">{length(leave)}</dd></div>
            <div className="col-span-2"><dt className="text-xs text-stone-500">When</dt><dd className="font-semibold">{span(leave)}</dd></div>
            {leave.reason && <div className="col-span-2"><dt className="text-xs text-stone-500">Reason</dt><dd>{leave.reason}</dd></div>}
          </dl>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-400">Approvals</p>
            {leave.approvals.length === 0 ? (
              <p className="text-stone-500">{leave.decided_by ? `${leave.status === "approved" ? "Approved" : "Rejected"} by ${leave.decided_by}` : "Any manager can decide."}{leave.decision_note && ` · “${leave.decision_note}”`}</p>
            ) : (
              <ul className="space-y-2">
                {leave.approvals.map((a) => (
                  <li key={a.approver_id} className="flex items-start gap-3">
                    <Avatar name={a.name ?? "?"} size="sm" />
                    <div className="flex-1">
                      <p className="font-medium text-stone-800">{a.name}</p>
                      {a.comment && <p className="text-xs text-stone-500">“{a.comment}”</p>}
                    </div>
                    <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize", a.status === "approved" ? "bg-emerald-50 text-emerald-700" : a.status === "rejected" ? "bg-rose-50 text-rose-700" : "bg-stone-100 text-stone-500")}>
                      {a.status}{a.decided_at && ` · ${relTime(a.decided_at)}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {leave.can_decide && (
            <div className="flex justify-end gap-2 border-t border-stone-100 pt-4">
              <button className="btn-outline text-rose-600 hover:bg-rose-50" onClick={() => onReject(leave)}><X className="size-4" /> Reject</button>
              <button className="btn bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => onApprove(leave)}><Check className="size-4" /> Approve</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function RejectModal({ leave, onClose }: { leave: Leave | null; onClose: () => void }) {
  const [note, setNote] = useState("");
  const decide = useHRMutation(async (b: { id: number; approve: boolean; note: string }) => (await api.post(`/api/hr/leaves/${b.id}/decision`, b)).data);
  return (
    <Modal open={!!leave} onClose={onClose} title="Reject request">
      {leave && (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await decide.mutateAsync({ id: leave.id, approve: false, note: note.trim() });
              toast.success("Request rejected");
              setNote("");
              onClose();
            } catch (err) {
              toast.error(errorMessage(err));
            }
          }}
        >
          <p className="text-sm text-stone-600">{leave.user_name} · {LEAVE_LABEL[leave.leave_type]} · {span(leave)}</p>
          <div>
            <label className="label" htmlFor="rj-note">Reason (shown to {leave.user_name?.split(" ")[0]})</label>
            <textarea id="rj-note" rows={3} required className="input resize-none" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Month-end closing week, please pick another day" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn bg-rose-600 text-white hover:bg-rose-700" disabled={decide.isPending || !note.trim()}>Reject</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

type DateMode = "all" | "day" | "month" | "custom";

function Filters({ today, q, setQ }: { today: string; q: LeaveQuery; setQ: (q: LeaveQuery) => void }) {
  const [mode, setMode] = useState<DateMode>("all");
  const [month, setMonth] = useState(today.slice(0, 7));
  const setDates = (m: DateMode, mo = month) => {
    setMode(m);
    if (m === "all") setQ({ ...q, start: undefined, end: undefined });
    if (m === "day") setQ({ ...q, start: today, end: today });
    if (m === "month") setQ({ ...q, ...monthRange(mo) });
    if (m === "custom") setQ({ ...q, start: q.start ?? addDays(today, -30), end: q.end ?? today });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 px-4 py-3">
      <Seg value={mode} onChange={(m) => setDates(m)} options={[["all", "All"], ["day", "Day"], ["month", "Month"], ["custom", "Custom"]]} />
      {mode === "day" && <input type="date" className="input w-auto py-1.5 text-sm" value={q.start ?? today} onChange={(e) => setQ({ ...q, start: e.target.value, end: e.target.value })} aria-label="Day" />}
      {mode === "month" && <MonthPicker value={month} onChange={(m) => { setMonth(m); setQ({ ...q, ...monthRange(m) }); }} />}
      {mode === "custom" && (
        <>
          <input type="date" className="input w-auto py-1.5 text-sm" value={q.start ?? ""} onChange={(e) => setQ({ ...q, start: e.target.value })} aria-label="From" />
          <span className="text-xs text-stone-400">to</span>
          <input type="date" className="input w-auto py-1.5 text-sm" value={q.end ?? ""} onChange={(e) => setQ({ ...q, end: e.target.value })} aria-label="To" />
        </>
      )}
      <select className="input ml-auto w-auto py-1.5 text-xs" value={q.leave_type ?? ""} onChange={(e) => setQ({ ...q, leave_type: (e.target.value || undefined) as LeaveType | undefined })} aria-label="Type">
        <option value="">All types</option>
        {TYPES.map((t) => <option key={t} value={t}>{LEAVE_LABEL[t]}</option>)}
      </select>
      <select className="input w-auto py-1.5 text-xs" value={q.status ?? ""} onChange={(e) => setQ({ ...q, status: (e.target.value || undefined) as LeaveStatus | undefined })} aria-label="Status">
        <option value="">All statuses</option>
        <option value="pending">Pending</option>
        <option value="approved">Approved</option>
        <option value="rejected">Rejected</option>
        <option value="cancelled">Cancelled</option>
      </select>
    </div>
  );
}

export default function LeavesPage() {
  const { user, isManager } = useAuth();
  const [tab, setTab] = useState<Tab>("mine");
  const [applying, setApplying] = useState<Leave | "new" | null>(null);
  const [rejecting, setRejecting] = useState<Leave | null>(null);
  const [details, setDetails] = useState<Leave | null>(null);
  const today = useHRSettings().data?.today ?? "";
  const [mineQ, setMineQ] = useState<LeaveQuery>({ scope: "mine" });
  const [teamQ, setTeamQ] = useState<LeaveQuery>({ scope: "team" });
  const summary = useHRSummary();
  const mine = useLeaves(mineQ);
  const pending = useLeaves({ scope: "approvals" });
  const team = useLeaves(teamQ);
  const act = useHRMutation(async ({ id, path, body }: { id: number; path: string; body?: object }) => (await api.post(`/api/hr/leaves/${id}/${path}`, body ?? {})).data);

  async function run(id: number, path: string, body: object | undefined, msg: string) {
    try {
      await act.mutateAsync({ id, path, body });
      toast.success(msg);
      setDetails(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const nPending = summary.data?.pending_approvals ?? 0;
  const tabs: [Tab, React.ReactNode][] = [["mine", "My requests"]];
  if (isManager || nPending) tabs.push(["approvals", <span key="a" className="inline-flex items-center gap-1.5">Approvals{!!nPending && <span className="rounded-full bg-amber-500 px-1.5 text-[11px] text-white tabular-nums">{nPending}</span>}</span>]);
  if (isManager) tabs.push(["team", "All requests"]);

  const ownActions = (l: Leave) => (
    <>
      {l.can_edit && <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setApplying(l)} aria-label="Edit"><Pencil className="size-3.5" /> Edit</button>}
      {(l.status === "pending" || (l.status === "approved" && (isManager || l.start_date > today))) && (l.user_id === user?.id || isManager) && (
        <button className="btn-ghost px-2.5 py-1 text-xs text-stone-500" disabled={act.isPending}
          onClick={() => confirm(l.status === "pending" ? "Revoke this request?" : "Cancel this approved leave?") && run(l.id, "cancel", undefined, l.status === "pending" ? "Request revoked" : "Leave cancelled")}>
          {l.status === "pending" ? "Revoke" : "Cancel"}
        </button>
      )}
    </>
  );
  const decideActions = (l: Leave) =>
    l.can_decide ? (
      <>
        <button className="btn-outline px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-50" onClick={() => setRejecting(l)}><X className="size-3.5" /> Reject</button>
        <button className="btn bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-700" disabled={act.isPending}
          onClick={() => run(l.id, "decision", { approve: true }, `Approved ${l.user_name}'s request`)}><Check className="size-3.5" /> Approve</button>
      </>
    ) : null;

  const current = tab === "mine" ? mine.data : tab === "approvals" ? pending.data : team.data;

  return (
    <PeopleStage className="animate-fade-in space-y-6">
      <PageHeader
        title="Leave"
        subtitle="Leave, work from home and permissions. Track your balance and approvals."
        actions={<button className="btn-primary" onClick={() => setApplying("new")}><CalendarPlus className="size-4" /> Apply</button>}
      />
      <Balance />
      <Away />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab !== "approvals" && <Stats items={current} />}
      <div className={FLOAT_GLASS}>
        {tab === "mine" && <Filters today={today} q={mineQ} setQ={setMineQ} />}
        {tab === "team" && <Filters today={today} q={teamQ} setQ={setTeamQ} />}
        {tab === "mine" && <List items={mine.data} empty="No requests yet" render={(l) => <LeaveRow key={l.id} l={l} onOpen={() => setDetails(l)} actions={ownActions(l)} />} />}
        {tab === "approvals" && <List items={pending.data} empty="Nothing waiting for you" render={(l) => <LeaveRow key={l.id} l={l} showName onOpen={() => setDetails(l)} actions={decideActions(l)} />} />}
        {tab === "team" && <List items={team.data} empty="No requests" render={(l) => <LeaveRow key={l.id} l={l} showName onOpen={() => setDetails(l)} actions={decideActions(l) ?? (l.status === "approved" ? ownActions(l) : null)} />} />}
      </div>

      {applying && <ApplyModal key={applying === "new" ? "new" : applying.id} open onClose={() => setApplying(null)} editing={applying === "new" ? null : applying} />}
      <RejectModal leave={rejecting} onClose={() => { setRejecting(null); setDetails(null); }} />
      <Details leave={details} onClose={() => setDetails(null)} onReject={(l) => setRejecting(l)} onApprove={(l) => run(l.id, "decision", { approve: true }, `Approved ${l.user_name}'s request`)} />
    </PeopleStage>
  );
}
