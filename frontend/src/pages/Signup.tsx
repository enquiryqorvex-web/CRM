import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { ArrowLeft, Building2 } from "lucide-react";
import { toast } from "sonner";
import { Logo, LogoMark } from "@/components/Logo";
import { PasswordInput, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";

const INDUSTRIES = ["Real Estate", "IT Services / Software", "Education", "Insurance / Finance", "Healthcare", "Automobile", "Retail", "Other"];

export default function Signup() {
  const { user, signup } = useAuth();
  const [f, setF] = useState({ org_name: "", industry: "", name: "", email: "", phone: "", password: "", confirm: "" });
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/" replace />;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.password !== f.confirm) return toast.error("Passwords don't match");
    setBusy(true);
    try {
      await signup({
        org_name: f.org_name.trim(),
        industry: f.industry || null,
        name: f.name.trim(),
        email: f.email.trim(),
        phone: f.phone.trim() || null,
        password: f.password,
      });
      toast.success(`Welcome to Qorvex! ${f.org_name} is ready.`, { description: "Add your team on the Team page, then import your leads." });
    } catch (err) {
      toast.error(errorMessage(err, "Could not create the organisation"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full lg:grid-cols-[1fr_1.1fr]">
      <section className="relative hidden overflow-hidden bg-ink-950 p-12 text-white lg:flex lg:flex-col">
        <LogoMark className="pointer-events-none absolute -right-40 top-1/2 size-[640px] -translate-y-1/2 text-white opacity-[0.06]" />
        <Link to="/welcome" className="relative w-fit" aria-label="Qorvex home">
          <Logo className="text-white" sub={false} />
        </Link>
        <div className="relative my-auto max-w-md">
          <h1 className="text-4xl font-extrabold leading-tight tracking-tight">
            Set up your sales workspace <span className="text-brand-400">in a minute.</span>
          </h1>
          <ol className="mt-8 space-y-4 text-sm text-stone-300">
            {["Create your organisation (you become the admin)", "Add your managers and telecallers", "Import your leads from Excel and start calling"].map((t, i) => (
              <li key={t} className="flex items-center gap-3">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white/10 text-xs font-bold text-brand-300 ring-1 ring-white/15">{i + 1}</span>
                {t}
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="flex items-center justify-center bg-paper p-6 sm:p-12">
        <div className="w-full max-w-md">
          <Logo className="mb-8 text-ink-950 lg:hidden" sub={false} />
          <Link to="/login" className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-800">
            <ArrowLeft className="size-3.5" /> Back to sign in
          </Link>
          <h2 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-stone-900">
            <Building2 className="size-6 text-brand-600" /> Create organisation
          </h2>
          <p className="mt-1.5 text-sm text-stone-500">Your company gets its own private workspace.</p>

          <form onSubmit={submit} className="mt-7 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="label" htmlFor="s-org">Company name</label>
                <input id="s-org" className="input" required minLength={2} maxLength={200} value={f.org_name} onChange={set("org_name")} placeholder="e.g. Sunrise Realty" />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="s-ind">Industry</label>
                <select id="s-ind" className="input" value={f.industry} onChange={set("industry")}>
                  <option value="">Select…</option>
                  {INDUSTRIES.map((i) => (
                    <option key={i}>{i}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="s-name">Your name</label>
                <input id="s-name" className="input" required maxLength={120} autoComplete="name" value={f.name} onChange={set("name")} />
              </div>
              <div>
                <label className="label" htmlFor="s-phone">Mobile (optional)</label>
                <input id="s-phone" className="input" maxLength={20} autoComplete="tel" value={f.phone} onChange={set("phone")} placeholder="+91" />
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="s-email">Work email (your login)</label>
                <input id="s-email" type="email" className="input" required autoComplete="email" value={f.email} onChange={set("email")} placeholder="you@company.com" />
              </div>
              <div>
                <label className="label" htmlFor="s-pw">Password</label>
                <PasswordInput id="s-pw" required minLength={8} autoComplete="new-password" value={f.password} onChange={set("password")} placeholder="Min 8 characters" />
              </div>
              <div>
                <label className="label" htmlFor="s-pw2">Confirm password</label>
                <PasswordInput id="s-pw2" required minLength={8} autoComplete="new-password" value={f.confirm} onChange={set("confirm")} />
              </div>
            </div>
            <button className="btn-primary w-full py-3" disabled={busy}>
              {busy && <Spinner className="size-4 text-white" />} Create organisation
            </button>
          </form>
          <p className="mt-6 text-center text-xs text-stone-500">
            Already have an account?{" "}
            <Link to="/login" className="font-semibold text-brand-700 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
