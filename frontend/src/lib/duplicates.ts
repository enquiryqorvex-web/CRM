/* Duplicate Prevention Lock: live check while typing, attempt history, approvals. */
import { useEffect, useState } from "react";
import { AxiosError } from "axios";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Stage } from "./api";

export type DupField = "phone" | "email" | "name";

export interface DupMatch {
  id: number;
  name: string;
  stage: Stage;
  company: string | null;
  owner_id: number | null;
  owner_name: string | null;
  created_at: string;
  match: DupField[];
  in_bin: boolean;
  hard: boolean;
  can_open: boolean;
}

/** The 409 body when saving is blocked. */
export interface DupBlock {
  code: "duplicate";
  attempt_id: number;
  can_override: boolean;
  matches: DupMatch[];
  message: string;
}

export function dupBlock(err: unknown): DupBlock | null {
  const d = (err as AxiosError<{ detail?: unknown }>)?.response?.data?.detail as DupBlock | undefined;
  return d && typeof d === "object" && d.code === "duplicate" ? d : null;
}

export type DupStatus = "blocked" | "pending" | "approved" | "rejected" | "overridden";
export interface DupAttempt {
  id: number;
  status: DupStatus;
  source: "manual" | "edit" | "import";
  created_at: string;
  user_id: number | null;
  user_name: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  matches: { id: number; name: string; owner_id: number | null; owner_name: string | null; match: DupField[] }[];
  note: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  lead_id: number | null;
  can_request: boolean;
  can_decide: boolean;
}

export interface DupStats {
  days: number;
  total: number;
  by_status: Partial<Record<DupStatus, number>>;
  pending: number;
  top_users: { user_id: number | null; user_name: string; count: number }[];
}

/** Debounced check of what's typed so far. */
export function useDupCheck(v: { name?: string; phone?: string; email?: string; exclude_id?: number }, enabled = true) {
  const [q, setQ] = useState(v);
  const key = JSON.stringify(v);
  useEffect(() => {
    const t = setTimeout(() => setQ(JSON.parse(key)), 450);
    return () => clearTimeout(t);
  }, [key]);
  const phoneDigits = (q.phone ?? "").replace(/\D/g, "");
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q.email ?? "");
  const nameOk = (q.name ?? "").trim().length >= 3;
  const has = phoneDigits.length >= 10 || emailOk || nameOk;
  return useQuery({
    queryKey: ["duplicates", "check", q.name?.trim() ?? "", phoneDigits, emailOk ? q.email : "", q.exclude_id ?? null],
    queryFn: async () =>
      (await api.post<{ blocked: boolean; matches: DupMatch[] }>("/api/duplicates/check", {
        name: nameOk ? q.name : null,
        phone: phoneDigits.length >= 10 ? q.phone : null,
        email: emailOk ? q.email : null,
        exclude_id: q.exclude_id,
      })).data,
    enabled: enabled && has,
    staleTime: 30_000,
  });
}

export const useDupAttempts = (f: { status?: string; source?: string; days?: number }) =>
  useQuery({ queryKey: ["duplicates", "list", f], queryFn: async () => (await api.get<DupAttempt[]>("/api/duplicates", { params: f })).data });

export const useDupStats = (days = 30, enabled = true) =>
  useQuery({
    queryKey: ["duplicates", "stats", days],
    queryFn: async () => (await api.get<DupStats>("/api/duplicates/stats", { params: { days } })).data,
    refetchInterval: 2 * 60_000,
    refetchOnWindowFocus: false,
    enabled,
  });

function useAct(path: "request" | "approve" | "reject") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (b: { id: number; note?: string }) => (await api.post<{ status: DupStatus; lead_id?: number }>(`/api/duplicates/${b.id}/${path}`, { note: b.note })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["duplicates"] });
      if (path === "approve") qc.invalidateQueries({ queryKey: ["leads"] });
    },
  });
}
export const useRequestApproval = () => useAct("request");
export const useApproveDup = () => useAct("approve");
export const useRejectDup = () => useAct("reject");
