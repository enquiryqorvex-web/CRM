/* Agreements (e-sign SLA): status chip, row, editor, detail drawer, lead card; plus the lead's SLA banner. */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { AlertTriangle, Ban, CheckCircle2, Copy, Download, Eye, FileSignature, Link2, Mail, Pencil, Plus, Receipt, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { LeadPicker, type LeadLite } from "@/components/invoices";
import { Modal, Spinner } from "@/components/ui";
import { api, errorMessage, type Lead } from "@/lib/api";
import { useEmailStatus } from "@/lib/email";
import { cn, dateTime, relTime } from "@/lib/format";
import { GST_RATES, rupees } from "@/lib/invoices";
import {
  findUnknownTags,
  invalidInputCls,
  validateEmail,
  validateEmailList,
  validateGstin,
  validatePhone,
} from "@/lib/moneyValidation";
import {
  AGREEMENT_STATUS,
  agreementMath,
  agreementPdfUrl,
  lateText,
  signLink,
  useAgreement,
  useAgreementMutation,
  useAgreements,
  useAgreementSettings,
  useLeadBreaches,
  type Agreement,
  type AgreementDetail,
  type AgreementInput,
  type AgreementStatus,
  type Service,
} from "@/lib/sla";

export function AgreementChip({ status, className }: { status: AgreementStatus; className?: string }) {
  const [label, tone] = AGREEMENT_STATUS[status];
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", tone, className)}>{label}</span>;
}

export function AgreementRow({ a, onOpen, showClient = true }: { a: Agreement; onOpen: () => void; showClient?: boolean }) {
  return (
    <button onClick={onOpen} className="flex w-full items-center gap-4 px-5 py-3 text-left transition hover:bg-stone-50">
      <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet-50 text-violet-600"><FileSignature className="size-4" /></div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold text-stone-900">{a.number} <AgreementChip status={a.status} /></p>
        <p className="truncate text-xs text-stone-500">
          {showClient && <>{a.client_name} · </>}
          {a.title}
          {a.status === "signed" && a.signed_at ? ` · signed ${relTime(a.signed_at)}` : a.viewed_at && a.status === "sent" ? " · opened by client" : ""}
        </p>
      </div>
      <p className="text-sm font-bold tabular-nums text-stone-900">{rupees(a.total)}</p>
    </button>
  );
}

// ---------------------------------------------------------------- editor
export function AgreementEditor({
  onClose,
  lead,
  agreement,
  requireLead,
  onSaved,
}: {
  onClose: () => void;
  lead?: LeadLite | null;
  agreement?: AgreementDetail | null;
  requireLead?: boolean;
  onSaved?: (id: number) => void;
}) {
  const settings = useAgreementSettings();
  const s = settings.data;
  const editing = !!agreement;
  const [pickedLead, setPickedLead] = useState<LeadLite | null>(() =>
    agreement?.lead_id ? { id: agreement.lead_id, name: agreement.client_name, email: null, phone: null, company: null } : (lead ?? null),
  );
  const [f, setF] = useState(() => ({
    title: agreement?.title ?? "",
    client_name: agreement?.client_name ?? lead?.company ?? lead?.name ?? "",
    client_email: agreement?.client_email ?? lead?.email ?? "",
    client_phone: agreement?.client_phone ?? lead?.phone ?? "",
    client_address: agreement?.client_address ?? "",
    client_gstin: agreement?.client_gstin ?? "",
    effective_date: agreement?.effective_date ?? "",
    expiry_date: agreement?.expiry_date ?? "",
  }));
  const [services, setServices] = useState<Service[]>(agreement?.services ?? [{ description: "", amount: 0 }]);
  const [money, setMoney] = useState<{ gst_mode: AgreementInput["gst_mode"]; gst_rate: number; advance_type: AgreementInput["advance_type"]; advance_value: number } | null>(
    agreement ? { gst_mode: agreement.gst_mode, gst_rate: agreement.gst_rate, advance_type: agreement.advance_type, advance_value: agreement.advance_value } : null,
  );
  const [body, setBody] = useState<string | null>(agreement?.body ?? null);
  const [tab, setTab] = useState<"details" | "terms">("details");

  useEffect(() => {
    if (!s || editing) return;
    setMoney((m) => m ?? { gst_mode: s.gst_mode, gst_rate: s.gst_rate, advance_type: s.advance_type, advance_value: s.advance_value });
    setBody((b) => b ?? s.default_body);
    setF((x) => ({ ...x, title: x.title || s.default_title }));
  }, [s, editing]);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const m = useMemo(() => (money ? agreementMath(services, money.gst_mode, money.gst_rate, money.advance_type, money.advance_value) : null), [services, money]);
  const gstinCheck = validateGstin(f.client_gstin);
  const emailErr = validateEmail(f.client_email);
  const phoneErr = validatePhone(f.client_phone);
  const dateErr = f.effective_date && f.expiry_date && f.expiry_date < f.effective_date ? "End date can't be before start date" : null;
  const advVal = money ? Number(money.advance_value) : 0;
  const advErr = !money
    ? null
    : advVal < 0 || Number.isNaN(advVal)
      ? "Can't be negative"
      : money.advance_type === "percent" && advVal > 100
        ? "Can't exceed 100%"
        : money.advance_type === "fixed" && m && advVal > m.total
          ? `Can't exceed ${rupees(m.total)}`
          : null;
  const svcAmountErrs = services.map((x) => (Number(x.amount) < 0 || Number.isNaN(Number(x.amount)) ? "≥ 0" : null));
  const unknownTags = useMemo(() => (s && body !== null ? findUnknownTags(body, s.tags) : []), [s, body]);
  const hasBlockingError = !!(gstinCheck.error || emailErr || phoneErr || dateErr || advErr || svcAmountErrs.some(Boolean));
  const save = useAgreementMutation(async (input: AgreementInput) =>
    (editing ? await api.put<AgreementDetail>(`/api/agreements/${agreement!.id}`, input) : await api.post<AgreementDetail>("/api/agreements", input)).data,
  );

  const pick = (l: LeadLite | null) => {
    setPickedLead(l);
    if (l) setF((x) => ({ ...x, client_name: x.client_name || l.company || l.name, client_email: x.client_email || l.email || "", client_phone: x.client_phone || l.phone || "" }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!money || body === null) return;
    if (requireLead && !pickedLead) return toast.error("Pick the lead this agreement is for");
    const clean = services.filter((x) => x.description.trim());
    if (!clean.length) return toast.error("Add at least one service");
    if (gstinCheck.error) return toast.error(`GSTIN: ${gstinCheck.error}`);
    if (emailErr) return toast.error(emailErr);
    if (phoneErr) return toast.error(phoneErr);
    if (dateErr) return toast.error(dateErr);
    if (advErr) return toast.error(`Advance: ${advErr}`);
    if (svcAmountErrs.some(Boolean)) return toast.error("Service amounts can't be negative");
    try {
      const out = await save.mutateAsync({
        lead_id: pickedLead?.id ?? null,
        title: f.title.trim() || null,
        client_name: f.client_name.trim(),
        client_email: f.client_email.trim() || null,
        client_phone: f.client_phone.trim() || null,
        client_address: f.client_address.trim() || null,
        client_gstin: f.client_gstin.trim().toUpperCase() || null,
        services: clean.map((x) => ({ description: x.description.trim(), amount: Number(x.amount) || 0 })),
        ...money,
        effective_date: f.effective_date || null,
        expiry_date: f.expiry_date || null,
        body,
      });
      toast.success(editing ? (agreement!.status === "sent" ? "Saved. The old signing link was switched off; send it again." : "Agreement updated") : `${out.number} created`);
      onSaved?.(out.id);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return createPortal(
    <Modal open onClose={onClose} title={editing ? `Edit ${agreement!.number}` : "New agreement"} width="max-w-4xl">
      {!s || !money || body === null ? (
        <div className="grid place-items-center py-16"><Spinner /></div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          {editing && agreement!.status === "sent" && (
            <p className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
              <AlertTriangle className="size-4 shrink-0" /> This was already sent. Saving changes switches the old link off so the client can't sign the old version.
            </p>
          )}
          <div className="flex gap-1 border-b border-stone-100">
            {(["details", "terms"] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} className={cn("-mb-px border-b-2 px-3 py-2 text-sm font-semibold", tab === t ? "border-brand-600 text-stone-900" : "border-transparent text-stone-500")}>
                {t === "details" ? "Client & fees" : "Terms"}
              </button>
            ))}
          </div>

          {tab === "details" ? (
            <>
              <div className="grid gap-3 md:grid-cols-3">
                <label className="text-xs md:col-span-2">
                  <span className="label">Title</span>
                  <input className="input py-2" maxLength={200} value={f.title} onChange={(e) => set("title", e.target.value)} />
                </label>
                <label className="text-xs">
                  <span className="label">Lead{requireLead && " *"}</span>
                  {lead && !editing ? <p className="input py-2 text-sm">{lead.name}</p> : <LeadPicker value={pickedLead} onPick={pick} />}
                </label>
                <label className="text-xs">
                  <span className="label">Client / company *</span>
                  <input className="input py-2" required maxLength={200} value={f.client_name} onChange={(e) => set("client_name", e.target.value)} />
                </label>
                <label className="text-xs">
                  <span className="label">Client email (gets the link)</span>
                  <input type="email" className={cn("input py-2", invalidInputCls(!!emailErr))} maxLength={255} value={f.client_email} onChange={(e) => set("client_email", e.target.value)} />
                  {emailErr && <span className="mt-1 block text-[11px] text-rose-600">{emailErr}</span>}
                </label>
                <label className="text-xs">
                  <span className="label">Phone</span>
                  <input className={cn("input py-2", invalidInputCls(!!phoneErr))} maxLength={30} value={f.client_phone} onChange={(e) => set("client_phone", e.target.value)} />
                  {phoneErr && <span className="mt-1 block text-[11px] text-rose-600">{phoneErr}</span>}
                </label>
                <label className="text-xs md:col-span-2">
                  <span className="label">Address</span>
                  <input className="input py-2" maxLength={500} value={f.client_address} onChange={(e) => set("client_address", e.target.value)} />
                </label>
                <label className="text-xs">
                  <span className="label">GSTIN</span>
                  <input className={cn("input py-2 uppercase", invalidInputCls(!!gstinCheck.error))} maxLength={15} placeholder="Optional" value={f.client_gstin} onChange={(e) => set("client_gstin", e.target.value)} />
                  {gstinCheck.error && <span className="mt-1 block text-[11px] text-rose-600">{gstinCheck.error}</span>}
                  {!gstinCheck.error && gstinCheck.warning && <span className="mt-1 block text-[11px] text-amber-700">{gstinCheck.warning}</span>}
                </label>
              </div>

              <div className="rounded-2xl border border-stone-200">
                <div className="flex items-center justify-between border-b border-stone-100 px-4 py-2 text-[11px] font-bold uppercase tracking-wide text-stone-500">
                  <span>Services / deliverables</span><span>Amount (₹)</span>
                </div>
                <div className="space-y-2 p-3">
                  {services.map((x, i) => (
                    <div key={i} className="flex gap-2">
                      <input className="input flex-1 py-1.5" placeholder="e.g. Website design & development" maxLength={500} value={x.description}
                        onChange={(e) => setServices((a) => a.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} />
                      <input type="number" min={0} step="0.01" className={cn("input w-36 py-1.5 text-right", invalidInputCls(!!svcAmountErrs[i]))} value={x.amount}
                        onChange={(e) => setServices((a) => a.map((y, j) => (j === i ? { ...y, amount: e.target.value as unknown as number } : y)))} />
                      <button type="button" disabled={services.length === 1} className="rounded p-1 text-stone-400 hover:text-rose-600 disabled:opacity-30" aria-label="Remove service"
                        onClick={() => setServices((a) => a.filter((_, j) => j !== i))}><Trash2 className="size-4" /></button>
                    </div>
                  ))}
                  <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" disabled={services.length >= 50} onClick={() => setServices((a) => [...a, { description: "", amount: 0 }])}>
                    <Plus className="mr-1 inline size-3.5" />Add service
                  </button>
                </div>
              </div>

              <div className="grid gap-5 md:grid-cols-[1fr_300px]">
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs">
                    <span className="label">GST</span>
                    <select className="input py-2" value={money.gst_mode} onChange={(e) => setMoney({ ...money, gst_mode: e.target.value as AgreementInput["gst_mode"] })}>
                      <option value="exclusive">+ GST on top</option>
                      <option value="inclusive">GST included in amounts</option>
                      <option value="none">No GST</option>
                    </select>
                  </label>
                  <label className="text-xs">
                    <span className="label">GST rate</span>
                    <select className="input py-2" disabled={money.gst_mode === "none"} value={money.gst_rate} onChange={(e) => setMoney({ ...money, gst_rate: Number(e.target.value) })}>
                      {[...new Set([...GST_RATES, money.gst_rate])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>{r}%</option>)}
                    </select>
                  </label>
                  <label className="text-xs">
                    <span className="label">Advance on signing</span>
                    <select className="input py-2" value={money.advance_type} onChange={(e) => setMoney({ ...money, advance_type: e.target.value as AgreementInput["advance_type"] })}>
                      <option value="percent">% of total</option>
                      <option value="fixed">Fixed ₹ amount</option>
                    </select>
                  </label>
                  <label className="text-xs">
                    <span className="label">{money.advance_type === "percent" ? "Advance %" : "Advance ₹"}</span>
                    <input type="number" min={0} max={money.advance_type === "percent" ? 100 : undefined} step="any" className={cn("input py-2", invalidInputCls(!!advErr))} value={money.advance_value}
                      onChange={(e) => setMoney({ ...money, advance_value: e.target.value as unknown as number })} />
                    {advErr && <span className="mt-1 block text-[11px] text-rose-600">{advErr}</span>}
                  </label>
                  <label className="text-xs">
                    <span className="label">Starts</span>
                    <input type="date" className="input py-2" value={f.effective_date} onChange={(e) => set("effective_date", e.target.value)} />
                    {!f.effective_date && <span className="mt-1 block text-[11px] text-stone-400">Today, if left empty</span>}
                  </label>
                  <label className="text-xs">
                    <span className="label">Ends</span>
                    <input type="date" className={cn("input py-2", invalidInputCls(!!dateErr))} value={f.expiry_date} min={f.effective_date || undefined} onChange={(e) => set("expiry_date", e.target.value)} />
                    {dateErr ? (
                      <span className="mt-1 block text-[11px] text-rose-600">{dateErr}</span>
                    ) : (
                      !f.expiry_date && <span className="mt-1 block text-[11px] text-stone-400">{s.validity_months ? `${s.validity_months} months, if left empty` : "No end date"}</span>
                    )}
                  </label>
                </div>
                {m && (
                  <dl className="space-y-1.5 rounded-2xl bg-stone-50 p-4 text-sm">
                    {money.gst_mode !== "none" && <Line label="Value before GST">{rupees(m.subtotal)}</Line>}
                    {money.gst_mode !== "none" && <Line label={`GST @ ${money.gst_rate}%`}>{rupees(m.tax)}</Line>}
                    <div className="border-t border-stone-200 pt-1.5"><Line label={<b>Total contract value</b>}><b>{rupees(m.total)}</b></Line></div>
                    <Line label="Advance on signing">{rupees(m.advance)}</Line>
                    <Line label="Balance">{rupees(m.balance)}</Line>
                  </dl>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-stone-500">
                Start a line with <code className="rounded bg-stone-100 px-1"># </code> for a heading, <code className="rounded bg-stone-100 px-1">- </code> for a bullet. A blank line starts a new paragraph. Click a tag to add it.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {s.tags.map((t) => (
                  <button key={t.tag} type="button" className="rounded-full border border-stone-200 px-2 py-0.5 text-[11px] text-stone-600 hover:border-brand-300 hover:text-brand-700"
                    onClick={() => setBody((b) => `${b ?? ""}{{${t.tag}}}`)} title={`{{${t.tag}}}`}>{t.label}</button>
                ))}
              </div>
              <textarea className="input min-h-[360px] font-mono text-[13px] leading-relaxed" maxLength={30000} value={body} onChange={(e) => setBody(e.target.value)} />
              {unknownTags.length > 0 && (
                <p className="text-[11px] text-amber-700">
                  Unknown tag{unknownTags.length > 1 ? "s" : ""}: {unknownTags.map((t) => `{{${t}}}`).join(", ")} — click a tag above to insert valid ones.
                </p>
              )}
              <button type="button" className="text-xs font-semibold text-stone-500 hover:text-brand-700" onClick={() => confirm("Replace the text with your company's default terms?") && setBody(s.default_body)}>
                Reset to company default
              </button>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-stone-100 pt-4">
            <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={save.isPending || hasBlockingError}>{save.isPending ? "Saving…" : editing ? "Save changes" : "Create agreement"}</button>
          </div>
        </form>
      )}
    </Modal>,
    document.body,
  );
}

function Line({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-xs text-stone-600">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- send
function SendModal({ a, onClose }: { a: AgreementDetail; onClose: () => void }) {
  const email = useEmailStatus();
  const [to, setTo] = useState(a.sent_to ?? a.client_email ?? "");
  const [link, setLink] = useState<string | null>(null);
  const toErr = validateEmailList(to, true);
  const send = useAgreementMutation(async (input: { email: boolean; to?: string }) => (await api.post<AgreementDetail>(`/api/agreements/${a.id}/send`, input)).data);
  const go = async (withEmail: boolean) => {
    if (withEmail && toErr) return toast.error(toErr);
    try {
      const out = await send.mutateAsync(withEmail ? { email: true, to } : { email: false });
      const url = out.sign_token ? signLink(out.sign_token) : out.sign_url!;
      if (withEmail) {
        toast.success(`Signing link emailed to ${to}`);
        onClose();
      } else {
        setLink(url);
        navigator.clipboard?.writeText(url).then(() => toast.success("Link copied"), () => {});
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Modal open onClose={onClose} title={a.status === "draft" ? `Send ${a.number} for signature` : `New signing link for ${a.number}`}>
      <div className="space-y-4">
        {a.status !== "draft" && <p className="rounded-xl bg-amber-50 px-4 py-2.5 text-xs text-amber-800">A new link is made each time; the previous one stops working.</p>}
        {link ? (
          <div className="space-y-2">
            <p className="text-sm text-stone-700">Share this link with the client (WhatsApp, SMS…):</p>
            <div className="flex gap-2">
              <input readOnly className="input py-2 text-xs" value={link} onFocus={(e) => e.target.select()} />
              <button className="btn-outline" onClick={() => navigator.clipboard?.writeText(link).then(() => toast.success("Copied"))}><Copy className="size-4" /></button>
            </div>
            <div className="flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div>
          </div>
        ) : (
          <>
            {email.data?.configured ? (
              <label className="block text-xs">
                <span className="label">Email the link to</span>
                <input type="email" className={cn("input py-2", invalidInputCls(!!toErr && to.length > 0))} value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@example.com" />
                {to.length > 0 && toErr ? (
                  <span className="mt-1 block text-[11px] text-rose-600">{toErr}</span>
                ) : (
                  <span className="mt-1 block text-[11px] text-stone-400">Uses your “Agreement: please sign” email template, with the PDF attached.</span>
                )}
              </label>
            ) : (
              <p className="rounded-xl bg-stone-50 px-4 py-3 text-xs text-stone-600">
                Email isn't connected, so copy the link and share it yourself. <Link to="/email" className="font-semibold text-brand-700 hover:underline">Connect a mailbox</Link>
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn-outline" disabled={send.isPending} onClick={() => go(false)}><Link2 className="size-4" /> Just copy link</button>
              {email.data?.configured && <button className="btn-primary" disabled={send.isPending || !!toErr} onClick={() => go(true)}><Send className="size-4" /> {send.isPending ? "Sending…" : "Email link"}</button>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- drawer
export function AgreementPanel({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useAgreement(id);
  const a = q.data;
  const [pdf, setPdf] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "edit" | "send">(null);
  const stamp = a ? `${a.id}:${a.status}:${a.total}:${a.signed_hash}:${a.body.length}:${a.client_name}` : "";
  useEffect(() => {
    if (!a) return;
    let url: string | null = null;
    let live = true;
    agreementPdfUrl(a.id).then((u) => (live ? setPdf((url = u)) : URL.revokeObjectURL(u)), () => setPdf(null));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  const act = useAgreementMutation(async (path: string) => (await api.post<AgreementDetail>(`/api/agreements/${id}/${path}`)).data);
  const del = useAgreementMutation(async () => (await api.delete(`/api/agreements/${id}`)).data);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const live = a && (a.status === "draft" || a.status === "sent" || a.status === "expired");
  const download = async () => {
    const url = await agreementPdfUrl(id);
    const el = document.createElement("a");
    el.href = url;
    el.download = `${a!.number}${a!.status === "signed" ? "-signed" : ""}.pdf`;
    el.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-5xl animate-fade-in flex-col bg-white shadow-pop" role="dialog" aria-label="Agreement">
        {!a ? (
          <div className="grid flex-1 place-items-center">{q.isError ? <p className="text-sm text-stone-500">{errorMessage(q.error)}</p> : <Spinner />}</div>
        ) : (
          <>
            <header className="flex items-start gap-3 border-b border-stone-100 px-6 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-stone-400">{a.title} · created by {a.created_by ?? "—"} {relTime(a.created_at)}</p>
                <h2 className="mt-0.5 flex items-center gap-2 text-lg font-bold text-stone-900">{a.number} <AgreementChip status={a.status} /></h2>
                <p className="mt-1 text-xs text-stone-500">
                  {a.client_name}
                  {a.lead_id && <> · <Link to={`/leads/${a.lead_id}`} className="font-semibold text-brand-700 hover:underline" onClick={onClose}>Open lead</Link></>}
                  {a.invoice_id && <> · <Link to={`/invoices?id=${a.invoice_id}`} className="font-semibold text-brand-700 hover:underline" onClick={onClose}>Invoice raised</Link></>}
                </p>
              </div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Close"><X className="size-5" /></button>
            </header>

            <div className="flex flex-wrap gap-2 border-b border-stone-100 px-6 py-3">
              {live && (
                <button className="btn-primary py-1.5 text-sm" onClick={() => setModal("send")}>
                  <Send className="size-4" /> {a.status === "draft" ? "Send for signature" : "Send new link"}
                </button>
              )}
              {a.status === "sent" && a.sign_token && (
                <button className="btn-outline py-1.5 text-sm" onClick={() => navigator.clipboard?.writeText(signLink(a.sign_token!)).then(() => toast.success("Link copied"))}>
                  <Copy className="size-4" /> Copy link
                </button>
              )}
              <button className="btn-outline py-1.5 text-sm" onClick={() => download().catch((e) => toast.error(errorMessage(e)))}><Download className="size-4" /> PDF</button>
              {live && <button className="btn-outline py-1.5 text-sm" onClick={() => setModal("edit")}><Pencil className="size-4" /> Edit</button>}
              <span className="flex-1" />
              {a.status === "draft" && !a.sent_at && (
                <button className="btn-outline py-1.5 text-sm text-rose-600" onClick={() => confirm(`Delete draft ${a.number}?`) && run(async () => { await del.mutateAsync(undefined); onClose(); }, "Draft deleted")}>
                  <Trash2 className="size-4" /> Delete
                </button>
              )}
              {live && !(a.status === "draft" && !a.sent_at) && (
                <button className="btn-outline py-1.5 text-sm text-rose-600" onClick={() => confirm(`Cancel ${a.number}? The signing link stops working.`) && run(() => act.mutateAsync("cancel"), "Agreement cancelled")}>
                  <Ban className="size-4" /> Cancel
                </button>
              )}
            </div>

            <div className="grid min-h-0 flex-1 md:grid-cols-[1fr_300px]">
              <div className="min-h-0 bg-stone-100 p-3">
                {pdf ? <iframe title={`${a.number} PDF`} src={pdf} className="h-full min-h-[480px] w-full rounded-xl border border-stone-200 bg-white" /> : <div className="grid h-full place-items-center"><Spinner /></div>}
              </div>
              <div className="min-h-0 space-y-5 overflow-y-auto border-l border-stone-100 p-5">
                <dl className="space-y-1.5 text-sm">
                  <Line label="Total">{rupees(a.total)}</Line>
                  <Line label="Advance">{rupees(a.advance_amount)}</Line>
                  <Line label="Balance">{rupees(a.balance)}</Line>
                  <Line label="Period">{fullDay(a.effective_date)} – {a.expiry_date ? fullDay(a.expiry_date) : "open"}</Line>
                </dl>
                <div>
                  <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-500">Progress</h3>
                  <ol className="space-y-2.5 text-sm">
                    <Step done icon={<FileSignature className="size-3.5" />} label="Drafted" at={a.created_at} />
                    <Step done={!!a.sent_at} icon={<Mail className="size-3.5" />} label={a.sent_to ? `Sent to ${a.sent_to}` : "Link shared"} at={a.sent_at} />
                    <Step done={!!a.viewed_at || !!a.signed_at} icon={<Eye className="size-3.5" />} label="Opened by client" at={a.viewed_at} />
                    <Step done={!!a.signed_at} icon={<CheckCircle2 className="size-3.5" />} label={a.signer ? `Signed by ${a.signer.name}` : "Signed"} at={a.signed_at} />
                    {a.invoice_id && <Step done icon={<Receipt className="size-3.5" />} label="Invoice raised" at={a.signed_at} />}
                  </ol>
                  {a.status === "sent" && a.token_expires_at && <p className="mt-3 text-[11px] text-stone-500">Link valid until {dateTime(a.token_expires_at)}</p>}
                  {a.status === "expired" && <p className="mt-3 text-[11px] font-semibold text-rose-600">The link expired. Send a new one.</p>}
                </div>
                {a.signer && (
                  <div className="rounded-xl border border-stone-200 p-3 text-xs text-stone-600">
                    <p className="font-semibold text-stone-800">{a.signer.name}{a.signer.designation && `, ${a.signer.designation}`}</p>
                    <p>{a.signer.company}</p>
                    <p>{a.signer.email}{a.signer.phone && ` · ${a.signer.phone}`}</p>
                    {a.signer.ip && <p className="text-stone-400">IP {a.signer.ip}</p>}
                    {a.signed_hash && <p className="mt-1 break-all font-mono text-[10px] text-stone-400" title="SHA-256 of the signed PDF">{a.signed_hash}</p>}
                  </div>
                )}
              </div>
            </div>
            {modal === "edit" && <AgreementEditor agreement={a} onClose={() => setModal(null)} />}
            {modal === "send" && <SendModal a={a} onClose={() => setModal(null)} />}
          </>
        )}
      </aside>
    </div>,
    document.body,
  );
}

const fullDay = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

function Step({ done, icon, label, at }: { done: boolean; icon: ReactNode; label: string; at: string | null }) {
  return (
    <li className={cn("flex items-start gap-2.5", !done && "opacity-40")}>
      <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full", done ? "bg-emerald-50 text-emerald-600" : "bg-stone-100 text-stone-400")}>{icon}</span>
      <span className="min-w-0">
        <span className="block truncate text-stone-800">{label}</span>
        {done && at && <span className="text-[11px] text-stone-400">{dateTime(at)}</span>}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------- lead page
export function LeadAgreementsCard({ lead }: { lead: Lead }) {
  const list = useAgreements({ lead_id: lead.id });
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const rows = list.data ?? [];
  return (
    <div className="card p-5">
      <h3 className="mb-2 flex items-center justify-between text-sm font-bold text-stone-900">
        Agreements
        <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setCreating(true)}>+ Agreement</button>
      </h3>
      {rows.length ? (
        <div className="-mx-5 divide-y divide-stone-100">
          {rows.slice(0, 4).map((a) => <AgreementRow key={a.id} a={a} showClient={false} onOpen={() => setOpenId(a.id)} />)}
        </div>
      ) : (
        <p className="text-xs text-stone-400">{list.isLoading ? "Loading…" : "No agreements yet."}</p>
      )}
      {creating && <AgreementEditor lead={lead} onClose={() => setCreating(false)} onSaved={setOpenId} />}
      {openId && <AgreementPanel id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

export function LeadSlaBanner({ leadId }: { leadId: number }) {
  const q = useLeadBreaches(leadId);
  if (!q.data?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
      <AlertTriangle className="size-4 shrink-0" />
      {q.data.map((b) => (
        <span key={b.id}>
          <b>{b.label}</b>{b.stage ? ` (${b.stage})` : ""} — {lateText(b.late_min)} past the target
        </span>
      ))}
    </div>
  );
}
