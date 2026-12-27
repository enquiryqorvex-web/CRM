/* Glassmorphism & interactive guided-form primitives scoped strictly to the Money module. */
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/format";

export const GLASS_CARD =
  "rounded-3xl border border-white/80 bg-white/72 backdrop-blur-xl shadow-[0_14px_40px_-18px_rgb(3_45_35/0.18)]";

export const GLASS_SUB =
  "rounded-2xl border border-white/80 bg-white/60 backdrop-blur-md shadow-[inset_0_1px_0_rgb(255_255_255/0.7)]";

export const GLASS_INPUT =
  "bg-white/75 backdrop-blur-sm border-stone-200/80 focus:bg-white transition";

export const STUDIO_INPUT =
  "w-full rounded-t-xl border-0 border-b-2 border-stone-200/90 bg-white/55 px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 transition focus:border-brand-500 focus:bg-white/90 focus:outline-none";

export function GlassModal({
  open,
  onClose,
  title,
  subtitle,
  badge,
  children,
  width = "max-w-5xl",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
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
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center p-3 sm:p-5">
      <div className="absolute inset-0 bg-ink-950/45 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div
        className={cn(
          "fx-modal relative w-full overflow-hidden rounded-3xl border border-white/70 bg-paper/90 shadow-[0_32px_90px_-20px_rgb(3_45_35/0.5)] backdrop-blur-2xl",
          width,
        )}
        role="dialog"
        aria-label={title}
      >
        {/* Ambient jade glow behind frosted glass */}
        <div className="pointer-events-none absolute -left-20 -top-20 size-64 rounded-full bg-brand-400/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 right-0 size-72 rounded-full bg-brand-300/15 blur-3xl" />

        <div className="relative flex items-center justify-between gap-3 border-b border-white/70 bg-white/65 px-6 py-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-stone-900">{title}</h2>
                {badge}
              </div>
              {subtitle && <p className="text-xs text-stone-500">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/80 bg-white/70 p-1.5 text-stone-500 shadow-xs transition hover:bg-white hover:text-stone-800"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="relative max-h-[84vh] overflow-y-auto p-5 sm:p-6">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export interface StepItem<T extends string> {
  key: T;
  label: string;
  hint?: string;
  done?: boolean;
  error?: boolean;
}

export function StepRail<T extends string>({
  steps,
  current,
  onSelect,
}: {
  steps: StepItem<T>[];
  current: T;
  onSelect: (k: T) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {steps.map((s, idx) => {
        const active = s.key === current;
        return (
          <button
            key={s.key}
            type="button"
            onClick={() => onSelect(s.key)}
            className={cn(
              "group flex items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-all",
              active
                ? "border-brand-400/70 bg-white/90 shadow-[0_10px_24px_-12px_rgb(0_180_132/0.45)] ring-1 ring-brand-400/30"
                : "border-white/80 bg-white/55 hover:bg-white/80",
              s.error && !active && "border-rose-300/80 bg-rose-50/50",
            )}
          >
            <span
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-xl text-xs font-bold transition",
                s.error
                  ? "bg-rose-100 text-rose-700"
                  : active
                    ? "bg-linear-to-br from-brand-400 to-brand-600 text-white shadow-sm"
                    : s.done
                      ? "bg-brand-100 text-brand-700"
                      : "bg-stone-100 text-stone-500",
              )}
            >
              {s.done && !s.error && !active ? <Check className="size-3.5" /> : idx + 1}
            </span>
            <span className="min-w-0">
              <span className={cn("block truncate text-xs font-bold", active ? "text-stone-900" : "text-stone-700")}>{s.label}</span>
              {s.hint && <span className="block truncate text-[11px] text-stone-400">{s.hint}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function QuickPills<T extends string | number>({
  options,
  value,
  onPick,
  className,
}: {
  options: { value: T; label: string }[];
  value?: T;
  onPick: (v: T) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={String(o.value)}
            type="button"
            onClick={() => onPick(o.value)}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition",
              on
                ? "border-brand-500 bg-brand-500 text-white shadow-xs"
                : "border-stone-200/80 bg-white/75 text-stone-600 hover:border-brand-300 hover:text-brand-700",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
