/* Desktop navigation across the top.
   Row 1: logo · the categories (centred) · you. Click a category to see its pages with a short hint each.
   Row 2: the pages of the category you're in, so moving between them is one click.
   A category with a single page (Help) skips the menu and goes straight there.
   Everything is a little tactile: keys lift and sink, icons wiggle, menus flip open. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/format";
import { LogoMark, Wordmark } from "./Logo";
import { useNavModel, type NavGroup } from "./SideNav";

function Count({ n, className }: { n?: number; className?: string }) {
  if (!n) return null;
  return (
    <span className={cn("relative inline-flex", className)}>
      <span className="absolute inset-0 animate-ping rounded-full bg-brand-400/50 [animation-duration:2.4s]" />
      <span className="relative rounded-full bg-brand-500 px-1.5 text-center text-[10px] font-bold leading-[18px] text-ink-950 shadow-sm shadow-brand-900/40">
        {n > 99 ? "99+" : n}
      </span>
    </span>
  );
}

export function TopNav({ right }: { right: ReactNode }) {
  const { groups, current, badges, total, pathname, testMode } = useNavModel();
  const [menu, setMenu] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => setMenu(null), [pathname]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => bar.current && !bar.current.contains(e.target as Node) && setMenu(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [menu]);

  const here = current.group;

  return (
    <div className="print:hidden">
      <div className="bg-qorvex relative">
        {/* a thin jade line where the dark bar meets the page */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-linear-to-r from-transparent via-brand-400/50 to-transparent" />
        <div className="grid h-[76px] grid-cols-[1fr_auto_1fr] items-center gap-4 px-8">
          <Link to="/" className="key3d flex w-fit items-center gap-2.5 text-white" aria-label="Qorvex home">
            <LogoMark className="size-9 text-white drop-shadow-[0_4px_10px_rgb(0_180_132/0.45)]" />
            <Wordmark className="hidden text-[15px] 2xl:inline-flex" />
          </Link>

          <div ref={bar} className="flex items-center gap-1.5 rounded-2xl bg-white/[0.04] p-1.5 ring-1 ring-inset ring-white/[0.06]">
            {groups.map((g, idx) => (
              <CategoryKey
                key={g.key}
                g={g}
                isHere={g.key === here?.key}
                isOpen={menu === g.key}
                count={total(g)}
                alignRight={idx >= groups.length / 2}
                onToggle={() => setMenu((m) => (m === g.key ? null : g.key))}
                badges={badges}
                currentTo={current.item?.to}
                testMode={testMode}
              />
            ))}
          </div>

          <div className="flex items-center justify-end gap-2">{right}</div>
        </div>
      </div>

      {here && (
        <div className={cn("border-b", here.tone.strip)}>
          <div className="flex h-[52px] items-center gap-2 overflow-x-auto px-8 [scrollbar-width:none]">
            <span className={cn("tile3d mr-2 flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider", here.tone.face)}>
              <here.icon className="size-3.5" />
              {here.title}
            </span>
            {here.items.map((i) => {
              const active = current.item === i;
              return (
                <NavLink
                  key={i.to}
                  to={i.to}
                  end={i.end}
                  title={i.hint}
                  className={cn(
                    "key3d group flex shrink-0 items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-semibold",
                    active ? cn("-translate-y-px ring-1", here.tone.on, here.tone.edge) : cn("text-stone-600", here.tone.hover),
                  )}
                >
                  <i.icon className="size-4 group-hover:animate-wiggle" />
                  {i.label}
                  <Count n={badges[i.to]} />
                </NavLink>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function CategoryKey({
  g, isHere, isOpen, count, alignRight, onToggle, badges, currentTo, testMode,
}: {
  g: NavGroup;
  isHere: boolean;
  isOpen: boolean;
  count: number;
  alignRight: boolean;
  onToggle: () => void;
  badges: Record<string, number | undefined>;
  currentTo?: string;
  testMode: boolean;
}) {
  const wide = g.items.length > 4;
  const nav = useNavigate();
  const only = g.items.length === 1 ? g.items[0] : null;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={only ? () => nav(only.to) : onToggle}
        aria-expanded={only ? undefined : isOpen}
        aria-haspopup={only ? undefined : "true"}
        title={only ? only.label : g.title}
        className={cn(
          "key3d group flex items-center gap-2 rounded-xl py-1.5 pl-1.5 pr-1.5 text-sm font-semibold min-[1400px]:pr-2.5",
          isHere
            ? "bg-white/[0.10] text-white shadow-[0_6px_16px_-8px_rgb(0_0_0/0.6),inset_0_1px_0_rgb(255_255_255/0.08)]"
            : isOpen ? "bg-white/[0.08] text-white" : "text-stone-300 hover:bg-white/[0.06] hover:text-white",
        )}
      >
        <span
          className={cn(
            "grid size-8 place-items-center rounded-lg transition",
            isHere || isOpen ? cn("tile3d", g.tone.face) : "bg-white/[0.06] text-stone-300 group-hover:text-white",
          )}
        >
          <g.icon className="size-[17px] group-hover:animate-wiggle" />
        </span>
        <span className="hidden min-[1400px]:inline">{g.label}</span>
        <Count n={count} />
        {!only && <ChevronDown className={cn("hidden size-3.5 opacity-50 transition-transform duration-300 min-[1400px]:block", isOpen && "rotate-180 opacity-90")} />}
      </button>
      {isHere && <span className={cn("absolute -bottom-[9px] left-1/2 h-1 w-6 -translate-x-1/2 rounded-full blur-[1px]", g.tone.bar)} />}

      {isOpen && !only && (
        <div
          role="menu"
          style={{ transformOrigin: alignRight ? "top right" : "top left" }}
          className={cn(
            "absolute top-full z-50 mt-3.5 animate-menu-pop rounded-3xl bg-qorvex-deep p-3 shadow-[0_24px_60px_-16px_rgb(0_0_0/0.6)] ring-1 ring-brand-400/15",
            alignRight ? "right-0" : "left-0",
            wide ? "w-[580px]" : "w-[350px]",
          )}
        >
          <div className="flex items-center gap-3 px-2 pb-3 pt-1">
            <span className={cn("tile3d grid size-11 place-items-center rounded-2xl", g.tone.face)}><g.icon className="size-5" /></span>
            <div>
              <p className="flex items-center gap-2 text-base font-bold text-white">
                {g.title}
                {g.key === "messages" && testMode && <span className="rounded bg-amber-400/15 px-1.5 py-px text-[9px] font-bold text-amber-300">TEST</span>}
              </p>
              <p className="text-xs text-stone-400">{g.blurb}</p>
            </div>
          </div>
          <div className={cn("grid gap-1.5", wide && "grid-cols-2")}>
            {g.items.map((i, n) => {
              const active = currentTo === i.to;
              return (
                <NavLink
                  key={i.to}
                  to={i.to}
                  end={i.end}
                  role="menuitem"
                  style={{ animationDelay: `${60 + n * 35}ms` }}
                  className={cn(
                    "group flex animate-item-in items-start gap-3 rounded-2xl px-2.5 py-2.5 transition",
                    active ? "bg-white/[0.09] ring-1 ring-inset ring-white/10" : "hover:bg-white/[0.06]",
                  )}
                >
                  <span
                    className={cn(
                      "tile3d grid size-9 shrink-0 place-items-center rounded-xl group-hover:-translate-y-0.5 group-hover:-rotate-6",
                      active ? g.tone.face : cn(g.tone.dot, "group-hover:brightness-150"),
                    )}
                  >
                    <i.icon className="size-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-sm font-semibold", active ? "text-white" : "text-stone-100")}>{i.label}</span>
                    <span className="mt-0.5 block truncate text-[11px] leading-snug text-stone-400" title={i.hint}>{i.hint}</span>
                  </span>
                  <Count n={badges[i.to]} className="mt-1" />
                </NavLink>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
