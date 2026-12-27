/* Invoice UI: status chip, editor (live GST table), detail drawer (PDF, payments, send, convert), lead card. */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { AlertTriangle, ArrowRightLeft, Ban, Download, FileText, IndianRupee, Mail, Pencil, Plus, Receipt, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Modal, Spinner } from "@/components/ui";
import { api, errorMessage, type Lead } from "@/lib/api";
import { useEmailStatus } from "@/lib/email";
import { cn, dateShort, relTime } from "@/lib/format";
import {
  GST_RATES,
  PAY_METHODS,
  STATUS_LABEL,
  STATUS_TONE,
  downloadInvoicePdf,
  invoicePdfUrl,
  lineMath,
  nextNumber,
  rupees,
  totals,
  useBillingProfile,
  useInvoice,
  useInvoiceMutation,
  useInvoices,
  type Invoice,
  type InvoiceDetail,
  type InvoiceInput,
  type InvoiceItem,
  type InvoiceStatus,
  type InvoiceType,
  type PayMethod,
} from "@/lib/invoices";
import { useLeads } from "@/lib/queries";
import {
  invalidInputCls,
  validateEmail,
  validateEmailList,
  validateGstin,
  validateHsn,
  validatePhone,
} from "@/lib/moneyValidation";

const today = () => new Date().toLocaleDateString("en-CA");
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString("en-CA");
};

export function InvoiceStatusChip({ status, overdue, className }: { status: InvoiceStatus; overdue?: boolean; className?: string }) {
  if (overdue) return <span className={cn("rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700", className)}>Overdue</span>;
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", STATUS_TONE[status], className)}>{STATUS_LABEL[status]}</span>;
}

export function InvoiceRow({ inv, onOpen, showClient = true }: { inv: Invoice; onOpen: () => void; showClient?: boolean }) {
  return (
    <button onClick={onOpen} className="flex w-full items-center gap-4 px-5 py-3 text-left transition hover:bg-stone-50">
      <div className={cn("grid size-9 shrink-0 place-items-center rounded-xl", inv.type === "proforma" ? "bg-indigo-50 text-indigo-600" : "bg-brand-50 text-brand-700")}>
        {inv.type === "proforma" ? <FileText className="size-4" /> : <Receipt className="size-4" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold text-stone-900">
          {inv.number}
          <InvoiceStatusChip status={inv.status} overdue={inv.overdue} />
        </p>
        <p className="truncate text-xs text-stone-500">
          {showClient && <>{inv.client_name} · </>}
          {inv.type === "proforma" ? "Proforma" : "Tax invoice"} · {dateShort(inv.issue_date)}
          {inv.due_date && inv.balance > 0 && <> · due {dateShort(inv.due_date)}</>}
        </p>
      </div>
      <div className="text-right">
        <p className="text-sm font-bold tabular-nums text-stone-900">{rupees(inv.total)}</p>
        {inv.balance > 0 && inv.paid > 0 && <p className="text-[11px] tabular-nums text-amber-700">{rupees(inv.balance)} due</p>}
        {inv.balance > 0 && inv.paid === 0 && !["cancelled", "converted"].includes(inv.status) && <p className="text-[11px] text-stone-400">unpaid</p>}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------- editor
export type LeadLite = Pick<Lead, "id" | "name" | "email" | "phone" | "company">;
const blankItem = (rate: number): InvoiceItem => ({ description: "", hsn: "", quantity: 1, unit_price: 0, discount_pct: 0, tax_rate: rate });

export function LeadPicker({ value, onPick }: { value: LeadLite | null; onPick: (l: LeadLite | null) => void }) {
  const [q, setQ] = useState("");
  const leads = useLeads({ q: q.trim() || undefined, page_size: 8 });
  if (value)
    return (
      <div className="input flex items-center justify-between py-2">
        <span className="truncate text-sm">{value.name}{value.company ? ` · ${value.company}` : ""}</span>
        <button type="button" className="text-stone-400 hover:text-stone-600" onClick={() => onPick(null)} aria-label="Change lead"><X className="size-4" /></button>
      </div>
    );
  return (
    <div className="relative">
      <input className="input py-2" placeholder="Search your leads…" value={q} onChange={(e) => setQ(e.target.value)} />
      {q.trim() && (
        <div className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-stone-200 bg-white shadow-pop">
          {leads.data?.items.length ? (
            leads.data.items.map((l) => (
              <button key={l.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-stone-50" onClick={() => { onPick(l); setQ(""); }}>
                <span className="font-medium">{l.name}</span>
                <span className="text-xs text-stone-500">{l.company ? ` · ${l.company}` : ""}{l.phone ? ` · ${l.phone}` : ""}</span>
              </button>
            ))
          ) : (
            <p className="px-3 py-2 text-xs text-stone-400">{leads.isFetching ? "Searching…" : "No leads match"}</p>
          )}
        </div>
      )}
    </div>
  );
}

export function InvoiceEditor({
  open,
  onClose,
  lead,
  invoice,
  type: initialType = "tax",
  onSaved,
  requireLead,
}: {
  open: boolean;
  onClose: () => void;
  lead?: LeadLite | null;
  invoice?: InvoiceDetail | null;
  type?: InvoiceType;
  onSaved?: (id: number) => void;
  requireLead?: boolean;
}) {
  const profile = useBillingProfile();
  const p = profile.data;
  const editing = !!invoice;
  const [type, setType] = useState<InvoiceType>(invoice?.type ?? initialType);
  const [pickedLead, setPickedLead] = useState<LeadLite | null>(() =>
    invoice?.lead_id ? { id: invoice.lead_id, name: invoice.client_name, email: null, phone: null, company: null } : (lead ?? null),
  );
  const [numberHint, setNumberHint] = useState("");
  const [f, setF] = useState(() => ({
    number: invoice?.number ?? "",
    client_name: invoice?.client_name ?? lead?.company ?? lead?.name ?? "",
    client_email: invoice?.client_email ?? lead?.email ?? "",
    client_phone: invoice?.client_phone ?? lead?.phone ?? "",
    client_address: invoice?.client_address ?? "",
    client_gstin: invoice?.client_gstin ?? "",
    client_state: invoice?.client_state ?? "",
    supply: (invoice ? invoice.supply_type : "auto") as "auto" | "intra" | "inter",
    issue_date: invoice?.issue_date ?? today(),
    due_date: invoice?.due_date ?? "",
    tds_amount: invoice?.tds_amount ?? 0,
    notes: invoice?.notes ?? null as string | null,
    terms: invoice?.terms ?? null as string | null,
  }));
  const [items, setItems] = useState<InvoiceItem[]>(() => invoice?.items.map((i) => ({ ...i, hsn: i.hsn ?? "" })) ?? []);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  // defaults from the billing profile, once it loads (new invoices only)
  useEffect(() => {
    if (!p || editing) return;
    setItems((it) => (it.length ? it : [blankItem(p.default_tax_rate)]));
    setF((s) => ({
      ...s,
      due_date: s.due_date || addDays(s.issue_date, p.default_due_days),
      notes: s.notes ?? p.default_notes ?? "",
      terms: s.terms ?? p.default_terms ?? "",
    }));
  }, [p, editing]);
  useEffect(() => {
    if (!open || editing) return;
    nextNumber(type).then(setNumberHint, () => setNumberHint(""));
  }, [type, open, editing]);

  const existingInvoices = useInvoices({});
  const gstinCheck = validateGstin(f.client_gstin, p?.state_codes);
  const gstinState = gstinCheck.state;
  const clientState = f.client_state || gstinState || "";
  const supply = f.supply !== "auto" ? f.supply : clientState && p?.state && clientState !== p.state ? "inter" : "intra";
  const t = useMemo(() => totals(items, supply), [items, supply]);
  const net = Math.max(0, t.total - (Number(f.tds_amount) || 0));

  const trimmedNum = f.number.trim().toLowerCase();
  const duplicateNumber = !!trimmedNum && !!existingInvoices.data?.some(
    (inv) => inv.number.toLowerCase() === trimmedNum && inv.id !== invoice?.id,
  );
  const dueDateErr = f.issue_date && f.due_date && f.due_date < f.issue_date ? "Due date can't be before invoice date" : null;
  const emailErr = validateEmail(f.client_email);
  const phoneErr = validatePhone(f.client_phone);
  const tdsVal = Number(f.tds_amount);
  const tdsErr = tdsVal < 0 ? "TDS can't be negative" : tdsVal > t.total ? `TDS can't exceed ${rupees(t.total)}` : null;
  const itemErrors = items.map((it) => ({
    hsn: validateHsn(it.hsn),
    qty: Number(it.quantity) <= 0 ? "> 0" : null,
    price: Number(it.unit_price) < 0 ? "≥ 0" : null,
    disc: Number(it.discount_pct) < 0 || Number(it.discount_pct) > 100 ? "0–100%" : null,
  }));
  const hasBlockingError = !!(
    duplicateNumber ||
    dueDateErr ||
    gstinCheck.error ||
    emailErr ||
    phoneErr ||
    tdsErr ||
    itemErrors.some((e) => e.hsn || e.qty || e.price || e.disc)
  );

  const save = useInvoiceMutation(async (body: InvoiceInput) =>
    (editing ? await api.put<InvoiceDetail>(`/api/invoices/${invoice!.id}`, body) : await api.post<InvoiceDetail>("/api/invoices", body)).data,
  );

  const pick = (l: LeadLite | null) => {
    setPickedLead(l);
    if (l) setF((s) => ({ ...s, client_name: s.client_name || l.company || l.name, client_email: s.client_email || l.email || "", client_phone: s.client_phone || l.phone || "" }));
  };
  const setItem = (i: number, patch: Partial<InvoiceItem>) => setItems((arr) => arr.map((it, j) => (j === i ? { ...it, ...patch } : it)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (requireLead && !pickedLead) return toast.error("Pick the lead this invoice is for");
    const clean = items.filter((i) => i.description.trim());
    if (!clean.length) return toast.error("Add at least one item");
    if (duplicateNumber) return toast.error(`Invoice number ${f.number.trim()} is already used`);
    if (dueDateErr) return toast.error(dueDateErr);
    if (gstinCheck.error) return toast.error(`Client GSTIN: ${gstinCheck.error}`);
    if (emailErr) return toast.error(emailErr);
    if (phoneErr) return toast.error(phoneErr);
    if (tdsErr) return toast.error(tdsErr);
    if (itemErrors.some((x) => x.hsn || x.qty || x.price || x.disc)) return toast.error("Fix the highlighted item fields");
    try {
      const out = await save.mutateAsync({
        type,
        lead_id: pickedLead?.id ?? null,
        number: f.number.trim() || undefined,
        client_name: f.client_name.trim(),
        client_email: f.client_email.trim() || null,
        client_phone: f.client_phone.trim() || null,
        client_address: f.client_address.trim() || null,
        client_gstin: f.client_gstin.trim().toUpperCase() || null,
        client_state: clientState || null,
        supply_type: f.supply === "auto" ? null : f.supply,
        issue_date: f.issue_date || null,
        due_date: f.due_date || null,
        items: clean.map((i) => ({ ...i, hsn: i.hsn?.trim() || null, quantity: Number(i.quantity), unit_price: Number(i.unit_price), discount_pct: Number(i.discount_pct) || 0, tax_rate: Number(i.tax_rate) })),
        tds_amount: Number(f.tds_amount) || 0,
        notes: f.notes || null,
        terms: f.terms || null,
      });
      toast.success(editing ? "Invoice updated" : `${out.number} created`);
      onSaved?.(out.id);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const noProfile = p && !p.legal_name && !p.gstin;

  return createPortal(
    <Modal open={open} onClose={onClose} title={editing ? `Edit ${invoice!.number}` : type === "proforma" ? "New proforma invoice" : "New tax invoice"} width="max-w-5xl">
      {!p ? (
        <div className="grid place-items-center py-16"><Spinner /></div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          {noProfile && (
            <p className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
              <AlertTriangle className="size-4 shrink-0" />
              Your company's GSTIN, address and bank details aren't filled in yet, so the PDF will be missing them.
              <Link to="/invoices?tab=billing" className="ml-auto shrink-0 font-semibold underline" onClick={onClose}>Billing settings</Link>
            </p>
          )}

          <div className="grid gap-4 md:grid-cols-4">
            {!editing && (
              <label className="text-xs">
                <span className="label">Type</span>
                <select className="input py-2" value={type} onChange={(e) => setType(e.target.value as InvoiceType)}>
                  <option value="tax">Tax invoice</option>
                  <option value="proforma">Proforma (quote / advance)</option>
                </select>
              </label>
            )}
            <label className="text-xs">
              <span className="label">Number</span>
              <input className={cn("input py-2", invalidInputCls(duplicateNumber))} value={f.number} placeholder={numberHint || "Auto"} maxLength={40} onChange={(e) => set("number", e.target.value)} />
              {duplicateNumber && <span className="mt-1 block text-[11px] text-rose-600">Already in use</span>}
            </label>
            <label className="text-xs">
              <span className="label">Invoice date</span>
              <input type="date" className="input py-2" value={f.issue_date} onChange={(e) => set("issue_date", e.target.value)} />
            </label>
            <label className="text-xs">
              <span className="label">Due date</span>
              <input type="date" className={cn("input py-2", invalidInputCls(!!dueDateErr))} value={f.due_date} min={f.issue_date} onChange={(e) => set("due_date", e.target.value)} />
              {dueDateErr && <span className="mt-1 block text-[11px] text-rose-600">{dueDateErr}</span>}
            </label>
          </div>

          <fieldset className="rounded-2xl border border-stone-200 p-4">
            <legend className="px-1 text-xs font-bold uppercase tracking-wide text-stone-500">Bill to</legend>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-xs">
                <span className="label">Lead{requireLead && " *"}</span>
                {lead && !editing ? <p className="input py-2 text-sm">{lead.name}</p> : <LeadPicker value={pickedLead} onPick={pick} />}
              </label>
              <label className="text-xs">
                <span className="label">Client / company name *</span>
                <input className="input py-2" required maxLength={200} value={f.client_name} onChange={(e) => set("client_name", e.target.value)} />
              </label>
              <label className="text-xs">
                <span className="label">Client GSTIN</span>
                <input className={cn("input py-2 uppercase", invalidInputCls(!!gstinCheck.error))} maxLength={15} placeholder="Optional" value={f.client_gstin} onChange={(e) => set("client_gstin", e.target.value)} />
                {gstinCheck.error && <span className="mt-1 block text-[11px] text-rose-600">{gstinCheck.error}</span>}
                {!gstinCheck.error && gstinCheck.warning && <span className="mt-1 block text-[11px] text-amber-700">{gstinCheck.warning}</span>}
                {!gstinCheck.error && !gstinCheck.warning && gstinCheck.state && <span className="mt-1 block text-[11px] text-emerald-700">{gstinCheck.state} · {supply === "inter" ? "IGST" : "CGST + SGST"}</span>}
              </label>
              <label className="text-xs">
                <span className="label">Email</span>
                <input type="email" className={cn("input py-2", invalidInputCls(!!emailErr))} maxLength={255} value={f.client_email} onChange={(e) => set("client_email", e.target.value)} />
                {emailErr && <span className="mt-1 block text-[11px] text-rose-600">{emailErr}</span>}
              </label>
              <label className="text-xs">
                <span className="label">Phone</span>
                <input className={cn("input py-2", invalidInputCls(!!phoneErr))} maxLength={30} value={f.client_phone} onChange={(e) => set("client_phone", e.target.value)} />
                {phoneErr && <span className="mt-1 block text-[11px] text-rose-600">{phoneErr}</span>}
              </label>
              <label className="text-xs">
                <span className="label">State (place of supply)</span>
                <select className="input py-2" value={f.client_state || gstinState || ""} onChange={(e) => set("client_state", e.target.value)}>
                  <option value="">{p.state ? `Same as ours (${p.state})` : "Not set"}</option>
                  {p.states.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="text-xs md:col-span-2">
                <span className="label">Address</span>
                <input className="input py-2" maxLength={500} value={f.client_address} onChange={(e) => set("client_address", e.target.value)} />
              </label>
              <label className="text-xs">
                <span className="label">GST type</span>
                <select className="input py-2" value={f.supply} onChange={(e) => set("supply", e.target.value as typeof f.supply)}>
                  <option value="auto">Auto · {supply === "inter" ? "IGST (other state)" : "CGST + SGST (same state)"}</option>
                  <option value="intra">CGST + SGST</option>
                  <option value="inter">IGST</option>
                </select>
              </label>
            </div>
          </fieldset>

          <div className="overflow-x-auto rounded-2xl border border-stone-200">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-stone-50 text-[11px] font-bold uppercase tracking-wide text-stone-500">
                <tr>
                  <th className="px-3 py-2 text-left">Item</th>
                  <th className="w-24 px-2 py-2 text-left">HSN/SAC</th>
                  <th className="w-20 px-2 py-2 text-right">Qty</th>
                  <th className="w-28 px-2 py-2 text-right">Rate (₹)</th>
                  <th className="w-20 px-2 py-2 text-right">Disc %</th>
                  <th className="w-24 px-2 py-2 text-right">GST %</th>
                  <th className="w-28 px-3 py-2 text-right">Amount</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {items.map((it, i) => {
                  const m = lineMath(it);
                  const ie = itemErrors[i];
                  return (
                    <tr key={i}>
                      <td className="px-2 py-1.5"><input className="input py-1.5" placeholder="What are you billing for?" maxLength={500} value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} /></td>
                      <td className="px-1 py-1.5">
                        <input className={cn("input py-1.5", invalidInputCls(!!ie.hsn))} maxLength={20} value={it.hsn ?? ""} onChange={(e) => setItem(i, { hsn: e.target.value })} title={ie.hsn ?? undefined} />
                        {ie.hsn && <span className="mt-0.5 block text-[10px] text-rose-600">{ie.hsn}</span>}
                      </td>
                      <td className="px-1 py-1.5">
                        <input type="number" step="any" min="0.001" className={cn("input py-1.5 text-right", invalidInputCls(!!ie.qty))} value={it.quantity} onChange={(e) => setItem(i, { quantity: e.target.value as unknown as number })} />
                      </td>
                      <td className="px-1 py-1.5">
                        <input type="number" step="0.01" min="0" className={cn("input py-1.5 text-right", invalidInputCls(!!ie.price))} value={it.unit_price} onChange={(e) => setItem(i, { unit_price: e.target.value as unknown as number })} />
                      </td>
                      <td className="px-1 py-1.5">
                        <input type="number" step="any" min="0" max="100" className={cn("input py-1.5 text-right", invalidInputCls(!!ie.disc))} value={it.discount_pct} onChange={(e) => setItem(i, { discount_pct: e.target.value as unknown as number })} />
                      </td>
                      <td className="px-1 py-1.5">
                        <select className="input py-1.5 text-right" value={Number(it.tax_rate)} onChange={(e) => setItem(i, { tax_rate: Number(e.target.value) })}>
                          {[...new Set([...GST_RATES, Number(it.tax_rate)])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>{r}%</option>)}
                        </select>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">
                        {rupees(m.amount)}
                        {m.tax > 0 && <p className="text-[10px] text-stone-400">incl. {rupees(m.tax)} GST</p>}
                      </td>
                      <td className="pr-2">
                        <button type="button" disabled={items.length === 1} className="rounded p-1 text-stone-400 hover:text-rose-600 disabled:opacity-30" onClick={() => setItems((a) => a.filter((_, j) => j !== i))} aria-label="Remove item">
                          <Trash2 className="size-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="border-t border-stone-100 px-3 py-2">
              <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" disabled={items.length >= 100} onClick={() => setItems((a) => [...a, blankItem(p.default_tax_rate)])}>
                <Plus className="mr-1 inline size-3.5" />Add item
              </button>
            </div>
          </div>

          <div className="grid gap-5 md:grid-cols-[1fr_320px]">
            <div className="space-y-3">
              <label className="block text-xs">
                <span className="label">Notes (shown on the invoice)</span>
                <textarea className="input min-h-16" maxLength={2000} value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
              </label>
              <label className="block text-xs">
                <span className="label">Terms & conditions</span>
                <textarea className="input min-h-16" maxLength={4000} value={f.terms ?? ""} onChange={(e) => set("terms", e.target.value)} />
              </label>
            </div>
            <dl className="space-y-1.5 rounded-2xl bg-stone-50 p-4 text-sm">
              <Row label="Taxable value">{rupees(t.subtotal)}</Row>
              {t.discount > 0 && <Row label="Discount given" muted>− {rupees(t.discount)}</Row>}
              {supply === "intra" ? (
                <>
                  <Row label="CGST">{rupees(t.cgst)}</Row>
                  <Row label="SGST">{rupees(t.sgst)}</Row>
                </>
              ) : (
                <Row label="IGST">{rupees(t.igst)}</Row>
              )}
              <div className="border-t border-stone-200 pt-1.5"><Row label={<b>Total</b>}><b>{rupees(t.total)}</b></Row></div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-xs text-stone-500">TDS deducted by client</dt>
                <input type="number" step="0.01" min="0" className={cn("input w-28 py-1 text-right text-sm", invalidInputCls(!!tdsErr))} value={f.tds_amount} onChange={(e) => set("tds_amount", e.target.value as unknown as number)} />
              </div>
              {tdsErr && <p className="text-right text-[11px] text-rose-600">{tdsErr}</p>}
              {Number(f.tds_amount) > 0 && !tdsErr && <Row label={<b>Client pays</b>}><b>{rupees(net)}</b></Row>}
            </dl>
          </div>

          <div className="flex justify-end gap-2 border-t border-stone-100 pt-4">
            <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={save.isPending || hasBlockingError}>{save.isPending ? "Saving…" : editing ? "Save changes" : "Create invoice"}</button>
          </div>
        </form>
      )}
    </Modal>,
    document.body,
  );
}

function Row({ label, children, muted }: { label: ReactNode; children: ReactNode; muted?: boolean }) {
  return (
    <div className={cn("flex items-center justify-between gap-3", muted && "text-stone-500")}>
      <dt className="text-xs text-stone-600">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- payment + send
function PaymentModal({ inv, kind, onClose }: { inv: InvoiceDetail; kind: "received" | "refund"; onClose: () => void }) {
  const email = useEmailStatus();
  const [amount, setAmount] = useState(kind === "received" ? String(inv.balance) : "");
  const [method, setMethod] = useState<PayMethod>("upi");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today());
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState(false);
  const maxAmt = kind === "received" ? inv.balance : inv.paid;
  const numAmt = Number(amount);
  const amtErr = !amount.trim() || Number.isNaN(numAmt) || numAmt <= 0
    ? "Enter an amount > 0"
    : numAmt > maxAmt
      ? `Can't exceed ${rupees(maxAmt)}`
      : null;
  const dateErr = paidOn && paidOn > today() ? "Date can't be in the future" : null;
  const remaining = kind === "received" ? Math.max(0, inv.balance - (Number.isFinite(numAmt) && numAmt > 0 ? numAmt : 0)) : null;
  const add = useInvoiceMutation(async () =>
    (await api.post<InvoiceDetail>(`/api/invoices/${inv.id}/payments`, { kind, amount: Number(amount), method, reference: reference || null, paid_on: paidOn, note: note || null, send_receipt: receipt })).data,
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (amtErr) return toast.error(amtErr);
    if (dateErr) return toast.error(dateErr);
    try {
      const out = await add.mutateAsync(undefined);
      if (out.warning) toast.warning(out.warning);
      else toast.success(kind === "received" ? (out.status === "paid" ? "Paid in full" : "Payment recorded") : "Refund recorded");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Modal open onClose={onClose} title={kind === "received" ? `Record payment · ${inv.number}` : `Record refund · ${inv.number}`}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs">
            <span className="label">Amount (₹)</span>
            <input type="number" step="0.01" min="0.01" max={maxAmt} required autoFocus className={cn("input py-2", invalidInputCls(!!amtErr))} value={amount} onChange={(e) => setAmount(e.target.value)} />
            {amtErr ? (
              <span className="mt-1 block text-[11px] text-rose-600">{amtErr}</span>
            ) : (
              <span className="mt-1 block text-[11px] text-stone-400">
                {kind === "received"
                  ? remaining === 0 ? "Marks invoice paid in full" : `${rupees(remaining!)} left after this`
                  : `Paid so far ${rupees(inv.paid)}`}
              </span>
            )}
          </label>
          <label className="text-xs">
            <span className="label">Date</span>
            <input type="date" className={cn("input py-2", invalidInputCls(!!dateErr))} value={paidOn} max={today()} onChange={(e) => setPaidOn(e.target.value)} />
            {dateErr && <span className="mt-1 block text-[11px] text-rose-600">{dateErr}</span>}
          </label>
          <label className="text-xs">
            <span className="label">Method</span>
            <select className="input py-2" value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
              {PAY_METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="text-xs">
            <span className="label">Reference / UTR</span>
            <input className="input py-2" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
        </div>
        <label className="block text-xs">
          <span className="label">Note</span>
          <input className="input py-2" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {kind === "received" && email.data?.configured && inv.client_email && (
          <label className="flex items-center gap-2 text-sm text-stone-700">
            <input type="checkbox" className="rounded border-stone-300" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} />
            Email a receipt to {inv.client_email}
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={add.isPending || !!amtErr || !!dateErr}>{add.isPending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

function SendModal({ inv, onClose }: { inv: InvoiceDetail; onClose: () => void }) {
  const [to, setTo] = useState(inv.sent_to ?? inv.client_email ?? "");
  const [cc, setCc] = useState("");
  const toErr = validateEmailList(to, true);
  const ccErr = validateEmailList(cc, false);
  const send = useInvoiceMutation(async () => (await api.post<InvoiceDetail>(`/api/invoices/${inv.id}/send`, { to, cc: cc || null })).data);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (toErr) return toast.error(toErr);
    if (ccErr) return toast.error(ccErr);
    try {
      await send.mutateAsync(undefined);
      toast.success(`${inv.number} emailed to ${to}`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Modal open onClose={onClose} title={`Email ${inv.number}`}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-xs">
          <span className="label">To</span>
          <input className={cn("input py-2", invalidInputCls(!!toErr && to.length > 0))} required value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@example.com" />
          {to.length > 0 && toErr && <span className="mt-1 block text-[11px] text-rose-600">{toErr}</span>}
        </label>
        <label className="block text-xs">
          <span className="label">Cc</span>
          <input className={cn("input py-2", invalidInputCls(!!ccErr))} value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Optional, comma separated" />
          {ccErr && <span className="mt-1 block text-[11px] text-rose-600">{ccErr}</span>}
        </label>
        <p className="rounded-xl bg-stone-50 px-4 py-3 text-xs text-stone-600">
          Uses your <Link to="/email" className="font-semibold text-brand-700 hover:underline">“Send invoice”</Link> email template. The PDF ({inv.number}.pdf) is attached.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={send.isPending || !!toErr || !!ccErr}><Send className="size-4" /> {send.isPending ? "Sending…" : "Send"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- detail drawer
export function InvoicePanel({ id, onClose, onOpen }: { id: number; onClose: () => void; onOpen: (id: number) => void }) {
  const q = useInvoice(id);
  const inv = q.data;
  const email = useEmailStatus();
  const [pdf, setPdf] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "edit" | "pay" | "refund" | "send">(null);
  const stamp = inv ? `${inv.id}:${inv.status}:${inv.total}:${inv.paid}:${inv.number}` : "";

  useEffect(() => {
    if (!inv) return;
    let url: string | null = null;
    let live = true;
    invoicePdfUrl(inv.id).then((u) => (live ? setPdf((url = u)) : URL.revokeObjectURL(u)), () => setPdf(null));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);

  const act = useInvoiceMutation(async (path: string) => (await api.post<InvoiceDetail>(`/api/invoices/${id}/${path}`)).data);
  const del = useInvoiceMutation(async () => (await api.delete(`/api/invoices/${id}`)).data);
  const delPay = useInvoiceMutation(async (pid: number) => (await api.delete<InvoiceDetail>(`/api/invoices/${id}/payments/${pid}`)).data);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const closed = inv && ["cancelled", "converted"].includes(inv.status);
  // portal: the lead page's sticky sidebar would otherwise trap this under the app header
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-5xl animate-fade-in flex-col bg-white shadow-pop" role="dialog" aria-label="Invoice">
        {!inv ? (
          <div className="grid flex-1 place-items-center">{q.isError ? <p className="text-sm text-stone-500">{errorMessage(q.error)}</p> : <Spinner />}</div>
        ) : (
          <>
            <header className="flex items-start gap-3 border-b border-stone-100 px-6 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-stone-400">{inv.type === "proforma" ? "Proforma invoice" : "Tax invoice"} · created by {inv.created_by ?? "—"} {relTime(inv.created_at)}</p>
                <h2 className="mt-0.5 flex items-center gap-2 text-lg font-bold text-stone-900">
                  {inv.number} <InvoiceStatusChip status={inv.status} overdue={inv.overdue} />
                </h2>
                <p className="mt-1 text-xs text-stone-500">
                  {inv.client_name}
                  {inv.lead_id && <> · <Link to={`/leads/${inv.lead_id}`} className="font-semibold text-brand-700 hover:underline" onClick={onClose}>Open lead</Link></>}
                  {inv.linked_invoice_id && (
                    <> · {inv.status === "converted" ? "Converted to " : "From proforma "}
                      <button className="font-semibold text-brand-700 hover:underline" onClick={() => onOpen(inv.linked_invoice_id!)}>{inv.linked_number ?? `#${inv.linked_invoice_id}`}</button></>
                  )}
                  {inv.sent_at && <> · emailed {relTime(inv.sent_at)}{inv.sent_to ? ` to ${inv.sent_to}` : ""}</>}
                </p>
              </div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Close"><X className="size-5" /></button>
            </header>

            <div className="flex flex-wrap gap-2 border-b border-stone-100 px-6 py-3">
              {!closed && inv.balance > 0 && <button className="btn-primary py-1.5 text-sm" onClick={() => setModal("pay")}><IndianRupee className="size-4" /> Record payment</button>}
              {!closed && (email.data?.configured ? (
                <button className="btn-outline py-1.5 text-sm" onClick={() => setModal("send")}><Mail className="size-4" /> {inv.sent_at ? "Email again" : "Email to client"}</button>
              ) : inv.status === "draft" && (
                <button className="btn-outline py-1.5 text-sm" onClick={() => run(() => act.mutateAsync("mark-sent"), "Marked as sent")}><Send className="size-4" /> Mark as sent</button>
              ))}
              <button className="btn-outline py-1.5 text-sm" onClick={() => downloadInvoicePdf(inv).catch((e) => toast.error(errorMessage(e)))}><Download className="size-4" /> PDF</button>
              {inv.can_edit && <button className="btn-outline py-1.5 text-sm" onClick={() => setModal("edit")}><Pencil className="size-4" /> Edit</button>}
              {inv.type === "proforma" && !closed && (
                <button className="btn-outline py-1.5 text-sm" onClick={() => run(async () => onOpen((await act.mutateAsync("convert")).id), "Tax invoice created")}>
                  <ArrowRightLeft className="size-4" /> Convert to tax invoice
                </button>
              )}
              <span className="flex-1" />
              {inv.status === "draft" && inv.payments.length === 0 && (
                <button className="btn-outline py-1.5 text-sm text-rose-600" onClick={() => confirm(`Delete draft ${inv.number}?`) && run(async () => { await del.mutateAsync(undefined); onClose(); }, "Draft deleted")}>
                  <Trash2 className="size-4" /> Delete
                </button>
              )}
              {inv.can_manage && !closed && inv.status !== "draft" && inv.paid === 0 && (
                <button className="btn-outline py-1.5 text-sm text-rose-600" onClick={() => confirm(`Cancel ${inv.number}? This can't be undone.`) && run(() => act.mutateAsync("cancel"), "Invoice cancelled")}>
                  <Ban className="size-4" /> Cancel invoice
                </button>
              )}
            </div>

            <div className="grid min-h-0 flex-1 md:grid-cols-[1fr_320px]">
              <div className="min-h-0 bg-stone-100 p-3">
                {pdf ? <iframe title={`${inv.number} PDF`} src={pdf} className="h-full min-h-[480px] w-full rounded-xl border border-stone-200 bg-white" /> : <div className="grid h-full place-items-center"><Spinner /></div>}
              </div>
              <div className="min-h-0 space-y-5 overflow-y-auto border-l border-stone-100 p-5">
                <dl className="space-y-1.5 text-sm">
                  <Row label="Total">{rupees(inv.total)}</Row>
                  {inv.tds_amount > 0 && <Row label="TDS" muted>− {rupees(inv.tds_amount)}</Row>}
                  <Row label="Received">{rupees(inv.paid)}</Row>
                  <div className="border-t border-stone-100 pt-1.5">
                    <Row label={<b>Balance</b>}><b className={cn(inv.overdue && "text-rose-600")}>{rupees(inv.balance)}</b></Row>
                  </div>
                  {inv.due_date && <Row label="Due date" muted>{dateShort(inv.due_date)}</Row>}
                </dl>

                <div>
                  <h3 className="mb-2 flex items-center justify-between text-xs font-bold uppercase tracking-wide text-stone-500">
                    Payments
                    {inv.can_manage && !closed && inv.paid > 0 && <button className="text-[11px] font-semibold normal-case text-stone-500 hover:text-brand-700" onClick={() => setModal("refund")}>Record refund</button>}
                  </h3>
                  {inv.payments.length ? (
                    <ul className="space-y-2">
                      {inv.payments.map((p) => (
                        <li key={p.id} className="rounded-xl border border-stone-200 px-3 py-2 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className={cn("font-semibold tabular-nums", p.kind === "refund" ? "text-rose-600" : "text-emerald-700")}>
                              {p.kind === "refund" ? "− " : "+ "}{rupees(p.amount)}
                            </span>
                            {inv.can_manage && !closed && (
                              <button className="text-stone-300 hover:text-rose-600" aria-label="Delete payment" onClick={() => confirm("Delete this payment entry?") && run(() => delPay.mutateAsync(p.id), "Payment removed")}>
                                <Trash2 className="size-3.5" />
                              </button>
                            )}
                          </div>
                          <p className="text-[11px] text-stone-500">
                            {dateShort(p.paid_on)}{p.method && ` · ${PAY_METHODS.find(([k]) => k === p.method)?.[1]}`}{p.reference && ` · ${p.reference}`}{p.by && ` · ${p.by}`}
                          </p>
                          {p.note && <p className="text-[11px] text-stone-600">{p.note}</p>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-stone-400">No payments yet.</p>
                  )}
                </div>
              </div>
            </div>

            {modal === "edit" && <InvoiceEditor open invoice={inv} onClose={() => setModal(null)} />}
            {(modal === "pay" || modal === "refund") && <PaymentModal inv={inv} kind={modal === "pay" ? "received" : "refund"} onClose={() => setModal(null)} />}
            {modal === "send" && <SendModal inv={inv} onClose={() => setModal(null)} />}
          </>
        )}
      </aside>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- lead sidebar card
export function LeadInvoicesCard({ lead }: { lead: Lead }) {
  const list = useInvoices({ lead_id: lead.id });
  const [newType, setNewType] = useState<InvoiceType | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const rows = list.data ?? [];
  const due = rows.reduce((s, i) => s + i.balance, 0);
  return (
    <div className="card p-5">
      <h3 className="mb-2 flex items-center justify-between text-sm font-bold text-stone-900">
        Invoices
        <span className="flex gap-3">
          <button className="text-xs font-semibold text-stone-500 hover:text-brand-700" onClick={() => setNewType("proforma")}>+ Proforma</button>
          <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setNewType("tax")}>+ Invoice</button>
        </span>
      </h3>
      {rows.length ? (
        <>
          {due > 0 && <p className="mb-1 text-xs text-amber-700">{rupees(due)} outstanding</p>}
          <div className="-mx-5 divide-y divide-stone-100">
            {rows.slice(0, 5).map((i) => <InvoiceRow key={i.id} inv={i} showClient={false} onOpen={() => setOpenId(i.id)} />)}
          </div>
          {rows.length > 5 && <Link to={`/invoices?lead=${lead.id}`} className="mt-2 block text-xs font-semibold text-brand-700 hover:underline">See all {rows.length}</Link>}
        </>
      ) : (
        <p className="text-xs text-stone-400">{list.isLoading ? "Loading…" : "No invoices yet."}</p>
      )}
      {newType && <InvoiceEditor open lead={lead} type={newType} onClose={() => setNewType(null)} onSaved={setOpenId} />}
      {openId && <InvoicePanel id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />}
    </div>
  );
}
