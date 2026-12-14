/* Sales planning: What-If Simulator baseline and the revenue forecast. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export interface SimMetrics {
  leads: number;
  won: number;
  won_value: number;
  leads_per_month: number;
  conversion_rate: number; // %
  avg_deal_value: number;
  revenue_per_month: number;
}

export interface SimBaseline extends SimMetrics {
  months: number;
  since: string;
  open_pipeline: { count: number; value: number };
  history: { month: string; leads: number; won: number; revenue: number }[];
  by_owner: (SimMetrics & { owner_id: number | null; owner_name: string })[];
}

export const useSimBaseline = (months: number, ownerId?: number) =>
  useQuery({
    queryKey: ["planning", "baseline", months, ownerId ?? null],
    queryFn: async () => (await api.get<SimBaseline>("/api/planning/simulator/baseline", { params: { months, owner_id: ownerId } })).data,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

export interface Scenario {
  leads: number; // per month
  conv: number; // %
  deal: number; // ₹
}

export const revenue = (s: Scenario) => s.leads * (s.conv / 100) * s.deal;
export const deals = (s: Scenario) => s.leads * (s.conv / 100);

/** Splits the change in revenue between the three levers (one lever at a time, in order: leads, conversion, deal size). */
export function contributions(a: Scenario, b: Scenario) {
  const r0 = revenue(a);
  const r1 = revenue({ ...a, leads: b.leads });
  const r2 = revenue({ ...a, leads: b.leads, conv: b.conv });
  const r3 = revenue(b);
  return { leads: r1 - r0, conv: r2 - r1, deal: r3 - r2 };
}

// ---------------------------------------------------------------- Revenue forecast
export type OpenStage = "new" | "contacted" | "interested" | "demo" | "negotiation";
export type ForecastPeriod = "month" | "quarter";

export interface Forecast {
  period: ForecastPeriod;
  probs: Record<OpenStage, number>;
  cycle_days: number;
  today: string;
  pipeline: { count: number; value: number; weighted: number };
  dated_share: number;
  ahead: { key: string; label: string; current: boolean; count: number; expected: number; pipeline: number; won: number }[];
  later: { count: number; expected: number };
  past: { key: string; label: string; current: boolean; forecast: number | null; actual: number }[];
  by_stage: { stage: OpenStage; count: number; value: number; prob: number; weighted: number }[];
  by_owner: { owner_id: number | null; owner_name: string; count: number; pipeline: number; weighted: number; expected_now: number; won_now: number }[];
  top: { lead_id: number; name: string; stage: OpenStage; owner_name: string | null; value: number; prob: number; weighted: number; close_on: string; estimated: boolean; overdue: boolean }[];
}

export interface ForecastSettings {
  probs: Record<OpenStage, number>;
  defaults: Record<OpenStage, number>;
  history: Record<OpenStage, { rate: number | null; sample: number }>;
  cycle_days: number;
}

export const useForecast = (period: ForecastPeriod, ownerId?: number) =>
  useQuery({
    queryKey: ["planning", "forecast", period, ownerId ?? null],
    queryFn: async () => (await api.get<Forecast>("/api/planning/forecast", { params: { period, periods: 3, owner_id: ownerId } })).data,
    placeholderData: keepPreviousData,
  });

export const useForecastSettings = (enabled: boolean) =>
  useQuery({
    queryKey: ["planning", "forecast-settings"],
    queryFn: async () => (await api.get<ForecastSettings>("/api/planning/forecast/settings")).data,
    enabled,
  });

export const useSaveForecastSettings = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (probs: Partial<Record<OpenStage, number>>) => (await api.put<ForecastSettings>("/api/planning/forecast/settings", { probs })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["planning"] }),
  });
};
