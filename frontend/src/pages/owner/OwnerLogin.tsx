import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Logo } from "@/components/Logo";
import { PasswordInput, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { getOwnerToken, ownerApi, setOwnerToken, type OwnerMe } from "@/lib/owner";

export default function OwnerLogin() {
  const nav = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  if (getOwnerToken()) return <Navigate to="/owner" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await ownerApi.post<{ access_token: string; owner: OwnerMe }>("/api/owner/login", { email, password });
      setOwnerToken(r.data.access_token);
      nav("/owner", { replace: true });
    } catch (err) {
      toast.error(errorMessage(err, "Could not sign in"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full place-items-center bg-ink-950 p-6">
      <div className="w-full max-w-sm rounded-3xl bg-white p-8 shadow-pop">
        <Logo className="text-ink-950" sub={false} />
        <h1 className="mt-8 flex items-center gap-2 text-xl font-bold text-stone-900">
          <ShieldCheck className="size-5 text-brand-600" /> Owner portal
        </h1>
        <p className="mt-1 text-sm text-stone-500">Manage companies, wallets and users.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <div>
            <label className="label" htmlFor="o-email">Owner email</label>
            <input id="o-email" type="email" className="input" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="o-pw">Password</label>
            <PasswordInput id="o-pw" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn-primary w-full py-3" disabled={busy}>
            {busy && <Spinner className="size-4 text-white" />} Sign in
          </button>
        </form>
      </div>
    </div>
  );
}
