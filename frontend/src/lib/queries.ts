import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  PROCESSING,
  type Activity,
  type AIReportOut,
  type AIStatus,
  type ApplyCallInput,
  type CallAnalysis,
  type CopilotAnswer,
  type CopilotLanguage,
  type DailyReport,
  type DailySummary,
  type DataHealth,
  type LeadBrief,
  type LostDealInsights,
  type LostDeals,
  type Dashboard,
  type Lead,
  type LeadFieldDef,
  type LeadFieldsSettings,
  type LeadPage,
  type LogActivityInput,
  type QueueItem,
  type Stage,
  type Task,
  type User,
} from "./api";

export interface LeadFilters {
  q?: string;
  stage?: Stage[];
  owner_id?: number;
  source?: string;
  temperature?: string;
  sort?: string;
  page?: number;
  page_size?: number;
}

export const useLeads = (f: LeadFilters) =>
  useQuery({
    queryKey: ["leads", f],
    queryFn: async () => (await api.get<LeadPage>("/api/leads", { params: f, paramsSerializer: { indexes: null } })).data,
    placeholderData: keepPreviousData,
  });

export const useLead = (id: number) =>
  useQuery({ queryKey: ["lead", id], queryFn: async () => (await api.get<Lead>(`/api/leads/${id}`)).data });

export const useActivities = (id: number) =>
  useQuery({
    queryKey: ["activities", id],
    queryFn: async () => (await api.get<Activity[]>(`/api/leads/${id}/activities`)).data,
  });

export const useUsers = () =>
  useQuery({ queryKey: ["users"], queryFn: async () => (await api.get<User[]>("/api/users")).data, staleTime: 60_000 });

export const useSources = () =>
  useQuery({ queryKey: ["sources"], queryFn: async () => (await api.get<string[]>("/api/leads/sources")).data, staleTime: 60_000 });

export const useQueue = () =>
  useQuery({ queryKey: ["queue"], queryFn: async () => (await api.get<QueueItem[]>("/api/queue")).data });

export const useDashboard = () =>
  useQuery({ queryKey: ["dashboard"], queryFn: async () => (await api.get<Dashboard>("/api/dashboard")).data });

export const useTasks = (scope: string) =>
  useQuery({ queryKey: ["tasks", scope], queryFn: async () => (await api.get<Task[]>("/api/tasks", { params: { scope } })).data });

/** Anything that changes a lead affects lists, queue, dashboard and tasks. */
function useInvalidateAll() {
  const qc = useQueryClient();
  // Returned promise lets mutations wait for fresh data, so optimistic UI never flickers back.
  return (leadId?: number) =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["leads"] }),
      qc.invalidateQueries({ queryKey: ["queue"] }),
      qc.invalidateQueries({ queryKey: ["dashboard"] }),
      qc.invalidateQueries({ queryKey: ["tasks"] }),
      ...(leadId
        ? [qc.invalidateQueries({ queryKey: ["lead", leadId] }), qc.invalidateQueries({ queryKey: ["activities", leadId] })]
        : []),
    ]);
}

export function useUpdateLead() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number } & Partial<Lead> & { lost_reason?: string | null }) =>
      (await api.patch<Lead>(`/api/leads/${id}`, body)).data,
    onSuccess: (l) => invalidate(l.id),
  });
}

export function useCreateLead() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (body: Record<string, unknown>) => (await api.post<Lead>("/api/leads", body)).data,
    onSuccess: (l) => invalidate(l.id),
  });
}

export function useLogActivity(leadId: number) {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (body: LogActivityInput) => (await api.post<Activity>(`/api/leads/${leadId}/activities`, body)).data,
    onSuccess: () => invalidate(leadId),
  });
}

export function useUpdateTask() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; done?: boolean; due_at?: string }) =>
      (await api.patch<Task>(`/api/tasks/${id}`, body)).data,
    onSuccess: (t) => invalidate(t.lead_id ?? undefined),
  });
}

export function useCreateTask() {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (body: { title: string; due_at: string; lead_id?: number }) => (await api.post<Task>("/api/tasks", body)).data,
    onSuccess: (t) => invalidate(t.lead_id ?? undefined),
  });
}

// ---------------------------------------------------------------- AI Call Intelligence
const anyProcessing = (rows?: CallAnalysis[]) => !!rows?.some((c) => PROCESSING.includes(c.status));

export const useAIStatus = () =>
  useQuery({ queryKey: ["ai-status"], queryFn: async () => (await api.get<AIStatus>("/api/ai/status")).data, staleTime: 30_000 });

/** Polls every 2s while a call is being transcribed/analysed; otherwise every 30s so new recorded calls show up. */
export const useLeadCalls = (leadId: number) =>
  useQuery({
    queryKey: ["calls", "lead", leadId],
    queryFn: async () => (await api.get<CallAnalysis[]>(`/api/leads/${leadId}/calls`)).data,
    refetchInterval: (q) => (anyProcessing(q.state.data) ? 2000 : 30_000),
  });

export const useRecentCalls = () =>
  useQuery({
    queryKey: ["calls", "recent"],
    queryFn: async () => (await api.get<CallAnalysis[]>("/api/calls", { params: { limit: 100 } })).data,
    refetchInterval: (q) => (anyProcessing(q.state.data) ? 3000 : false),
  });

export function useUploadCall(leadId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { file?: File; transcript?: string; consent: boolean }) => {
      const fd = new FormData();
      if (input.file) fd.append("file", input.file);
      if (input.transcript) fd.append("transcript", input.transcript);
      fd.append("consent", String(input.consent));
      return (await api.post<CallAnalysis>(`/api/leads/${leadId}/calls`, fd)).data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["calls"] }),
  });
}

export function useRetryCall() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => (await api.post<CallAnalysis>(`/api/calls/${id}/retry`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["calls"] }),
  });
}

export function useDeleteCall() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => api.delete(`/api/calls/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["calls"] }),
  });
}

export function useApplyCall(leadId: number) {
  const invalidate = useInvalidateAll();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number } & ApplyCallInput) =>
      (await api.post<CallAnalysis>(`/api/calls/${id}/apply`, body)).data,
    onSuccess: () =>
      Promise.all([invalidate(leadId), qc.invalidateQueries({ queryKey: ["calls"] }), qc.invalidateQueries({ queryKey: ["phone-summary"] })]),
  });
}

// ---------------------------------------------------------------- Lead Research / Copilot / Reports
export const useLeadBrief = (leadId: number) =>
  useQuery({
    queryKey: ["brief", leadId],
    queryFn: async () =>
      (await api.get<{ brief: AIReportOut<LeadBrief> | null; suggested_website: string | null }>(`/api/leads/${leadId}/brief`)).data,
  });

export function useGenerateBrief(leadId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (website: string | null) =>
      (await api.post<{ brief: AIReportOut<LeadBrief>; suggested_website: string | null }>(`/api/leads/${leadId}/brief`, { website })).data,
    onSuccess: (d) => qc.setQueryData(["brief", leadId], d),
  });
}

export const useDataHealth = () =>
  useQuery({ queryKey: ["data-health"], queryFn: async () => (await api.get<DataHealth>("/api/research/health")).data });

export function useMergeLeads() {
  const invalidate = useInvalidateAll();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { primary_id: number; duplicate_ids: number[] }) => (await api.post<Lead>("/api/research/merge", body)).data,
    onSuccess: (l) => Promise.all([invalidate(l.id), qc.invalidateQueries({ queryKey: ["data-health"] })]),
  });
}

export const useCopilot = () =>
  useMutation({
    mutationFn: async (body: { message: string; lead_id?: number | null; language: CopilotLanguage }) =>
      (await api.post<CopilotAnswer>("/api/copilot", body)).data,
  });

export const useLostDeals = (days: number) =>
  useQuery({
    queryKey: ["lost-deals", days],
    queryFn: async () => (await api.get<LostDeals>("/api/reports/lost-deals", { params: { days } })).data,
  });

export function useGenerateLostInsights(days: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<AIReportOut<LostDealInsights>>("/api/reports/lost-deals/insights", null, { params: { days } })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lost-deals", days] }),
  });
}

export const useDailyReport = (date: string, userId: number | null) =>
  useQuery({
    queryKey: ["daily", date, userId],
    queryFn: async () =>
      (await api.get<DailyReport>("/api/reports/daily", { params: { date, user_id: userId ?? undefined } })).data,
  });

export function useGenerateDailySummary(date: string, userId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      (await api.post<AIReportOut<DailySummary>>("/api/reports/daily/summary", null, { params: { date, user_id: userId ?? undefined } })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["daily", date, userId] }),
  });
}

export function useLeadFields() {
  return useQuery({
    queryKey: ["lead-fields"],
    queryFn: async () => (await api.get<LeadFieldsSettings>("/api/settings/lead-fields")).data,
    staleTime: 60_000,
  });
}

export function useSaveLeadFields() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (fields: LeadFieldDef[] | null) =>
      (fields ? await api.put<LeadFieldsSettings>("/api/settings/lead-fields", fields) : await api.delete<LeadFieldsSettings>("/api/settings/lead-fields")).data,
    onSuccess: (d) => qc.setQueryData(["lead-fields"], d),
  });
}
