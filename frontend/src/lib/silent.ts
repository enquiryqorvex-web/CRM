/* Silent Lead Leakage Detector: open leads nobody has touched for N days. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Stage } from "./api";

export interface SilentLead {
  lead_id: number;
  name: string;
  phone: string | null;
  company: string | null;
  stage: Stage;
  deal_value: number;
  temperature: string | null;
  owner_id: number | null;
  owner_name: string | null;
  last_activity_at: string | null;
  last_activity: string | null;
  days_silent: number;
  next_followup_at: string | null;
  status: string;
}

export interface SilentOwner {
  owner_id: number | null;
  owner_name: string;
  count: number;
  value: number;
}

export interface SilentList {
  days: number;
  default_days: number;
  items: SilentLead[];
  summary: { count: number; value: number; oldest: number; by_owner: SilentOwner[] };
}

export const useSilentLeads = (days?: number) =>
  useQuery({
    queryKey: ["silent-leads", "list", days ?? null],
    queryFn: async () => (await api.get<SilentList>("/api/silent-leads", { params: { days } })).data,
    placeholderData: keepPreviousData,
  });

export const useSilentCount = () =>
  useQuery({
    queryKey: ["silent-leads", "count"],
    queryFn: async () => (await api.get<{ count: number }>("/api/silent-leads/count")).data,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["silent-leads"] });
    qc.invalidateQueries({ queryKey: ["tasks"] });
    qc.invalidateQueries({ queryKey: ["queue"] });
    qc.invalidateQueries({ queryKey: ["leads"] });
  };
}

export const useSaveSilentDays = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (days: number) => (await api.put<{ days: number }>("/api/silent-leads/settings", { days })).data,
    onSuccess: refresh,
  });
};

export const useSilentFollowup = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (b: { lead_id: number; due_at: string; note?: string; assignee_id?: number }) =>
      (await api.post(`/api/silent-leads/${b.lead_id}/followup`, { due_at: b.due_at, note: b.note, assignee_id: b.assignee_id })).data,
    onSuccess: refresh,
  });
};

export const useSilentReassign = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (b: { lead_id: number; owner_id: number; note?: string }) =>
      (await api.post<{ owner_name: string }>(`/api/silent-leads/${b.lead_id}/reassign`, { owner_id: b.owner_id, note: b.note })).data,
    onSuccess: refresh,
  });
};
