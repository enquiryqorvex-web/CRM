/* Undo & Recovery Center: bulk lead actions, the recycle bin and the change log. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Stage } from "./api";

export interface BinLead {
  id: number;
  name: string;
  phone: string | null;
  company: string | null;
  stage: Stage;
  deal_value: number;
  owner_name: string | null;
  deleted_at: string;
  deleted_by_id: number | null;
  deleted_by_name: string;
  batch: string | null;
}
export interface BinGroup {
  batch: string;
  count: number;
  deleted_by_name: string;
  deleted_at: string;
}

export type AuditAction = "create" | "update" | "delete" | "restore" | "purge";
export interface AuditEntry {
  id: number;
  lead_id: number;
  lead_name: string | null;
  action: AuditAction;
  changes: Record<string, [unknown, unknown]>;
  at: string;
  undone_at: string | null;
}
export interface AuditBatch {
  batch: string;
  user_id: number | null;
  user_name: string;
  source: string;
  at: string;
  summary: string;
  count: number;
  undone: boolean;
  undoable: boolean;
  entries: AuditEntry[];
}

export interface HistoryFilters {
  lead_id?: number;
  user_id?: number;
  action?: string;
  days?: number;
}

export type BulkAction =
  | { action: "assign"; owner_id: number | null }
  | { action: "stage"; stage: Stage; lost_reason?: string }
  | { action: "tag"; tag: string }
  | { action: "delete" };

export interface Problem {
  lead_id?: number;
  id?: number;
  name: string | null;
  reason: string;
}

function useRefreshLeads() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["leads", "lead", "recovery", "dashboard", "queue", "tasks", "silent-leads", "planning", "activities"]) qc.invalidateQueries({ queryKey: [k] });
  };
}

export const useBulkLeads = () => {
  const refresh = useRefreshLeads();
  return useMutation({
    mutationFn: async (b: BulkAction & { ids: number[] }) => (await api.post<{ count: number; batch: string }>("/api/leads/bulk", b)).data,
    onSuccess: refresh,
  });
};

export const useUndo = () => {
  const refresh = useRefreshLeads();
  return useMutation({
    mutationFn: async (b: { batch?: string; entry_id?: number }) => (await api.post<{ undone: number; problems: Problem[] }>("/api/recovery/undo", b)).data,
    onSuccess: refresh,
  });
};

export const useRecycleBin = (q: string) =>
  useQuery({
    queryKey: ["recovery", "bin", q],
    queryFn: async () => (await api.get<{ items: BinLead[]; groups: BinGroup[] }>("/api/recovery/bin", { params: { q: q || undefined } })).data,
    placeholderData: keepPreviousData,
  });

export const useRestoreLeads = () => {
  const refresh = useRefreshLeads();
  return useMutation({
    mutationFn: async (ids: number[]) => (await api.post<{ restored: number; skipped: Problem[] }>("/api/recovery/restore", { ids })).data,
    onSuccess: refresh,
  });
};

export const usePurgeLeads = () => {
  const refresh = useRefreshLeads();
  return useMutation({
    mutationFn: async (ids: number[]) => (await api.post<{ purged: number }>("/api/recovery/purge", { ids })).data,
    onSuccess: refresh,
  });
};

export const useHistory = (f: HistoryFilters) =>
  useQuery({
    queryKey: ["recovery", "history", f],
    queryFn: async () => (await api.get<{ batches: AuditBatch[]; users: Record<string, string> }>("/api/recovery/history", { params: f })).data,
    placeholderData: keepPreviousData,
  });
