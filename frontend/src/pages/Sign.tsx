/* Public page: the client reads the agreement and signs it. No login; the private link is the key. */
import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import { CheckCircle2, FileText, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { SignaturePad } from "@/components/SignaturePad";
import { cn } from "@/lib/format";
import { invalidInputCls, validateEmail, validateGstin, validatePhone } from "@/lib/moneyValidation";

interface View {
  status: "sent" | "expired" | "signed";
  number: string;
  title: string;
  company: { name: string; address: string | null; gstin: string | null; phone: string | null; email: string | null };
  client: { name: string; email: string | null; phone: string | null; address: string | null; gstin: string | null };
  services: { description: string; amount: number }[];
  gst_mode: "exclusive" | "inclusive" | "none";
  gst_rate: number;
  subtotal: number;
  tax: number;
  total: number;
  advance: number;
  balance: number;
  effective_date: string;
  expiry_date: string | null;
  link_expires_at: string | null;
  blocks: { kind: "h" | "p" | "li"; text: string }[];
  signed_at: string | null;
  signer_name: string | null;
  emails_copy: boolean;
}

const BASE = import.meta.env.VITE_API_URL ?? "";
const rs = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso: string) => new Date(iso.length === 10 ? iso + "T00:00:00" : iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

async function detail(r: Response) {
  try {
    const j = await r.json();
    if (typeof j.detail === "string") return j.detail;
    if (Array.isArray(j.detail) && j.detail[0]?.msg) return String(j.detail[0].msg).replace(/^Value error, /, "");
  } catch {
    /* not json */
  }
  return "Something went wrong. Please try again.";
}

export default function Sign() {
  const { token = "" } = useParams();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", designation: "", email: "", phone: "", company: "", address: "", gstin: "" });
  const [signature, setSignature] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Sign agreement";
    fetch(`${BASE}/api/public/sign/${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(await detail(r));
        const v: View = await r.json();
        setView(v);
        setF((x) => ({ ...x, company: v.client.name ?? "", email: v.client.email ?? "", phone: v.client.phone ?? "", address: v.client.address ?? "", gstin: v.client.gstin ?? "" }));
      })
      .catch((e) => setError(e.message));
  }, [token]);

  const signed = view?.status === "signed";
  useEffect(() => {
    if (signed) document.getElementById("sign-top")?.scrollIntoView({ block: "start" });
  }, [signed]);

  const nameErr = f.name.trim().length > 0 && f.name.trim().length < 2 ? "Enter at least 2 characters" : null;
  const emailErr = f.email.trim() ? validateEmail(f.email, true) : null;
  const phoneErr = validatePhone(f.phone);
  const gstinCheck = validateGstin(f.gstin);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (f.name.trim().length < 2) return setFormError("Please enter your full name (at least 2 characters).");
    if (emailErr) return setFormError(emailErr);
    if (phoneErr) return setFormError(phoneErr);
    if (gstinCheck.error) return setFormError(`GSTIN: ${gstinCheck.error}`);
    if (!signature) return setFormError("Please draw or upload your signature.");
    if (!agree) return setFormError("Please tick the box to agree to the terms.");
    setBusy(true);
    try {
      const r = await fetch(`${BASE}/api/public/sign/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...f, designation: f.designation || null, phone: f.phone || null, address: f.address || null, gstin: f.gstin.trim().toUpperCase() || null, signature, agree }),
      });
      if (!r.ok) throw new Error(await detail(r));
      setView(await r.json());
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error)
    return (
      <Shell>
        <div className="card mx-auto max-w-md p-8 text-center">
          <XCircle className="mx-auto size-10 text-rose-500" />
          <h1 className="mt-3 text-lg font-bold text-stone-900">This link can't be used</h1>
          <p className="mt-2 text-sm text-stone-600">{error}</p>
        </div>
      </Shell>
    );
  if (!view)
    return (
      <Shell>
        <div className="grid place-items-center py-24"><Loader2 className="size-6 animate-spin text-stone-400" /></div>
      </Shell>
    );

  const pdfUrl = `${BASE}/api/public/sign/${encodeURIComponent(token)}/pdf`;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <Shell company={view.company.name}>
      {view.status === "signed" && (
        <div className="card mb-5 flex items-start gap-3 border-emerald-200 bg-emerald-50 p-5">
          <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-600" />
          <div>
            <p className="font-bold text-emerald-900">Signed{view.signer_name ? ` by ${view.signer_name}` : ""}{view.signed_at ? ` on ${day(view.signed_at)}` : ""}</p>
            <p className="mt-1 text-sm text-emerald-800">Thank you.{view.emails_copy ? " A signed copy has been emailed to you." : ""} <a href={pdfUrl} target="_blank" rel="noreferrer" className="font-semibold underline">Download the signed copy</a>.</p>
          </div>
        </div>
      )}
      {view.status === "expired" && (
        <div className="card mb-5 border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
          <b>This signing link has expired.</b> Please ask {view.company.name} to send you a new one.
        </div>
      )}

      <article className="card overflow-hidden">
        <header className="border-b border-stone-100 px-6 py-6 sm:px-10">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-400">{view.company.name} · No. {view.number}</p>
          <h1 className="mt-1 text-2xl font-bold text-stone-900">{view.title}</h1>
          <p className="mt-1 text-sm text-stone-500">From {day(view.effective_date)}{view.expiry_date ? ` to ${day(view.expiry_date)}` : ""}</p>
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline">
            <FileText className="size-4" /> View as PDF
          </a>
        </header>

        <section className="px-6 py-6 sm:px-10">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-stone-200 text-left text-[11px] font-bold uppercase tracking-wide text-stone-500">
                <th className="py-2">Service</th><th className="py-2 text-right">Amount{view.gst_mode === "inclusive" ? " (incl. GST)" : ""}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {view.services.map((s, i) => (
                <tr key={i}><td className="py-2.5 pr-4 text-stone-800">{s.description}</td><td className="py-2.5 text-right tabular-nums">{rs(s.amount)}</td></tr>
              ))}
            </tbody>
          </table>
          <dl className="ml-auto mt-3 max-w-xs space-y-1 text-sm">
            {view.gst_mode !== "none" && view.tax > 0 && (
              <>
                <Row k="Value before GST" v={rs(view.subtotal)} />
                <Row k={`GST @ ${view.gst_rate}%`} v={rs(view.tax)} />
              </>
            )}
            <Row k="Total" v={rs(view.total)} bold />
            {view.advance > 0 && <Row k="Advance on signing" v={rs(view.advance)} />}
            {view.advance > 0 && <Row k="Balance" v={rs(view.balance)} />}
          </dl>
        </section>

        <section className="space-y-2 border-t border-stone-100 px-6 py-6 text-[15px] leading-relaxed text-stone-700 sm:px-10">
          {view.blocks.map((b, i) =>
            b.kind === "h" ? <h2 key={i} className="pt-3 text-base font-bold text-stone-900">{b.text}</h2>
              : b.kind === "li" ? <p key={i} className="pl-4 before:-ml-4 before:mr-2 before:content-['•']">{b.text}</p>
                : <p key={i}>{b.text}</p>,
          )}
        </section>
      </article>

      {view.status === "sent" && (
        <form onSubmit={submit} className="card mt-5 space-y-4 p-6 sm:p-8">
          <h2 className="text-lg font-bold text-stone-900">Sign this agreement</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Your full name *" err={nameErr}><input className={cn("input py-2", invalidInputCls(!!nameErr))} required minLength={2} maxLength={120} autoComplete="name" value={f.name} onChange={set("name")} /></Field>
            <Field label="Designation"><input className="input py-2" maxLength={120} placeholder="e.g. Director" value={f.designation} onChange={set("designation")} /></Field>
            <Field label="Company / client name *"><input className="input py-2" required maxLength={200} value={f.company} onChange={set("company")} /></Field>
            <Field label="Email *" err={emailErr}><input type="email" className={cn("input py-2", invalidInputCls(!!emailErr))} required maxLength={255} autoComplete="email" value={f.email} onChange={set("email")} /></Field>
            <Field label="Phone" err={phoneErr}><input className={cn("input py-2", invalidInputCls(!!phoneErr))} maxLength={30} autoComplete="tel" value={f.phone} onChange={set("phone")} /></Field>
            <Field label="GSTIN" err={gstinCheck.error} warn={gstinCheck.warning}><input className={cn("input py-2 uppercase", invalidInputCls(!!gstinCheck.error))} maxLength={15} value={f.gstin} onChange={set("gstin")} /></Field>
            <Field label="Address" wide><input className="input py-2" maxLength={500} value={f.address} onChange={set("address")} /></Field>
          </div>
          <div>
            <p className="label text-xs">Signature *</p>
            <SignaturePad onChange={setSignature} />
          </div>
          <label className="flex items-start gap-2.5 text-sm text-stone-700">
            <input type="checkbox" className="mt-0.5 rounded border-stone-300" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>I have read this agreement and agree to its terms. I understand my electronic signature is legally binding.</span>
          </label>
          {formError && <p className="rounded-xl bg-rose-50 px-4 py-2.5 text-sm text-rose-700">{formError}</p>}
          <button className={cn("btn-primary w-full justify-center py-3 text-base", busy && "opacity-70")} disabled={busy}>
            {busy ? <Loader2 className="size-5 animate-spin" /> : <ShieldCheck className="size-5" />} {busy ? "Signing…" : "Sign & submit"}
          </button>
          {view.link_expires_at && <p className="text-center text-xs text-stone-400">This link is valid until {day(view.link_expires_at)}.</p>}
        </form>
      )}
    </Shell>
  );
}

function Shell({ children, company }: { children: React.ReactNode; company?: string }) {
  return (
    <div id="sign-top" className="min-h-screen bg-stone-100">
      <div className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-3 text-sm">
          <ShieldCheck className="size-4 text-emerald-600" />
          <span className="font-semibold text-stone-800">{company ? `${company} · ` : ""}Secure e-signature</span>
        </div>
      </div>
      <main className="mx-auto max-w-3xl px-4 py-6 sm:py-10">{children}</main>
    </div>
  );
}

function Row({ k, v, bold }: { k: string; v: string; bold?: boolean }) {
  return (
    <div className={cn("flex justify-between gap-4", bold ? "border-t border-stone-200 pt-1 font-bold text-stone-900" : "text-stone-600")}>
      <dt>{k}</dt><dd className="tabular-nums">{v}</dd>
    </div>
  );
}

function Field({ label, children, wide, err, warn }: { label: string; children: React.ReactNode; wide?: boolean; err?: string | null; warn?: string | null }) {
  return (
    <label className={cn("block text-xs", wide && "sm:col-span-2")}>
      <span className="label">{label}</span>
      {children}
      {err && <span className="mt-1 block text-[11px] text-rose-600">{err}</span>}
      {!err && warn && <span className="mt-1 block text-[11px] text-amber-700">{warn}</span>}
    </label>
  );
}
