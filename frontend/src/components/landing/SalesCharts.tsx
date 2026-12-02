import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/format";

/* Illustrative sample data for the landing page. Same palette as the in-app dashboard. */
const C = { jade: "#00a87a", jadeSoft: "#9be5cb", blue: "#257de0", ink: "#0f1012", grid: "#ece8df", axis: "#a8a29e" };
const STAGE_COLORS = ["#0ea5e9", "#6366f1", "#8b5cf6", "#f59e0b", "#f97316", "#10b981"];

const revenue = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => ({
  m,
  revenue: [18, 22, 21, 27, 30, 29, 35, 38, 41, 44, 49, 56][i],
  target: 20 + i * 3,
}));
const calls = Array.from({ length: 14 }, (_, i) => ({
  d: `D${i + 1}`,
  calls: [42, 48, 45, 20, 52, 55, 50, 58, 61, 30, 63, 66, 70, 74][i],
  connected: [28, 33, 30, 12, 37, 39, 34, 42, 45, 19, 46, 49, 53, 57][i],
}));
const funnel = [
  { stage: "New", n: 420 },
  { stage: "Contacted", n: 310 },
  { stage: "Interested", n: 190 },
  { stage: "Demo / Visit", n: 120 },
  { stage: "Negotiation", n: 70 },
  { stage: "Won", n: 46 },
];
const sources = [
  { name: "Facebook Ads", v: 32, c: C.jade },
  { name: "Website", v: 21, c: C.blue },
  { name: "Referral", v: 17, c: "#8b5cf6" },
  { name: "Google Ads", v: 15, c: "#f59e0b" },
  { name: "Walk-in", v: 9, c: "#f97316" },
  { name: "Portals", v: 6, c: "#94a3b8" },
];
const winRate = ["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8"].map((w, i) => ({ w, rate: [14, 15, 17, 16, 19, 21, 22, 25][i] }));
const team = [
  { name: "Priya", won: 14 },
  { name: "Karthik", won: 11 },
  { name: "Divya", won: 9 },
  { name: "Arun", won: 7 },
  { name: "Meena", won: 6 },
];
const lost = [
  { r: "Price", n: 31 },
  { r: "Competitor", n: 22 },
  { r: "Not reachable", n: 18 },
  { r: "Postponed", n: 12 },
  { r: "Location", n: 9 },
];
const scorecard = [
  { k: "Requirement", before: 55, after: 88 },
  { k: "Budget", before: 40, after: 82 },
  { k: "Timeline", before: 35, after: 76 },
  { k: "Objections", before: 45, after: 80 },
  { k: "Next step", before: 50, after: 91 },
];

const tick = { fontSize: 11, fill: C.axis };
const tip = { contentStyle: { borderRadius: 12, border: "1px solid #e7e5e4", fontSize: 12, boxShadow: "0 12px 32px -8px rgb(16 24 40 / 0.18)" } };

/** Mount charts only when they scroll into view, so their entry animation is actually seen. */
function InView({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { rootMargin: "0px 0px -10% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={className}>
      {seen ? children : null}
    </div>
  );
}

function ChartCard({ title, sub, value, className, children }: { title: string; sub: string; value?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div className={cn("card flex min-w-0 flex-col p-5", className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-stone-900">{title}</p>
          <p className="text-xs text-stone-500">{sub}</p>
        </div>
        {value && <div className="shrink-0 text-right">{value}</div>}
      </div>
      <InView className="mt-auto h-56 w-full">{children}</InView>
    </div>
  );
}

function Kpi({ v, label, up = true }: { v: string; label: string; up?: boolean }) {
  return (
    <>
      <p className="text-lg font-extrabold tabular-nums text-stone-900">{v}</p>
      <p className={cn("text-[11px] font-semibold", up ? "text-emerald-600" : "text-rose-600")}>{label}</p>
    </>
  );
}

export function SalesCharts() {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <ChartCard title="Revenue vs target" sub="Monthly closed revenue, ₹ lakh" value={<Kpi v="₹56 L" label="▲ 14% vs Nov" />} className="md:col-span-2">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={revenue} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
            <defs>
              <linearGradient id="lpRev" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={C.jade} stopOpacity={0.95} />
                <stop offset="100%" stopColor={C.jade} stopOpacity={0.45} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="m" tick={tick} axisLine={false} tickLine={false} />
            <YAxis tick={tick} axisLine={false} tickLine={false} />
            <Tooltip {...tip} />
            <Bar dataKey="revenue" name="Revenue" fill="url(#lpRev)" radius={[6, 6, 0, 0]} maxBarSize={28} />
            <Line dataKey="target" name="Target" stroke={C.ink} strokeDasharray="5 4" strokeWidth={1.5} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Lead sources" sub="Share of new leads" value={<Kpi v="1,240" label="leads this quarter" />}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip {...tip} formatter={(v) => `${v}%`} />
            <Pie data={sources} dataKey="v" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="none">
              {sources.map((s) => (
                <Cell key={s.name} fill={s.c} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Calling activity" sub="Calls vs connected, last 14 days" value={<Kpi v="77%" label="connect rate" />}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={calls} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
            <defs>
              <linearGradient id="lpCalls" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={C.jade} stopOpacity={0.3} />
                <stop offset="100%" stopColor={C.jade} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="d" tick={tick} axisLine={false} tickLine={false} interval={2} />
            <YAxis tick={tick} axisLine={false} tickLine={false} />
            <Tooltip {...tip} />
            <Area type="monotone" dataKey="calls" name="Calls" stroke={C.jade} strokeWidth={2} fill="url(#lpCalls)" />
            <Area type="monotone" dataKey="connected" name="Connected" stroke={C.blue} strokeWidth={2} fill="none" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Pipeline funnel" sub="Leads at each stage" value={<Kpi v="11%" label="lead → won" />}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={funnel} layout="vertical" margin={{ top: 0, right: 12, left: 8, bottom: 0 }}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="stage" tick={tick} axisLine={false} tickLine={false} width={86} />
            <Tooltip {...tip} cursor={{ fill: "#f5f5f4" }} />
            <Bar dataKey="n" name="Leads" radius={[0, 6, 6, 0]} barSize={16}>
              {funnel.map((f, i) => (
                <Cell key={f.stage} fill={STAGE_COLORS[i]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Win rate" sub="Weekly, after switching to Qorvex" value={<Kpi v="25%" label="▲ from 14%" />}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={winRate} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="w" tick={tick} axisLine={false} tickLine={false} />
            <YAxis tick={tick} axisLine={false} tickLine={false} unit="%" />
            <Tooltip {...tip} formatter={(v) => `${v}%`} />
            <Line type="monotone" dataKey="rate" name="Win rate" stroke={C.jade} strokeWidth={2.5} dot={{ r: 3, fill: C.jade, stroke: "#fff", strokeWidth: 2 }} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Team leaderboard" sub="Deals won this month">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={team} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke={C.grid} />
            <XAxis dataKey="name" tick={tick} axisLine={false} tickLine={false} />
            <YAxis tick={tick} axisLine={false} tickLine={false} allowDecimals={false} />
            <Tooltip {...tip} cursor={{ fill: "#f5f5f4" }} />
            <Bar dataKey="won" name="Won" radius={[6, 6, 0, 0]} maxBarSize={34}>
              {team.map((t, i) => (
                <Cell key={t.name} fill={i === 0 ? C.jade : C.jadeSoft} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Why deals are lost" sub="Top reasons, so you can fix them" value={<Kpi v="−18%" label="lost deals" up />}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={lost} layout="vertical" margin={{ top: 0, right: 12, left: 8, bottom: 0 }}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="r" tick={tick} axisLine={false} tickLine={false} width={86} />
            <Tooltip {...tip} cursor={{ fill: "#f5f5f4" }} />
            <Bar dataKey="n" name="Lost deals" fill="#f43f5e" radius={[0, 6, 6, 0]} barSize={14} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="AI call scorecard" sub="Rep skills before vs after AI coaching">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={scorecard} outerRadius="72%">
            <PolarGrid stroke={C.grid} />
            <PolarAngleAxis dataKey="k" tick={{ fontSize: 10, fill: "#78716c" }} />
            <Tooltip {...tip} />
            <Radar name="Before" dataKey="before" stroke={C.axis} fill={C.axis} fillOpacity={0.15} />
            <Radar name="After" dataKey="after" stroke={C.jade} fill={C.jade} fillOpacity={0.3} />
          </RadarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}
