import { Suspense, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router";
import {
  Bot,
  FileText,
  Inbox,
  Megaphone,
  MessageCircle,
  Settings,
  Wrench,
  CalendarCheck2,
  CalendarDays,
  ChevronDown,
  Building2,
  Clock3,
  MonitorDot,
  Kanban,
  LayoutDashboard,
  LogOut,
  Menu,
  PhoneCall,
  Users,
  UsersRound,
  X,
  Workflow,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useQueue } from "@/lib/queries";
import { useHRSummary } from "@/lib/hr";
import { useWaStats } from "@/lib/whatsapp";
import { MonitoringAgent } from "./MonitoringAgent";
import { Logo } from "./Logo";
import { Avatar, PageLoader } from "./ui";

function NavItem({ to, icon: Icon, label, badge, end }: { to: string; icon: typeof Users; label: string; badge?: number; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "group relative flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition",
          isActive ? "bg-white/[0.08] text-white" : "text-stone-400 hover:bg-white/[0.05] hover:text-stone-100",
        )
      }
    >
      {({ isActive }) => (
        <>
          {/* jade "power" indicator, echoing the logo's O */}
          <span className={cn("absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-brand-400 transition", isActive ? "opacity-100" : "opacity-0")} />
          <Icon className={cn("size-[18px] shrink-0", isActive && "text-brand-400")} />
          <span className="flex-1">{label}</span>
          {!!badge && <span className="rounded-full bg-brand-500 px-2 py-0.5 text-[10px] font-bold text-ink-950">{badge}</span>}
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { isManager } = useAuth();
  const queue = useQueue();
  const hr = useHRSummary();
  const wa = useWaStats();
  return (
    <nav className="flex h-full flex-col gap-7 overflow-y-auto px-4 py-6" onClick={onNavigate}>
      <Logo className="px-2 text-white" />
      <div className="space-y-1">
        <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-stone-500">Sales</p>
        <NavItem to="/" end icon={LayoutDashboard} label="Dashboard" />
        <NavItem to="/queue" icon={PhoneCall} label="Call Queue" badge={queue.data?.length} />
        <NavItem to="/leads" icon={Users} label="Leads" />
        <NavItem to="/pipeline" icon={Kanban} label="Pipeline" />
        <NavItem to="/followups" icon={CalendarCheck2} label="Follow-ups" />
      </div>
      <div className="space-y-1">
        <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-stone-500">HRMS</p>
        {isManager && <NavItem to="/team" icon={UsersRound} label="Team" />}
        {isManager && <NavItem to="/departments" icon={Building2} label="Departments" />}
        <NavItem to="/attendance" icon={Clock3} label="Attendance" />
        <NavItem to="/leaves" icon={CalendarDays} label="Leave" badge={isManager ? hr.data?.pending_approvals || undefined : undefined} />
        {isManager && <NavItem to="/monitoring" icon={MonitorDot} label="Monitoring" />}
      </div>
      <div className="space-y-1">
        <p className="flex items-center gap-1.5 px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-stone-500">
          <MessageCircle className="size-3 text-brand-400" /> WhatsApp
          {wa.data?.mode === "test" && <span className="ml-auto rounded bg-amber-400/15 px-1.5 py-px text-[9px] font-bold tracking-normal text-amber-300">TEST</span>}
        </p>
        <NavItem to="/whatsapp" end icon={Inbox} label="Inbox" badge={wa.data?.unread || undefined} />
        {isManager && <NavItem to="/whatsapp/campaigns" icon={Megaphone} label="Bulk Campaigns" />}
        <NavItem to="/whatsapp/templates" icon={FileText} label="Templates" />
        <NavItem to="/whatsapp/flows" icon={Workflow} label="Flow Templates" />
        <NavItem to="/whatsapp/assistant" icon={Bot} label="AI Assistant" />
        <NavItem to="/whatsapp/tools" icon={Wrench} label="Data Tools" />
        {isManager && <NavItem to="/whatsapp/settings" icon={Settings} label="Settings & API" />}
      </div>
      <div className="relative mt-auto overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] p-4">
        <div className="pointer-events-none absolute -right-8 -top-8 size-24 rounded-full bg-brand-500/25 blur-2xl" />
        <p className="relative text-sm font-bold text-white">Let humans sell.</p>
        <p className="relative mt-1 text-xs text-stone-400">
          Let <span className="font-semibold text-brand-400">AI</span> handle the sales work. Upload a call and AI fills in the CRM.
        </p>
      </div>
    </nav>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-stone-100">
        <Avatar name={user.name} size="sm" />
        <div className="hidden max-w-44 text-left leading-tight md:block">
          <p className="truncate text-sm font-semibold text-stone-800">{user.name}</p>
          <p className="truncate text-[11px] capitalize text-stone-500">
            {user.role} · {user.org.name}
          </p>
        </div>
        <ChevronDown className="size-4 text-stone-400" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-56 animate-fade-in rounded-xl border border-stone-200 bg-white p-1.5 shadow-pop">
            <div className="border-b border-stone-100 px-3 py-2">
              <p className="truncate text-sm font-semibold">{user.name}</p>
              <p className="truncate text-xs text-stone-500">{user.email}</p>
            </div>
            {user.role === "admin" && (
              <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2 text-xs">
                <span className="text-stone-500">Wallet credits</span>
                <span className="font-bold tabular-nums text-stone-800">{(user.org.wallet_balance ?? 0).toLocaleString("en-IN")}</span>
              </div>
            )}
            <button onClick={logout} className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-600 hover:bg-rose-50">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function Layout() {
  const [mobileNav, setMobileNav] = useState(false);
  const location = useLocation();

  useEffect(() => setMobileNav(false), [location.pathname]);
  return (
    <div className="flex h-full w-full overflow-hidden">
      <aside className="hidden w-64 shrink-0 bg-ink-950 lg:block print:hidden">
        <Sidebar />
      </aside>
      {mobileNav && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-stone-900/40" onClick={() => setMobileNav(false)} />
          <aside className="relative h-full w-72 animate-slide-in bg-ink-950 shadow-pop">
            <button className="absolute right-3 top-6 rounded-lg p-1.5 text-stone-400 hover:bg-white/10" onClick={() => setMobileNav(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 shrink-0 border-b border-paper-dark bg-paper/85 backdrop-blur print:hidden">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button className="rounded-lg p-2 text-stone-500 hover:bg-stone-100 lg:hidden" onClick={() => setMobileNav(true)} aria-label="Open menu">
              <Menu className="size-5" />
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <MonitoringAgent enabled />
              <UserMenu />
            </div>
          </div>
        </header>
        <main className="flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] print:overflow-visible">
          <div className="w-full p-4 sm:p-6 lg:p-8">
            <Suspense fallback={<PageLoader />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
