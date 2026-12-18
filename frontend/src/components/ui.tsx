import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Eye, EyeOff, Flame, Loader2, X } from "lucide-react";
import type { Stage } from "@/lib/api";
import { STAGE_MAP } from "@/lib/constants";
import { cn, initials } from "@/lib/format";
import { CountUp } from "./MotionFx";
import { useCurrentNav } from "./SideNav";

export function StagePill({ stage, className }: { stage: Stage; className?: string }) {
  const s = STAGE_MAP[stage];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", s.pill, className)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} />
      {s.label}
    </span>
  );
}

export function ScoreBadge({ score, className }: { score: number; className?: string }) {
  if (!score) return <span className="text-xs text-stone-400">—</span>;
  const tone =
    score >= 75 ? "bg-rose-50 text-rose-700 ring-rose-200" : score >= 50 ? "bg-amber-50 text-amber-700 ring-amber-200" : "bg-stone-50 text-stone-600 ring-stone-200";
  return (
    <span
      title="AI priority score"
      className={cn("inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-bold tabular-nums ring-1 ring-inset", tone, className)}
    >
      {score >= 75 && <Flame className="size-3" />}
      {score}
    </span>
  );
}

const AVATAR_TONES = ["bg-violet-100 text-violet-700", "bg-sky-100 text-sky-700", "bg-emerald-100 text-emerald-700", "bg-amber-100 text-amber-700", "bg-rose-100 text-rose-700", "bg-indigo-100 text-indigo-700", "bg-teal-100 text-teal-700"];

export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md" | "lg"; className?: string }) {
  const tone = AVATAR_TONES[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_TONES.length];
  const sz = { sm: "size-7 text-[11px]", md: "size-9 text-xs", lg: "size-14 text-lg" }[size];
  return <span className={cn("inline-grid shrink-0 place-items-center rounded-full font-bold", tone, sz, className)}>{initials(name)}</span>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("size-5 animate-spin text-brand-500", className)} />;
}

export function PageLoader() {
  return (
    <div className="grid h-64 place-items-center">
      <Spinner className="size-7" />
    </div>
  );
}

export function EmptyState({ icon, title, hint, action }: { icon: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="fx-floaty mb-4 grid size-14 place-items-center rounded-2xl bg-linear-to-br from-brand-50 to-white text-brand-600 shadow-[0_12px_24px_-12px_rgb(0_154_113/0.45)] ring-1 ring-brand-100">{icon}</div>
      <p className="text-base font-semibold text-stone-800">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-sm text-stone-500">{hint}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A number tile. Same look on every page; clickable when onClick or to is given. */
export function StatTile({
  label, value, hint, tone, icon, onClick, active, to, className, children,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: string; // colour class for the number, e.g. "text-rose-600"
  icon?: ReactNode;
  onClick?: () => void;
  active?: boolean;
  to?: string;
  className?: string;
  children?: ReactNode; // extra bits under the number, e.g. a progress bar
}) {
  const clickable = !!(onClick || to);
  const body = (
    <>
      <div className="relative flex items-start justify-between gap-2">
        <p className="stat-label">{label}</p>
        {icon && <span className="-mt-1 grid size-8 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100 [&>svg]:size-4">{icon}</span>}
      </div>
      <p className={cn("stat-value relative whitespace-nowrap", tone)}>{typeof value === "string" || typeof value === "number" ? <CountUp value={value} /> : value}</p>
      {hint && <div className="stat-hint relative">{hint}</div>}
      {children && <div className="relative">{children}</div>}
    </>
  );
  const cls = cn("stat-tile block w-full", clickable && "key3d cursor-pointer hover:border-brand-200", active && "border-brand-300 ring-2 ring-brand-400/70", className);
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls} aria-pressed={active}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

/** Page title block. Shows the page's own icon in its category's colour, so every screen matches the menu. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const { group, item } = useCurrentNav();
  const Icon = item?.icon;
  return (
    <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-4">
        {Icon && group && (
          <span className="fx-gem tile3d grid size-12 shrink-0 cursor-default place-items-center rounded-2xl bg-linear-to-br from-brand-400 via-brand-500 to-brand-700 text-white shadow-brand-700/40">
            <Icon className="size-[22px] drop-shadow-[0_2px_3px_rgb(0_0_0/0.25)]" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="fx-title text-[26px] font-bold tracking-tight text-stone-900">{title}</h1>
          {subtitle && <p className="fx-sub mt-0.5 text-sm text-stone-500">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <div className="absolute inset-0 bg-stone-900/40 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <div className={cn("fx-modal relative w-full overflow-hidden rounded-3xl bg-white shadow-[0_30px_70px_-20px_rgb(3_45_35/0.45)] ring-1 ring-stone-900/5", width)} role="dialog" aria-label={title}>
        <div className="flex items-center justify-between border-b border-brand-100/70 bg-linear-to-r from-brand-50 via-white to-white px-6 py-4">
          <h2 className="text-base font-bold text-stone-900">{title}</h2>
          <button onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-600" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="max-h-[80vh] overflow-y-auto p-6">{children}</div>
      </div>
    </div>
  );
}

export function ComingSoon({ phase }: { phase: string }) {
  return <span className="rounded-md bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-300">{phase}</span>;
}

/** Password field with a show/hide toggle. Accepts normal <input> props. */
export function PasswordInput({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input {...props} type={show ? "text" : "password"} className={cn("input pr-11", className)} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        title={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
