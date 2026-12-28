import { Suspense, useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, LogOut, Menu, Wallet, X } from "lucide-react";
import { api, type Me } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { MonitoringAgent } from "./MonitoringAgent";
import { Aurora, MotionFx } from "./MotionFx";
import { SideNav } from "./SideNav";
import { TopNav } from "./TopNav";
import { Avatar, PageLoader } from "./ui";
import { ModuleGate } from "@/components/ModuleGate";

const DESKTOP = "(min-width: 1024px)";

/** Desktop gets the top navigation, smaller screens the slide-out menu. Only one is mounted. */
function useIsDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP);
    const on = () => setDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}

/** The company's AI credit balance (live coach, AI replies, briefs …), always in view for admins and managers.
    Refreshed every minute and when the window regains focus, so it follows what AI features spend. */
function WalletChip({ dark }: { dark?: boolean }) {
  const { user, isManager } = useAuth();
  const me = useQuery({
    queryKey: ["me", "wallet"],
    queryFn: async () => (await api.get<Me>("/api/auth/me")).data,
    enabled: !!user && isManager,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  if (!user || !isManager) return null;
  const bal = me.data?.org.wallet_balance ?? user.org.wallet_balance ?? 0;
  const tone = bal <= 0 ? "empty" : bal < 50 ? "low" : "ok";
  return (
    <div
      title={tone === "empty" ? "AI credits are finished: the live coach and other AI features are paused. Contact Qorvex to top up." : "AI credits: used by the live call coach, AI replies, briefs and call analysis"}
      className={cn(
        "flex h-10 items-center gap-2 rounded-xl px-3 text-sm ring-1 ring-inset",
        tone === "empty" ? "bg-rose-500/15 text-rose-200 ring-rose-400/40" : tone === "low" ? "bg-amber-400/15 text-amber-200 ring-amber-300/40" : dark ? "bg-white/[0.07] text-stone-200 ring-white/[0.08]" : "bg-white text-stone-700 ring-stone-200",
        !dark && tone === "empty" && "bg-rose-50 text-rose-700 ring-rose-200",
        !dark && tone === "low" && "bg-amber-50 text-amber-800 ring-amber-200",
      )}
    >
      <Wallet className="size-4" />
      <span className="hidden text-[11px] font-semibold opacity-80 min-[1500px]:inline">AI wallet</span>
      <span className="font-bold tabular-nums">₹{bal.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>
      {tone === "empty" && <span className="rounded bg-rose-500 px-1.5 text-[10px] font-bold text-white">Top up</span>}
    </div>
  );
}

function UserMenu({ dark, compact }: { dark?: boolean; compact?: boolean }) {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className={cn("flex items-center gap-2.5 rounded-xl px-2 py-1.5", dark ? "hover:bg-white/[0.08]" : "hover:bg-stone-100")}>
        <Avatar name={user.name} size="sm" />
        <div className={cn("hidden max-w-44 text-left leading-tight", compact ? "min-[1600px]:block" : "md:block")}>
          <p className={cn("truncate text-sm font-semibold", dark ? "text-white" : "text-stone-800")}>{user.name}</p>
          <p className={cn("truncate text-[11px] capitalize", dark ? "text-stone-400" : "text-stone-500")}>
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
              <p className="truncate text-sm font-semibold text-stone-900">{user.name}</p>
              <p className="truncate text-xs text-stone-500">{user.email}</p>
            </div>
            {user.role === "admin" && (
              <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2 text-xs">
                <span className="text-stone-500">Wallet credits</span>
                <span className="font-bold tabular-nums text-stone-800">{(user.org.wallet_balance ?? 0).toLocaleString("en-IN")}</span>
              </div>
            )}
            <button onClick={logout} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-600 hover:bg-rose-50">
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
  const desktop = useIsDesktop();

  useEffect(() => setMobileNav(false), [location.pathname, desktop]);
  // replay the entrance when the page changes but React keeps the same elements
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    el.classList.remove("page-stage");
    void el.offsetWidth;
    el.classList.add("page-stage");
  }, [location.pathname]);
  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {desktop ? (
        <header className="sticky top-0 z-20 shrink-0">
          <TopNav
            right={
              <>
                <MonitoringAgent enabled />
                <WalletChip dark />
                <UserMenu dark compact />
              </>
            }
          />
        </header>
      ) : (
        <>
          {mobileNav && (
            <div className="fixed inset-0 z-50">
              <div className="absolute inset-0 bg-stone-900/40" onClick={() => setMobileNav(false)} />
              <aside className="relative h-full w-[300px] max-w-[88vw] animate-slide-in bg-qorvex-deep shadow-pop">
                <button className="absolute right-3 top-6 rounded-lg p-1.5 text-stone-400 hover:bg-white/10" onClick={() => setMobileNav(false)} aria-label="Close menu">
                  <X className="size-5" />
                </button>
                <SideNav onNavigate={() => setMobileNav(false)} />
              </aside>
            </div>
          )}
          <header className="sticky top-0 z-20 shrink-0 border-b border-paper-dark bg-paper/85 backdrop-blur print:hidden">
            <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
              <button className="rounded-lg p-2 text-stone-500 hover:bg-stone-100" onClick={() => setMobileNav(true)} aria-label="Open menu">
                <Menu className="size-5" />
              </button>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <MonitoringAgent enabled />
                <WalletChip />
                <UserMenu />
              </div>
            </div>
          </header>
        </>
      )}
      <main className="bg-page relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] print:overflow-visible">
        <Aurora />
        <MotionFx />
        <div ref={stage} className="page-stage relative w-full p-4 sm:p-6 lg:p-8">
          <Suspense fallback={<PageLoader />}>
            <ModuleGate>
              <Outlet />
            </ModuleGate>
          </Suspense>
        </div>
      </main>
    </div>
  );
}
