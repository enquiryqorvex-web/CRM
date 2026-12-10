/* SLA: e-signed agreements and response-time targets. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// ---------------------------------------------------------------- agreements
export type AgreementStatus = "draft" | "sent" | "expired" | "signed" | "cancelled";
export type GstMode = "exclusive" | "inclusive" | "none";
export type AdvanceType = "percent" | "fixed";

export interface Agreement {
  id: number;
  number: string;
  title: string;
  status: AgreementStatus;
  lead_id: number | null;
  client_name: string;
  client_email: string | null;
  total: number;
  advance_amount: number;
  effective_date: string;
  expiry_date: string | null;
  sent_at: string | null;
  sent_to: string | null;
  viewed_at: string | null;
  signed_at: string | null;
  token_expires_at: string | null;
  invoice_id: number | null;
  created_by: string | null;
  created_at: string;
}

export interface Service {
  description: string;
  amount: number;
}

export interface AgreementDetail extends Agreement {
  client_phone: string | null;
  client_address: string | null;
  client_gstin: string | null;
  services: Service[];
  gst_mode: GstMode;
  gst_rate: number;
  subtotal: number;
  tax: number;
  advance_type: AdvanceType;
  advance_value: number;
  balance: number;
  body: string;
  sign_token: string | null;
  signer: { name: string; designation: string | null; email: string; phone: string | null; company: string; ip: string | null } | null;
  signed_hash: string | null;
  sign_url?: string;
}

export interface AgreementInput {
  lead_id: number | null;
  title?: string | null;
  client_name: string;
  client_email?: string | null;
  client_phone?: string | null;
  client_address?: string | null;
  client_gstin?: string | null;
  services: Service[];
  gst_mode: GstMode;
  gst_rate: number;
  advance_type: AdvanceType;
  advance_value: number;
  effective_date?: string | null;
  expiry_date?: string | null;
  body: string;
}

export interface AgreementSettings {
  default_title: string;
  default_body: string;
  validity_months: number;
  link_days: number;
  gst_mode: GstMode;
  gst_rate: number;
  advance_type: AdvanceType;
  advance_value: number;
  after_sign: "proforma" | "tax" | "none";
  email_invoice: boolean;
  provider_name: string | null;
  has_provider_signature: boolean;
  tags: { tag: string; label: string }[];
}

export interface AgreementSummary {
  total: number;
  draft: number;
  awaiting: number;
  expired: number;
  signed: number;
  signed_value: number;
  pipeline_value: number;
}

export const AGREEMENT_STATUS: Record<AgreementStatus, [string, string]> = {
  draft: ["Draft", "bg-stone-100 text-stone-600"],
  sent: ["Awaiting signature", "bg-amber-50 text-amber-700"],
  expired: ["Link expired", "bg-rose-50 text-rose-700"],
  signed: ["Signed", "bg-emerald-50 text-emerald-700"],
  cancelled: ["Cancelled", "bg-stone-100 text-stone-400 line-through"],
};

/** Same maths as backend app/sla/agreement.py compute(). */
export function agreementMath(services: Service[], mode: GstMode, rate: number, advType: AdvanceType, advValue: number) {
  const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const base = r2(services.reduce((s, x) => s + (Number(x.amount) || 0), 0));
  let subtotal = base, tax = 0;
  if (mode === "inclusive" && rate) {
    subtotal = r2((base * 100) / (100 + rate));
    tax = r2(base - subtotal);
  } else if (mode === "exclusive" && rate) {
    tax = r2((base * rate) / 100);
  }
  const total = r2(subtotal + tax);
  let advance = advType === "percent" ? r2((total * (Number(advValue) || 0)) / 100) : r2(Number(advValue) || 0);
  advance = Math.max(0, Math.min(advance, total));
  return { subtotal, tax, total, advance, balance: r2(total - advance) };
}

const STATIC = { staleTime: 60_000, refetchInterval: false as const, refetchOnWindowFocus: false };

export const useAgreementSettings = () =>
  useQuery({ queryKey: ["agreements", "settings"], queryFn: async () => (await api.get<AgreementSettings>("/api/agreements/settings")).data, ...STATIC });
export const useAgreementSummary = () =>
  useQuery({ queryKey: ["agreements", "summary"], queryFn: async () => (await api.get<AgreementSummary>("/api/agreements/summary")).data, refetchInterval: 30_000 });
export const useAgreements = (params: { status_?: string; lead_id?: number; q?: string }) =>
  useQuery({ queryKey: ["agreements", "list", params], queryFn: async () => (await api.get<Agreement[]>("/api/agreements", { params })).data, refetchInterval: 30_000 });
export const useAgreement = (id: number | null) =>
  useQuery({ queryKey: ["agreements", "one", id], queryFn: async () => (await api.get<AgreementDetail>(`/api/agreements/${id}`)).data, enabled: !!id, refetchInterval: 15_000 });

export function useAgreementMutation<I, O = AgreementDetail>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["agreements"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      qc.invalidateQueries({ queryKey: ["email", "logs"] });
      qc.invalidateQueries({ queryKey: ["activities"] });
    },
  });
}

export async function agreementPdfUrl(id: number): Promise<string> {
  const r = await api.get<Blob>(`/api/agreements/${id}/pdf`, { responseType: "blob" });
  return URL.createObjectURL(new Blob([r.data], { type: "application/pdf" }));
}
export const signLink = (token: string) => `${window.location.origin}/sign/${token}`;

// ---------------------------------------------------------------- response-time SLA
export type BreachKind = "first_response" | "followup" | "stage";

export interface SlaSettings {
  enabled: boolean;
  first_response_min: number;
  followup_grace_min: number;
  stage_hours: Record<string, number>;
  working_hours_only: boolean;
  email_alerts: boolean;
  stages: string[];
}

export interface Breach {
  id: number;
  kind: BreachKind;
  label: string;
  stage: string | null;
  lead_id: number;
  lead_name: string | null;
  lead_stage: string | null;
  owner_id: number | null;
  owner_name: string | null;
  due_at: string;
  breached_at: string;
  resolved_at: string | null;
  late_min: number;
}

export interface SlaSummary {
  enabled: boolean;
  days: number;
  open: number;
  open_by_kind: Record<BreachKind, number>;
  leads: number;
  responded: number;
  waiting: number;
  avg_first_response_min: number | null;
  on_time_pct: number | null;
  target_min: number;
  reps: { owner_id: number | null; name: string; leads: number; responded: number; on_time: number; open_breaches: number; avg_min: number | null; on_time_pct: number | null }[];
}

export const useSlaSettings = () =>
  useQuery({ queryKey: ["sla", "settings"], queryFn: async () => (await api.get<SlaSettings>("/api/sla/settings")).data, ...STATIC });
export const useSlaSummary = (days: number) =>
  useQuery({ queryKey: ["sla", "summary", days], queryFn: async () => (await api.get<SlaSummary>("/api/sla/summary", { params: { days } })).data, refetchInterval: 60_000 });
export const useBreaches = (params: { state: "open" | "resolved"; kind?: BreachKind; owner_id?: number }) =>
  useQuery({ queryKey: ["sla", "breaches", params], queryFn: async () => (await api.get<Breach[]>("/api/sla/breaches", { params })).data, refetchInterval: 60_000 });
export const useLeadBreaches = (leadId: number) =>
  useQuery({ queryKey: ["sla", "lead", leadId], queryFn: async () => (await api.get<Breach[]>(`/api/sla/lead/${leadId}`)).data, refetchInterval: 60_000 });
export function lateText(min: number) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${min % 60 ? `${min % 60} m` : ""}`.trim();
  return `${Math.floor(h / 24)} days`;
}
