import { Flame, Snowflake, Sun } from "lucide-react";
import type { Temperature } from "@/lib/api";
import { cn } from "@/lib/format";

export const TEMPERATURES: { key: Temperature; label: string; icon: typeof Flame; on: string; pill: string }[] = [
  { key: "hot", label: "Hot", icon: Flame, on: "border-rose-400 bg-rose-50 text-rose-700", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  { key: "warm", label: "Warm", icon: Sun, on: "border-amber-400 bg-amber-50 text-amber-700", pill: "bg-amber-50 text-amber-700 ring-amber-200" },
  { key: "cold", label: "Cold", icon: Snowflake, on: "border-sky-400 bg-sky-50 text-sky-700", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
];

/** Hot / Warm / Cold toggle. Tapping the selected one again clears it. */
export function TemperaturePicker({ value, onChange }: { value: Temperature | null; onChange: (t: Temperature | null) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Lead type">
      {TEMPERATURES.map((t) => (
        <button
          key={t.key}
          type="button"
          role="radio"
          aria-checked={value === t.key}
          onClick={() => onChange(value === t.key ? null : t.key)}
          className={cn(
            "inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-semibold transition",
            value === t.key ? t.on : "border-stone-200 bg-white text-stone-600 hover:border-stone-300",
          )}
        >
          <t.icon className="size-4" /> {t.label}
        </button>
      ))}
    </div>
  );
}

export function TemperaturePill({ value, className }: { value: Temperature | null | undefined; className?: string }) {
  const t = TEMPERATURES.find((x) => x.key === value);
  if (!t) return <span className={cn("text-stone-400", className)}>—</span>;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", t.pill, className)}>
      <t.icon className="size-3" /> {t.label}
    </span>
  );
}
