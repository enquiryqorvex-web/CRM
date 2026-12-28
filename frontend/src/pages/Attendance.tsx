import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Download, Pencil, Plus, Search, ShieldCheck, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { CheckInButton } from "@/components/CheckInButton";
import { LateApprovals, LateBanner } from "@/components/LateApprovals";
import { MonthPicker, Punch, Seg, Stat, StatusPill, Tabs, TimelineBar, TimelineList } from "@/components/hrui";
import { FLOAT_GLASS } from "@/components/PeopleVisuals";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import {
  addDays,
  DAY_STATUS,
  downloadFile,
  fmtDate,
  fmtHours,
  fmtMin,
  fmtSec,
  fmtTime,
  hhmm,

  LEAVE_LABEL,
  monthLabel,
  monthRange,
  parseDate,
  PRESENCE,
  useAttendanceReport,
  useBoard,
  useDepartments,
  useEmployees,
  useHolidays,
  useHRMutation,
  useHRSettings,
  useHRSummary,
  useMonitoringRecord,
  useMyDay,
  useTimeline,
  WEEKDAYS,
  type DayStatus,
  type Holiday,
  type MyDay,
  type ReportDay,
  type ReportEmployee,
  type ReportSummary,
} from "@/lib/hr";

type Tab = "dashboard" | "logs" | "holidays" | "team" | "monitoring" | "late";

/* ------------------------------------------------------------------ dashboard */
function LiveClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <p className="text-4xl font-bold tabular-nums tracking-tight text-stone-900">
      {now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
    </p>
  );
}

function PreviousDayBanner({ d }: { d: MyDay }) {
  const p = d.previous;
  const [time, setTime] = useState(p?.check_out_at ? hhmm(p.check_out_at) : d.work_end);
  const fix = useHRMutation(async () => (await api.post("/api/hr/attendance/fix-checkout", { record_id: p!.id, time })).data);
  if (!p) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
      <AlertTriangle className="size-5 shrink-0 text-amber-600" />
      <p className="flex-1 text-amber-900">
        You didn't check out on <b>{fmtDate(p.day, { weekday: "short", day: "numeric", month: "short" })}</b>.{" "}
        {p.check_out_at ? <>We closed it at <b>{fmtTime(p.check_out_at)}</b> (your last activity).</> : "It's still open."} If that's wrong, set the time you actually left.
      </p>
      <input type="time" className="input w-32 py-1.5" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Actual check-out time" />
      <button
        className="btn-primary py-1.5 text-sm"
        disabled={fix.isPending || !time}
        onClick={() => fix.mutateAsync().then(() => toast.success("Check-out time saved"), (e) => toast.error(errorMessage(e)))}
      >
        Save
      </button>
    </div>
  );
}

function Dashboard({ d }: { d: MyDay }) {
  const rec = d.record;
  const month = d.today.slice(0, 7);
  const { start } = monthRange(month);
  const rep = useAttendanceReport(start, d.today);
  const me = rep.data?.employees[0];
  const recent = (me?.days ?? []).slice(-10).reverse().filter((x) => x.status !== "none");
  const breakPct = d.max_break_min ? Math.min(100, (d.break_used_min / d.max_break_min) * 100) : 0;
  return (
    <div className="space-y-5">
      <PreviousDayBanner d={d} />
      <LateBanner d={d} />
      <div className={cn(FLOAT_GLASS, "grid gap-6 p-5 lg:grid-cols-[1fr_auto]")}>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-400">{fmtDate(d.today, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
          <LiveClock />
          <p className="mt-1 text-sm text-stone-500">
            <Clock className="mr-1 inline size-3.5" />
            Shift {d.work_start} – {d.work_end} · {d.required_hours}h a day
            {d.window.enabled && !rec && <> · check-in {fmtTime(d.window.opens_at)}–{fmtTime(d.window.closes_at)}</>}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {d.holiday && <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">{d.holiday}</span>}
            {!d.working_day && !d.holiday && <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-600">Weekly off · comp off if you work</span>}
            {d.wfh && <span className="rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-700">Working from home</span>}
            {d.permission && <span className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700">Permission {d.permission.from_time}–{d.permission.to_time}</span>}
            {rec?.late && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">Late check-in</span>}
          </div>
          {!rec && d.check_in_block && <p className="mt-3 text-sm font-medium text-rose-600">{d.check_in_block}</p>}
          {rec && !rec.check_out_at && d.past_work_end && <p className="mt-3 text-sm font-medium text-amber-700">Shift is over. Remember to check out before you leave.</p>}
        </div>
        <div className="flex items-start lg:justify-end"><CheckInButton /></div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="stat-tile">
          <p className="stat-label">Check in</p>
          <Punch at={rec?.check_in_at} place={rec?.in_location} />
        </div>
        <div className="stat-tile">
          <p className="stat-label">Check out</p>
          <Punch at={rec?.check_out_at} place={rec?.out_location} auto={rec?.auto_checkout} />
        </div>
        <Stat label="Worked" value={rec ? fmtHours(rec.hours) : "—"} hint={rec && rec.hours < d.required_hours ? `${fmtHours(d.required_hours - rec.hours)} to go` : rec ? "Target met" : undefined} />
        <div className="stat-tile">
          <p className="stat-label">Break</p>
          <p className="stat-value">{d.break_used_min ? fmtMin(d.break_used_min) : "0m"}</p>
          {d.max_break_min > 0 && (
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-stone-100">
              <div className={cn("h-full rounded-full", breakPct >= 100 ? "bg-rose-500" : "bg-amber-400")} style={{ width: `${breakPct}%` }} />
            </div>
          )}
        </div>
        <Stat label="Idle" value={rec ? fmtMin(rec.idle_min) : "—"} hint="Away beyond the daily allowance" />
      </div>

      <div className="card p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-stone-900">Today's timeline</h3>
          <div className="flex gap-3 text-[11px] text-stone-500">
            {(["online", "break", "offline", "idle", "screen_off"] as const).map((k) => (
              <span key={k} className="inline-flex items-center gap-1"><span className={cn("size-2 rounded-full", PRESENCE[k].dot)} />{PRESENCE[k].label}</span>
            ))}
          </div>
        </div>
        {d.timeline.length ? (
          <div className="space-y-4">
            <TimelineBar entries={d.timeline} start={rec?.check_in_at} end={rec?.check_out_at ?? undefined} />
            <TimelineList entries={d.timeline} />
          </div>
        ) : (
          <p className="text-sm text-stone-400">Check in to start today's timeline.</p>
        )}
      </div>

      {me && (
        <>
          <h3 className="pt-1 text-sm font-bold text-stone-900">{monthLabel(month)} so far</h3>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Present" value={`${me.summary.attended}/${me.summary.working_days}`} hint={me.summary.wfh ? `incl. ${me.summary.wfh} WFH` : "working days"} />
            <Stat label="Late" value={me.summary.late} tone={me.summary.late ? "text-amber-700" : undefined} />
            <Stat label="Leave" value={me.summary.leave} />
            <Stat label="Hours" value={fmtHours(me.summary.hours)} hint={me.summary.short_days ? `${me.summary.short_days} short day(s)` : undefined} />
          </div>
          <div className="card overflow-hidden">
            <DayTable days={recent} />
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ day table, calendar */
function DayTable({ days, onEdit, onOpen }: { days: ReportDay[]; onEdit?: (d: ReportDay) => void; onOpen?: (d: ReportDay) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            <th className="px-4 py-3">Date</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3">Check in</th>
            <th className="px-4 py-3">Check out</th>
            <th className="px-4 py-3 text-right">Hours</th>
            <th className="px-4 py-3 text-right">Break</th>
            <th className="px-4 py-3 text-right">Idle</th>
            <th className="px-4 py-3">Note</th>
            {onEdit && <th className="px-4 py-3" />}
          </tr>
        </thead>
        <tbody>
          {days.length === 0 && <tr><td colSpan={9} className="px-4 py-10 text-center text-stone-400">Nothing to show.</td></tr>}
          {days.map((d) => (
            <tr key={d.date} className={cn("border-b border-stone-100 last:border-0", onOpen && d.record && "cursor-pointer hover:bg-stone-50")} onClick={() => onOpen && d.record && onOpen(d)}>
              <td className="whitespace-nowrap px-4 py-2.5 font-medium text-stone-800">{fmtDate(d.date, { weekday: "short", day: "numeric", month: "short" })}</td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <StatusPill status={d.status} />
                {d.record?.short_day && <span className="ml-1.5 text-[11px] font-semibold text-orange-600">Short</span>}
                {d.record?.edited && <span className="ml-1.5 text-[11px] text-stone-400" title="Changed by a manager">edited</span>}
                {d.leave_type && d.status === "leave" && <span className="ml-1.5 text-xs text-stone-400">{LEAVE_LABEL[d.leave_type]}</span>}
                {d.holiday && <span className="ml-1.5 text-xs text-violet-600">{d.holiday}</span>}
                {d.permission && <span className="ml-1.5 text-xs text-sky-600">Perm. {d.permission}</span>}
              </td>
              <td className="whitespace-nowrap px-4 py-2.5"><Punch at={d.check_in_at} place={d.record?.in_location} /></td>
              <td className="whitespace-nowrap px-4 py-2.5"><Punch at={d.check_out_at} place={d.record?.out_location} auto={d.record?.auto_checkout} /></td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-stone-700">{d.record ? (d.check_out_at ? fmtHours(d.hours) : <span className="text-emerald-600">Working</span>) : "—"}</td>
              <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">{d.record ? fmtMin(d.record.break_min) : "—"}</td>
              <td className={cn("px-4 py-2.5 text-right tabular-nums", d.record?.idle_min ? "text-orange-600" : "text-stone-500")}>{d.record ? fmtMin(d.record.idle_min) : "—"}</td>
              <td className="max-w-48 truncate px-4 py-2.5 text-xs text-stone-500" title={d.record?.note ?? undefined}>{d.record?.note ?? ""}</td>
              {onEdit && (
                <td className="px-2 py-2.5 text-right">
                  {d.status !== "none" && (
                    <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700" onClick={(e) => { e.stopPropagation(); onEdit(d); }} aria-label="Edit day">
                      <Pencil className="size-3.5" />
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MonthCalendar({ emp, today }: { emp: ReportEmployee; today: string }) {
  const first = parseDate(emp.days[0].date);
  const lead = (first.getDay() + 6) % 7; // Monday-first grid
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-stone-400">
        {WEEKDAYS.map((w) => <div key={w}>{w}</div>)}
      </div>
      <div className="mt-1.5 grid grid-cols-7 gap-1.5">
        {Array.from({ length: lead }).map((_, i) => <div key={`x${i}`} />)}
        {emp.days.map((d) => {
          const s = DAY_STATUS[d.status];
          const off = d.status === "weekly_off" || d.status === "holiday" || d.status === "none";
          return (
            <div
              key={d.date}
              title={[s.label, d.holiday, d.leave_type && `${LEAVE_LABEL[d.leave_type]}`].filter(Boolean).join(" · ")}
              className={cn("min-h-[64px] rounded-xl border p-1.5 text-left sm:p-2", off ? "border-transparent bg-stone-50" : "border-stone-200 bg-white", d.date === today && "ring-2 ring-stone-900")}
            >
              <div className="flex items-center justify-between">
                <span className={cn("text-xs font-bold", off ? "text-stone-400" : "text-stone-800")}>{parseDate(d.date).getDate()}</span>
                <span className={cn("size-2 rounded-full", s.dot)} />
              </div>
              {d.check_in_at ? (
                <p className="mt-1 hidden text-[10px] leading-tight text-stone-500 sm:block">{fmtTime(d.check_in_at)}<br />{d.check_out_at ? fmtTime(d.check_out_at) : "…"}</p>
              ) : d.status !== "none" && d.status !== "weekly_off" ? (
                <p className="mt-1 hidden truncate text-[10px] leading-tight text-stone-500 sm:block">{d.holiday ?? s.label}</p>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-stone-500">
        {(["present", "late", "half_day", "wfh", "leave", "absent", "holiday"] as DayStatus[]).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5"><span className={cn("size-2 rounded-full", DAY_STATUS[k].dot)} />{DAY_STATUS[k].label}</span>
        ))}
      </div>
    </div>
  );
}

function SummaryTiles({ s }: { s: ReportSummary }) {
  const pct = s.working_days ? Math.round((s.attended / s.working_days) * 100) : 0;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
      <Stat label="Attendance" value={`${pct}%`} hint={`${s.attended} of ${s.working_days} days`} />
      <Stat label="Late" value={s.late} />
      <Stat label="WFH" value={s.wfh} />
      <Stat label="Half days" value={s.half_day} />
      <Stat label="Leave" value={s.leave} />
      <Stat label="Absent" value={s.absent} tone={s.absent ? "text-rose-600" : undefined} />
      <Stat label="Short days" value={s.short_days} />
      <Stat label="Hours" value={fmtHours(s.hours)} hint={s.attended ? `${fmtHours(s.hours / s.attended)} a day` : undefined} />
    </div>
  );
}

/* ------------------------------------------------------------------ my logs */
function DayDetail({ day, userId, onClose }: { day: ReportDay | null; userId?: number; onClose: () => void }) {
  const tl = useTimeline(day?.date ?? null, userId);
  return (
    <Modal open={!!day} onClose={onClose} title={day ? fmtDate(day.date, { weekday: "long", day: "numeric", month: "long" }) : ""} width="max-w-2xl">
      {day && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <StatusPill status={day.status} />
            <span>In <Punch at={day.check_in_at} place={day.record?.in_location} /></span>
            <span>Out <Punch at={day.check_out_at} place={day.record?.out_location} auto={day.record?.auto_checkout} /></span>
            <span className="font-semibold">{fmtHours(day.hours)}</span>
          </div>
          {day.record && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Break" value={fmtMin(day.record.break_min)} />
              <Stat label="Idle" value={fmtMin(day.record.idle_min)} />
              <Stat label="Monitored" value={fmtSec(day.record.monitored_sec)} />
              <Stat label="Compliance" value={day.record.compliance_pct != null ? `${day.record.compliance_pct}%` : "—"} />
            </div>
          )}
          {tl.isLoading ? <PageLoader /> : tl.data && (
            <div className="space-y-3">
              <TimelineBar entries={tl.data.timeline} start={day.check_in_at ?? undefined} end={day.check_out_at ?? undefined} />
              <TimelineList entries={tl.data.timeline} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function MyLogs({ today }: { today: string }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [view, setView] = useState<"table" | "calendar">("table");
  const [open, setOpen] = useState<ReportDay | null>(null);
  const { start, end } = monthRange(month);
  const rep = useAttendanceReport(start, end > today ? today : end);
  const me = rep.data?.employees[0];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MonthPicker value={month} onChange={setMonth} />
        <div className="flex items-center gap-2">
          <Seg value={view} onChange={setView} options={[["table", "Table"], ["calendar", "Calendar"]]} />
          <button className="btn-outline py-2 text-sm" onClick={() => downloadFile("/api/hr/attendance/export", { start, end, mode: "detail", format: "xlsx" }, `attendance-${month}.xlsx`).catch((e) => toast.error(errorMessage(e)))}>
            <Download className="size-4" /> Export
          </button>
        </div>
      </div>
      {!me ? <PageLoader /> : (
        <>
          <SummaryTiles s={me.summary} />
          {view === "calendar" ? (
            <div className="card p-4 sm:p-5"><MonthCalendar emp={me} today={today} /></div>
          ) : (
            <div className="card overflow-hidden"><DayTable days={[...me.days].reverse().filter((d) => d.status !== "none")} onOpen={setOpen} /></div>
          )}
        </>
      )}
      <DayDetail day={open} onClose={() => setOpen(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ holidays */
function HolidayForm({ initial, onDone }: { initial: Holiday | null; onDone: () => void }) {
  const deps = useDepartments();
  const emps = useEmployees();
  const [f, setF] = useState<Omit<Holiday, "id">>(initial ?? { date: "", name: "", scope: "org", department_ids: [], user_ids: [] });
  const save = useHRMutation(async () => (initial ? api.put(`/api/hr/holidays/${initial.id}`, f) : api.post("/api/hr/holidays", f)));
  const toggle = (k: "department_ids" | "user_ids", id: number) => setF((x) => ({ ...x, [k]: x[k].includes(id) ? x[k].filter((v) => v !== id) : [...x[k], id] }));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutateAsync().then(() => { toast.success("Holiday saved"); onDone(); }, (er) => toast.error(errorMessage(er)));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">Date</span><input type="date" required className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label className="block"><span className="label">Name</span><input required maxLength={80} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Pongal" /></label>
      </div>
      <div>
        <span className="label">Applies to</span>
        <Seg value={f.scope} onChange={(scope) => setF({ ...f, scope })} options={[["org", "Everyone"], ["department", "Departments"], ["users", "Employees"]]} />
      </div>
      {f.scope === "department" && (
        <div className="flex flex-wrap gap-2">
          {deps.data?.map((d) => (
            <button type="button" key={d.id} onClick={() => toggle("department_ids", d.id)} className={cn("rounded-full px-3 py-1 text-xs font-semibold ring-1", f.department_ids.includes(d.id) ? "bg-qorvex text-white ring-stone-900" : "bg-white text-stone-600 ring-stone-200")}>{d.name}</button>
          ))}
        </div>
      )}
      {f.scope === "users" && (
        <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
          {emps.data?.filter((u) => u.is_active).map((u) => (
            <button type="button" key={u.id} onClick={() => toggle("user_ids", u.id)} className={cn("rounded-full px-3 py-1 text-xs font-semibold ring-1", f.user_ids.includes(u.id) ? "bg-qorvex text-white ring-stone-900" : "bg-white text-stone-600 ring-stone-200")}>{u.name}</button>
          ))}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onDone}>Cancel</button>
        <button className="btn-primary" disabled={save.isPending}>Save holiday</button>
      </div>
    </form>
  );
}

function Holidays({ today, canEdit }: { today: string; canEdit: boolean }) {
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const list = useHolidays(year);
  const deps = useDepartments();
  const emps = useEmployees();
  const [edit, setEdit] = useState<Holiday | "new" | null>(null);
  const del = useHRMutation(async (id: string) => api.delete(`/api/hr/holidays/${id}`));
  const scopeLabel = (h: Holiday) =>
    h.scope === "org" ? "Everyone" : h.scope === "department"
      ? h.department_ids.map((id) => deps.data?.find((d) => d.id === id)?.name).filter(Boolean).join(", ")
      : `${h.user_ids.length} employee(s): ` + h.user_ids.map((id) => emps.data?.find((u) => u.id === id)?.name).filter(Boolean).slice(0, 3).join(", ");
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="inline-flex items-center rounded-xl border border-stone-200 bg-white">
          <button className="rounded-l-xl p-2 text-stone-500 hover:bg-stone-50" onClick={() => setYear(year - 1)} aria-label="Previous year"><ChevronLeft className="size-4" /></button>
          <span className="px-3 text-sm font-semibold">{year}</span>
          <button className="rounded-r-xl p-2 text-stone-500 hover:bg-stone-50" onClick={() => setYear(year + 1)} aria-label="Next year"><ChevronRight className="size-4" /></button>
        </div>
        {canEdit && <button className="btn-primary py-2 text-sm" onClick={() => setEdit("new")}><Plus className="size-4" /> Add holiday</button>}
      </div>
      <div className="card overflow-hidden">
        {list.isLoading ? <PageLoader /> : !list.data?.length ? (
          <EmptyState icon={<CalendarDays className="size-6" />} title={`No holidays in ${year}`} hint={canEdit ? "Add the festivals and company holidays your team gets off." : undefined} />
        ) : (
          <ul className="divide-y divide-stone-100">
            {list.data.map((h) => {
              const past = h.date < today;
              return (
                <li key={h.id} className={cn("flex items-center gap-4 px-5 py-3", past && "opacity-60")}>
                  <div className="w-14 shrink-0 rounded-xl bg-violet-50 py-1.5 text-center">
                    <p className="text-[10px] font-semibold uppercase text-violet-600">{fmtDate(h.date, { month: "short" })}</p>
                    <p className="text-lg font-bold leading-none text-violet-800">{parseDate(h.date).getDate()}</p>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-stone-800">{h.name}</p>
                    <p className="truncate text-xs text-stone-500">{fmtDate(h.date, { weekday: "long" })} · {scopeLabel(h)}</p>
                  </div>
                  {canEdit && (
                    <div className="flex gap-1">
                      <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700" onClick={() => setEdit(h)} aria-label="Edit"><Pencil className="size-4" /></button>
                      <button className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => confirm(`Delete ${h.name}?`) && del.mutateAsync(h.id).catch((e) => toast.error(errorMessage(e)))} aria-label="Delete"><Trash2 className="size-4" /></button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Add holiday" : "Edit holiday"}>
        {edit && <HolidayForm initial={edit === "new" ? null : edit} onDone={() => setEdit(null)} />}
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ team reports */
export function DailyBoard({ today }: { today: string }) {
  const [day, setDay] = useState(today);
  const [q, setQ] = useState("");
  const board = useBoard(day);
  const b = board.data;
  const rows = (b?.rows ?? []).filter((r) => !q || `${r.name} ${r.department ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const c = b?.counts ?? {};
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex items-center rounded-xl border border-stone-200 bg-white">
          <button className="rounded-l-xl p-2 text-stone-500 hover:bg-stone-50" onClick={() => setDay(addDays(day, -1))} aria-label="Previous day"><ChevronLeft className="size-4" /></button>
          <input type="date" className="border-0 bg-transparent py-1.5 text-sm font-semibold text-stone-800 focus:ring-0" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" />
          <button className="rounded-r-xl p-2 text-stone-500 hover:bg-stone-50 disabled:opacity-30" disabled={day >= today} onClick={() => setDay(addDays(day, 1))} aria-label="Next day"><ChevronRight className="size-4" /></button>
        </div>
        {day !== today && <button className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setDay(today)}>Today</button>}
        {b && !b.working_day && <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-700">{b.holiday ?? "Weekly off"}</span>}
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className="input py-2 pl-9" placeholder="Search employee" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Present" value={(c.present ?? 0) + (c.late ?? 0) + (c.half_day ?? 0)} icon={<span className="size-2 rounded-full bg-emerald-500" />} />
        <Stat label="Late" value={c.late ?? 0} icon={<span className="size-2 rounded-full bg-amber-500" />} />
        <Stat label="WFH" value={c.wfh ?? 0} icon={<span className="size-2 rounded-full bg-teal-500" />} />
        <Stat label="On leave" value={c.leave ?? 0} icon={<span className="size-2 rounded-full bg-sky-500" />} />
        <Stat label={day === today ? "Not in yet" : "Absent"} value={(c.absent ?? 0) + (c.not_in ?? 0)} icon={<span className="size-2 rounded-full bg-rose-500" />} />
      </div>
      <div className="card overflow-hidden">
        {board.isLoading ? <PageLoader /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="px-5 py-3">Employee</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Check in</th>
                  <th className="px-5 py-3">Check out</th>
                  <th className="px-5 py-3 text-right">Hours</th>
                  <th className="px-5 py-3 text-right">Break</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-stone-400">No employees match.</td></tr>}
                {rows.map((r) => (
                  <tr key={r.user_id} className="border-b border-stone-100 last:border-0">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={r.name} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-stone-800">{r.name}</p>
                          <p className="truncate text-xs text-stone-400">{[r.designation, r.department].filter(Boolean).join(" · ") || "—"}</p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3">
                      <StatusPill status={r.status} />
                      {r.presence && r.presence !== "online" && <span className="ml-1.5 text-xs font-semibold text-amber-700">{PRESENCE[r.presence].label}</span>}
                      {r.leave_type && r.status === "leave" && <span className="ml-1.5 text-xs text-stone-400">{LEAVE_LABEL[r.leave_type]}</span>}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3"><Punch at={r.record?.check_in_at} place={r.record?.in_location} /></td>
                    <td className="whitespace-nowrap px-5 py-3"><Punch at={r.record?.check_out_at} place={r.record?.out_location} auto={r.record?.auto_checkout} /></td>
                    <td className="whitespace-nowrap px-5 py-3 text-right font-medium tabular-nums text-stone-700">
                      {r.record ? (r.record.check_out_at ? fmtHours(r.record.hours) : <span className="text-emerald-600">Working</span>) : "—"}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-stone-500">{r.record ? fmtMin(r.record.break_min) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function EmployeePicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const emps = useEmployees();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const list = (emps.data ?? []).filter((u) => u.is_active && u.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div ref={box} className="relative">
      <button className="input flex w-auto items-center gap-2 py-2 text-sm" onClick={() => setOpen((o) => !o)}>
        <Users className="size-4 text-stone-400" />
        {value.length ? `${value.length} employee${value.length > 1 ? "s" : ""}` : "All employees"}
        <ChevronDown className="size-3.5 text-stone-400" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-64 rounded-xl border border-stone-200 bg-white p-2 shadow-pop">
          <input className="input mb-2 py-1.5 text-sm" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="max-h-60 overflow-y-auto">
            {list.map((u) => {
              const on = value.includes(u.id);
              return (
                <button key={u.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-stone-50" onClick={() => onChange(on ? value.filter((v) => v !== u.id) : [...value, u.id])}>
                  <span className={cn("grid size-4 place-items-center rounded border", on ? "border-transparent bg-qorvex text-white" : "border-stone-300")}>{on && <Check className="size-3" />}</span>
                  {u.name}
                </button>
              );
            })}
          </div>
          {value.length > 0 && <button className="mt-1 w-full rounded-lg py-1.5 text-xs font-semibold text-stone-500 hover:bg-stone-50" onClick={() => onChange([])}>Clear</button>}
        </div>
      )}
    </div>
  );
}

function RecordEditor({ emp, day, onClose }: { emp: ReportEmployee | null; day: ReportDay | null; onClose: () => void }) {
  const [f, setF] = useState({ status: "present", check_in: "", check_out: "", note: "" });
  useEffect(() => {
    if (day) {
      const st = day.record?.status ?? (["present", "late"].includes(day.status) ? "present" : day.status);
      setF({ status: ["present", "half_day", "wfh", "absent"].includes(st) ? st : "present", check_in: hhmm(day.check_in_at), check_out: hhmm(day.check_out_at), note: "" });
    }
  }, [day]);
  const save = useHRMutation(async () =>
    (await api.put("/api/hr/attendance/records", { user_id: emp!.user_id, day: day!.date, status: f.status, check_in: f.check_in || null, check_out: f.check_out || null, note: f.note || null })).data,
  );
  return (
    <Modal open={!!day && !!emp} onClose={onClose} title={emp && day ? `Edit ${emp.name} · ${fmtDate(day.date, { weekday: "short", day: "numeric", month: "short" })}` : ""}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutateAsync().then(() => { toast.success("Attendance updated"); onClose(); }, (er) => toast.error(errorMessage(er)));
        }}
      >
        <div>
          <span className="label">Status</span>
          <Seg value={f.status} onChange={(status) => setF({ ...f, status })} options={[["present", "Present"], ["half_day", "Half day"], ["wfh", "WFH"], ["absent", "Absent"], ["auto", "Auto"]]} />
          <p className="mt-1 text-xs text-stone-500">"Auto" removes your override and lets the system work it out from the hours.</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">Check in</span><input type="time" className="input" value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} /></label>
          <label className="block"><span className="label">Check out</span><input type="time" className="input" value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} /></label>
        </div>
        <label className="block"><span className="label">Note (optional)</span><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Why this changed" /></label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

type Range = "today" | "month" | "year" | "custom";

function TeamReports({ today }: { today: string }) {
  const [range, setRange] = useState<Range>("month");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [custom, setCustom] = useState({ start: addDays(today, -6), end: today });
  const [ids, setIds] = useState<number[]>([]);
  const [dep, setDep] = useState("");
  const [open, setOpen] = useState<ReportEmployee | null>(null);
  const [edit, setEdit] = useState<ReportDay | null>(null);
  const [dayOpen, setDayOpen] = useState<ReportDay | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const deps = useDepartments();
  const { start, end } = range === "month" ? monthRange(month) : range === "year" ? { start: `${today.slice(0, 4)}-01-01`, end: today } : custom;
  const cappedEnd = end > today ? today : end;
  const rep = useAttendanceReport(start, cappedEnd, ids, range !== "today");
  const list = useMemo(() => (rep.data?.employees ?? []).filter((e) => !dep || e.department === dep), [rep.data, dep]);
  const openEmp = open ? rep.data?.employees.find((e) => e.user_id === open.user_id) ?? open : null;
  const tot = list.reduce((a, e) => ({ present: a.present + e.summary.attended, working: a.working + e.summary.working_days, leave: a.leave + e.summary.leave, absent: a.absent + e.summary.absent, late: a.late + e.summary.late, hours: a.hours + e.summary.hours }), { present: 0, working: 0, leave: 0, absent: 0, late: 0, hours: 0 });

  const exp = (mode: "summary" | "detail", format: "xlsx" | "csv") => {
    setExportOpen(false);
    downloadFile("/api/hr/attendance/export", { start, end: cappedEnd, mode, format, user_ids: ids.length ? ids.join(",") : undefined }, `attendance.${format}`).catch((e) => toast.error(errorMessage(e)));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Seg value={range} onChange={setRange} options={[["today", "Today"], ["month", "Month"], ["year", "Year"], ["custom", "Custom"]]} />
        {range === "month" && <MonthPicker value={month} onChange={setMonth} />}
        {range === "custom" && (
          <div className="flex items-center gap-2">
            <input type="date" className="input w-auto py-2" value={custom.start} max={custom.end} onChange={(e) => setCustom({ ...custom, start: e.target.value })} aria-label="From" />
            <span className="text-stone-400">to</span>
            <input type="date" className="input w-auto py-2" value={custom.end} max={today} onChange={(e) => setCustom({ ...custom, end: e.target.value })} aria-label="To" />
          </div>
        )}
        {range !== "today" && (
          <>
            <EmployeePicker value={ids} onChange={setIds} />
            <select className="input w-auto py-2" value={dep} onChange={(e) => setDep(e.target.value)} aria-label="Department">
              <option value="">All departments</option>
              {deps.data?.map((d) => <option key={d.id}>{d.name}</option>)}
            </select>
            <div className="relative ml-auto">
              <button className="btn-outline py-2 text-sm" onClick={() => setExportOpen((o) => !o)}><Download className="size-4" /> Export <ChevronDown className="size-3.5" /></button>
              {exportOpen && (
                <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-stone-200 bg-white p-1.5 shadow-pop">
                  {([["summary", "xlsx", "Summary · Excel"], ["detail", "xlsx", "Day by day · Excel"], ["summary", "csv", "Summary · CSV"], ["detail", "csv", "Day by day · CSV"]] as const).map(([m, f, l]) => (
                    <button key={l} className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-stone-50" onClick={() => exp(m, f)}>{l}</button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {range === "today" ? <DailyBoard today={today} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Attendance" value={tot.working ? `${Math.round((tot.present / tot.working) * 100)}%` : "—"} hint={`${tot.present} of ${tot.working} person-days`} />
            <Stat label="Late check-ins" value={tot.late} />
            <Stat label="Leave days" value={tot.leave} />
            <Stat label="Absent days" value={tot.absent} tone={tot.absent ? "text-rose-600" : undefined} />
            <Stat label="Hours worked" value={fmtHours(tot.hours)} />
          </div>
          <div className="card overflow-hidden">
            {rep.isLoading ? <PageLoader /> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      <th className="px-5 py-3">Employee</th>
                      <th className="px-4 py-3">Present</th>
                      {["WFH", "Leave", "Half", "Holidays", "Absent", "Short", "Idle", "Monitored", "Unmonitored", "Hours"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 text-right">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {list.length === 0 && <tr><td colSpan={12} className="px-5 py-10 text-center text-stone-400">No employees.</td></tr>}
                    {list.map((e) => {
                      const s = e.summary;
                      const pct = s.working_days ? Math.round((s.attended / s.working_days) * 100) : 0;
                      const n = (v: number, tone: string) => <td className={cn("px-3 py-3 text-right tabular-nums", v ? `font-semibold ${tone}` : "text-stone-300")}>{v}</td>;
                      return (
                        <tr key={e.user_id} className="cursor-pointer border-b border-stone-100 last:border-0 hover:bg-stone-50" onClick={() => setOpen(e)}>
                          <td className="px-5 py-3">
                            <div className="flex items-center gap-3">
                              <Avatar name={e.name} size="sm" />
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-stone-800">{e.name}</p>
                                <p className="truncate text-xs text-stone-400">{e.department ?? "—"}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-stone-100">
                                <div className={cn("h-full rounded-full", pct >= 90 ? "bg-emerald-500" : pct >= 75 ? "bg-amber-500" : "bg-rose-500")} style={{ width: `${pct}%` }} />
                              </div>
                              <span className="whitespace-nowrap text-xs tabular-nums text-stone-600"><b className="text-stone-900">{s.attended}</b>/{s.working_days}</span>
                            </div>
                          </td>
                          {n(s.wfh, "text-teal-700")}
                          {n(s.leave, "text-sky-700")}
                          {n(s.half_day, "text-orange-700")}
                          {n(s.holiday, "text-violet-700")}
                          {n(s.absent, "text-rose-600")}
                          {n(s.short_days, "text-orange-600")}
                          <td className={cn("whitespace-nowrap px-3 py-3 text-right tabular-nums", s.idle_min ? "text-orange-600" : "text-stone-300")}>{fmtMin(s.idle_min)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-stone-600">{fmtSec(s.monitored_sec)}</td>
                          <td className={cn("whitespace-nowrap px-3 py-3 text-right tabular-nums", s.unmonitored_sec ? "text-rose-600" : "text-stone-300")}>{fmtSec(s.unmonitored_sec)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-right font-medium tabular-nums text-stone-700">{fmtHours(s.hours)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      <Modal open={!!openEmp} onClose={() => setOpen(null)} title={openEmp ? `${openEmp.name} · ${fmtDate(start)} – ${fmtDate(cappedEnd, { day: "numeric", month: "short", year: "numeric" })}` : ""} width="max-w-5xl">
        {openEmp && (
          <div className="space-y-5">
            <SummaryTiles s={openEmp.summary} />
            {range === "month" && <MonthCalendar emp={openEmp} today={today} />}
            <div className="overflow-hidden rounded-xl border border-stone-200">
              <DayTable days={[...openEmp.days].reverse().filter((d) => d.status !== "none")} onEdit={setEdit} onOpen={setDayOpen} />
            </div>
          </div>
        )}
      </Modal>
      <RecordEditor emp={openEmp} day={edit} onClose={() => setEdit(null)} />
      <DayDetail day={dayOpen} userId={openEmp?.user_id} onClose={() => setDayOpen(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ my monitoring record */
function MonitoringRecordTab({ today }: { today: string }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const { start, end } = monthRange(month);
  const rec = useMonitoringRecord(start, end > today ? today : end);
  const r = rec.data;
  const tone = (c: string | null) => (c === "compliant" ? "text-emerald-700" : c === "partial" ? "text-amber-700" : c ? "text-rose-600" : "text-stone-400");
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MonthPicker value={month} onChange={setMonth} />
        {r && (
          <span className="inline-flex items-center gap-1.5 text-xs text-stone-500">
            <ShieldCheck className="size-4" />
            {r.policy.monitored ? `Monitored: ${[r.policy.screen && "screen", r.policy.camera && "camera"].filter(Boolean).join(" + ")}` : "You're not being monitored"} · target {r.min_monitored_pct}%
          </span>
        )}
      </div>
      {!r ? <PageLoader /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Monitored" value={fmtSec(r.total.monitored_sec)} />
            <Stat label="Not monitored" value={fmtSec(r.total.unmonitored_sec)} tone={r.total.unmonitored_sec ? "text-rose-600" : undefined} />
            <Stat label="Idle" value={fmtMin(r.total.idle_min)} />
            <Stat label="Compliance" value={r.total.compliance_pct != null ? `${r.total.compliance_pct}%` : "—"} tone={tone(r.total.compliance)} />
          </div>
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="px-5 py-3">Date</th>
                  <th className="px-4 py-3">Hours</th>
                  <th className="px-4 py-3 text-right">Monitored</th>
                  <th className="px-4 py-3 text-right">Not monitored</th>
                  <th className="px-4 py-3 text-right">Idle</th>
                  <th className="px-5 py-3 text-right">Compliance</th>
                </tr>
              </thead>
              <tbody>
                {r.days.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-stone-400">No working days this month.</td></tr>}
                {r.days.map((d) => (
                  <tr key={d.day} className="border-b border-stone-100 last:border-0">
                    <td className="px-5 py-2.5 font-medium text-stone-800">{fmtDate(d.day, { weekday: "short", day: "numeric", month: "short" })}</td>
                    <td className="px-4 py-2.5 tabular-nums text-stone-500">{fmtTime(d.check_in_at)} – {fmtTime(d.check_out_at)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{fmtSec(d.monitored_sec)}</td>
                    <td className={cn("px-4 py-2.5 text-right tabular-nums", d.unmonitored_sec ? "text-rose-600" : "text-stone-400")}>{fmtSec(d.unmonitored_sec)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{fmtMin(d.idle_min)}</td>
                    <td className={cn("px-5 py-2.5 text-right font-semibold tabular-nums capitalize", tone(d.compliance))}>{d.compliance_pct != null ? `${d.compliance_pct}% · ${d.compliance}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ page */
export default function AttendancePage() {
  const { isManager, user } = useAuth();
  const day = useMyDay();
  const settings = useHRSettings();
  const summary = useHRSummary();
  const lateWaiting = summary.data?.pending_late_checkins ?? 0;
  const [tab, setTab] = useState<Tab>("dashboard");
  if (day.isLoading) return <PageLoader />;
  if (!day.data) return <EmptyState icon={<Clock className="size-6" />} title="Attendance isn't available" />;
  const today = day.data.today;
  const tabs: [Tab, string][] = [["dashboard", "Dashboard"], ["logs", "My logs"], ["holidays", "Holidays"]];
  if (isManager) tabs.push(["team", "Team reports"]);
  // TLs can be reps: show the tab to anyone with late check-ins waiting for them.
  if (isManager || lateWaiting) tabs.push(["late", lateWaiting ? `Late approvals (${lateWaiting})` : "Late approvals"]);
  if (settings.data?.monitoring.enabled) tabs.push(["monitoring", "My monitoring"]);

  return (
    <div className="animate-fade-in">
      <PageHeader title="Attendance" subtitle={isManager ? "Your day, the team's attendance, holidays and exports." : "Check in, breaks, your monthly record and holidays."} />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "dashboard" && <Dashboard d={day.data} />}
      {tab === "logs" && <MyLogs today={today} />}
      {tab === "holidays" && <Holidays today={today} canEdit={!!settings.data?.can_edit} />}
      {tab === "team" && isManager && <TeamReports today={today} />}
      {tab === "monitoring" && <MonitoringRecordTab today={today} />}
      {tab === "late" && <LateApprovals all={user?.role === "admin"} />}
    </div>
  );
}

