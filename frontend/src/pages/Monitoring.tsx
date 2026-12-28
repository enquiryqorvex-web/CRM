import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronLeft, ChevronRight, Eye, Maximize2, MonitorOff, MonitorUp, Moon, Plus, Search, ShieldOff, Wifi } from "lucide-react";
import { Room, RoomEvent, Track, type RemoteTrack } from "livekit-client";
import { toast } from "sonner";
import { Seg, Tabs } from "@/components/hrui";
import { GLASS_CARD, GLASS_INPUT } from "@/components/MoneyGlass";
import { PeopleStage } from "@/components/PeopleVisuals";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, relTime, toLocalInput } from "@/lib/format";
import {
  fmtMin,
  fmtSec,
  fmtTime,
  LEAVE_LABEL,
  useEmployees,
  useExemptions,
  useHRMutation,
  useLiveRoster,
  useMonitoringAudit,
  useMyDay,
  type LiveRow,
  type LiveStatus,
  type Policy,
} from "@/lib/hr";

type Tab = "live" | "policies" | "audit";
const PAGE = 12;

const STATUS: Record<LiveStatus, { label: string; pill: string }> = {
  live: { label: "Live", pill: "bg-rose-600 text-white ring-rose-600" },
  awaiting: { label: "Not sharing", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  exempt: { label: "Not monitored", pill: "bg-stone-100 text-stone-600 ring-stone-200" },
  away: { label: "Away", pill: "bg-orange-50 text-orange-700 ring-orange-200" },
  break: { label: "On break", pill: "bg-amber-50 text-amber-700 ring-amber-200" },
  offline: { label: "Stepped away", pill: "bg-stone-100 text-stone-600 ring-stone-200" },
  checked_out: { label: "Checked out", pill: "bg-stone-50 text-stone-500 ring-stone-200" },
  absent: { label: "Absent", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  leave: { label: "On leave", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  off: { label: "Off today", pill: "bg-violet-50 text-violet-700 ring-violet-200" },
};
const ON_GRID: LiveStatus[] = ["live", "awaiting", "away"];

function Pill({ s }: { s: LiveStatus }) {
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", STATUS[s].pill)}>{s === "live" && <span className="size-1.5 animate-pulse rounded-full bg-white" />}{STATUS[s].label}</span>;
}

/* ------------------------------------------------------------------ LiveKit viewer */
type Streams = Record<string, { screen?: RemoteTrack; camera?: RemoteTrack }>;

function useLiveRoom(enabled: boolean) {
  const [streams, setStreams] = useState<Streams>({});
  const [state, setState] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const room = new Room({ adaptiveStream: true });
    const sync = () => {
      const m: Streams = {};
      room.remoteParticipants.forEach((p) => {
        const e: Streams[string] = {};
        p.trackPublications.forEach((pub) => {
          if (!pub.track || !pub.isSubscribed || pub.isMuted) return;
          if (pub.source === Track.Source.ScreenShare) e.screen = pub.track as RemoteTrack;
          else if (pub.source === Track.Source.Camera) e.camera = pub.track as RemoteTrack;
        });
        m[p.identity] = e;
      });
      setStreams(m);
    };
    room
      .on(RoomEvent.TrackSubscribed, sync)
      .on(RoomEvent.TrackUnsubscribed, sync)
      .on(RoomEvent.TrackMuted, sync)
      .on(RoomEvent.TrackUnmuted, sync)
      .on(RoomEvent.ParticipantConnected, sync)
      .on(RoomEvent.ParticipantDisconnected, sync);
    setState("connecting");
    (async () => {
      try {
        await new Promise((r) => setTimeout(r, 400)); // skip StrictMode mount/unmount churn
        if (cancelled) return;
        const { data } = await api.post<{ token: string; url: string }>("/api/hr/monitoring/token", { mode: "view" });
        if (cancelled) return;
        await room.connect(data.url, data.token, { autoSubscribe: true });
        if (cancelled) return room.disconnect();
        setState("connected");
        sync();
      } catch (e) {
        if (!cancelled) {
          setState("error");
          setError(errorMessage(e));
        }
      }
    })();
    return () => {
      cancelled = true;
      room.disconnect();
    };
  }, [enabled]);
  return { streams, state, error };
}

function Video({ track, className, contain }: { track?: RemoteTrack; className?: string; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!track || !el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  if (!track) return null;
  return <video ref={ref} autoPlay muted playsInline className={cn(contain ? "object-contain" : "object-cover", className)} />;
}

function Placeholder({ row }: { row: LiveRow }) {
  const icon = row.status === "away" ? <Moon className="size-6" /> : <MonitorOff className="size-6" />;
  const text = row.status === "away" ? "Away from the screen" : row.heartbeat_stale ? "App closed or offline" : "Waiting for screen share";
  return (
    <div className="grid h-full w-full place-items-center bg-stone-900 text-stone-400">
      <div className="text-center">
        <div className="mx-auto mb-1 grid place-items-center">{icon}</div>
        <p className="text-xs">{text}</p>
      </div>
    </div>
  );
}

function Tile({ row, s, onOpen }: { row: LiveRow; s?: Streams[string]; onOpen: () => void }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
      <button className="group relative block aspect-video w-full bg-stone-900" onClick={onOpen} aria-label={`Open ${row.name}`}>
        {s?.screen ? <Video track={s.screen} className="h-full w-full" contain /> : <Placeholder row={row} />}
        {s?.camera && <Video track={s.camera} className="absolute bottom-2 right-2 aspect-[4/3] w-1/4 rounded-lg ring-2 ring-white/80" />}
        <span className="absolute right-2 top-2 rounded-lg bg-black/50 p-1.5 text-white opacity-0 transition group-hover:opacity-100"><Maximize2 className="size-3.5" /></span>
      </button>
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <Avatar name={row.name} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-stone-800">{row.name}</p>
          <p className="truncate text-[11px] text-stone-400">In {fmtTime(row.check_in_at)} · {row.compliance_pct != null ? `${row.compliance_pct}% monitored` : "no data yet"}</p>
        </div>
        <Pill s={s?.screen && row.status === "awaiting" ? "live" : row.status} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ live tab */
function LiveTab({ today }: { today: string }) {
  const [day, setDay] = useState(today);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<LiveStatus | "">("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<LiveRow | null>(null);
  const roster = useLiveRoster(day);
  const r = roster.data;
  const isToday = day === today;
  const { streams, state, error } = useLiveRoom(!!r?.enabled && !!r?.livekit_configured && isToday);
  const rows = (r?.rows ?? []).filter((x) => (!q || `${x.name} ${x.department ?? ""}`.toLowerCase().includes(q.toLowerCase())) && (!status || x.status === status));
  const grid = rows.filter((x) => ON_GRID.includes(x.status));
  const rest = rows.filter((x) => !ON_GRID.includes(x.status));
  const pages = Math.max(1, Math.ceil(grid.length / PAGE));
  const shown = grid.slice(page * PAGE, page * PAGE + PAGE);
  const k = r?.kpis;
  const openRow = open ? r?.rows.find((x) => x.user_id === open.user_id) ?? open : null;

  return (
    <PeopleStage className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className={cn("input py-2 pl-9", GLASS_INPUT)} placeholder="Search employee" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        </div>
        <select className="input w-auto py-2" value={status} onChange={(e) => { setStatus(e.target.value as LiveStatus | ""); setPage(0); }} aria-label="Status">
          <option value="">All statuses</option>
          {(Object.keys(STATUS) as LiveStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </select>
        <input type="date" className="input w-auto py-2" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" />
        {!isToday && <button className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setDay(today)}>Today</button>}
        {isToday && r?.enabled && r.livekit_configured && (
          <span className={cn("ml-auto inline-flex items-center gap-1.5 text-xs font-semibold", state === "connected" ? "text-emerald-700" : state === "error" ? "text-rose-600" : "text-stone-500")}>
            <Wifi className="size-3.5" />{state === "connected" ? "Connected to live view" : state === "error" ? `Live view failed: ${error}` : "Connecting…"}
          </span>
        )}
      </div>

      {r?.holiday && <div className="rounded-xl bg-violet-50 px-4 py-3 text-sm font-medium text-violet-800">{r.holiday} — company holiday. Only people who chose to work show up.</div>}
      {r && !r.enabled && <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Live monitoring is off. An admin can turn it on in Team → HR settings → Live monitoring.</div>}
      {r && r.enabled && !r.livekit_configured && <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">The streaming server isn't set up. Add the LiveKit keys to the backend .env and restart it.</div>}

      {k && (
        <div className="flex flex-wrap items-center gap-2 rounded-3xl bg-qorvex px-5 py-3.5 text-white shadow-[0_18px_45px_-18px_rgb(3_45_35/0.5)]">
          <span className="mr-2 inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand-200">
            <span className="size-2 animate-pulse rounded-full bg-brand-400" />
            Workforce Command
          </span>
          {([
            ["", "All", k.total, "bg-white/10 text-white"],
            ["live", "Present", k.present, "bg-brand-500/20 text-brand-200"],
            ["break", "Break / away", k.break_offline, "bg-amber-500/20 text-amber-200"],
            ["awaiting", "Not sharing", k.not_monitored, "bg-indigo-500/20 text-indigo-200"],
            ["absent", "Absent", k.absent, "bg-rose-500/20 text-rose-200"],
            ["leave", "On leave", k.on_leave, "bg-sky-500/20 text-sky-200"],
          ] as [LiveStatus | "", string, number, string][]).map(([key, label, val, tone]) => (
            <button
              key={label}
              type="button"
              onClick={() => { setStatus((s) => (s === key ? "" : key)); setPage(0); }}
              className={cn(
                "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold transition",
                status === key ? "bg-white text-ink-950 shadow-sm" : cn(tone, "hover:bg-white/20"),
              )}
            >
              <span>{label}</span>
              <span className="font-bold tabular-nums">{val}</span>
            </button>
          ))}
        </div>
      )}

      {roster.isLoading ? <PageLoader /> : (
        <>
          {isToday && (
            <div>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold text-stone-900">Live view <span className="font-normal text-stone-400">· {grid.length} working now</span></h3>
                {pages > 1 && (
                  <div className="flex items-center gap-1 text-xs text-stone-500">
                    <button className="rounded-lg p-1.5 hover:bg-stone-100 disabled:opacity-30" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft className="size-4" /></button>
                    {page + 1} / {pages}
                    <button className="rounded-lg p-1.5 hover:bg-stone-100 disabled:opacity-30" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight className="size-4" /></button>
                  </div>
                )}
              </div>
              {shown.length === 0 ? (
                <div className="card"><EmptyState icon={<MonitorUp className="size-6" />} title="Nobody is working right now" hint="People show up here once they check in and start sharing." /></div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {shown.map((row) => <Tile key={row.user_id} row={row} s={streams[row.identity]} onOpen={() => setOpen(row)} />)}
                </div>
              )}
            </div>
          )}

          <div className={cn(GLASS_CARD, "overflow-hidden")}>
            <div className="border-b border-stone-100 px-5 py-3 text-sm font-bold text-stone-900">{isToday ? "Everyone else" : "Team on this day"}</div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    <th className="px-5 py-3">Employee</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Check in / out</th>
                    <th className="px-4 py-3 text-right">Monitored</th>
                    <th className="px-4 py-3 text-right">Not monitored</th>
                    <th className="px-4 py-3 text-right">Idle</th>
                    <th className="px-5 py-3 text-right">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {(isToday ? rest : rows).length === 0 && <tr><td colSpan={7} className="px-5 py-8 text-center text-stone-400">Nobody here.</td></tr>}
                  {(isToday ? rest : rows).map((x) => (
                    <tr key={x.user_id} className="border-b border-stone-100 last:border-0">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <Avatar name={x.name} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-stone-800">{x.name}</p>
                            <p className="truncate text-xs text-stone-400">{[x.designation, x.department].filter(Boolean).join(" · ") || "—"}</p>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3"><Pill s={x.status} />{x.leave_type && x.status === "leave" && <span className="ml-1.5 text-xs text-stone-400">{LEAVE_LABEL[x.leave_type]}</span>}</td>
                      <td className="whitespace-nowrap px-4 py-3 tabular-nums text-stone-600">{x.check_in_at ? `${fmtTime(x.check_in_at)} – ${x.check_out_at ? fmtTime(x.check_out_at) : "…"}` : "—"}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmtSec(x.monitored_sec)}</td>
                      <td className={cn("px-4 py-3 text-right tabular-nums", x.unmonitored_sec ? "text-rose-600" : "text-stone-400")}>{fmtSec(x.unmonitored_sec)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmtMin(x.idle_min)}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-right text-xs text-stone-500">{x.last_heartbeat_at ? relTime(x.last_heartbeat_at) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <Modal open={!!openRow} onClose={() => setOpen(null)} title={openRow ? openRow.name : ""} width="max-w-6xl">
        {openRow && (
          <div className="space-y-4">
            <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-stone-900">
              {streams[openRow.identity]?.screen ? <Video track={streams[openRow.identity].screen} className="h-full w-full" contain /> : <Placeholder row={openRow} />}
              {streams[openRow.identity]?.camera && <Video track={streams[openRow.identity].camera} className="absolute bottom-3 right-3 aspect-[4/3] w-1/5 rounded-lg ring-2 ring-white/80" />}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm text-stone-600">
              <Pill s={openRow.status} />
              <span>In {fmtTime(openRow.check_in_at)}</span>
              <span>Monitored {fmtSec(openRow.monitored_sec)}</span>
              <span className={openRow.unmonitored_sec ? "text-rose-600" : ""}>Not monitored {fmtSec(openRow.unmonitored_sec)}</span>
              <span>Idle {fmtMin(openRow.idle_min)}</span>
              {openRow.compliance_pct != null && <span className="font-semibold">{openRow.compliance_pct}% · {openRow.compliance}</span>}
            </div>
          </div>
        )}
      </Modal>
    </PeopleStage>
  );
}

/* ------------------------------------------------------------------ policies & exemptions */
const SOURCE: Record<Policy["source"], string> = { off: "Monitoring off", exemption: "Exemption", admin: "Admins aren't monitored", override: "Set for this person", role: "Role default" };

function PolicyTab() {
  const { user } = useAuth();
  const pol = useQuery({ queryKey: ["hr", "policies"], queryFn: async () => (await api.get<{ user_id: number; name: string; role: string; mode: "default" | "monitored" | "exempt"; policy: Policy }[]>("/api/hr/monitoring/policies")).data });
  const [showAll, setShowAll] = useState(false);
  const ex = useExemptions(showAll);
  const emps = useEmployees().data ?? [];
  const [adding, setAdding] = useState(false);
  const mode = useHRMutation(async ({ id, m }: { id: number; m: string }) => (await api.put(`/api/hr/monitoring/users/${id}/mode`, { mode: m })).data);
  const revoke = useHRMutation(async (id: number) => (await api.post(`/api/hr/monitoring/exemptions/${id}/revoke`)).data);
  const [f, setF] = useState({ user_id: "", scope: "all", reason: "", expires_at: "" });
  const add = useHRMutation(async () => (await api.post("/api/hr/monitoring/exemptions", { user_id: Number(f.user_id), scope: f.scope, reason: f.reason.trim(), expires_at: f.expires_at ? new Date(f.expires_at).toISOString() : null })).data);

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_1fr]">
      <div className="card overflow-hidden">
        <div className="border-b border-stone-100 px-5 py-3">
          <p className="text-sm font-bold text-stone-900">Who is monitored</p>
          <p className="text-xs text-stone-500">Order of rules: exemption → admins never → this person's setting → role default.</p>
        </div>
        {pol.isLoading ? <PageLoader /> : (
          <ul className="divide-y divide-stone-100">
            {pol.data?.map((p) => (
              <li key={p.user_id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Avatar name={p.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-stone-800">{p.name}</p>
                  <p className="text-[11px] text-stone-500">
                    {p.policy.monitored ? <span className="font-semibold text-rose-600">Monitored: {[p.policy.screen && "screen", p.policy.camera && "camera"].filter(Boolean).join(" + ")}</span> : "Not monitored"} · {SOURCE[p.policy.source]}
                  </p>
                </div>
                <select
                  className="input w-auto py-1.5 text-xs"
                  value={p.mode}
                  disabled={p.user_id === user?.id || p.role === "admin" || mode.isPending}
                  onChange={(e) => mode.mutateAsync({ id: p.user_id, m: e.target.value }).then(() => toast.success("Updated"), (er) => toast.error(errorMessage(er)))}
                  aria-label={`Monitoring for ${p.name}`}
                >
                  <option value="default">Role default</option>
                  <option value="monitored">Always monitor</option>
                  <option value="exempt">Never monitor</option>
                </select>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-3">
          <div>
            <p className="text-sm font-bold text-stone-900">Exemptions</p>
            <p className="text-xs text-stone-500">Temporary excuses, e.g. a broken webcam. Every change is logged.</p>
          </div>
          <button className="btn-outline py-1.5 text-xs" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add</button>
        </div>
        <label className="flex items-center gap-2 px-5 pt-3 text-xs text-stone-600"><input type="checkbox" className="size-3.5 accent-brand-600" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show expired and revoked</label>
        {ex.isLoading ? <PageLoader /> : !ex.data?.length ? (
          <EmptyState icon={<ShieldOff className="size-6" />} title="No exemptions" />
        ) : (
          <ul className="divide-y divide-stone-100">
            {ex.data.map((e) => (
              <li key={e.id} className={cn("flex items-start gap-3 px-5 py-3", !e.active && "opacity-50")}>
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-stone-100 text-stone-500">{e.scope === "camera" ? <Camera className="size-4" /> : e.scope === "screen" ? <MonitorOff className="size-4" /> : <ShieldOff className="size-4" />}</span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold text-stone-800">{e.user_name} · <span className="font-normal capitalize">{e.scope === "all" ? "everything" : e.scope}</span></p>
                  <p className="text-stone-600">{e.reason}</p>
                  <p className="text-[11px] text-stone-400">
                    By {e.created_by} {relTime(e.created_at)}{e.expires_at && ` · until ${dateTime(e.expires_at)}`}{e.revoked_at && ` · revoked by ${e.revoked_by}`}
                  </p>
                </div>
                {e.active && <button className="btn-ghost px-2 py-1 text-xs text-rose-600" onClick={() => revoke.mutateAsync(e.id).then(() => toast.success("Exemption revoked"), (er) => toast.error(errorMessage(er)))}>Revoke</button>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add exemption">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutateAsync().then(() => { toast.success("Exemption added"); setAdding(false); setF({ user_id: "", scope: "all", reason: "", expires_at: "" }); }, (er) => toast.error(errorMessage(er)));
          }}
        >
          <div>
            <label className="label" htmlFor="x-user">Employee</label>
            <select id="x-user" className="input" required value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}>
              <option value="">Pick someone</option>
              {emps.filter((u) => u.is_active && u.id !== user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <div>
            <span className="label">Exempt from</span>
            <Seg value={f.scope} onChange={(scope) => setF({ ...f, scope })} options={[["all", "Everything"], ["camera", "Camera only"], ["screen", "Screen only"]]} />
          </div>
          <div><label className="label" htmlFor="x-reason">Reason</label><input id="x-reason" className="input" required minLength={3} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Webcam broken, replacement ordered" /></div>
          <div>
            <label className="label" htmlFor="x-exp">Expires (optional)</label>
            <input id="x-exp" type="datetime-local" className="input" min={toLocalInput(new Date())} value={f.expires_at} onChange={(e) => setF({ ...f, expires_at: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
            <button className="btn-primary" disabled={add.isPending || f.reason.trim().length < 3 || !f.user_id}>{add.isPending && <Spinner className="size-4 text-white" />} Add exemption</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function AuditTab() {
  const a = useMonitoringAudit();
  const label: Record<string, string> = { mode_changed: "Changed monitoring", exemption_added: "Added exemption", exemption_revoked: "Revoked exemption" };
  return (
    <div className="card overflow-hidden">
      {a.isLoading ? <PageLoader /> : !a.data?.length ? (
        <EmptyState icon={<Eye className="size-6" />} title="No changes yet" />
      ) : (
        <ul className="divide-y divide-stone-100 text-sm">
          {a.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
              <span className="font-semibold text-stone-800">{r.actor}</span>
              <span className="text-stone-500">{label[r.action] ?? r.action}</span>
              {r.user && <span className="font-medium text-stone-700">for {r.user}</span>}
              {r.detail && <span className="text-stone-500">· {r.detail}</span>}
              <span className="ml-auto text-xs text-stone-400" title={dateTime(r.created_at)}>{relTime(r.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function MonitoringPage() {
  const { isManager } = useAuth();
  const day = useMyDay();
  const [tab, setTab] = useState<Tab>("live");
  const tabs = useMemo<[Tab, string][]>(() => [["live", "Live"], ["policies", "Who's monitored"], ["audit", "Change log"]], []);
  if (!isManager) return <Navigate to="/" replace />;
  if (!day.data) return <PageLoader />;
  return (
    <div className="animate-fade-in">
      <PageHeader title="Activity Monitor" subtitle="Who's working right now, their shared screen and camera, and monitoring rules." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "live" && <LiveTab today={day.data.today} />}
      {tab === "policies" && <PolicyTab />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}
