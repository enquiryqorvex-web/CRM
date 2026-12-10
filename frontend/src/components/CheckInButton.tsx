import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CheckCircle2, ChevronDown, Coffee, Hourglass, Loader2, LogIn, LogOut, Moon, Palmtree, Zap } from "lucide-react";
import { toast } from "sonner";
import { Modal } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import { currentPosition, distanceLabel, fmtHours, fmtMin, fmtTime, PRESENCE, useHRMutation, useMyDay, type MyDay, type Presence } from "@/lib/hr";

/** Header widget: check in, switch between working / break / away, check out. Location is sent with each punch. */
export function CheckInButton() {
  const day = useMyDay();
  const [locating, setLocating] = useState(false);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false); // late: ask for the reason first
  const box = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const punch = useHRMutation(async ({ out, body }: { out: boolean; body: object }) => (await api.post<MyDay>(`/api/hr/attendance/${out ? "check-out" : "check-in"}`, body)).data);
  const presence = useHRMutation(async (status: Presence) => (await api.post<MyDay>("/api/hr/attendance/presence", { status })).data);

  const d = day.data;
  if (!d) return null;
  const rec = d.record;

  async function go(out: boolean, lateReason?: string) {
    if (!out && d!.needs_late_reason && !lateReason) {
      setAsking(true);
      return;
    }
    setOpen(false);
    setLocating(true);
    let body: object = {};
    try {
      body = await currentPosition();
    } catch (e) {
      if (d!.require_location) {
        toast.error(e instanceof Error ? e.message : "Location is required");
        setLocating(false);
        return;
      }
    } finally {
      setLocating(false);
    }
    try {
      const r = await punch.mutateAsync({ out, body: lateReason ? { ...body, late_reason: lateReason } : body });
      setAsking(false);
      if (r.approval_pending) {
        toast.success(`Sent to ${r.approver} for approval`, { description: "Your check-in starts counting once it's approved." });
        return;
      }
      const loc = out ? r.record?.out_location : r.record?.in_location;
      const where = loc?.in_office ? "at the office" : loc?.distance_m != null ? `${distanceLabel(loc.distance_m)} from the office` : "";
      toast.success(out ? `Checked out · ${fmtHours(r.record?.hours ?? 0)} today` : `Checked in at ${fmtTime(r.record?.check_in_at)}`, {
        description: where ? `Location saved ${where}.` : undefined,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function setStatus(s: Presence) {
    setOpen(false);
    try {
      await presence.mutateAsync(s);
      toast.success(s === "online" ? "Back to work" : s === "break" ? "Break started" : "Marked as stepped away");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const busy = locating || punch.isPending || presence.isPending;
  const spinner = <Loader2 className="size-4 animate-spin" />;

  if (rec?.check_out_at)
    return (
      <Link to="/attendance" className="hidden items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-stone-500 hover:bg-stone-100 sm:inline-flex">
        <CheckCircle2 className="size-4 text-emerald-500" /> Day done · {fmtHours(rec.hours)}
      </Link>
    );

  if (rec && d.approval_pending)
    return (
      <Link
        to="/attendance"
        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
        title={`Late check-in at ${fmtTime(rec.check_in_at)} · waiting for ${d.approver}`}
      >
        <Hourglass className="size-4" /> <span className="hidden sm:inline">Waiting for approval</span>
      </Link>
    );

  if (rec) {
    const live = (Date.now() - new Date(rec.check_in_at).getTime()) / 3_600_000;
    const p = PRESENCE[d.presence];
    const overBreak = d.max_break_min > 0 && d.break_used_min >= d.max_break_min;
    return (
      <div ref={box} className="relative">
        <button
          className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          onClick={() => setOpen((o) => !o)}
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          {busy ? spinner : (
            <span className="relative flex size-2">
              {d.presence === "online" && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />}
              <span className={cn("relative inline-flex size-2 rounded-full", p.dot)} />
            </span>
          )}
          <span className="hidden sm:inline">{p.label}</span>
          <span className="tabular-nums text-stone-500">{fmtHours(live)}</span>
          <ChevronDown className="size-3.5 text-stone-400" />
        </button>
        {open && (
          <div className="absolute right-0 z-40 mt-1.5 w-64 rounded-xl border border-stone-200 bg-white p-1.5 shadow-pop" role="menu">
            <p className="px-2.5 pb-1.5 pt-1 text-[11px] text-stone-500">
              In since {fmtTime(rec.check_in_at)}
              {d.max_break_min > 0 && <> · break {fmtMin(d.break_used_min) === "—" ? "0m" : fmtMin(d.break_used_min)} of {d.max_break_min}m</>}
            </p>
            {d.presence !== "online" && (
              <MenuItem icon={<Zap className="size-4 text-emerald-600" />} onClick={() => setStatus("online")}>Back to work</MenuItem>
            )}
            {d.presence !== "break" && (
              <MenuItem icon={<Coffee className="size-4 text-amber-600" />} onClick={() => setStatus("break")} disabled={overBreak} hint={overBreak ? "Break time used up" : undefined}>
                Take a break
              </MenuItem>
            )}
            {d.presence !== "offline" && (
              <MenuItem icon={<Moon className="size-4 text-stone-500" />} onClick={() => setStatus("offline")}>Step away</MenuItem>
            )}
            <div className="my-1 border-t border-stone-100" />
            <MenuItem icon={<LogOut className="size-4 text-rose-600" />} onClick={() => go(true)}>Check out</MenuItem>
            <Link to="/attendance" onClick={() => setOpen(false)} className="block px-2.5 py-1.5 text-[11px] font-semibold text-stone-500 hover:text-stone-800">
              Open attendance →
            </Link>
          </div>
        )}
      </div>
    );
  }

  if (d.on_leave)
    return (
      <span className="hidden items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-sky-700 sm:inline-flex">
        <Palmtree className="size-4" /> On leave today
      </span>
    );

  const blocked = !d.can_check_in;
  return (
    <>
    <button
      className={cn("btn px-3 py-2 text-xs", blocked ? "btn-outline text-stone-400" : d.working_day ? "bg-emerald-600 text-white hover:bg-emerald-700" : "btn-outline")}
      disabled={busy || blocked}
      onClick={() => go(false)}
      title={d.check_in_block ?? (d.holiday ? `Today is a holiday: ${d.holiday}` : !d.working_day ? "Today is a weekly off" : `Work starts at ${d.work_start}`)}
    >
      {busy ? spinner : <LogIn className="size-4" />} {locating ? "Getting location…" : d.needs_late_reason ? "Check in (late)" : "Check in"}
    </button>
    <LateReason open={asking} d={d} busy={busy} onClose={() => setAsking(false)} onSubmit={(reason) => go(false, reason)} />
    </>
  );
}

function LateReason({ open, d, busy, onClose, onSubmit }: { open: boolean; d: MyDay; busy: boolean; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const late = d.late_by_min >= 60 ? `${Math.floor(d.late_by_min / 60)}h ${d.late_by_min % 60}m` : `${d.late_by_min} min`;
  const ok = reason.trim().length >= 5;
  return (
    <Modal open={open} onClose={onClose} title="You're late today">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSubmit(reason.trim());
        }}
      >
        <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Work started at <b>{d.work_start}</b>. You're <b>{late}</b> late. Your check-in goes to <b>{d.approver}</b> for approval and starts
          counting once it's approved.
        </div>
        <div>
          <label className="label" htmlFor="late-reason">Reason</label>
          <textarea
            id="late-reason"
            className="input min-h-24"
            maxLength={500}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Bus breakdown near Guindy, reached at 10:20"
          />
          <p className="mt-1 text-[11px] text-stone-400">A few words, so your team lead can approve it.</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!ok || busy}>{busy && <Loader2 className="size-4 animate-spin" />} Send for approval</button>
        </div>
      </form>
    </Modal>
  );
}

function MenuItem({ icon, children, onClick, disabled, hint }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; disabled?: boolean; hint?: string }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50">
      {icon}
      <span className="flex-1">{children}</span>
      {hint && <span className="text-[10px] text-stone-400">{hint}</span>}
    </button>
  );
}
