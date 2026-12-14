/* Customer Relationship Health Passport: a 0-100 score per customer from follow-ups, replies, payments and support. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Stage } from "./api";

export type HealthBand = "healthy" | "attention" | "at_risk" | "no_data";
export type HealthMetric = "followups" | "response" | "payments" | "support";
export type HealthScope = "customers" | "open" | "all";

export const METRICS: HealthMetric[] = ["followups", "response", "payments", "support"];
export const METRIC_LABEL: Record<HealthMetric, string> = {
  followups: "Follow-ups kept",
  response: "Customer responds",
  payments: "Pays on time",
  support: "Issues resolved",
};
export const METRIC_SHORT: Record<HealthMetric, string> = { followups: "Follow-ups", response: "Replies", payments: "Payments", support: "Support" };
export const METRIC_HINT: Record<HealthMetric, string> = {
  followups: "Follow-up tasks done on time. Late = half credit, missed = none.",
  response: "Customer picks up our calls or replies on WhatsApp (broadcasts aren't counted).",
  payments: "Invoices paid by the due date. Late or overdue invoices lose points by the day.",
  support: "Their tickets resolved within the promised time, plus the star rating they gave.",
};
export const BAND: Record<HealthBand, { label: string; pill: string; bar: string; text: string }> = {
  healthy: { label: "Healthy", pill: "bg-emerald-50 text-emerald-700 ring-emerald-200", bar: "bg-emerald-500", text: "text-emerald-700" },
  attention: { label: "Needs attention", pill: "bg-amber-50 text-amber-800 ring-amber-200", bar: "bg-amber-500", text: "text-amber-700" },
  at_risk: { label: "At risk", pill: "bg-rose-50 text-rose-700 ring-rose-200", bar: "bg-rose-500", text: "text-rose-600" },
  no_data: { label: "Not enough data", pill: "bg-stone-100 text-stone-500 ring-stone-200", bar: "bg-stone-300", text: "text-stone-400" },
};

export interface MetricCfg { enabled: boolean; weight: number }
export interface HealthSettings {
  window_days: number;
  payment_days: number;
  healthy_from: number;
  attention_from: number;
  metrics: Record<HealthMetric, MetricCfg>;
}

export interface HealthItem {
  id: number;
  name: string;
  company: string | null;
  stage: Stage;
  deal_value: number;
  owner_id: number | null;
  owner_name: string | null;
  score: number | null;
  band: HealthBand;
  parts: Record<HealthMetric, number | null>;
  reason: string | null;
  change: number | null;
}

export interface HealthList {
  scope: HealthScope;
  settings: HealthSettings;
  items: HealthItem[];
  summary: Record<HealthBand, number> & { total: number; average: number | null };
}

export interface Passport {
  lead_id: number;
  score: number | null;
  band: HealthBand;
  reasons: string[];
  change: number | null;
  metrics: { key: HealthMetric; label: string; score: number | null; note: string | null; enabled: boolean; weight: number }[];
  history: { day: string; score: number | null }[];
  healthy_from: number;
  attention_from: number;
  window_days: number;
}

export const useHealthList = (scope: HealthScope, ownerId?: number) =>
  useQuery({
    queryKey: ["health", "list", scope, ownerId ?? null],
    queryFn: async () => (await api.get<HealthList>("/api/relationship-health", { params: { scope, owner_id: ownerId } })).data,
    placeholderData: keepPreviousData,
  });

export const usePassport = (leadId: number) =>
  useQuery({
    queryKey: ["health", "lead", leadId],
    queryFn: async () => (await api.get<Passport>(`/api/relationship-health/leads/${leadId}`)).data,
  });

export const useHealthSettings = (enabled: boolean) =>
  useQuery({
    queryKey: ["health", "settings"],
    queryFn: async () => (await api.get<{ settings: HealthSettings; defaults: HealthSettings }>("/api/relationship-health/settings")).data,
    enabled,
  });

export function useSaveHealthSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (s: HealthSettings) => (await api.put("/api/relationship-health/settings", s)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["health"] }),
  });
}
