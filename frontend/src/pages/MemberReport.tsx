import { useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { ArrowLeft, Mail, Phone, UserRound } from "lucide-react";
import { MonthPicker, Stat } from "@/components/hrui";
import { Avatar, EmptyState, PageLoader } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { STAGES } from "@/lib/constants";
import { cn, inr } from "@/lib/format";
import { fmtDate, fmtHours, fmtMin, fmtRange, LEAVE_LABEL, LEAVE_STATUS, monthRange, useMemberReport, useMyDay, type LeaveType } from "@/lib/hr";
import { ROLE_LABEL, ROLE_STYLE } from "./Team";

/** Horizontal bars, one hue: label · bar · value. Magnitude only, so no legend is needed. */
function Bars({ rows }: { rows: { label: string; value: number; hint?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-sm" title={`${r.label}: ${r.value}${r.hint ? ` · ${r.hint}` : ""}`}>
          <span className="truncate text-stone-600">{r.label}</span>
          <span className="h-2 rounded-full bg-stone-100">
            <span className="block h-2 rounded-full bg-brand-500" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right font-semibold tabular-nums text-stone-800">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Vertical day bars for one measure, with a hover tooltip per bar. */
function DayBars({ data, unit, format }: { data: { date: string; value: number; sub?: string }[]; unit: string; format?: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="py-8 text-center text-sm text-stone-400">No data in this period.</p>;
  const max = Math.max(1, ...data.map((d) => d.value));
  const h = hover != null ? data[hover] : null;
  return (
    <div>
      <div className="mb-2 h-5 text-xs text-stone-500">
        {h ? <><b className="text-stone-800">{fmtDate(h.date, { weekday: "short", day: "numeric", month: "short" })}</b> · {format ? format(h.value) : h.value} {unit}{h.sub && ` · ${h.sub}`}</> : `Max ${format ? format(max) : max} ${unit} a day`}
      </div>
      <div className="flex h-36 items-end gap-[2px] border-b border-stone-200" onMouseLeave={() => setHover(null)}>
        {data.map((d, i) => (
          <div key={d.date} className="flex h-full flex-1 cursor-default items-end" onMouseEnter={() => setHover(i)}>
            <div className={cn("w-full rounded-t-[4px] transition-colors", hover === i ? "bg-brand-700" : "bg-brand-500")} style={{ height: `${Math.max(d.value ? 2 : 0, (d.value / max) * 100)}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-stone-400">
        <span>{fmtDate(data[0].date)}</span>
        <span>{fmtDate(data[data.length - 1].date)}</span>
      </div>
    </div>
  );
}

export default function MemberReportPage() {
  const { id } = useParams();
  const { user, isManager } = useAuth();
  const today = useMyDay().data?.today ?? new Date().toISOString().slice(0, 10);
  const [month, setMonth] = useState(today.slice(0, 7));
  const { start, end } = monthRange(month);
  const uid = Number(id);
  const rep = useMemberReport(uid, start, end > today ? today : end);
  if (!isManager && uid !== user?.id) return <Navigate to="/" replace />;
  if (rep.isLoading) return <PageLoader />;
  if (!rep.data) return <EmptyState icon={<UserRound className="size-6" />} title="Report not available" action={<Link to="/team" className="btn-outline">Back to team</Link>} />;
  const r = rep.data;
  const e = r.employee;
  const k = r.kpis;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
  const totalTemp = r.temperature.hot + r.temperature.warm + r.temperature.cold + r.temperature.none;

  return (
    <div className="animate-fade-in space-y-5">
      <Link to="/team" className="inline-flex items-center gap-1.5 text-sm font-semibold text-stone-500 hover:text-stone-800"><ArrowLeft className="size-4" /> Team</Link>
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <Avatar name={e?.name ?? "?"} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold text-stone-900">
            {e?.name}
            {e && <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold", ROLE_STYLE[e.role])}>{ROLE_LABEL[e.role]}</span>}
            {e && !e.is_active && <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-500">Inactive</span>}
          </h1>
          <p className="text-sm text-stone-500">{[e?.designation, e?.department, e?.employee_code].filter(Boolean).join(" · ")}</p>
          <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-stone-500">
            {e?.email && <span className="inline-flex items-center gap-1"><Mail className="size-3" />{e.email}</span>}
            {e?.phone && <span className="inline-flex items-center gap-1"><Phone className="size-3" />{e.phone}</span>}
            {e?.reports_to && <span>Reports to {e.reports_to}</span>}
            {e?.joining_date && <span>Joined {fmtDate(e.joining_date, { day: "numeric", month: "short", year: "numeric" })}</span>}
          </p>
        </div>
        <MonthPicker value={month} onChange={setMonth} />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Leads owned" value={k.leads_owned} hint={`${k.open_leads} open`} />
        <Stat label="New leads" value={k.new_leads} />
        <Stat label="Won" value={k.won} hint={k.won_value ? inr(k.won_value) : undefined} />
        <Stat label="Calls" value={k.calls} hint={`${k.connect_rate}% connected`} />
        <Stat label="Talk time" value={fmtMin(k.talk_min)} />
        <Stat label="Days present" value={k.days_present} />
        <Stat label="Hours worked" value={fmtHours(k.work_hours)} />
        <Stat label="Idle" value={fmtMin(k.idle_min)} />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Calls per day</h3>
          <DayBars unit="calls" data={r.calls_per_day.map((d) => ({ date: d.date, value: d.calls, sub: `${d.connected} connected · ${fmtMin(d.talk_min)} talk` }))} />
        </div>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Hours worked per day</h3>
          <DayBars unit="" format={fmtHours} data={r.work_hours.map((d) => ({ date: d.date, value: d.hours, sub: `break ${fmtMin(d.break_min) === "—" ? "0m" : fmtMin(d.break_min)}${d.idle_min ? ` · idle ${fmtMin(d.idle_min)}` : ""}` }))} />
        </div>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Pipeline (leads owned now)</h3>
          <Bars rows={STAGES.map((s) => ({ label: s.label, value: r.pipeline[s.key] ?? 0 }))} />
        </div>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Call outcomes</h3>
          <Bars rows={Object.entries(r.call_outcomes).map(([o, v]) => ({ label: o.replace("_", " ").replace(/^./, (c) => c.toUpperCase()), value: v, hint: `${pct(v, k.calls)}% of calls` }))} />
        </div>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Lead temperature and score</h3>
          <div className="grid grid-cols-4 gap-3">
            {(["hot", "warm", "cold", "none"] as const).map((t) => (
              <Stat key={t} label={t === "none" ? "Not set" : t[0].toUpperCase() + t.slice(1)} value={r.temperature[t]} hint={`${pct(r.temperature[t], totalTemp)}%`} />
            ))}
          </div>
          <div className="mt-4">
            <Bars rows={[{ label: "Score 70+", value: r.score_bands.high }, { label: "Score 40–69", value: r.score_bands.medium }, { label: "Below 40", value: r.score_bands.low }]} />
          </div>
        </div>
        <div className="card p-5">
          <h3 className="mb-4 text-sm font-bold text-stone-900">Leave this month</h3>
          {Object.keys(r.leave_taken).length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {(Object.entries(r.leave_taken) as [LeaveType, number][]).map(([t, d]) => (
                <span key={t} className="rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-700">{LEAVE_LABEL[t]} · {t === "permission" ? "used" : `${d} day${d === 1 ? "" : "s"}`}</span>
              ))}
            </div>
          )}
          {r.leaves.length === 0 ? <p className="text-sm text-stone-400">No leave requests in this period.</p> : (
            <ul className="divide-y divide-stone-100 text-sm">
              {r.leaves.map((l) => (
                <li key={l.id} className="flex items-center gap-3 py-2">
                  <span className="w-24 shrink-0 font-semibold text-stone-700">{LEAVE_LABEL[l.leave_type]}</span>
                  <span className="flex-1 text-stone-600">{fmtRange(l.start_date, l.end_date)}{l.from_time && ` · ${l.from_time}–${l.to_time}`}</span>
                  <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ring-1 ring-inset", LEAVE_STATUS[l.status])}>{l.status}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
