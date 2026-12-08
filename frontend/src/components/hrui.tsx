/** Small building blocks shared by the HRMS pages. */
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, MapPin } from "lucide-react";
import { cn } from "@/lib/format";
import { DAY_STATUS, distanceLabel, fmtMin, fmtTime, mapsLink, monthLabel, PRESENCE, shiftMonth, type DayStatus, type GeoPoint, type TimelineEntry } from "@/lib/hr";

export function StatusPill({ status, className }: { status: DayStatus; className?: string }) {
  const s = DAY_STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset", s.pill, className)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

export function Place({ p }: { p: GeoPoint | null }) {
  if (!p) return null;
  return (
    <a
      href={mapsLink(p)}
      target="_blank"
      rel="noreferrer"
      className={cn("inline-flex items-center gap-1 text-[11px] font-medium hover:underline", p.in_office ? "text-emerald-700" : p.in_office === false ? "text-amber-700" : "text-stone-500")}
      title={p.accuracy ? `Accuracy ±${Math.round(p.accuracy)} m · open in Google Maps` : "Open in Google Maps"}
    >
      <MapPin className="size-3" />
      {p.in_office ? "Office" : p.in_office === false ? `${distanceLabel(p.distance_m)} away` : "Map"}
    </a>
  );
}

export function Punch({ at, place, auto }: { at: string | null | undefined; place?: GeoPoint | null; auto?: boolean }) {
  if (!at) return <span className="text-stone-300">—</span>;
  return (
    <div className="leading-tight">
      <p className="font-medium tabular-nums text-stone-800">
        {fmtTime(at)}
        {auto && <span className="ml-1 rounded bg-stone-100 px-1 text-[10px] font-semibold text-stone-500" title="Closed automatically">AUTO</span>}
      </p>
      <Place p={place ?? null} />
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, ReactNode][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto border-b border-stone-200" role="tablist">
      {tabs.map(([k, label]) => (
        <button
          key={k}
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={cn("relative whitespace-nowrap px-3 py-2.5 text-sm font-semibold", value === k ? "text-stone-900" : "text-stone-500 hover:text-stone-800")}
        >
          {label}
          {value === k && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-stone-900" />}
        </button>
      ))}
    </div>
  );
}

export function MonthPicker({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  return (
    <div className="inline-flex items-center rounded-xl border border-stone-200 bg-white">
      <button className="rounded-l-xl p-2 text-stone-500 hover:bg-stone-50" onClick={() => onChange(shiftMonth(value, -1))} aria-label="Previous month">
        <ChevronLeft className="size-4" />
      </button>
      <span className="min-w-36 px-2 text-center text-sm font-semibold text-stone-800">{monthLabel(value)}</span>
      <button className="rounded-r-xl p-2 text-stone-500 hover:bg-stone-50" onClick={() => onChange(shiftMonth(value, 1))} aria-label="Next month">
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

export function Stat({ label, value, hint, tone, icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: string; icon?: ReactNode }) {
  return (
    <div className="rounded-xl border border-stone-200 bg-white px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs text-stone-500">
        {icon}
        {label}
      </p>
      <p className={cn("mt-0.5 whitespace-nowrap text-xl font-bold tabular-nums text-stone-900", tone)}>{value}</p>
      {hint && <p className="text-[11px] text-stone-400">{hint}</p>}
    </div>
  );
}

/** Horizontal bar of the day's work-status entries (working / break / away / idle / not monitored). */
export function TimelineBar({ entries, start, end }: { entries: TimelineEntry[]; start?: string; end?: string }) {
  const base = entries.filter((e) => e.status === "online" || e.status === "break" || e.status === "offline");
  const overlay = entries.filter((e) => e.status === "idle" || e.status === "screen_off");
  if (!entries.length) return <p className="text-sm text-stone-400">No activity recorded.</p>;
  const t0 = new Date(start ?? entries[0].started_at).getTime();
  const t1 = Math.max(new Date(end ?? Date.now()).getTime(), ...entries.map((e) => new Date(e.ended_at ?? Date.now()).getTime()));
  const span = Math.max(1, t1 - t0);
  const pos = (e: TimelineEntry) => {
    const a = new Date(e.started_at).getTime();
    const b = new Date(e.ended_at ?? Date.now()).getTime();
    return { left: `${((a - t0) / span) * 100}%`, width: `${Math.max(0.4, ((b - a) / span) * 100)}%` };
  };
  return (
    <div>
      <div className="relative h-4 overflow-hidden rounded-full bg-stone-100">
        {base.map((e) => (
          <div key={e.id} className={cn("absolute inset-y-0", PRESENCE[e.status].bar)} style={pos(e)} title={`${PRESENCE[e.status].label} · ${fmtTime(e.started_at)}–${e.ended_at ? fmtTime(e.ended_at) : "now"}`} />
        ))}
        {overlay.map((e) => (
          <div key={e.id} className={cn("absolute bottom-0 h-1.5", PRESENCE[e.status].bar)} style={pos(e)} title={`${PRESENCE[e.status].label} · ${fmtTime(e.started_at)}–${e.ended_at ? fmtTime(e.ended_at) : "now"}`} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-stone-400">
        <span>{fmtTime(new Date(t0).toISOString())}</span>
        <span>{fmtTime(new Date(t1).toISOString())}</span>
      </div>
    </div>
  );
}

export function TimelineList({ entries }: { entries: TimelineEntry[] }) {
  if (!entries.length) return null;
  return (
    <ol className="space-y-1.5">
      {entries.map((e) => (
        <li key={e.id} className="flex items-center gap-3 text-sm">
          <span className={cn("size-2 shrink-0 rounded-full", PRESENCE[e.status].dot)} />
          <span className="w-28 shrink-0 font-medium text-stone-700">{PRESENCE[e.status].label}</span>
          <span className="tabular-nums text-stone-500">
            {fmtTime(e.started_at)} – {e.ended_at ? fmtTime(e.ended_at) : "now"}
          </span>
          <span className="ml-auto tabular-nums text-stone-400">{fmtMin(e.minutes)}</span>
          {e.note && <span className="hidden truncate text-xs text-stone-400 sm:inline">{e.note}</span>}
        </li>
      ))}
    </ol>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-xl border border-stone-200 bg-white p-0.5">
      {options.map(([k, l]) => (
        <button key={k} onClick={() => onChange(k)} className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold", value === k ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-50")}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn("flex items-start gap-3", disabled ? "opacity-60" : "cursor-pointer")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition", checked ? "bg-brand-600" : "bg-stone-300")}
      >
        <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition", checked ? "left-[18px]" : "left-0.5")} />
      </button>
      <span>
        <span className="block text-sm font-medium text-stone-800">{label}</span>
        {hint && <span className="block text-xs text-stone-500">{hint}</span>}
      </span>
    </label>
  );
}
