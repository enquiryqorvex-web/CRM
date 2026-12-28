/* Desktop navigation: two rows across the top, always visible, nothing hidden behind a hover.
   Row 1: logo · every category as a labelled button with its count · search (Ctrl+K) · you.
          Clicking a category opens the page you last used in it (first page the first time).
   Row 2: every page of the category you're in, as big tabs.
   Ctrl+K (or "/") opens a quick "go to" box: type any page name and press Enter. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { CornerDownLeft, Search } from "lucide-react";
import { cn } from "@/lib/format";
import { LogoMark, Wordmark } from "./Logo";
import { useGlide } from "./MotionFx";
import { useNavModel, type NavGroup, type NavItem } from "./SideNav";

const LAST_KEY = "qorvex.last-page-per-group";

function Count({ n, className, dark }: { n?: number; className?: string; dark?: boolean }) {
  if (!n) return null;
  return (
    <span className={cn("rounded-full px-1.5 text-center text-[10px] font-bold leading-[18px] shadow-sm", dark ? "bg-brand-500 text-ink-950" : "bg-brand-600 text-white", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

/** Remembers the last page opened in each category, so a category button takes you back where you were. */
function useLastPages(group?: NavGroup, item?: NavItem) {
  const [last, setLast] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem(LAST_KEY) || "{}"); } catch { return {}; }
  });
  useEffect(() => {
    if (!group || !item) return;
    setLast((l) => {
      if (l[group.key] === item.to) return l;
      const next = { ...l, [group.key]: item.to, ...(item.section ? { [`${group.key}/${item.section}`]: item.to } : {}) };
      localStorage.setItem(LAST_KEY, JSON.stringify(next));
      return next;
    });
  }, [group?.key, item?.to]); // eslint-disable-line react-hooks/exhaustive-deps
  return last;
}

export function TopNav({ right }: { right: ReactNode }) {
  const { groups, current, badges, testMode } = useNavModel();
  const last = useLastPages(current.group, current.item);
  const nav = useNavigate();
  const [palette, setPalette] = useState(false);
  const here = current.group;
  const rowOne = useRef<HTMLElement>(null);
  const rowTwo = useRef<HTMLDivElement>(null);
  const pill = useGlide(rowOne, "[data-here]", here?.key);
  const bar = useGlide(rowTwo, "[data-active]", `${here?.key}|${current.item?.to}|${current.item?.section}`);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = (e.target as HTMLElement)?.tagName;
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && t !== "INPUT" && t !== "TEXTAREA" && t !== "SELECT")) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // A group split into sections (AI Support: WhatsApp | Email) shows a switch and only the chosen part's tabs.
  const sections = here?.sections?.filter((s) => here.items.some((i) => i.section === s.key)) ?? [];
  const section = current.item?.section ?? sections[0]?.key;
  const tabs = here ? (sections.length ? here.items.filter((i) => i.section === section) : here.items) : [];
  const openSection = (key: string) => {
    if (!here) return;
    const items = here.items.filter((i) => i.section === key);
    const to = last[`${here.key}/${key}`];
    nav(to && items.some((i) => i.to === to) ? to : items[0].to);
  };

  const open = (g: NavGroup) => {
    const to = last[g.key];
    nav(to && g.items.some((i) => i.to === to) ? to : g.items[0].to);
  };

  return (
    <div className="print:hidden">
      {/* row 1: categories */}
      <div className="bg-qorvex nav-native relative">
        <div className="flex h-[68px] items-center gap-3 px-5 xl:px-7">
          <Link to="/" className="key3d group/logo flex shrink-0 items-center gap-2.5 text-white" aria-label="Qorvex home">
            <LogoMark className="size-9 text-white drop-shadow-[0_4px_10px_rgb(0_180_132/0.45)] transition-transform duration-700 ease-[cubic-bezier(0.34,1.3,0.5,1)] group-hover/logo:rotate-[360deg]" />
            <Wordmark className="text-[15px]" />
          </Link>
          <nav ref={rowOne} className="relative flex min-w-0 flex-1 items-center justify-center gap-0.5 min-[1400px]:gap-1" aria-label="Main">
            {pill && (
              <span aria-hidden className="pointer-events-none absolute top-1/2 h-10 -translate-y-1/2 rounded-xl bg-brand-500/20 shadow-[0_6px_18px_-8px_rgb(0_180_132/0.55)] ring-1 ring-inset ring-brand-400/40 transition-[left,width] duration-500 ease-[cubic-bezier(0.34,1.4,0.5,1)]"
                style={{ left: pill.left, width: pill.width }} />
            )}
            {groups.map((g) => {
              const isHere = g.key === here?.key;
              return (
                <button key={g.key} type="button" onClick={() => open(g)} title={g.blurb} aria-current={isHere ? "page" : undefined} data-here={isHere || undefined}
                  className={cn("key3d group relative flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-2 text-[13.5px] font-semibold min-[1400px]:gap-2 min-[1400px]:px-3",
                    isHere ? "text-white" : "text-stone-300 hover:bg-white/[0.08] hover:text-white")}>
                  <span className={cn("hidden size-7 place-items-center rounded-lg min-[1360px]:grid", isHere ? cn("tile3d", g.tone.face) : "bg-white/[0.07] group-hover:bg-white/[0.12]")}>
                    <g.icon className="size-4 group-hover:animate-wiggle" />
                  </span>
                  {g.label}
                  {g.key === "aisupport" && testMode && <span className="rounded bg-amber-400/20 px-1 text-[9px] font-bold text-amber-300">TEST</span>}
                </button>
              );
            })}
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={() => setPalette(true)} title="Go to any page (Ctrl+K)"
              className="flex h-10 items-center gap-2 rounded-xl bg-white/[0.07] px-3 text-sm text-stone-300 ring-1 ring-inset ring-white/[0.08] transition hover:bg-white/[0.12] hover:text-white">
              <Search className="size-4" />
              <kbd className="hidden rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold min-[1400px]:inline">Ctrl K</kbd>
            </button>
            {right}
          </div>
        </div>
      </div>

      {/* row 2: pages of this category */}
      {here && (
        <div className="border-b border-stone-200 bg-white shadow-[0_6px_16px_-14px_rgb(0_0_0/0.35)]">
          <div ref={rowTwo} className="relative flex h-[54px] items-stretch gap-1 overflow-x-auto px-5 [scrollbar-width:none] xl:px-7">
            {bar && (
              <span aria-hidden className={cn("pointer-events-none absolute bottom-0 h-[3px] rounded-t-full transition-[left,width] duration-500 ease-[cubic-bezier(0.34,1.4,0.5,1)]", here.tone.bar)}
                style={{ left: bar.left + 8, width: bar.width - 16 }} />
            )}
            {sections.length > 1 ? (
              <div className="mr-2 flex shrink-0 items-center gap-0.5 self-center rounded-xl bg-stone-100 p-1 ring-1 ring-inset ring-stone-200/70" role="tablist" aria-label={here.title}>
                {sections.map((s) => {
                  const on = s.key === section;
                  const n = here.items.filter((i) => i.section === s.key).reduce((a, i) => a + (badges[i.to] || 0), 0);
                  return (
                    <button key={s.key} type="button" role="tab" aria-selected={on} onClick={() => openSection(s.key)}
                      className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-bold transition",
                        on ? "bg-white text-ink-900 shadow-sm ring-1 ring-stone-200" : "text-stone-500 hover:text-stone-900")}>
                      <s.icon className={cn("size-4", on && "text-brand-700")} />{s.label}
                      {!on && <Count n={n} />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="mr-3 hidden shrink-0 items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em] text-stone-400 min-[1500px]:flex">
                <here.icon className="size-4" />{here.title}
              </span>
            )}
            {tabs.map((i) => {
              const active = current.item === i;
              return (
                <NavLink key={i.to} to={i.to} end={i.end} title={i.hint} data-active={active || undefined}
                  className={cn("group relative flex shrink-0 items-center gap-2 px-3 text-[14px] font-semibold transition min-[1400px]:px-4 min-[1400px]:text-[14.5px]",
                    active ? "text-ink-900" : "text-stone-500 hover:bg-stone-50 hover:text-stone-900")}>
                  <i.icon className={cn("size-[18px]", active ? "text-brand-700" : "group-hover:animate-wiggle")} />
                  {i.label}
                  <Count n={badges[i.to]} />
                  <span className={cn("absolute inset-x-2 bottom-0 h-[3px] rounded-t-full transition", active ? "bg-transparent" : "bg-transparent group-hover:bg-stone-200")} />
                </NavLink>
              );
            })}
          </div>
        </div>
      )}
      {palette && <CommandBar onClose={() => setPalette(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Ctrl+K
function CommandBar({ onClose }: { onClose: () => void }) {
  const { groups, badges } = useNavModel();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useMemo(() => {
    const all = groups.flatMap((g) => g.items.map((i) => ({ g, i })));
    const t = q.trim().toLowerCase();
    if (!t) return all;
    const score = (x: { g: NavGroup; i: NavItem }) => {
      const l = x.i.label.toLowerCase();
      if (l.startsWith(t)) return 3;
      if (l.includes(t)) return 2;
      if (`${x.g.label} ${x.g.title} ${x.i.section ?? ""} ${x.i.hint}`.toLowerCase().includes(t)) return 1;
      return 0;
    };
    return all.map((x) => ({ x, s: score(x) })).filter((y) => y.s > 0).sort((a, b) => b.s - a.s).map((y) => y.x);
  }, [q, groups]);
  useEffect(() => setAt(0), [q]);
  const go = (to: string) => { nav(to); onClose(); };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]">
      <div className="absolute inset-0 bg-stone-900/40 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-xl animate-menu-pop overflow-hidden rounded-3xl bg-white shadow-[0_30px_70px_-20px_rgb(3_45_35/0.5)] ring-1 ring-stone-900/5" role="dialog" aria-label="Go to">
        <div className="flex items-center gap-3 border-b border-stone-100 px-5">
          <Search className="size-5 text-stone-400" />
          <input autoFocus className="h-14 flex-1 bg-transparent text-base outline-none placeholder:text-stone-400" placeholder="Type a page: leads, invoice, attendance, accounts…"
            value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(a + 1, list.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(a - 1, 0)); }
              if (e.key === "Enter" && list[at]) go(list[at].i.to);
            }} />
          <kbd className="rounded-md bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-500">Esc</kbd>
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-2">
          {list.length === 0 && <p className="px-4 py-8 text-center text-sm text-stone-400">No page called "{q}"</p>}
          {list.map(({ g, i }, n) => (
            <button key={i.to} onMouseEnter={() => setAt(n)} onClick={() => go(i.to)}
              ref={(el) => { if (n === at && el) el.scrollIntoView({ block: "nearest" }); }}
              className={cn("flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left", n === at ? "bg-brand-50" : "")}>
              <span className={cn("tile3d grid size-9 shrink-0 place-items-center rounded-xl", g.tone.face)}><i.icon className="size-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-stone-900">{i.label} <span className="font-normal text-stone-400">· {g.sections?.find((s) => s.key === i.section)?.label ?? g.label}</span></span>
                <span className="block truncate text-xs text-stone-500">{i.hint}</span>
              </span>
              <Count n={badges[i.to]} />
              {n === at && <CornerDownLeft className="size-4 text-brand-600" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
