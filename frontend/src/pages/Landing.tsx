import { lazy, Suspense, useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  BarChart3,
  BrainCircuit,
  Building2,
  CalendarCheck2,
  CheckCircle2,
  FileSpreadsheet,
  Kanban,
  Languages,
  LayoutDashboard,
  Lightbulb,
  Lock,
  Menu,
  MessageSquareReply,
  PhoneCall,
  Radio,
  Search,
  ShieldCheck,
  TrendingDown,
  Upload,
  UserCog,
  Users,
  UsersRound,
  X,
  Zap,
} from "lucide-react";
import { Logo, LogoMark } from "@/components/Logo";
import { IntroSplash } from "@/components/landing/IntroSplash";
import { SalesCharts } from "@/components/landing/SalesCharts";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";

const Hero3D = lazy(() => import("@/components/landing/Hero3D"));

const NAV = [
  { href: "#features", label: "Features" },
  { href: "#ai", label: "AI suite" },
  { href: "#analytics", label: "Analytics" },
  { href: "#how", label: "How it works" },
];

const FACTS = [
  { v: "14", l: "modules in one CRM" },
  { v: "4", l: "languages: Tamil, Tanglish, English, Hinglish" },
  { v: "2-tap", l: "call logging from the queue" },
  { v: "3", l: "roles: admin, manager, rep" },
];

const FEATURES = [
  { icon: LayoutDashboard, t: "Live dashboard", d: "Calls today, follow-ups due, pipeline value, wins, calling trend, funnel, hottest and going-cold leads, team leaderboard." },
  { icon: PhoneCall, t: "Smart call queue", d: "Who to call next, ranked by overdue follow-ups, today's follow-ups and fresh leads by AI priority score. Click-to-call and WhatsApp." },
  { icon: Users, t: "Leads", d: "Search, filter by stage, owner and source, sort and page through thousands of leads. India-aware +91 validation and duplicate blocking." },
  { icon: Kanban, t: "Pipeline board", d: "Drag-and-drop Kanban from New to Won, with stage totals in ₹ lakh and crore." },
  { icon: CalendarCheck2, t: "Follow-ups", d: "Overdue, today, upcoming and done, always in sync with each lead's next follow-up." },
  { icon: Upload, t: "Excel import", d: "Auto-detects columns like \"Customer Name\" and \"Mobile No\", cleans numbers, skips duplicates and shares leads round-robin." },
  { icon: Search, t: "Lead research", d: "Data-health scan for duplicates, bad numbers and missing details, one-click merge, and an AI brief on every lead." },
  { icon: BarChart3, t: "Daily report", d: "Per-rep and team numbers for any day, an AI summary, one-click copy for WhatsApp, and print or PDF." },
  { icon: UsersRound, t: "Team & roles", d: "Admins, managers and reps. Reps see only their own leads; every company's data is fully separate." },
];

const AI = [
  { icon: Radio, t: "Live Call Coach", d: "Listens during the call, shows a live transcript, and warns the moment a lead starts slipping, with what to say next." },
  { icon: AudioLines, t: "Call Intelligence", d: "Upload a recording or paste a transcript. Get summary, budget, timeline, objections, a call score and a WhatsApp follow-up draft." },
  { icon: MessageSquareReply, t: "Sales Copilot", d: "Type what the customer said and get three honest replies in Tanglish, Tamil, English or Hinglish." },
  { icon: TrendingDown, t: "Lost Deal AI", d: "Why deals are lost by reason, stage, source and rep, with root causes, actions and a win-back list." },
];

const STEPS = [
  { icon: Building2, t: "Create your organisation", d: "Sign up in a minute. You become the admin of your own private workspace." },
  { icon: FileSpreadsheet, t: "Add your team and leads", d: "Invite managers and telecallers, then import your existing Excel sheet." },
  { icon: PhoneCall, t: "Start calling", d: "Reps work the call queue while AI handles notes, CRM updates and reports." },
];

const ROLES = [
  { icon: UserCog, t: "Owners & admins", pts: ["Whole-company dashboard", "Team, roles and imports", "Lost-deal analysis and reports"] },
  { icon: BarChart3, t: "Sales managers", pts: ["Team leaderboard and daily report", "Reassign leads and merge duplicates", "AI root causes for lost deals"] },
  { icon: PhoneCall, t: "Telecallers & reps", pts: ["Call queue: who to call next", "Live AI coaching on every call", "CRM updated from the call in one click"] },
];

const INTRO_KEY = "qorvex.intro_seen";

/** Play the brand intro once per browser session, never for people who prefer reduced motion. */
function shouldPlayIntro() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    return sessionStorage.getItem(INTRO_KEY) !== "1";
  } catch {
    return true;
  }
}

function useScrolled() {
  const [s, setS] = useState(false);
  useEffect(() => {
    const on = () => setS(window.scrollY > 24);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return s;
}

function SectionHead({ eyebrow, title, sub, dark = false }: { eyebrow: string; title: string; sub: string; dark?: boolean }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-500">{eyebrow}</p>
      <h2 className={cn("mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl", dark ? "text-white" : "text-stone-900")}>{title}</h2>
      <p className={cn("mt-3 text-base", dark ? "text-stone-400" : "text-stone-500")}>{sub}</p>
    </div>
  );
}

function CoachPreview() {
  return (
    <div className="rounded-3xl border border-white/10 bg-white/[0.04] p-4 shadow-2xl backdrop-blur sm:p-5">
      <div className="flex items-center justify-between gap-2 text-xs text-stone-400">
        <span className="flex items-center gap-2 font-semibold text-white">
          <span className="relative flex size-2.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-rose-400 opacity-75" />
            <span className="relative inline-flex size-2.5 rounded-full bg-rose-500" />
          </span>
          Listening · 03:42
        </span>
        <span>Live Call Coach</span>
      </div>
      <div className="mt-4 rounded-2xl border border-amber-400/30 bg-amber-400/10 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-extrabold text-amber-300">
            <AlertTriangle className="size-4" /> Lead slipping
          </p>
          <span className="text-xs font-bold tabular-nums text-amber-200">60% loss risk</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full w-3/5 rounded-full bg-amber-400" />
        </div>
        <p className="mt-2 text-sm text-amber-100">Price worry + family decision. Show the breakup, don't discount.</p>
      </div>
      <div className="mt-3 rounded-2xl border border-brand-400/30 bg-brand-500/10 p-4">
        <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-brand-300">
          <Lightbulb className="size-3.5" /> Say this now
        </p>
        <p className="mt-1.5 font-semibold text-white">"Kandippa sir, unga wife kooda pesittu sollunga. Price breakup ippove WhatsApp la anupparen."</p>
        <p className="mt-1 text-xs text-stone-400">Of course, sir, decide with your wife. I'll send the price breakup on WhatsApp now.</p>
      </div>
      <div className="mt-3 space-y-1.5 rounded-2xl bg-black/20 p-4 font-mono text-xs text-stone-300">
        <p>
          <span className="text-stone-500">03:28</span> Customer: Konjam costly ah irukku sir…
        </p>
        <p>
          <span className="text-stone-500">03:36</span> Customer: Wife kitta kettu solren.
        </p>
      </div>
    </div>
  );
}

export default function Landing() {
  const { user, loading } = useAuth();
  const scrolled = useScrolled();
  const [menu, setMenu] = useState(false);
  const [intro, setIntro] = useState(shouldPlayIntro);
  if (!loading && user) return <Navigate to="/" replace />;

  function introDone() {
    try {
      sessionStorage.setItem(INTRO_KEY, "1");
    } catch {
      /* storage unavailable: intro may replay, that's fine */
    }
    setIntro(false);
  }

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-paper scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" id="landing-scroll">
      {intro && <IntroSplash onDone={introDone} />}
      {/* ------------------------------------------------ nav */}
      <header className={cn("sticky top-0 z-40 transition-colors", scrolled || menu ? "bg-ink-950/90 backdrop-blur-md" : "bg-ink-950")}>
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6 lg:px-8">
          <Link to="/welcome" className="shrink-0" aria-label="Qorvex home">
            <Logo className="text-white" sub={false} />
          </Link>
          <nav className="ml-6 hidden items-center gap-1 lg:flex">
            {NAV.map((n) => (
              <a key={n.href} href={n.href} className="rounded-lg px-3 py-2 text-sm font-medium text-stone-400 transition hover:bg-white/5 hover:text-white">
                {n.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link to="/owner/login" className="hidden items-center gap-1 px-2 text-[11px] text-stone-500 transition hover:text-stone-300 md:inline-flex">
              <ShieldCheck className="size-3" /> Owner portal
            </Link>
            <Link to="/login" className="btn hidden border border-white/15 text-white hover:bg-white/10 sm:inline-flex">
              Sign in
            </Link>
            <Link to="/signup" className="btn-jade hidden sm:inline-flex">
              Get started <ArrowRight className="size-4" />
            </Link>
            <button className="rounded-lg p-2 text-stone-300 hover:bg-white/10 lg:hidden" onClick={() => setMenu((m) => !m)} aria-label={menu ? "Close menu" : "Open menu"}>
              {menu ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </div>
        {menu && (
          <div className="border-t border-white/10 px-4 pb-4 pt-2 lg:hidden">
            {NAV.map((n) => (
              <a key={n.href} href={n.href} onClick={() => setMenu(false)} className="block rounded-lg px-3 py-2.5 text-sm font-medium text-stone-300 hover:bg-white/5">
                {n.label}
              </a>
            ))}
            <div className="mt-3 grid grid-cols-2 gap-2 sm:hidden">
              <Link to="/login" className="btn border border-white/15 text-white">
                Sign in
              </Link>
              <Link to="/signup" className="btn-jade">
                Get started
              </Link>
            </div>
            <Link to="/owner/login" className="mt-3 inline-flex items-center gap-1 px-3 text-[11px] text-stone-500">
              <ShieldCheck className="size-3" /> Owner portal
            </Link>
          </div>
        )}
      </header>

      {/* ------------------------------------------------ hero */}
      <section className={cn("relative overflow-hidden bg-ink-950 text-white", intro && "[&_*]:[animation-play-state:paused]")}>
        <div className="pointer-events-none absolute -bottom-56 -left-32 size-[560px] rounded-full bg-brand-500/20 blur-3xl" />
        <div className="pointer-events-none absolute -right-40 top-24 size-[420px] rounded-full bg-brand-500/10 blur-3xl" />
        <div className="relative mx-auto grid max-w-7xl items-center gap-6 px-4 pb-16 pt-10 sm:px-6 lg:grid-cols-[1fr_1.05fr] lg:gap-10 lg:px-8 lg:pb-24 lg:pt-16">
          <div className="max-w-xl">
            <span className="inline-flex animate-rise-3d items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-stone-300 [animation-delay:150ms]">
              <BrainCircuit className="size-3.5 text-brand-400" /> The AI Operating System for Human Sales Teams
            </span>
            <h1 className="mt-6 text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl xl:text-6xl">
              <span className="block animate-rise-3d [animation-delay:300ms]">Let humans sell.</span>
              <span className="block animate-rise-3d text-brand-400 [animation-delay:480ms]">Let AI handle the sales work.</span>
            </h1>
            <p className="mt-5 animate-rise-3d text-base text-stone-400 sm:text-lg [animation-delay:680ms]">
              Qorvex is a CRM built for Indian telecalling and sales teams. Reps spend their time on customers while AI writes the notes, updates the CRM,
              researches leads, coaches calls live and sends the daily report.
            </p>
            <div className="mt-8 flex animate-rise-3d flex-wrap gap-3 [animation-delay:860ms]">
              <Link to="/signup" className="btn-jade px-5 py-3">
                Create your organisation <ArrowRight className="size-4" />
              </Link>
              <Link to="/login" className="btn border border-white/15 px-5 py-3 text-white hover:bg-white/10">
                Sign in
              </Link>
            </div>
            <ul className="mt-8 flex animate-rise-3d flex-wrap gap-x-5 gap-y-2 text-xs text-stone-400 [animation-delay:1020ms]">
              {["Tamil + Tanglish ready", "Multi-company & role based", "DPDP consent built in"].map((t) => (
                <li key={t} className="flex items-center gap-1.5">
                  <CheckCircle2 className="size-3.5 text-brand-400" /> {t}
                </li>
              ))}
            </ul>
          </div>
          <div className="relative h-[340px] sm:h-[420px] lg:h-[540px]">
            <Suspense fallback={<div className="h-full" />}>
              {!intro && <Hero3D className="absolute inset-0" />}
            </Suspense>
            <div className="pointer-events-none absolute bottom-2 left-2 animate-swing-3d rounded-2xl [animation-delay:2600ms] border border-white/10 bg-ink-900/80 px-4 py-3 backdrop-blur sm:bottom-6 sm:left-0">
              <p className="text-[11px] text-stone-400">Monthly revenue</p>
              <p className="text-xl font-extrabold tabular-nums">
                ₹56 L <span className="text-xs font-semibold text-brand-400">▲ 14%</span>
              </p>
            </div>
            <div className="pointer-events-none absolute right-2 top-4 animate-swing-3d rounded-2xl [animation-delay:2900ms] border border-white/10 bg-ink-900/80 px-4 py-3 backdrop-blur sm:right-0 sm:top-8">
              <p className="text-[11px] text-stone-400">Win rate</p>
              <p className="text-xl font-extrabold tabular-nums">
                25% <span className="text-xs font-semibold text-brand-400">▲ 11 pts</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ facts */}
      <section className="border-b border-paper-dark bg-white">
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-6 px-4 py-8 sm:px-6 lg:grid-cols-4 lg:px-8">
          {FACTS.map((f) => (
            <div key={f.l} className="text-center lg:text-left">
              <p className="text-3xl font-extrabold tracking-tight text-stone-900">{f.v}</p>
              <p className="mt-1 text-sm text-stone-500">{f.l}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------ features */}
      <section id="features" className="scroll-mt-16 py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHead eyebrow="Everything in one place" title="A complete CRM for calling teams" sub="From the first Excel import to the closed deal, every step your team takes lives in Qorvex." />
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.t} className="card group p-6 transition hover:-translate-y-0.5 hover:shadow-pop">
                <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-600 transition group-hover:bg-brand-500 group-hover:text-white">
                  <f.icon className="size-5" />
                </span>
                <h3 className="mt-4 font-bold text-stone-900">{f.t}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-stone-500">{f.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ AI suite */}
      <section id="ai" className="relative scroll-mt-16 overflow-hidden bg-ink-950 py-20 text-white">
        <LogoMark className="pointer-events-none absolute -left-40 top-1/2 size-[560px] -translate-y-1/2 text-white opacity-[0.04]" />
        <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHead dark eyebrow="AI suite" title="An AI sales coach beside every rep" sub="Built for Indian conversations: Tamil, Tanglish, English and Hinglish. Honest by design: no fake offers, no pressure tactics." />
          <div className="mt-12 grid items-center gap-10 lg:grid-cols-2">
            <div className="grid gap-4 sm:grid-cols-2">
              {AI.map((a) => (
                <div key={a.t} className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 transition hover:border-brand-400/40 hover:bg-white/[0.06]">
                  <span className="grid size-10 place-items-center rounded-xl bg-brand-500/15 text-brand-400">
                    <a.icon className="size-5" />
                  </span>
                  <h3 className="mt-4 font-bold">{a.t}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-stone-400">{a.d}</p>
                </div>
              ))}
            </div>
            <CoachPreview />
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ analytics */}
      <section id="analytics" className="scroll-mt-16 py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHead eyebrow="Analytics" title="See exactly how your team is selling" sub="Revenue, calls, pipeline, sources, win rate, team performance and lost deals, updated as your reps work." />
          <p className="mt-6 text-center">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">
              <BarChart3 className="size-3.5" /> Sample data: your dashboard shows your own numbers
            </span>
          </p>
          <div className="mt-10">
            <SalesCharts />
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ how it works */}
      <section id="how" className="scroll-mt-16 border-y border-paper-dark bg-white py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHead eyebrow="How it works" title="Live in three steps" sub="No setup fees, no long onboarding. Start with the sheet you already have." />
          <ol className="mt-12 grid gap-6 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.t} className="relative rounded-2xl border border-stone-200 bg-paper/50 p-6">
                <span className="absolute right-5 top-5 text-5xl font-extrabold text-stone-200">{i + 1}</span>
                <span className="grid size-11 place-items-center rounded-xl bg-ink-950 text-brand-400">
                  <s.icon className="size-5" />
                </span>
                <h3 className="mt-4 font-bold text-stone-900">{s.t}</h3>
                <p className="mt-1.5 text-sm text-stone-500">{s.d}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ------------------------------------------------ roles + trust */}
      <section className="py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <SectionHead eyebrow="Made for every seat" title="Everyone sees what they need" sub="Role-based access keeps reps focused and managers in control." />
          <div className="mt-12 grid gap-4 md:grid-cols-3">
            {ROLES.map((r) => (
              <div key={r.t} className="card p-6">
                <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-600">
                  <r.icon className="size-5" />
                </span>
                <h3 className="mt-4 font-bold text-stone-900">{r.t}</h3>
                <ul className="mt-3 space-y-2">
                  {r.pts.map((p) => (
                    <li key={p} className="flex items-start gap-2 text-sm text-stone-600">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-500" /> {p}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              { icon: Lock, t: "Private per company", d: "Every organisation's leads, calls and reports are kept separate. Reps only see their own leads." },
              { icon: ShieldCheck, t: "Consent first", d: "Call recording and live AI listening ask for the customer's consent, in line with India's DPDP Act." },
              { icon: Languages, t: "India-first", d: "+91 numbers, ₹ lakh and crore, IST working hours, and AI that understands Tamil and Tanglish." },
            ].map((x) => (
              <div key={x.t} className="flex gap-4 rounded-2xl border border-stone-200 bg-white/60 p-5">
                <x.icon className="mt-0.5 size-5 shrink-0 text-brand-600" />
                <div>
                  <p className="font-semibold text-stone-900">{x.t}</p>
                  <p className="mt-1 text-sm text-stone-500">{x.d}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ CTA */}
      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
        <div className="relative overflow-hidden rounded-3xl bg-ink-950 px-6 py-14 text-center text-white sm:px-12">
          <div className="pointer-events-none absolute -bottom-40 left-1/2 size-[520px] -translate-x-1/2 rounded-full bg-brand-500/25 blur-3xl" />
          <div className="relative">
            <Zap className="mx-auto size-8 text-brand-400" />
            <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Give your team their time back</h2>
            <p className="mx-auto mt-3 max-w-xl text-stone-400">Create your organisation and start calling from a smarter queue today.</p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <Link to="/signup" className="btn-jade px-6 py-3">
                Create organisation <ArrowRight className="size-4" />
              </Link>
              <Link to="/login" className="btn border border-white/15 px-6 py-3 text-white hover:bg-white/10">
                Sign in
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------ footer */}
      <footer className="border-t border-paper-dark bg-white">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 px-4 py-8 text-sm text-stone-500 sm:flex-row sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Logo className="text-ink-950" sub={false} />
          </div>
          <p className="text-xs">© {new Date().getFullYear()} Qorvex · Made in India for Indian sales teams</p>
          <div className="flex items-center gap-4 text-xs">
            <Link to="/login" className="hover:text-stone-800">
              Sign in
            </Link>
            <Link to="/signup" className="hover:text-stone-800">
              Create organisation
            </Link>
            <Link to="/owner/login" className="inline-flex items-center gap-1 text-stone-400 hover:text-stone-600">
              <ShieldCheck className="size-3" /> Owner portal
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
