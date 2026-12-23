/* Main navigation: a dock of categories on the left, and the chosen category's pages beside it.
   Every page in the app sits in exactly one category, with a plain-language name and a one-line hint. */
import { useEffect, useMemo, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { BookOpenCheck,
  ArchiveRestore,
  BellRing,
  Bot,
  Boxes,
  Briefcase,
  BriefcaseBusiness,
  Building2,
  CalendarCheck2,
  CalendarDays,
  ClipboardList,
  Clock3,
  Contact,
  CopyX,
  FileSignature,
  FileText,
  FlaskConical,
  Gauge,
  Headset,
  HeartPulse,
  Home,
  Inbox,
  Kanban,
  LifeBuoy,
  ListChecks,
  Mail,
  Megaphone,
  MessageCircle,
  MonitorDot,
  PhoneCall,
  Plug,
  Receipt,
  Settings,
  SlidersHorizontal,
  Sun,
  Target,
  TrendingUp,
  Users,
  UsersRound,
  Wand2,
  Workflow,
  Wrench,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useQueue } from "@/lib/queries";
import { useHRSummary } from "@/lib/hr";
import { usePhoneSummary } from "@/lib/phone";
import { useWaStats } from "@/lib/whatsapp";
import { useTicketStats } from "@/lib/tickets";
import { useSilentCount } from "@/lib/silent";
import { useHiringSummary } from "@/lib/hiring";
import { useDupStats } from "@/lib/duplicates";
import { LogoMark, Wordmark } from "./Logo";

type Icon = typeof Home;

interface Item {
  to: string;
  label: string;
  hint: string;
  icon: Icon;
  end?: boolean;
  manager?: boolean;
  also?: string[]; // other paths that belong to this page (e.g. /import -> Leads)
}

interface Group {
  key: string;
  label: string; // short, under the dock icon
  title: string; // panel heading
  blurb: string;
  icon: Icon;
  // One logo colour for every category: jade blending into ink. Static strings so Tailwind keeps them.
  tone: { tile: string; icon: string; bar: string; dot: string; strip: string; chip: string; on: string; hover: string; face: string; edge: string };
  items: Item[];
}

const GROUPS: Group[] = [
  {
    key: "home", label: "Home", title: "Home", blurb: "Where your day starts", icon: Home,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/", end: true, label: "My Day", hint: "Today's numbers and what needs you", icon: Sun },
      { to: "/daily-report", label: "Daily Report", hint: "What got done today, call by call", icon: ClipboardList },
      { to: "/forecast", label: "Revenue Forecast", hint: "Expected revenue from open deals", icon: TrendingUp },
      { to: "/simulator", label: "What-If Simulator", hint: "Try changes, see the revenue", icon: FlaskConical },
    ],
  },
  {
    key: "leads", label: "Leads", title: "Leads & Deals", blurb: "Everyone you're selling to", icon: Contact,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/leads", label: "Leads", hint: "Find, add and import leads", icon: Users, also: ["/import"] },
      { to: "/pipeline", label: "Deal Board", hint: "Drag deals from stage to stage", icon: Kanban },
      { to: "/followups", label: "Follow-ups", hint: "Every promise made to a customer", icon: CalendarCheck2 },
      { to: "/silent-leads", label: "Silent Leads", hint: "Open leads nobody has touched", icon: BellRing },
      { to: "/health", label: "Customer Health", hint: "Who's happy, slipping or at risk", icon: HeartPulse },
      { to: "/duplicates", label: "Duplicate Lock", hint: "Same customer can't be added twice", icon: CopyX },
      { to: "/research", label: "Lead Cleanup", hint: "Fix duplicates and missing details", icon: Wand2 },
      { to: "/settings/lead-fields", label: "Lead Fields", hint: "Extra details your business needs", icon: SlidersHorizontal, manager: true },
    ],
  },
  {
    key: "calls", label: "Calls", title: "Calls", blurb: "Talk to customers, let AI take notes", icon: PhoneCall,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/queue", label: "Next Calls", hint: "Who to call now, most urgent first", icon: ListChecks },
    ],
  },
  {
    key: "aisupport", label: "AI Support", title: "AI Support", blurb: "24/7 WhatsApp support staff: AI answers, your team takes the hard chats", icon: Bot,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/ai-support", end: true, label: "Overview", hint: "Chats AI handled, time and money saved", icon: Gauge },
      { to: "/whatsapp", end: true, label: "WhatsApp Inbox", hint: "Reply to customer chats", icon: Inbox },
      { to: "/whatsapp/contacts", label: "Contacts", hint: "Everyone you message or who messages you", icon: Contact },
      { to: "/whatsapp/assistant", label: "AI Assistant", hint: "Knowledge base, replies and hand-over", icon: Bot, also: ["/ai-support/knowledge"] },
      { to: "/whatsapp/flows", label: "Chat Flows", hint: "Tap-to-answer conversations", icon: Workflow },
      { to: "/whatsapp/campaigns", label: "WhatsApp Broadcasts", hint: "One message to many numbers", icon: Megaphone, manager: true },
      { to: "/whatsapp/templates", label: "Message Templates", hint: "Meta-approved chat openers", icon: FileText },
      { to: "/whatsapp/tools", label: "Contact Tools", hint: "Turn chats and lists into leads", icon: Wrench },
      { to: "/whatsapp/settings", label: "WhatsApp Setup", hint: "Business number, webhook and API", icon: MessageCircle, manager: true },
    ],
  },
  {
    key: "messages", label: "Email", title: "Email", blurb: "Mail to and from customers", icon: Mail,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/email", label: "Email", hint: "Gmail or SMTP mail and broadcasts", icon: Mail },
    ],
  },
  {
    key: "money", label: "Money", title: "Billing & Contracts", blurb: "Get paid and get it in writing", icon: Briefcase,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/invoices", label: "Invoices", hint: "Bills, payments and dues", icon: Receipt },
      { to: "/sla", label: "Agreements & SLA", hint: "E-sign agreements, response times", icon: FileSignature },
    ],
  },
  {
    key: "people", label: "People", title: "People", blurb: "Your team, their time and leave", icon: UsersRound,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/team", label: "Team", hint: "Members, roles and performance", icon: UsersRound, manager: true },
      { to: "/departments", label: "Departments", hint: "Groups, heads and who's in them", icon: Building2, manager: true },
      { to: "/attendance", label: "Attendance", hint: "Check in, check out, late approvals", icon: Clock3 },
      { to: "/hiring", label: "AI Recruitment", hint: "AI-screened jobs and interviews", icon: BriefcaseBusiness },
      { to: "/leaves", label: "Leave", hint: "Leave, work from home, permissions", icon: CalendarDays },
      { to: "/monitoring", label: "Activity Monitor", hint: "Who's working right now", icon: MonitorDot, manager: true },
    ],
  },
  {
    key: "products", label: "Products", title: "Qorvex Products", blurb: "Sales and accounts tools", icon: Boxes,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/ai-accounts", label: "AI Accounts", hint: "Dealer orders to Tally entries", icon: BookOpenCheck },
      { to: "/ai-sales", label: "AI Sales", hint: "Call review, insights, coaching", icon: Target, also: ["/phone-calls", "/calls", "/copilot", "/lost-deals"] },
    ],
  },
  {
    key: "setup", label: "Setup", title: "Setup", blurb: "Connect Qorvex to your other tools", icon: Settings,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [
      { to: "/integrations", label: "Lead Sources", hint: "JustDial, IndiaMART, Meta & more", icon: Plug, manager: true },
      { to: "/recovery", label: "Recovery Center", hint: "Restore deleted leads, undo changes", icon: ArchiveRestore, manager: true },
    ],
  },
  {
    key: "help", label: "Help", title: "Help", blurb: "Stuck? We're here", icon: Headset,
    tone: { tile: "bg-brand-500/15 ring-brand-400/40", icon: "text-brand-300", bar: "bg-brand-400", dot: "bg-brand-500/15 text-brand-300", strip: "bg-linear-to-r from-brand-50 via-stone-100 to-paper border-stone-200", chip: "bg-brand-600 text-white", on: "text-ink-900 ring-brand-200 bg-white shadow-sm", hover: "hover:bg-white/70 hover:text-ink-900", face: "bg-linear-to-br from-brand-400 to-ink-800 text-white shadow-brand-600/50", edge: "shadow-[0_3px_0_var(--color-brand-300)]" },
    items: [{ to: "/tickets", label: "Support Desk", hint: "Report a problem or ask for help", icon: LifeBuoy }],
  },
];

function matches(item: Item, path: string): number {
  // Length of the best matching prefix, 0 = no match. Longest wins, so /whatsapp/flows beats /whatsapp.
  let best = 0;
  for (const p of [item.to, ...(item.also ?? [])]) {
    if (path === p) best = Math.max(best, p.length + 1);
    else if (!item.end && p !== "/" && path.startsWith(p + "/")) best = Math.max(best, p.length);
  }
  return best;
}

function findCurrent(groups: Group[], path: string): { group?: Group; item?: Item } {
  let found: { group?: Group; item?: Item; score: number } = { score: 0 };
  for (const g of groups) for (const i of g.items) {
    const s = matches(i, path);
    if (s > found.score) found = { group: g, item: i, score: s };
  }
  return found;
}

/** Just "where am I" (category + page) for the current URL, without loading any counts. Used by page headers. */
export function useCurrentNav(): { group?: Group; item?: Item } {
  const { pathname } = useLocation();
  return useMemo(() => findCurrent(GROUPS, pathname), [pathname]);
}

/** Everything both navigations need: the categories this person may see, where they are, and the counts. */
export function useNavModel() {
  const { isManager } = useAuth();
  const { pathname } = useLocation();
  const queue = useQueue();
  const hr = useHRSummary();
  const wa = useWaStats();
  const phone = usePhoneSummary();
  const tickets = useTicketStats();
  const silent = useSilentCount();
  const hiring = useHiringSummary();
  const dups = useDupStats(30, isManager);

  const badges: Record<string, number | undefined> = {
    "/queue": queue.data?.length,
    "/ai-sales": (phone.data?.to_review ?? 0) + (phone.data?.unmatched ?? 0),
    "/whatsapp": wa.data?.unread,
    "/attendance": hr.data?.pending_late_checkins,
    "/leaves": isManager ? hr.data?.pending_approvals : undefined,
    "/tickets": tickets.data?.attention,
    "/silent-leads": silent.data?.count,
    "/hiring": hiring.data ? hiring.data.my_scorecards_due + hiring.data.calls_due : undefined,
    "/duplicates": isManager ? dups.data?.pending : undefined,
  };

  const groups = useMemo(
    () => GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.manager || isManager) })).filter((g) => g.items.length),
    [isManager],
  );
  const current = findCurrent(groups, pathname);
  const total = (g: Group) => g.items.reduce((n, i) => n + (badges[i.to] || 0), 0);
  return { groups, current, badges, total, pathname, testMode: wa.data?.mode === "test" };
}

export type NavGroup = Group;
export type NavItem = Item;

export function SideNav({ onNavigate }: { onNavigate?: () => void }) {
  const { groups, current, badges, total, pathname, testMode } = useNavModel();
  const [openKey, setOpenKey] = useState(current.group?.key ?? groups[0].key);
  const nav = useNavigate();
  // Moving to another page shows that page's category again.
  useEffect(() => {
    if (current.group) setOpenKey(current.group.key);
  }, [current.group?.key, pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = groups.find((g) => g.key === openKey) ?? groups[0];

  return (
    <div className="flex h-full">
      {/* dock */}
      <div className="flex w-[76px] shrink-0 flex-col items-center gap-1.5 border-r border-white/[0.06] bg-black/15 py-5">
        <LogoMark className="mb-4 size-9 text-white" />
        {groups.map((g) => {
          const active = g.key === open.key;
          const here = g.key === current.group?.key;
          const n = total(g);
          return (
            <button
              key={g.key}
              type="button"
              onClick={() => {
                // a category with one page (Help) opens that page directly
                if (g.items.length === 1) {
                  nav(g.items[0].to);
                  onNavigate?.();
                } else setOpenKey(g.key);
              }}
              aria-pressed={active}
              aria-label={g.title}
              title={g.title}
              className={cn(
                "group relative flex w-[60px] flex-col items-center gap-1 rounded-2xl py-2 transition",
                active ? cn("ring-1 ring-inset", g.tone.tile) : "hover:bg-white/[0.05]",
              )}
            >
              {here && <span className={cn("absolute -left-2 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-full", g.tone.bar)} />}
              <g.icon className={cn("size-5 transition", active ? g.tone.icon : "text-stone-400 group-hover:text-stone-200")} />
              <span className={cn("text-[10px] font-semibold tracking-wide", active ? "text-white" : "text-stone-500 group-hover:text-stone-300")}>{g.label}</span>
              {n > 0 && (
                <span className="absolute right-1 top-1 min-w-4 rounded-full bg-brand-500 px-1 text-center text-[9px] font-bold leading-4 text-ink-950">{n > 99 ? "99+" : n}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* pages in the chosen category */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto px-3 py-5">
        <Wordmark className="px-2 text-[15px] text-white" />
        <div key={open.key} className="mt-7 animate-fade-in">
          <div className="px-2">
            <p className="flex items-center gap-2 text-[17px] font-bold text-white">
              {open.title}
              {open.key === "messages" && testMode && (
                <span className="rounded bg-amber-400/15 px-1.5 py-px text-[9px] font-bold text-amber-300">TEST</span>
              )}
            </p>
            <p className="mt-0.5 text-xs text-stone-500">{open.blurb}</p>
          </div>
          <div className="mt-4 space-y-1">
            {open.items.map((i) => {
              const active = current.item === i;
              const n = badges[i.to];
              return (
                <NavLink
                  key={i.to}
                  to={i.to}
                  end={i.end}
                  onClick={onNavigate}
                  className={cn(
                    "group relative flex items-start gap-3 rounded-xl px-2.5 py-2.5 transition",
                    active ? "bg-white/[0.08]" : "hover:bg-white/[0.04]",
                  )}
                >
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg transition", active ? open.tone.dot : "bg-white/[0.04] text-stone-400 group-hover:text-stone-200")}>
                    <i.icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-sm font-semibold", active ? "text-white" : "text-stone-300 group-hover:text-white")}>{i.label}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-stone-500">{i.hint}</span>
                  </span>
                  {!!n && <span className="mt-1 rounded-full bg-brand-500 px-2 py-0.5 text-[10px] font-bold text-ink-950">{n}</span>}
                </NavLink>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
