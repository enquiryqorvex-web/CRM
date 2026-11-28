import { useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Loader2, Printer, RefreshCw, Sparkles, Star, Target } from "lucide-react";
import { toast } from "sonner";
import { Avatar, PageHeader, PageLoader } from "@/components/ui";
import { errorMessage, type DailyReport } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, inr, relTime } from "@/lib/format";
import { useAIStatus, useDailyReport, useGenerateDailySummary, useUsers } from "@/lib/queries";

function localToday(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function prettyDate(iso: string) {
  return new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

/** Plain-text report formatted for WhatsApp (*bold*, emoji bullets). */
function whatsappText(r: DailyReport, who: string): string {
  const t = r.total;
  const lines = [
    `*QORVEX Daily Report · ${r.org}*`,
    `📅 ${prettyDate(r.date)} · ${who}${r.is_today ? " (so far)" : ""}`,
    "",
    `📞 Calls: ${t.calls} (${t.connect_rate}% connected) · ⏱ ${t.talk_min} min talk`,
    `🆕 New leads: ${t.new_leads} · 🔁 Stage moves: ${t.stage_moves}`,
    `🏆 Won: ${t.won}${t.won ? ` (${inr(t.won_value)})` : ""} · ❌ Lost: ${t.lost}`,
    `✅ Follow-ups done: ${t.followups_done} · ⚠️ Overdue: ${t.followups_overdue}`,
  ];
  if (t.ai_calls) lines.push(`🤖 AI-analysed calls: ${t.ai_calls}${t.avg_call_score != null ? ` · avg score ${t.avg_call_score}` : ""}`);
  if (r.people.length > 1) {
    lines.push("", "*Team*");
    r.people.forEach((p, i) =>
      lines.push(`${i + 1}. ${p.name}: ${p.calls} calls, ${p.connected} connected${p.won ? `, ${p.won} won` : ""}${p.followups_overdue ? `, ${p.followups_overdue} overdue` : ""}`),
    );
  }
  const s = r.summary?.content;
  if (s) {
    lines.push("", `*Summary:* ${s.headline}`);
    s.highlights.forEach((h) => lines.push(`• ${h}`));
    if (s.concerns.length) {
      lines.push("", "*Watch out*");
      s.concerns.forEach((c) => lines.push(`• ${c}`));
    }
    if (s.shoutout) lines.push("", `👏 ${s.shoutout}`);
    lines.push("", "*Tomorrow*");
    s.tomorrow_focus.forEach((f) => lines.push(`• ${f}`));
  }
  return lines.join("\n");
}

export default function DailyReportPage() {
  const { user, isManager } = useAuth();
  const ai = useAIStatus();
  const users = useUsers();
  const today = localToday();
  const [date, setDate] = useState(today);
  const [userId, setUserId] = useState<number | null>(null);
  const { data, isLoading, isFetching } = useDailyReport(date, isManager ? userId : null);
  const gen = useGenerateDailySummary(date, isManager ? userId : null);
  if (isLoading || !data) return <PageLoader />;

  const t = data.total;
  const who = data.scope === "team" ? "Team" : (data.people[0]?.name ?? user?.name ?? "");
  const s = data.summary?.content;
  const reps = (users.data ?? []).filter((u) => u.is_active);

  async function generate() {
    try {
      await gen.mutateAsync();
      toast.success("Summary ready");
    } catch (e) {
      toast.error(errorMessage(e, "Could not write the summary"));
    }
  }

  function copyWhatsApp() {
    navigator.clipboard.writeText(whatsappText(data!, who)).then(
      () => toast.success("Copied. Paste it in WhatsApp."),
      () => toast.error("Copy failed"),
    );
  }

  const tiles = [
    { label: "Calls", value: t.calls, sub: `${t.connected} connected · ${t.connect_rate}%` },
    { label: "Talk time", value: `${t.talk_min}m`, sub: `${t.whatsapp} WhatsApp follow-ups` },
    { label: "New leads", value: t.new_leads, sub: `${t.stage_moves} stage moves` },
    { label: "Won", value: t.won, sub: t.won ? inr(t.won_value) : `${t.lost} lost` },
    { label: "Follow-ups", value: t.followups_done, sub: `${t.followups_overdue} overdue`, warn: t.followups_overdue > 0 },
    { label: "AI-analysed calls", value: t.ai_calls, sub: t.avg_call_score != null ? `avg score ${t.avg_call_score}` : "—" },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Daily Report"
        subtitle={`${prettyDate(data.date)} · ${who}${data.is_today ? " · live, updates as the day goes" : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <input type="date" className="input w-auto py-2" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Report date" />
            {isManager && (
              <select className="input w-auto py-2" value={userId ?? ""} onChange={(e) => setUserId(e.target.value ? Number(e.target.value) : null)} aria-label="Whose report">
                <option value="">Whole team</option>
                {reps.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}
            <button className="btn-outline py-2" onClick={copyWhatsApp}>
              <Copy className="size-4" /> Copy for WhatsApp
            </button>
            <button className="btn-outline py-2" onClick={() => window.print()}>
              <Printer className="size-4" /> Print / PDF
            </button>
          </div>
        }
      />

      <div className={cn("grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6", isFetching && "opacity-60")}>
        {tiles.map((x) => (
          <div key={x.label} className="card p-4">
            <p className="text-xs font-semibold text-stone-500">{x.label}</p>
            <p className="mt-2 text-2xl font-extrabold tabular-nums text-stone-900">{x.value}</p>
            <p className={cn("mt-1 text-xs", x.warn ? "font-semibold text-rose-600" : "text-stone-500")}>{x.sub}</p>
          </div>
        ))}
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
              <Sparkles className="size-4 text-brand-600" /> AI summary
            </h3>
            <p className="text-xs text-stone-500">
              {data.summary ? `Written ${relTime(data.summary.created_at)}. Numbers may have changed since.` : "A short read for the manager: what went well, what to fix, tomorrow's focus."}
            </p>
          </div>
          <button className="btn-jade print:hidden" disabled={!ai.data?.llm.configured || gen.isPending} onClick={generate}>
            {gen.isPending ? <Loader2 className="size-4 animate-spin" /> : s ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
            {gen.isPending ? "Writing…" : s ? "Refresh" : "Write summary"}
          </button>
        </div>
        {s ? (
          <div className="grid gap-6 p-5 md:grid-cols-2">
            <div className="space-y-4">
              <p className="text-lg font-bold leading-snug text-stone-900">{s.headline}</p>
              <ul className="space-y-1.5">
                {s.highlights.map((h) => (
                  <li key={h} className="flex gap-2 text-sm text-stone-700">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-600" /> {h}
                  </li>
                ))}
              </ul>
              {s.shoutout && (
                <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                  <Star className="mt-0.5 size-4 shrink-0 text-amber-500" /> {s.shoutout}
                </p>
              )}
            </div>
            <div className="space-y-4">
              {s.concerns.length > 0 && (
                <ul className="space-y-1.5">
                  {s.concerns.map((c) => (
                    <li key={c} className="flex gap-2 text-sm text-stone-700">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-500" /> {c}
                    </li>
                  ))}
                </ul>
              )}
              <div className="rounded-xl bg-ink-950 p-4 text-sm text-white">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-brand-400">
                  <Target className="size-3.5" /> Tomorrow's focus
                </p>
                <ul className="list-disc space-y-1 pl-4">
                  {s.tomorrow_focus.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <p className="p-5 text-sm text-stone-500">{ai.data?.llm.configured ? "No summary yet for this day." : "Add GEMINI_API_KEY in backend/.env to enable AI summaries."}</p>
        )}
      </div>

      {data.people.length > 0 && (
        <div className="card overflow-hidden">
          <div className="p-5 pb-3">
            <h3 className="text-sm font-bold text-stone-900">{data.people.length > 1 ? "By sales rep" : "Your numbers"}</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y border-stone-100 bg-stone-50/60 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                  <th className="px-5 py-2.5">Rep</th>
                  <th className="px-3 py-2.5 text-right">Calls</th>
                  <th className="px-3 py-2.5 text-right">Connected</th>
                  <th className="px-3 py-2.5 text-right">Talk</th>
                  <th className="px-3 py-2.5 text-right">New leads</th>
                  <th className="px-3 py-2.5 text-right">Won</th>
                  <th className="px-3 py-2.5 text-right">Lost</th>
                  <th className="px-3 py-2.5 text-right">Follow-ups done</th>
                  <th className="px-3 py-2.5 text-right">Overdue</th>
                  <th className="px-5 py-2.5 text-right">AI score</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={p.user_id} className="border-b border-stone-50 last:border-0">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={p.name} size="sm" />
                        <span className="font-semibold text-stone-800">{p.name}</span>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.calls}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {p.connected} <span className="text-xs text-stone-400">{p.calls ? `${Math.round((100 * p.connected) / p.calls)}%` : ""}</span>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.talk_min}m</td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.new_leads}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {p.won} {p.won > 0 && <span className="text-xs text-stone-400">{inr(p.won_value)}</span>}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.lost}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{p.followups_done}</td>
                    <td className="px-3 py-3 text-right">
                      <span className={cn("rounded-md px-2 py-0.5 text-xs font-bold tabular-nums", p.followups_overdue ? "bg-rose-50 text-rose-600" : "bg-brand-50 text-brand-700")}>
                        {p.followups_overdue}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums">{p.avg_call_score ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="text-center text-xs text-stone-400 print:hidden">
        Overdue = open follow-ups due before {data.is_today ? "now" : "the end of that day"} (counted as of today).
      </p>
    </div>
  );
}
