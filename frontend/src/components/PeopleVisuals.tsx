/* Floating glassmorphism visual components strictly scoped to the People module. */
import type { ReactNode } from "react";
import { BarChart3, Building2, Mail, Pencil, Phone, Trash2, Users } from "lucide-react";
import { Link } from "react-router";
import { Avatar } from "@/components/ui";
import { cn } from "@/lib/format";
import { fmtDate, fmtTime, PRESENCE, type Department, type Employee, type LeaveType } from "@/lib/hr";
import type { Role } from "@/lib/api";

export const FLOAT_GLASS =
  "relative rounded-3xl border border-white/85 bg-white/62 backdrop-blur-2xl shadow-[inset_0_1px_0_rgb(255_255_255/0.95),0_20px_48px_-18px_rgb(3_45_35/0.22)] transition-all duration-300";

export const FLOAT_HOVER =
  "hover:-translate-y-1.5 hover:border-brand-300/70 hover:bg-white/78 hover:shadow-[inset_0_1px_0_rgb(255_255_255/1),0_28px_60px_-18px_rgb(0_180_132/0.28)]";

/** Ambient frosted backdrop stage so glassmorphism layers visibly refract soft jade/mint light. */
export function PeopleStage({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative isolate", className)}>
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden opacity-75">
        <div className="fx-floaty absolute -left-24 top-20 size-96 rounded-full bg-brand-300/20 blur-3xl" />
        <div className="fx-floaty absolute right-0 top-44 size-80 rounded-full bg-emerald-200/25 blur-3xl" style={{ animationDelay: "1.4s" }} />
        <div className="fx-floaty absolute bottom-10 left-1/3 size-72 rounded-full bg-sky-200/20 blur-3xl" style={{ animationDelay: "2.6s" }} />
      </div>
      {children}
    </div>
  );
}

const ROLE_STYLE: Record<Role, string> = {
  admin: "bg-violet-50/90 text-violet-700 ring-violet-200/80",
  manager: "bg-sky-50/90 text-sky-700 ring-sky-200/80",
  rep: "bg-stone-100/90 text-stone-700 ring-stone-200/80",
};
const ROLE_LABEL: Record<Role, string> = { admin: "Admin", manager: "Manager", rep: "Sales rep" };

function PresenceBadge({ e }: { e: Employee }) {
  if (e.today === "leave")
    return <span className="rounded-full bg-sky-50/90 px-2.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200/70">On leave</span>;
  if (e.today === "in") {
    const p = PRESENCE[e.presence];
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50/90 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">
        <span className={cn("size-1.5 animate-pulse rounded-full", p.dot)} />
        {p.label} · {fmtTime(e.today_check_in)}
      </span>
    );
  }
  if (e.today === "out")
    return <span className="rounded-full bg-stone-100/90 px-2.5 py-0.5 text-[10px] font-medium text-stone-500">Checked out</span>;
  return <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-[10px] text-stone-400 ring-1 ring-stone-200/60">Not in yet</span>;
}

export function TeamCardGrid({
  members,
  onEdit,
}: {
  members: Employee[];
  onEdit: (e: Employee) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {members.map((e) => (
        <div key={e.id} className={cn(FLOAT_GLASS, FLOAT_HOVER, "group flex flex-col justify-between p-5")}>
          {/* Floating top-right action capsule */}
          <div className="absolute -top-2.5 right-4 flex items-center gap-1 rounded-full border border-white/90 bg-white/90 px-2 py-1 shadow-md backdrop-blur-md transition duration-200 group-hover:-translate-y-0.5">
            <Link
              to={`/team/${e.id}`}
              className="rounded-full p-1 text-stone-400 transition hover:bg-brand-50 hover:text-brand-700"
              title="Performance report"
            >
              <BarChart3 className="size-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => onEdit(e)}
              className="rounded-full p-1 text-stone-400 transition hover:bg-brand-50 hover:text-brand-700"
              title="Edit member"
            >
              <Pencil className="size-3.5" />
            </button>
          </div>

          <div>
            <div className="flex items-center gap-3.5">
              <div className="relative">
                <Avatar name={e.name} size="md" className={cn("ring-2 ring-white shadow-sm", !e.is_active && "opacity-50")} />
                {e.today === "in" && (
                  <span className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-emerald-500 ring-2 ring-white" />
                )}
              </div>
              <div className="min-w-0">
                <Link to={`/team/${e.id}`} className="block truncate text-sm font-bold text-stone-900 hover:text-brand-700">
                  {e.name}
                </Link>
                <p className="truncate text-xs text-stone-500">
                  {[e.employee_code, e.designation].filter(Boolean).join(" · ") || ROLE_LABEL[e.role]}
                </p>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
              <span className={cn("rounded-full px-2.5 py-0.5 text-[10px] font-bold ring-1 ring-inset", ROLE_STYLE[e.role])}>
                {ROLE_LABEL[e.role]}
              </span>
              {e.department && (
                <span className="inline-flex items-center gap-1 rounded-full bg-brand-50/90 px-2.5 py-0.5 text-[10px] font-semibold text-brand-800 ring-1 ring-brand-200/70">
                  <Building2 className="size-2.5" /> {e.department}
                </span>
              )}
              <PresenceBadge e={e} />
            </div>
          </div>

          <div className="mt-4 space-y-1.5 rounded-2xl border border-white/80 bg-white/55 px-3.5 py-2.5 text-[11px] text-stone-600 backdrop-blur-sm">
            <p className="flex items-center gap-1.5 truncate">
              <Mail className="size-3 shrink-0 text-brand-600" /> {e.email}
            </p>
            {e.phone && (
              <p className="flex items-center gap-1.5 truncate">
                <Phone className="size-3 shrink-0 text-brand-600" /> {e.phone}
              </p>
            )}
            <div className="flex items-center justify-between border-t border-stone-200/50 pt-1 text-[10px] text-stone-400">
              <span>{e.reports_to ? `Reports to ${e.reports_to}` : "Top-level"}</span>
              {e.joining_date && <span>Joined {fmtDate(e.joining_date)}</span>}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function OrgChartView({
  members,
  onEdit,
}: {
  members: Employee[];
  onEdit: (e: Employee) => void;
}) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const childrenMap = new Map<number | null, Employee[]>();
  for (const m of members) {
    const parentId = m.reports_to_id && byId.has(m.reports_to_id) ? m.reports_to_id : null;
    const arr = childrenMap.get(parentId) ?? [];
    arr.push(m);
    childrenMap.set(parentId, arr);
  }
  const roots = childrenMap.get(null) ?? [];

  function Node({ emp, depth }: { emp: Employee; depth: number }) {
    const kids = childrenMap.get(emp.id) ?? [];
    return (
      <div className="space-y-2.5">
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/85 bg-white/70 px-4 py-3 shadow-sm backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-brand-300",
            depth === 0 && "border-brand-300/80 bg-brand-50/50 shadow-[0_12px_30px_-14px_rgb(0_180_132/0.35)]",
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <Avatar name={emp.name} size="sm" className="ring-2 ring-white" />
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-bold text-stone-900">
                <span className="truncate">{emp.name}</span>
                <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset", ROLE_STYLE[emp.role])}>
                  {ROLE_LABEL[emp.role]}
                </span>
              </p>
              <p className="truncate text-xs text-stone-500">
                {[emp.designation, emp.department].filter(Boolean).join(" · ") || emp.email}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <PresenceBadge e={emp} />
            {kids.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-white/90 px-2.5 py-0.5 text-[10px] font-bold text-stone-700 ring-1 ring-stone-200/70">
                <Users className="size-3 text-brand-600" /> {kids.length}
              </span>
            )}
            <button
              type="button"
              onClick={() => onEdit(emp)}
              className="rounded-xl border border-white/80 bg-white/80 p-1.5 text-stone-400 transition hover:text-brand-700"
              title="Edit reporting / details"
            >
              <Pencil className="size-3.5" />
            </button>
          </div>
        </div>

        {kids.length > 0 && (
          <div className="ml-5 space-y-2.5 border-l-2 border-brand-300/70 pl-4">
            {kids.map((k) => (
              <Node key={k.id} emp={k} depth={depth + 1} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={cn(FLOAT_GLASS, "space-y-4 p-5")}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200/60 pb-3">
        <div>
          <h3 className="text-sm font-bold text-stone-900">Reporting hierarchy</h3>
          <p className="text-xs text-stone-500">Built live from each member's “Reports to” setting</p>
        </div>
        <span className="rounded-full bg-brand-50 px-3 py-1 text-[11px] font-semibold text-brand-700 ring-1 ring-brand-200/70">
          {members.length} active
        </span>
      </div>
      <div className="space-y-3">
        {roots.map((r) => (
          <Node key={r.id} emp={r} depth={0} />
        ))}
      </div>
    </div>
  );
}

/** Floating Glass Presence Pods for the Team page. */
export function PresencePulseStrip({
  members,
  filter,
  onFilter,
}: {
  members: Employee[];
  filter: "all" | "in" | "out" | "leave" | "none";
  onFilter: (f: "all" | "in" | "out" | "leave" | "none") => void;
}) {
  const active = members.filter((m) => m.is_active);
  const buckets: {
    key: "in" | "out" | "leave" | "none";
    label: string;
    items: Employee[];
    dot: string;
    glow: string;
  }[] = [
    { key: "in", label: "Checked in", items: active.filter((m) => m.today === "in"), dot: "bg-emerald-500", glow: "bg-brand-400/20" },
    { key: "out", label: "Checked out", items: active.filter((m) => m.today === "out"), dot: "bg-stone-700", glow: "bg-stone-400/15" },
    { key: "leave", label: "On leave", items: active.filter((m) => m.today === "leave"), dot: "bg-indigo-500", glow: "bg-indigo-400/20" },
    { key: "none", label: "Not in yet", items: active.filter((m) => !m.today), dot: "bg-amber-500", glow: "bg-amber-400/20" },
  ];

  return (
    <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
      {buckets.map((b) => {
        const on = filter === b.key;
        return (
          <button
            key={b.key}
            type="button"
            onClick={() => onFilter(on ? "all" : b.key)}
            className={cn(
              FLOAT_GLASS,
              FLOAT_HOVER,
              "overflow-hidden p-4 text-left",
              on && "border-brand-400 bg-brand-50/75 ring-2 ring-brand-400/40",
            )}
          >
            <div className={cn("pointer-events-none absolute -right-6 -top-6 size-24 rounded-full blur-2xl", b.glow)} />
            <div className="relative flex w-full items-center justify-between">
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-stone-600">
                <span className={cn("size-2 rounded-full", b.dot, b.key === "in" && b.items.length > 0 && "animate-pulse")} />
                {b.label}
              </span>
              <span className="text-2xl font-bold tabular-nums text-stone-900">{b.items.length}</span>
            </div>
            <div className="relative mt-3 flex items-center -space-x-2">
              {b.items.slice(0, 5).map((m) => (
                <span key={m.id} title={m.name} className="rounded-full ring-2 ring-white">
                  <Avatar name={m.name} size="sm" className="size-7 text-[10px]" />
                </span>
              ))}
              {b.items.length > 5 && (
                <span className="grid size-7 place-items-center rounded-full bg-white/90 text-[10px] font-bold text-stone-700 ring-2 ring-white">
                  +{b.items.length - 5}
                </span>
              )}
              {b.items.length === 0 && <span className="text-[11px] text-stone-400">No one right now</span>}
            </div>
          </button>
        );
      })}
    </div>
  );
}

/** Floating Glass Radial Ring Cards for Leave Balances. */
export function LeaveRingGrid({
  items,
}: {
  items: { key: LeaveType; label: string; tag: string; available: number; quota: number; used: number; pending: number; color: string; hint?: string }[];
}) {
  return (
    <div className={cn("grid grid-cols-2 gap-4", items.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
      {items.map((it) => {
        const pct = it.quota > 0 ? Math.min(100, Math.round((it.available / it.quota) * 100)) : 0;
        const r = 26;
        const c = 2 * Math.PI * r;
        const offset = c - (pct / 100) * c;
        return (
          <div key={it.key} className={cn(FLOAT_GLASS, FLOAT_HOVER, "flex items-center gap-4 p-4")}>
            <span className="absolute -top-2.5 right-4 rounded-full border border-white/90 bg-white/90 px-2.5 py-0.5 text-[10px] font-bold text-stone-700 shadow-sm backdrop-blur-md">
              {it.available} / {it.quota}
            </span>
            <div className="relative size-16 shrink-0">
              <svg viewBox="0 0 64 64" className="size-16 -rotate-90 drop-shadow-xs">
                <circle cx="32" cy="32" r={r} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="6" />
                <circle
                  cx="32"
                  cy="32"
                  r={r}
                  fill="none"
                  stroke={it.color}
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={c}
                  strokeDashoffset={offset}
                  className="transition-all duration-500"
                />
              </svg>
              <span className="absolute inset-0 grid place-items-center text-sm font-bold tabular-nums text-stone-900">
                {it.available}
              </span>
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-stone-900">{it.label}</p>
              <p className="text-[11px] font-medium text-stone-500">{pct}% remaining</p>
              <p className="mt-0.5 truncate text-[10px] text-stone-400">
                {it.hint ? `${it.hint} · ` : ""}{it.used} used{it.pending ? ` · ${it.pending} pending` : ""}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Floating Glass Bento Department Cards. */
export function DepartmentBentoGrid({
  departments,
  employees,
  onEdit,
  onDelete,
}: {
  departments: Department[];
  employees: Employee[];
  onEdit: (d: Department) => void;
  onDelete: (d: Department) => void;
}) {
  return (
    <div className="grid gap-5 pt-2 sm:grid-cols-2 lg:grid-cols-3">
      {departments.map((d) => {
        const members = employees.filter((e) => e.department_id === d.id);
        return (
          <div key={d.id} className={cn(FLOAT_GLASS, FLOAT_HOVER, "group flex flex-col justify-between p-5")}>
            {/* Floating action capsule */}
            <div className="absolute -top-2.5 right-4 flex items-center gap-1 rounded-full border border-white/90 bg-white/90 px-2 py-1 shadow-md backdrop-blur-md">
              <button type="button" onClick={() => onEdit(d)} className="rounded-full p-1 text-stone-400 hover:bg-brand-50 hover:text-stone-700" aria-label={`Edit ${d.name}`}>
                <Pencil className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={d.total_count > 0}
                onClick={() => onDelete(d)}
                title={d.total_count > 0 ? "Move members out first" : "Delete"}
                className="rounded-full p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                aria-label={`Delete ${d.name}`}
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>

            <div>
              <Link to={`/departments/${d.id}`} className="flex items-center gap-3.5">
                <span className="tile3d grid size-11 shrink-0 place-items-center rounded-2xl bg-linear-to-br from-brand-400 to-brand-600 text-white shadow-brand-600/35">
                  <Building2 className="size-5" />
                </span>
                <div>
                  <h3 className="text-base font-bold text-stone-900 group-hover:text-brand-700">{d.name}</h3>
                  <p className="text-xs text-stone-500">{d.total_count} member{d.total_count === 1 ? "" : "s"}</p>
                </div>
              </Link>

              <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/80 bg-white/55 px-3.5 py-2 text-xs backdrop-blur-sm">
                <span className="text-stone-400">Department head</span>
                <span className="font-semibold text-stone-800">{d.head_name ?? "Not assigned"}</span>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-stone-200/50 pt-3">
              <div className="flex -space-x-2">
                {members.slice(0, 5).map((m) => (
                  <span key={m.id} title={m.name} className="rounded-full ring-2 ring-white">
                    <Avatar name={m.name} size="sm" className="size-7 text-[10px]" />
                  </span>
                ))}
                {members.length > 5 && (
                  <span className="grid size-7 place-items-center rounded-full bg-white/90 text-[10px] font-bold text-stone-700 ring-2 ring-white">
                    +{members.length - 5}
                  </span>
                )}
              </div>
              <Link to={`/departments/${d.id}`} className="rounded-full bg-brand-50/90 px-3 py-1 text-xs font-semibold text-brand-700 ring-1 ring-brand-200/70 transition hover:bg-brand-100">
                Open team →
              </Link>
            </div>
          </div>
        );
      })}
    </div>
  );
}
