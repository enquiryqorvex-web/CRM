import { Link } from "react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlarmClock,
  ArrowRight,
  CalendarCheck2,
  Flame,
  IndianRupee,
  PhoneCall,
  PhoneIncoming,
  Snowflake,
  Target,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import { Avatar, PageHeader, PageLoader, ScoreBadge } from "@/components/ui";
import type { Lead } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { STAGE_MAP } from "@/lib/constants";
import { cn, dateShort, inr, relTime } from "@/lib/format";
import { useDashboard } from "@/lib/queries";

// Brand-tuned 2-series palette, validated (light surface): jade + blue. Tritan separation sits in the
// 6-8 floor band, so identity is also carried by fill (area vs line) and the legend with totals.
const SERIES = { calls: "#00a87a", connected: "#257de0" };

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function StatTile({
  icon: Icon,
  label,
  value,
  sub,
  tone = "brand",
  to,
}: {
  icon: LucideIcon;
  label: string;
  value: string | number;
  sub?: string;
  tone?: "brand" | "emerald" | "amber" | "rose" | "sky";
  to?: string;
}) {
  const tones = {
    brand: "bg-brand-50 text-brand-600",
    emerald: "bg-emerald-50 text-emerald-600",
    amber: "bg-amber-50 text-amber-600",
    rose: "bg-rose-50 text-rose-600",
    sky: "bg-sky-50 text-sky-600",
  };
  const body = (
    <div className="card h-full p-5 transition hover:shadow-pop">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-stone-500">{label}</p>
        <span className={cn("grid size-8 place-items-center rounded-lg", tones[tone])}>
          <Icon className="size-4" />
        </span>
      </div>
      <p className="mt-3 text-[28px] font-extrabold leading-none tracking-tight text-stone-900 tabular-nums">{value}</p>
      {sub && <p className="mt-2 text-xs text-stone-500">{sub}</p>}
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

function CardTitle({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div>
        <h3 className="text-sm font-bold text-stone-900">{title}</h3>
        {hint && <p className="mt-0.5 text-xs text-stone-500">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

function TrendTooltip({ active, payload, label }: { active?: boolean; payload?: { value: number; dataKey: string }[]; label?: string }) {
  if (!active || !payload?.length || !label) return null;
  const calls = payload.find((p) => p.dataKey === "calls")?.value ?? 0;
  const conn = payload.find((p) => p.dataKey === "connected")?.value ?? 0;
  return (
    <div className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs shadow-pop">
      <p className="mb-1.5 font-semibold text-stone-800">
        {new Date(label).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}
      </p>
      <p className="flex items-center gap-2 text-stone-600">
        <span className="size-2 rounded-full" style={{ background: SERIES.calls }} /> Calls <b className="ml-auto pl-4 text-stone-900">{calls}</b>
      </p>
      <p className="flex items-center gap-2 text-stone-600">
        <span className="size-2 rounded-full" style={{ background: SERIES.connected }} /> Connected <b className="ml-auto pl-4 text-stone-900">{conn}</b>
      </p>
      {calls > 0 && <p className="mt-1 text-stone-400">{Math.round((100 * conn) / calls)}% connect rate</p>}
    </div>
  );
}

function LeadRow({ lead, right }: { lead: Lead; right: React.ReactNode }) {
  return (
    <Link to={`/leads/${lead.id}`} className="flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-stone-50">
      <Avatar name={lead.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-stone-800">{lead.name}</p>
        <p className="truncate text-xs text-stone-500">
          {inr(lead.deal_value)} · {lead.city ?? "—"} · {lead.owner_name ?? "Unassigned"}
        </p>
      </div>
      {right}
    </Link>
  );
}

export default function DashboardPage() {
  const { user, isManager } = useAuth();
  const { data, isLoading } = useDashboard();
  if (isLoading || !data) return <PageLoader />;
  const k = data.kpis;
  const connectRate = k.calls_today ? Math.round((100 * k.connected_today) / k.calls_today) : 0;
  const trendTotals = data.calls_trend.reduce((a, d) => ({ calls: a.calls + d.calls, connected: a.connected + d.connected }), { calls: 0, connected: 0 });
  const funnelOpen = data.funnel.filter((f) => f.stage !== "lost");
  const funnelMax = Math.max(1, ...funnelOpen.map((f) => f.count));
  const lostMax = Math.max(1, ...data.lost_reasons.map((r) => r.count));
  const lostTotal = data.lost_reasons.reduce((a, r) => a + r.count, 0);

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title={`${greeting()}, ${user?.name.split(" ")[0]} 👋`}
        subtitle={
          isManager
            ? `Here's how ${user?.org.name} is selling today.`
            : `You have ${k.followups_overdue + k.followups_today} follow-ups lined up today. Let's close some deals.`
        }
        actions={
          <Link to="/queue" className="btn-primary">
            <PhoneCall className="size-4" /> Start calling
          </Link>
        }
      />

      {/* KPI row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile icon={PhoneCall} label="Calls today" value={k.calls_today} sub={`${k.connected_today} connected · ${connectRate}% · ${k.talk_time_today_min} min talk`} />
        <StatTile
          icon={AlarmClock}
          label="Follow-ups due"
          value={k.followups_today + k.followups_overdue}
          sub={k.followups_overdue ? `${k.followups_overdue} overdue. Clear these first.` : "All on track"}
          tone={k.followups_overdue ? "rose" : "emerald"}
          to="/followups"
        />
        <StatTile icon={IndianRupee} label="Open pipeline" value={inr(k.pipeline_value)} sub={`${k.open_leads} open leads · ${k.new_this_week} new this week`} tone="sky" to="/pipeline" />
        <StatTile icon={Trophy} label="Won this month" value={inr(k.won_value_month)} sub={`${k.won_count_month} deals · ${k.conversion_rate}% win rate`} tone="emerald" />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        {/* Calls trend */}
        <div className="card min-w-0 p-5 xl:col-span-2">
          <CardTitle
            title="Calling activity"
            hint={`Last ${data.calls_trend.length} days`}
            action={
              <div className="flex items-center gap-4 text-xs text-stone-600">
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-4 rounded" style={{ background: SERIES.calls }} /> Calls <b className="text-stone-900">{trendTotals.calls}</b>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-4 rounded" style={{ background: SERIES.connected }} /> Connected <b className="text-stone-900">{trendTotals.connected}</b>
                </span>
              </div>
            }
          />
          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.calls_trend} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="gCalls" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={SERIES.calls} stopOpacity={0.18} />
                    <stop offset="100%" stopColor={SERIES.calls} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="#ece8df" />
                <XAxis dataKey="date" tickFormatter={(d: string) => dateShort(d)} tick={{ fontSize: 11, fill: "#78716c" }} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#78716c" }} axisLine={false} tickLine={false} />
                <Tooltip content={<TrendTooltip />} cursor={{ stroke: "#a8a29e", strokeDasharray: "3 3" }} />
                <Area type="monotone" dataKey="calls" stroke={SERIES.calls} strokeWidth={2} fill="url(#gCalls)" activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }} />
                <Area type="monotone" dataKey="connected" stroke={SERIES.connected} strokeWidth={2} fill="none" activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff" }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Funnel */}
        <div className="card min-w-0 p-5">
          <CardTitle title="Pipeline funnel" hint="Leads by stage" action={<Link to="/pipeline" className="text-xs font-semibold text-brand-600 hover:underline">Open board</Link>} />
          <div className="space-y-3">
            {funnelOpen.map((f) => (
              <Link to={`/leads?stage=${f.stage}`} key={f.stage} className="group block" title={`${STAGE_MAP[f.stage].label}: ${f.count} leads · ${inr(f.value)}`}>
                <div className="mb-1 flex items-baseline justify-between text-xs">
                  <span className="font-medium text-stone-600 group-hover:text-stone-900">{STAGE_MAP[f.stage].label}</span>
                  <span className="tabular-nums text-stone-500">
                    <b className="text-stone-900">{f.count}</b> · {inr(f.value)}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-stone-100">
                  <div className="h-2 rounded-full bg-brand-500 transition-all group-hover:bg-brand-600" style={{ width: `${Math.max(2, (100 * f.count) / funnelMax)}%` }} />
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        {/* Hot leads */}
        <div className="card min-w-0 p-5">
          <CardTitle title="Hottest leads right now" hint="Highest priority score" action={<Flame className="size-4 text-rose-500" />} />
          <div className="-mx-2">
            {data.hot_leads.map((l) => (
              <LeadRow key={l.id} lead={l} right={<ScoreBadge score={l.score} />} />
            ))}
          </div>
        </div>

        {/* Going cold */}
        <div className="card min-w-0 p-5">
          <CardTitle title="Going cold" hint="Interested leads with no contact in 5+ days" action={<Snowflake className="size-4 text-sky-500" />} />
          {data.going_cold.length ? (
            <div className="-mx-2">
              {data.going_cold.map((l) => (
                <LeadRow key={l.id} lead={l} right={<span className="whitespace-nowrap text-xs font-medium text-sky-600">{relTime(l.last_contacted_at)}</span>} />
              ))}
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-stone-500">Nothing is going cold. Nice work. 🎉</p>
          )}
        </div>

        {/* Lost reasons */}
        <div className="card min-w-0 p-5 lg:col-span-2 xl:col-span-1">
          <CardTitle title="Why deals are lost" hint={`${lostTotal} lost leads · AI analysis coming in Phase 4`} action={<Target className="size-4 text-stone-400" />} />
          <div className="space-y-3">
            {data.lost_reasons.map((r) => (
              <div key={r.reason} title={`${r.reason}: ${r.count} (${Math.round((100 * r.count) / lostTotal)}%)`}>
                <div className="mb-1 flex justify-between text-xs">
                  <span className="font-medium text-stone-600">{r.reason}</span>
                  <span className="tabular-nums text-stone-500">
                    <b className="text-stone-900">{r.count}</b> · {Math.round((100 * r.count) / lostTotal)}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-stone-100">
                  <div className="h-2 rounded-full bg-rose-400" style={{ width: `${(100 * r.count) / lostMax}%` }} />
                </div>
              </div>
            ))}
            {!data.lost_reasons.length && <p className="py-8 text-center text-sm text-stone-500">No lost deals yet.</p>}
          </div>
        </div>
      </div>

      <div className={cn("grid gap-6", isManager && "xl:grid-cols-5")}>
        {/* Leaderboard */}
        {isManager && (
          <div className="card overflow-hidden xl:col-span-3">
            <div className="p-5 pb-0">
              <CardTitle title="Team leaderboard" hint="Calls this week · wins this month" action={<Trophy className="size-4 text-amber-500" />} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-stone-100 bg-stone-50/60 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                    <th className="px-5 py-2.5">Rep</th>
                    <th className="px-3 py-2.5 text-right">Calls</th>
                    <th className="px-3 py-2.5 text-right">Connected</th>
                    <th className="px-3 py-2.5 text-right">Talk time</th>
                    <th className="px-3 py-2.5 text-right">Won</th>
                    <th className="px-5 py-2.5 text-right">Overdue</th>
                  </tr>
                </thead>
                <tbody>
                  {data.leaderboard.map((r, i) => (
                    <tr key={r.user_id} className="border-b border-stone-50 last:border-0 hover:bg-stone-50/60">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <span className="w-4 text-xs font-bold text-stone-400">{i + 1}</span>
                          <Avatar name={r.name} size="sm" />
                          <span className="font-semibold text-stone-800">{r.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{r.calls_week}</td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        {r.connected_week} <span className="text-xs text-stone-400">({r.calls_week ? Math.round((100 * r.connected_week) / r.calls_week) : 0}%)</span>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{r.talk_time_week_min}m</td>
                      <td className="px-3 py-3 text-right tabular-nums">
                        <b>{r.won_month}</b> <span className="text-xs text-stone-400">{inr(r.won_value_month)}</span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <span className={cn("rounded-md px-2 py-0.5 text-xs font-bold tabular-nums", r.overdue ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600")}>
                          {r.overdue}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Sources */}
        <div className={cn("card overflow-hidden", isManager && "xl:col-span-2")}>
          <div className="p-5 pb-0">
            <CardTitle title="Lead sources" hint="Which channels actually convert" action={<PhoneIncoming className="size-4 text-stone-400" />} />
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-stone-100 bg-stone-50/60 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                <th className="px-5 py-2.5">Source</th>
                <th className="px-3 py-2.5 text-right">Leads</th>
                <th className="px-3 py-2.5 text-right">Won</th>
                <th className="px-5 py-2.5 text-right">Win %</th>
              </tr>
            </thead>
            <tbody>
              {data.sources.slice(0, 8).map((s) => (
                <tr key={s.source} className="border-b border-stone-50 last:border-0">
                  <td className="px-5 py-2.5 font-medium text-stone-700">{s.source}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{s.leads}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{s.won}</td>
                  <td className="px-5 py-2.5 text-right">
                    <span className="inline-flex items-center gap-2">
                      <span className="hidden h-1.5 w-12 rounded-full bg-stone-100 sm:block">
                        <span className="block h-1.5 rounded-full bg-emerald-500" style={{ width: `${Math.min(100, s.conversion * 3)}%` }} />
                      </span>
                      <span className="w-10 tabular-nums font-semibold text-stone-800">{s.conversion}%</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {!isManager && (
        <Link to="/followups" className="card flex items-center gap-4 p-5 transition hover:shadow-pop">
          <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-600">
            <CalendarCheck2 className="size-5" />
          </span>
          <div className="flex-1">
            <p className="font-semibold text-stone-800">Your follow-ups</p>
            <p className="text-sm text-stone-500">
              {k.followups_overdue} overdue · {k.followups_today} later today
            </p>
          </div>
          <ArrowRight className="size-4 text-stone-400" />
        </Link>
      )}
      <p className="text-center text-xs text-stone-400">Showing {isManager ? "the whole team" : "your leads only"}</p>
    </div>
  );
}
