/* Isometric 3D glossy pillar chart for the Money module, inspired by modern 3D infographic pillars using Qorvex colors. */
import type { ComponentType } from "react";
import { cn } from "@/lib/format";

export interface Money3DBar {
  key: string;
  label: string;
  value: number;
  displayValue: string;
  color: string; // primary hex e.g. "#00b484"
  icon?: ComponentType<{ className?: string }>;
  active?: boolean;
  onClick?: () => void;
}

function shade(hex: string, amt: number): string {
  const clean = hex.replace("#", "");
  const n = parseInt(clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean, 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  const r = clamp((n >> 16) + amt);
  const g = clamp(((n >> 8) & 0xff) + amt);
  const b = clamp((n & 0xff) + amt);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function Money3DStats({
  title,
  subtitle,
  bars,
  className,
}: {
  title: string;
  subtitle?: string;
  bars: Money3DBar[];
  className?: string;
}) {
  const totalSum = bars.reduce((s, b) => s + Math.max(0, b.value), 0);
  const maxVal = Math.max(1, ...bars.map((b) => b.value));

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-3xl border border-white/80 bg-white/70 px-5 py-4 shadow-[0_18px_50px_-18px_rgb(3_45_35/0.2)] backdrop-blur-xl",
        className,
      )}
    >
      <div className="pointer-events-none absolute -right-12 -top-12 size-44 rounded-full bg-brand-400/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-10 left-12 size-36 rounded-full bg-brand-300/15 blur-3xl" />

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-stone-900">{title}</h3>
          {subtitle && <p className="text-xs text-stone-500">{subtitle}</p>}
        </div>
        <span className="rounded-full border border-brand-200/70 bg-brand-50/80 px-2.5 py-0.5 text-[11px] font-semibold text-brand-700">
          3D Live · click any pillar
        </span>
      </div>

      {/* Isometric 3D Pillars */}
      <div className="relative z-10 mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {bars.map((b) => {
          const h = Math.round(34 + (Math.max(0, b.value) / maxVal) * 84); // 34px..118px
          const pct = totalSum > 0 ? Math.round((Math.max(0, b.value) / totalSum) * 100) : 0;
          const topCol = shade(b.color, 36);
          const leftCol = b.color;
          const rightCol = shade(b.color, -42);
          const Icon = b.icon;
          const gid = `g-${b.key.replace(/[^a-z0-9]/gi, "")}`;

          // Isometric geometry in a 120 x 165 viewBox
          const cx = 60;
          const baseY = 148;
          const dx = 34;
          const dy = 17;
          const topY = baseY - h;

          const topFace = `${cx},${topY - dy} ${cx + dx},${topY} ${cx},${topY + dy} ${cx - dx},${topY}`;
          const leftFace = `${cx - dx},${topY} ${cx},${topY + dy} ${cx},${baseY} ${cx - dx},${baseY - dy}`;
          const rightFace = `${cx},${topY + dy} ${cx + dx},${topY} ${cx + dx},${baseY - dy} ${cx},${baseY}`;
          const shadowPoly = `${cx - dx},${baseY - dy} ${cx},${baseY} ${cx + dx},${baseY - dy} ${cx + dx + 14},${baseY - dy + 10} ${cx + 14},${baseY + 12} ${cx - dx + 14},${baseY - dy + 10}`;
          const stemTop = Math.max(20, topY - dy - 26);

          return (
            <button
              key={b.key}
              type="button"
              onClick={b.onClick}
              className={cn(
                "group relative flex flex-col items-center rounded-2xl border px-3 pb-3 pt-2 text-center transition-all duration-300",
                b.active
                  ? "border-brand-300 bg-white/90 shadow-[0_12px_28px_-12px_rgb(0_180_132/0.35)] ring-1 ring-brand-300/60"
                  : "border-white/70 bg-white/45 hover:-translate-y-0.5 hover:bg-white/80 hover:shadow-md",
              )}
            >
              {/* Floating icon above dashed line */}
              <div className="relative h-[168px] w-full max-w-[132px]">
                {Icon && (
                  <div
                    className="absolute left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-white/90 p-1.5 shadow-sm ring-1 ring-white transition-transform duration-300 group-hover:-translate-y-[65%]"
                    style={{ top: `${(stemTop / 168) * 100}%`, color: b.color }}
                  >
                    <Icon className="size-3.5" />
                  </div>
                )}

                <svg viewBox="0 0 120 168" className="h-full w-full overflow-visible drop-shadow-[0_10px_18px_rgba(15,16,18,0.08)]">
                  <defs>
                    <linearGradient id={`${gid}-l`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={leftCol} stopOpacity="0.98" />
                      <stop offset="100%" stopColor={topCol} stopOpacity="0.58" />
                    </linearGradient>
                    <linearGradient id={`${gid}-r`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={rightCol} stopOpacity="0.98" />
                      <stop offset="100%" stopColor={leftCol} stopOpacity="0.72" />
                    </linearGradient>
                    <linearGradient id={`${gid}-t`} x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#ffffff" stopOpacity="0.9" />
                      <stop offset="45%" stopColor={topCol} stopOpacity="0.95" />
                      <stop offset="100%" stopColor={leftCol} stopOpacity="0.95" />
                    </linearGradient>
                    <linearGradient id={`${gid}-s`} x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor={b.color} stopOpacity="0.18" />
                      <stop offset="100%" stopColor={b.color} stopOpacity="0" />
                    </linearGradient>
                  </defs>

                  {/* Ground shadow/reflection */}
                  <polygon points={shadowPoly} fill={`url(#${gid}-s)`} />

                  {/* Dashed stem */}
                  <line
                    x1={cx}
                    y1={topY}
                    x2={cx}
                    y2={stemTop + 8}
                    stroke="#64748b"
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                    opacity="0.65"
                  />

                  {/* 3D Pillar */}
                  <g className="transition-transform duration-300 group-hover:-translate-y-1">
                    <polygon points={leftFace} fill={`url(#${gid}-l)`} />
                    <polygon points={rightFace} fill={`url(#${gid}-r)`} />
                    <polygon points={topFace} fill={`url(#${gid}-t)`} stroke="#ffffff" strokeOpacity="0.5" strokeWidth="0.7" />
                    {/* Glossy edge highlight */}
                    <line x1={cx} y1={topY + dy} x2={cx} y2={baseY} stroke="#ffffff" strokeOpacity="0.45" strokeWidth="0.9" />

                    {/* Isometric % label on front-left face */}
                    <text
                      x={cx - 17}
                      y={topY + 23}
                      fill="#ffffff"
                      fontSize="10"
                      fontWeight="700"
                      textAnchor="middle"
                      transform={`skewY(26)`}
                      style={{ transformOrigin: `${cx - 17}px ${topY + 23}px` }}
                      opacity="0.95"
                    >
                      {pct}%
                    </text>
                  </g>
                </svg>
              </div>

              <p className="mt-1 text-[11px] font-bold uppercase tracking-wider" style={{ color: b.color }}>
                {b.label}
              </p>
              <p className="mt-0.5 text-sm font-bold tabular-nums text-stone-900">{b.displayValue}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
