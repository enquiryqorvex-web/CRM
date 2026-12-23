import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { ArrowRight, AudioLines, BrainCircuit, Building2, PhoneCall, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Logo, LogoMark } from "@/components/Logo";
import { PasswordInput, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const POINTS = [
  { icon: PhoneCall, title: "Smart call queue", text: "Reps always know who to call next. No more Excel." },
  { icon: AudioLines, title: "AI Call Intelligence", text: "Calls become notes, budget, and next steps, automatically." },
  { icon: BrainCircuit, title: "Lost deal insights", text: "See exactly why deals slip away, every month." },
];

export default function Login() {
  const { user, login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  if (user) {
    const next = sessionStorage.getItem("after_login");
    sessionStorage.removeItem("after_login");
    return <Navigate to={next && next.startsWith("/") && !next.startsWith("//") ? next : "/"} replace />;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await login(email, password);
    } catch (err) {
      toast.error(errorMessage(err, "Could not sign in"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-ink-950 p-12 text-white lg:flex lg:flex-col">
        <div className="pointer-events-none absolute -bottom-48 -left-24 size-[520px] rounded-full bg-brand-500/20 blur-3xl" />
        {/* Oversized logo mark as a watermark: the swirl of motion behind the message */}
        <LogoMark className="pointer-events-none absolute -right-40 top-1/2 size-[640px] -translate-y-1/2 text-white opacity-[0.06]" />
        <Link to="/welcome" className="relative w-fit" aria-label="Qorvex home">
          <Logo className="text-white" sub={false} />
        </Link>
        <div className="relative my-auto max-w-lg">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-stone-300">
            <BrainCircuit className="size-3.5 text-brand-400" /> The AI Operating System for Human Sales Teams
          </span>
          <h1 className="mt-6 text-5xl font-extrabold leading-[1.05] tracking-tight">
            Let humans sell.
            <br />
            <span className="text-brand-400">Let AI handle the sales work.</span>
          </h1>
          <p className="mt-5 text-base text-stone-400">
            Your telecallers spend hours on notes, CRM updates and reports. Qorvex gives that time back so they can make more calls.
          </p>
          <div className="mt-10 space-y-5">
            {POINTS.map((p) => (
              <div key={p.title} className="flex gap-4">
                <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">
                  <p.icon className="size-5 text-brand-400" />
                </div>
                <div>
                  <p className="font-semibold">{p.title}</p>
                  <p className="text-sm text-stone-400">{p.text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="relative text-xs text-stone-500">© {new Date().getFullYear()} Qorvex · Made in India for Indian sales teams</p>
      </section>

      <section className="flex items-center justify-center bg-paper p-6 sm:p-12">
        <div className="w-full max-w-sm">
          <Link to="/welcome" className="mb-10 block w-fit lg:hidden" aria-label="Qorvex home">
            <Logo className="text-ink-950" sub={false} />
          </Link>
          <h2 className="text-2xl font-bold tracking-tight text-stone-900">Welcome back</h2>
          <p className="mt-1.5 text-sm text-stone-500">Sign in to your sales workspace.</p>

          <form onSubmit={submit} className="mt-8 space-y-4">
            <div>
              <label className="label" htmlFor="email">Work email</label>
              <input id="email" type="email" className="input" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
            </div>
            <div>
              <label className="label" htmlFor="password">Password</label>
              <PasswordInput id="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
            </div>
            <button className="btn-primary w-full py-3" disabled={busy}>
              {busy && <Spinner className="size-4 text-white" />} Sign in
            </button>
          </form>

          <Link
            to="/signup"
            className="group mt-8 flex items-center gap-3 rounded-2xl border border-stone-200 bg-white p-4 transition hover:border-brand-300 hover:shadow-card"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
              <Building2 className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-stone-800">New to Qorvex?</span>
              <span className="block text-xs text-stone-500">Create an organisation for your sales team</span>
            </span>
            <ArrowRight className="size-4 text-stone-400 transition group-hover:translate-x-0.5 group-hover:text-brand-600" />
          </Link>

          {/* Deliberately quiet: only the platform owner needs this. */}
          <p className="mt-10 text-center">
            <Link to="/owner/login" className="inline-flex items-center gap-1 text-[11px] text-stone-400 transition hover:text-stone-600">
              <ShieldCheck className="size-3" /> Owner portal
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
