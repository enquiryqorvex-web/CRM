/* Invoices: proforma / tax invoices with GST, payments, PDF, email. Money maths mirrors backend/app/invoices/calc.py. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type InvoiceType = "proforma" | "tax";
export type InvoiceStatus = "draft" | "sent" | "partially_paid" | "paid" | "cancelled" | "converted";
export type InvoiceFilter = InvoiceStatus | "open" | "overdue";
export type SupplyType = "intra" | "inter";

export interface Invoice {
  id: number;
  number: string;
  type: InvoiceType;
  status: InvoiceStatus;
  lead_id: number | null;
  client_name: string;
  client_email: string | null;
  client_phone: string | null;
  client_address: string | null;
  client_gstin: string | null;
  client_state: string | null;
  supply_type: SupplyType;
  issue_date: string;
  due_date: string | null;
  subtotal: number;
  discount_total: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  tds_amount: number;
  net_payable: number;
  paid: number;
  balance: number;
  overdue: boolean;
  linked_invoice_id: number | null;
  agreement_id: number | null;
  sent_at: string | null;
  sent_to: string | null;
  created_by: string | null;
  created_at: string;
}

export interface InvoiceItem {
  id?: number;
  description: string;
  hsn: string | null;
  quantity: number;
  unit_price: number;
  discount_pct: number;
  tax_rate: number;
  taxable?: number;
  tax?: number;
  amount?: number;
}

export interface Payment {
  id: number;
  kind: "received" | "refund";
  amount: number;
  method: PayMethod | null;
  reference: string | null;
  paid_on: string;
  note: string | null;
  by: string | null;
}

export interface InvoiceDetail extends Invoice {
  notes: string | null;
  terms: string | null;
  items: InvoiceItem[];
  payments: Payment[];
  can_edit: boolean;
  can_manage: boolean;
  linked_number: string | null;
  warning?: string | null;
}

export interface InvoiceSummary {
  invoiced: number;
  received: number;
  outstanding: number;
  overdue: number;
  overdue_count: number;
  count: number;
  drafts: number;
}

export interface BillingProfile {
  legal_name: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  state: string | null;
  pincode: string | null;
  phone: string | null;
  email: string | null;
  bank: { account_name: string | null; account_no: string | null; ifsc: string | null; bank_name: string | null; branch: string | null; upi: string | null };
  proforma_prefix: string;
  tax_prefix: string;
  default_tax_rate: number;
  default_due_days: number;
  default_notes: string | null;
  default_terms: string | null;
  states: string[];
  state_codes: Record<string, string>;
  org_name: string;
}

export interface InvoiceInput {
  type: InvoiceType;
  lead_id: number | null;
  number?: string;
  client_name: string;
  client_email?: string | null;
  client_phone?: string | null;
  client_address?: string | null;
  client_gstin?: string | null;
  client_state?: string | null;
  supply_type?: SupplyType | null;
  issue_date?: string | null;
  due_date?: string | null;
  items: InvoiceItem[];
  tds_amount: number;
  notes?: string | null;
  terms?: string | null;
}

export type PayMethod = "upi" | "bank" | "cash" | "card" | "cheque" | "other";
export const PAY_METHODS: [PayMethod, string][] = [["upi", "UPI"], ["bank", "Bank transfer"], ["cash", "Cash"], ["card", "Card"], ["cheque", "Cheque"], ["other", "Other"]];

export const STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  partially_paid: "Part paid",
  paid: "Paid",
  cancelled: "Cancelled",
  converted: "Converted",
};
export const STATUS_TONE: Record<InvoiceStatus, string> = {
  draft: "bg-stone-100 text-stone-600",
  sent: "bg-sky-50 text-sky-700",
  partially_paid: "bg-amber-50 text-amber-700",
  paid: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-stone-100 text-stone-400 line-through",
  converted: "bg-indigo-50 text-indigo-700",
};
export const GST_RATES = [0, 5, 12, 18, 28];
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Full rupees with paise, Indian grouping: ₹1,23,456.50 */
export const rupees = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- live maths for the editor (the server recomputes and is the source of truth)
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export function lineMath(it: InvoiceItem) {
  const gross = r2((Number(it.quantity) || 0) * (Number(it.unit_price) || 0));
  const discount = r2((gross * (Number(it.discount_pct) || 0)) / 100);
  const taxable = r2(gross - discount);
  const tax = r2((taxable * (Number(it.tax_rate) || 0)) / 100);
  return { gross, discount, taxable, tax, amount: r2(taxable + tax) };
}
export function totals(items: InvoiceItem[], supply: SupplyType) {
  let subtotal = 0, discount = 0, tax = 0;
  for (const it of items) {
    const m = lineMath(it);
    subtotal += m.taxable;
    discount += m.discount;
    tax += m.tax;
  }
  subtotal = r2(subtotal);
  tax = r2(tax);
  const half = r2(tax / 2);
  return {
    subtotal,
    discount: r2(discount),
    cgst: supply === "intra" ? half : 0,
    sgst: supply === "intra" ? r2(tax - half) : 0,
    igst: supply === "inter" ? tax : 0,
    total: r2(subtotal + tax),
  };
}

// ---- queries
const STATIC = { staleTime: 60_000, refetchInterval: false as const, refetchOnWindowFocus: false };

export const useBillingProfile = () =>
  useQuery({ queryKey: ["billing", "profile"], queryFn: async () => (await api.get<BillingProfile>("/api/billing/profile")).data, ...STATIC });
export const useInvoiceSummary = () =>
  useQuery({ queryKey: ["invoices", "summary"], queryFn: async () => (await api.get<InvoiceSummary>("/api/invoices/summary")).data, refetchInterval: 30_000 });
export const useInvoices = (params: { status_?: InvoiceFilter; type?: InvoiceType; lead_id?: number; q?: string }) =>
  useQuery({ queryKey: ["invoices", "list", params], queryFn: async () => (await api.get<Invoice[]>("/api/invoices", { params })).data, refetchInterval: 30_000 });
export const useInvoice = (id: number | null) =>
  useQuery({
    queryKey: ["invoices", "one", id],
    queryFn: async () => (await api.get<InvoiceDetail>(`/api/invoices/${id}`)).data,
    enabled: !!id,
    refetchInterval: false,
  });
export const nextNumber = async (type: InvoiceType) => (await api.get<{ number: string }>("/api/invoices/next-number", { params: { type } })).data.number;

export function useInvoiceMutation<I, O = InvoiceDetail>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["email", "logs"] });
      qc.invalidateQueries({ queryKey: ["activities"] });
    },
  });
}

/** PDF as an object URL (the endpoint needs the auth header, so an <iframe src> can't load it directly). */
export async function invoicePdfUrl(id: number): Promise<string> {
  const r = await api.get<Blob>(`/api/invoices/${id}/pdf`, { responseType: "blob" });
  return URL.createObjectURL(new Blob([r.data], { type: "application/pdf" }));
}
export async function downloadInvoicePdf(inv: { id: number; number: string }) {
  const url = await invoicePdfUrl(inv.id);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${inv.number.replace(/\//g, "-")}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
