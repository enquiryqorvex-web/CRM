/* Support tickets & requests: CRM side (api) and Qorvex owner side (ownerApi). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AxiosInstance } from "axios";
import { api } from "./api";
import { ownerApi } from "./owner";

export type TicketType = "support" | "request";
export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export type TicketFilter = TicketStatus | "active" | "overdue";

export interface Person {
  id: number;
  name: string;
}

export interface Ticket {
  id: number;
  number: number;
  type: TicketType;
  category: string;
  category_label: string;
  subject: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  created_by: Person | null;
  assignee: Person | null;
  lead: Person | null;
  due_at: string;
  overdue: boolean;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
  reply_count: number;
  attachment_count: number;
  rating: number | null;
  feedback: string | null;
  rated_at: string | null;
  org_id: number;
  org_name: string | null;
}

export interface TicketReply {
  id: number;
  author: string;
  from_support: boolean;
  mine: boolean;
  message: string;
  is_internal: boolean;
  created_at: string;
}

export interface TicketAttachment {
  id: number;
  filename: string;
  content_type: string;
  size: number;
  uploaded_by: string;
  from_support: boolean;
  mine: boolean;
  can_delete: boolean;
  created_at: string;
}

export interface TicketDetail extends Ticket {
  replies: TicketReply[];
  attachments: TicketAttachment[];
  allowed?: { statuses: TicketStatus[]; manage: boolean; internal: boolean; attach: boolean; rate: boolean };
}

/** Same list as the backend (FILE_TYPES). */
export const ATTACH_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.mp4,.webm";
export const ATTACH_MAX_MB = 10;

export interface TicketStats {
  open: number;
  in_progress: number;
  resolved: number;
  closed: number;
  overdue: number;
  attention: number;
  rated: number;
  avg_rating: number | null;
}

export interface TicketMeta {
  categories: Record<TicketType, { key: string; label: string }[]>;
  sla_hours: Record<TicketPriority, number>;
}

export interface TicketQuery {
  type?: TicketType;
  status_?: TicketFilter;
  scope?: "all" | "mine" | "assigned";
  q?: string;
  org_id?: number;
}

export const STATUS_LABEL: Record<TicketStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
};
export const STATUS_TONE: Record<TicketStatus, string> = {
  open: "bg-sky-50 text-sky-700 ring-sky-200",
  in_progress: "bg-amber-50 text-amber-700 ring-amber-200",
  resolved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  closed: "bg-stone-100 text-stone-600 ring-stone-200",
};
export const PRIORITY_LABEL: Record<TicketPriority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
export const PRIORITY_TONE: Record<TicketPriority, string> = {
  low: "text-stone-500",
  medium: "text-sky-700",
  high: "text-orange-600",
  urgent: "text-rose-600",
};

const clean = (q: TicketQuery) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== ""));

// ---------------------------------------------------------------- CRM
export const useTicketMeta = () =>
  useQuery({
    queryKey: ["tickets", "meta"],
    queryFn: async () => (await api.get<TicketMeta>("/api/tickets/meta")).data,
    staleTime: Infinity,
    refetchInterval: false,
  });

export const useTicketStats = () =>
  useQuery({
    queryKey: ["tickets", "stats"],
    queryFn: async () => (await api.get<TicketStats>("/api/tickets/stats")).data,
    refetchInterval: 60_000,
  });

export const useTickets = (q: TicketQuery) =>
  useQuery({
    queryKey: ["tickets", "list", q],
    queryFn: async () => (await api.get<Ticket[]>("/api/tickets", { params: clean(q) })).data,
    refetchInterval: 30_000,
  });

/** Works for both sides: pass ownerApi + "/api/owner/tickets" for the owner portal. */
export const useTicket = (id: number | null, side: "crm" | "owner" = "crm") =>
  useQuery({
    queryKey: [side === "crm" ? "tickets" : "owner-tickets", "one", id],
    queryFn: async () => (await client(side).get<TicketDetail>(`${base(side)}/${id}`)).data,
    enabled: id != null,
    refetchInterval: 20_000,
  });

const client = (side: "crm" | "owner"): AxiosInstance => (side === "crm" ? api : ownerApi);
const base = (side: "crm" | "owner") => (side === "crm" ? "/api/tickets" : "/api/owner/tickets");

export function useCreateTicket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { type: TicketType; category: string; subject: string; description: string; priority: TicketPriority; lead_id?: number }) =>
      (await api.post<TicketDetail>("/api/tickets", body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tickets"] }),
  });
}

export function useUpdateTicket(id: number, side: "crm" | "owner" = "crm") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { status?: TicketStatus; priority?: TicketPriority; assignee_id?: number; unassign?: boolean }) =>
      (await client(side).patch<TicketDetail>(`${base(side)}/${id}`, body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [side === "crm" ? "tickets" : "owner-tickets"] }),
  });
}

export function useReplyTicket(id: number, side: "crm" | "owner" = "crm") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { message: string; is_internal: boolean }) =>
      (await client(side).post<TicketDetail>(`${base(side)}/${id}/replies`, body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [side === "crm" ? "tickets" : "owner-tickets"] }),
  });
}

// ---------------------------------------------------------------- owner portal
export const useOwnerTickets = (q: TicketQuery, enabled = true) =>
  useQuery({
    enabled,
    queryKey: ["owner-tickets", "list", q],
    queryFn: async () => (await ownerApi.get<Ticket[]>("/api/owner/tickets", { params: clean(q) })).data,
    refetchInterval: 30_000,
  });

// ---------------------------------------------------------------- files & feedback (both sides)
const listKey = (side: "crm" | "owner") => (side === "crm" ? "tickets" : "owner-tickets");

export function useAttachFile(id: number, side: "crm" | "owner" = "crm") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return (await client(side).post<TicketDetail>(`${base(side)}/${id}/attachments`, form)).data;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [listKey(side)] }),
  });
}

export function useDeleteAttachment(id: number, side: "crm" | "owner" = "crm") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (attachmentId: number) =>
      (await client(side).delete<TicketDetail>(`${base(side)}/${id}/attachments/${attachmentId}`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [listKey(side)] }),
  });
}

export function useTicketFeedback(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { rating: number; comment?: string }) => (await api.post<TicketDetail>(`/api/tickets/${id}/feedback`, body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tickets"] }),
  });
}

/** Fetch a file with the signed-in token (a plain link can't send it). */
export async function fetchAttachment(side: "crm" | "owner", ticketId: number, attachmentId: number): Promise<Blob> {
  try {
    return (await client(side).get<Blob>(`${base(side)}/${ticketId}/attachments/${attachmentId}`, { responseType: "blob" })).data;
  } catch (err) {
    // Error bodies come back as a Blob too; turn them into the usual { detail } so errorMessage() works.
    const res = (err as { response?: { data?: unknown } }).response;
    if (res?.data instanceof Blob) {
      try {
        res.data = JSON.parse(await res.data.text());
      } catch {
        /* not JSON: keep the generic message */
      }
    }
    throw err;
  }
}

export const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
