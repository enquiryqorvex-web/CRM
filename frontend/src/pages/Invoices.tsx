import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { FileText, Plus, Receipt, Search } from "lucide-react";
import { toast } from "sonner";
import { Seg, Tabs } from "@/components/hrui";
import { InvoiceEditor, InvoicePanel, InvoiceRow } from "@/components/invoices";
import { EmptyState, PageHeader, Spinner, StatTile } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { GSTIN_RE, rupees, useBillingProfile, useInvoiceSummary, useInvoices, type BillingProfile, type InvoiceFilter, type InvoiceType } from "@/lib/invoices";
import { useQueryClient } from "@tanstack/react-query";

type Tab = "invoices" | "billing";
type Kind = "all" | InvoiceType;

const FILTERS: [InvoiceFilter | "all", string][] = [
  ["all", "All"],
  ["open", "Unpaid"],
  ["overdue", "Overdue"],
  ["draft", "Drafts"],
  ["paid", "Paid"],
  ["cancelled", "Cancelled"],
];

export default function Invoices() {
  const { isManager } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "billing" && isManager ? "billing" : "invoices";
  const setTab = (t: Tab) => setParams(t === "billing" ? { tab: t } : {}, { replace: true });
  const [newType, setNewType] = useState<InvoiceType | null>(null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Invoices"
        subtitle="Proforma and GST tax invoices, payments and what's still to collect."
        actions={
          tab === "invoices" && (
            <>
              <button className="btn-outline" onClick={() => setNewType("proforma")}><FileText className="size-4" /> New proforma</button>
              <button className="btn-primary" onClick={() => setNewType("tax")}><Plus className="size-4" /> New invoice</button>
            </>
          )
        }
      />
      {isManager && <Tabs value={tab} onChange={setTab} tabs={[["invoices", "Invoices"], ["billing", "Billing settings"]]} />}
      {tab === "billing" ? <BillingSettings /> : <InvoiceList params={params} setParams={setParams} />}
      {newType && (
        <InvoiceEditor
          open
          type={newType}
          requireLead={!isManager}
          onClose={() => setNewType(null)}
          onSaved={(id) => setParams({ id: String(id) }, { replace: true })}
        />
      )}
    </div>
  );
}

function InvoiceList({ params, setParams }: { params: URLSearchParams; setParams: ReturnType<typeof useSearchParams>[1] }) {
  const [status, setStatus] = useState<InvoiceFilter | "all">("all");
  const [kind, setKind] = useState<Kind>("all");
  const [q, setQ] = useState("");
  const leadId = Number(params.get("lead")) || undefined;
  const summary = useInvoiceSummary();
  const list = useInvoices({ status_: status === "all" ? undefined : status, type: kind === "all" ? undefined : kind, q: q.trim() || undefined, lead_id: leadId });
  const openId = Number(params.get("id")) || null;
  const open = (id: number | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("id", String(id));
    else next.delete("id");
    setParams(next, { replace: true });
  };
  const s = summary.data;
  const tiles: [string, string, string, () => void][] = [
    ["Invoiced", s ? rupees(s.invoiced) : "–", "text-stone-900", () => setStatus("all")],
    ["Received", s ? rupees(s.received) : "–", "text-emerald-700", () => setStatus("paid")],
    ["Outstanding", s ? rupees(s.outstanding) : "–", "text-amber-700", () => setStatus("open")],
    [`Overdue${s?.overdue_count ? ` · ${s.overdue_count}` : ""}`, s ? rupees(s.overdue) : "–", "text-rose-600", () => setStatus("overdue")],
  ];

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(([label, value, tone, onClick]) => (
          <StatTile key={label} label={label} value={value} tone={tone} onClick={onClick} />
        ))}
      </div>
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-100 px-5 py-3">
          <Seg value={status} onChange={setStatus} options={FILTERS} />
          <Seg value={kind} onChange={setKind} options={[["all", "All types"], ["tax", "Tax"], ["proforma", "Proforma"]]} />
          {leadId && (
            <button className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700" onClick={() => setParams({}, { replace: true })}>One lead ✕</button>
          )}
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="input py-2 pl-9" placeholder="Number or client" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {list.isLoading ? (
          <div className="grid place-items-center py-16"><Spinner /></div>
        ) : list.data?.length ? (
          <div className="divide-y divide-stone-100">
            {list.data.map((i) => <InvoiceRow key={i.id} inv={i} onOpen={() => open(i.id)} />)}
          </div>
        ) : (
          <EmptyState
            icon={<Receipt className="size-6" />}
            title={status !== "all" || q || kind !== "all" ? "No invoices match" : "No invoices yet"}
            hint={status !== "all" || q || kind !== "all" ? "Try another filter." : "Create one here, or from a lead's page."}
          />
        )}
      </div>
      {openId && <InvoicePanel id={openId} onClose={() => open(null)} onOpen={open} />}
    </>
  );
}

// ---------------------------------------------------------------- billing settings
type Form = Omit<BillingProfile, "states" | "state_codes" | "org_name">;

function BillingSettings() {
  const profile = useBillingProfile();
  const qc = useQueryClient();
  const [f, setF] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (profile.data && !f) {
      const { states: _s, state_codes: _c, org_name: _o, ...rest } = profile.data;
      setF(rest);
    }
  }, [profile.data, f]);
  if (!f || !profile.data) return <div className="grid place-items-center py-16"><Spinner /></div>;
  const p = profile.data;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => s && { ...s, [k]: v });
  const setBank = (k: keyof Form["bank"], v: string) => setF((s) => s && { ...s, bank: { ...s.bank, [k]: v } });
  const gstinState = f.gstin && GSTIN_RE.test(f.gstin.toUpperCase()) ? p.state_codes[f.gstin.slice(0, 2)] : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.gstin && !GSTIN_RE.test(f.gstin.trim().toUpperCase())) return toast.error("GSTIN should look like 33ABCDE1234F1Z5");
    setSaving(true);
    try {
      const out = (await api.put<BillingProfile>("/api/billing/profile", { ...f, gstin: f.gstin?.trim().toUpperCase() || null, state: f.state || gstinState || null })).data;
      qc.setQueryData(["billing", "profile"], out);
      const { states: _s, state_codes: _c, org_name: _o, ...rest } = out;
      setF(rest);
      toast.success("Billing details saved");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const text = (k: keyof Form, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="text-xs">
      <span className="label">{label}</span>
      <input className="input py-2" value={(f[k] as string | null) ?? ""} onChange={(e) => set(k, e.target.value as never)} {...props} />
    </label>
  );

  return (
    <form onSubmit={submit} className="grid gap-5 lg:grid-cols-2">
      <section className="card space-y-3 p-5">
        <h3 className="text-sm font-bold text-stone-900">Your company (printed on every invoice)</h3>
        {text("legal_name", "Legal name", { placeholder: p.org_name, maxLength: 200 })}
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs">
            <span className="label">GSTIN</span>
            <input className="input py-2 uppercase" maxLength={15} value={f.gstin ?? ""} onChange={(e) => set("gstin", e.target.value)} placeholder="33ABCDE1234F1Z5" />
          </label>
          {text("pan", "PAN", { maxLength: 10, className: "input py-2 uppercase" })}
        </div>
        {text("address", "Address", { maxLength: 500 })}
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs">
            <span className="label">State</span>
            <select className="input py-2" value={f.state || gstinState || ""} onChange={(e) => set("state", e.target.value)}>
              <option value="">Not set</option>
              {p.states.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className="mt-1 block text-[11px] text-stone-400">Same state as the client → CGST + SGST, else IGST.</span>
          </label>
          {text("pincode", "PIN code", { maxLength: 10 })}
          {text("phone", "Phone", { maxLength: 30 })}
          {text("email", "Billing email", { maxLength: 200, type: "email" })}
        </div>
      </section>

      <section className="card space-y-3 p-5">
        <h3 className="text-sm font-bold text-stone-900">Bank details (for the client to pay)</h3>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["account_name", "Account name"],
              ["account_no", "Account number"],
              ["ifsc", "IFSC"],
              ["bank_name", "Bank"],
              ["branch", "Branch"],
              ["upi", "UPI ID"],
            ] as [keyof Form["bank"], string][]
          ).map(([k, label]) => (
            <label key={k} className="text-xs">
              <span className="label">{label}</span>
              <input className="input py-2" maxLength={120} value={f.bank[k] ?? ""} onChange={(e) => setBank(k, e.target.value)} />
            </label>
          ))}
        </div>
      </section>

      <section className="card space-y-3 p-5 lg:col-span-2">
        <h3 className="text-sm font-bold text-stone-900">Defaults for new invoices</h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {text("tax_prefix", "Tax invoice prefix", { maxLength: 15, required: true })}
          {text("proforma_prefix", "Proforma prefix", { maxLength: 15, required: true })}
          <label className="text-xs">
            <span className="label">GST rate %</span>
            <input type="number" min={0} max={100} step="any" className="input py-2" value={f.default_tax_rate} onChange={(e) => set("default_tax_rate", Number(e.target.value))} />
          </label>
          <label className="text-xs">
            <span className="label">Payment due in (days)</span>
            <input type="number" min={0} max={365} className="input py-2" value={f.default_due_days} onChange={(e) => set("default_due_days", Number(e.target.value))} />
          </label>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs">
            <span className="label">Default notes</span>
            <textarea className="input min-h-20" maxLength={2000} value={f.default_notes ?? ""} onChange={(e) => set("default_notes", e.target.value)} />
          </label>
          <label className="text-xs">
            <span className="label">Default terms & conditions</span>
            <textarea className="input min-h-20" maxLength={4000} value={f.default_terms ?? ""} onChange={(e) => set("default_terms", e.target.value)} />
          </label>
        </div>
        <div className="flex justify-end">
          <button className="btn-primary" disabled={saving}>{saving ? "Saving…" : "Save billing details"}</button>
        </div>
      </section>
    </form>
  );
}
