/* Email: mailbox settings (Google or SMTP), templates, preview, send to a lead, sent log, broadcasts. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type EmailCategory = "lead" | "meeting" | "invoice" | "agreement" | "hiring" | "general";

export interface EmailSettings {
  provider: "google" | "smtp";
  google_available: boolean;
  google_email: string;
  google_connected_at: string | null;
  broadcast_daily_limit: number;
  enabled: boolean;
  host: string;
  port: number;
  security: "starttls" | "ssl" | "none";
  username: string;
  from_email: string;
  from_name: string;
  reply_to: string;
  has_password: boolean;
  configured: boolean;
}

export interface EmailTemplate {
  key: string;
  name: string;
  category: EmailCategory;
  subject: string;
  body: string;
  enabled: boolean;
  builtin: boolean;
  edited: boolean;
  variables: { tag: string; label: string }[];
}

export interface EmailLog {
  id: number;
  lead_id: number | null;
  lead_name: string | null;
  template_key: string | null;
  to: string;
  cc: string | null;
  subject: string;
  attachments: string | null;
  status: "sent" | "failed";
  error: string | null;
  related_type: string | null;
  related_id: number | null;
  sent_by: string | null;
  created_at: string;
}

export const CATEGORY_LABEL: Record<EmailCategory, string> = {
  lead: "Leads & follow-up",
  meeting: "Meetings & site visits",
  invoice: "Invoices & payments",
  agreement: "Agreements (SLA)",
  hiring: "Hiring & interviews",
  general: "General",
};

const STATIC = { staleTime: 60_000, refetchInterval: false as const, refetchOnWindowFocus: false };

export const useEmailStatus = () =>
  useQuery({ queryKey: ["email", "status"], queryFn: async () => (await api.get<{ configured: boolean }>("/api/email/status")).data, ...STATIC });
export const useEmailSettings = (enabled = true) =>
  useQuery({ queryKey: ["email", "settings"], queryFn: async () => (await api.get<EmailSettings>("/api/email/settings")).data, enabled, ...STATIC });
export const useEmailTemplates = () =>
  useQuery({ queryKey: ["email", "templates"], queryFn: async () => (await api.get<EmailTemplate[]>("/api/email/templates")).data, ...STATIC });
export const useEmailLogs = (params: { lead_id?: number; status_?: "sent" | "failed" }) =>
  useQuery({ queryKey: ["email", "logs", params], queryFn: async () => (await api.get<EmailLog[]>("/api/email/logs", { params })).data, refetchInterval: 30_000 });

export function useEmailMutation<I, O = unknown>(fn: (input: I) => Promise<O>, alsoInvalidate: unknown[][] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["email"] });
      alsoInvalidate.forEach((k) => qc.invalidateQueries({ queryKey: k }));
    },
  });
}

export const previewEmail = async (body: { subject: string; body: string; lead_id?: number }) =>
  (await api.post<{ subject: string; html: string; sample: boolean }>("/api/email/preview", body)).data;

/* ------------------------------------------------------------------ broadcasts */
export type BroadcastStatus = "draft" | "scheduled" | "running" | "done" | "cancelled";

export interface BroadcastContact {
  email: string;
  name?: string | null;
  extra?: Record<string, string> | null;
}

export interface BroadcastAudience {
  mode: "leads" | "contacts";
  stages: string[];
  sources: string[];
  owner_ids: number[];
  cities: string[];
  lead_ids: number[];
  contacts: BroadcastContact[];
}

export interface BroadcastStats {
  total: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
  opened: number;
  unsubscribed: number;
}

export interface Broadcast {
  id: number;
  name: string;
  subject: string;
  body: string;
  template_key: string | null;
  audience: BroadcastAudience;
  track_opens: boolean;
  status: BroadcastStatus;
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  waiting_until: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  stats: BroadcastStats;
}

export interface AudienceSummary {
  count: number;
  no_email: number;
  invalid: number;
  duplicate: number;
  suppressed: number;
  sample: { email: string; name: string | null; lead_id: number | null }[];
}

export interface BroadcastRecipient {
  id: number;
  email: string;
  name: string | null;
  lead_id: number | null;
  status: "pending" | "sent" | "failed" | "skipped";
  error: string | null;
  sent_at: string | null;
  opened_at: string | null;
  open_count: number;
  unsubscribed_at: string | null;
}

export interface BroadcastDetail extends Broadcast {
  recipients: BroadcastRecipient[];
  audience_summary?: AudienceSummary;
}

export interface BroadcastMeta {
  configured: boolean;
  provider: "google" | "smtp";
  daily_limit: number;
  sent_24h: number;
  frees_at: string | null;
  per_minute: number;
  suppressed: number;
}

export interface Suppression {
  id: number;
  email: string;
  reason: "unsubscribed" | "manual";
  created_at: string;
}

export const EMPTY_AUDIENCE: BroadcastAudience = { mode: "leads", stages: [], sources: [], owner_ids: [], cities: [], lead_ids: [], contacts: [] };

const live = (d: Broadcast[] | Broadcast | undefined) =>
  (Array.isArray(d) ? d : d ? [d] : []).some((c) => c.status === "running" || c.status === "scheduled") ? 5_000 : false;

export const useBroadcastMeta = () =>
  useQuery({ queryKey: ["email", "broadcasts", "meta"], queryFn: async () => (await api.get<BroadcastMeta>("/api/email/broadcasts/meta")).data, refetchInterval: 10_000 });
export const useBroadcasts = () =>
  useQuery({
    queryKey: ["email", "broadcasts", "list"],
    queryFn: async () => (await api.get<Broadcast[]>("/api/email/broadcasts")).data,
    refetchInterval: (q) => live(q.state.data),
  });
export const useBroadcast = (id: number | null, show: string) =>
  useQuery({
    queryKey: ["email", "broadcasts", "one", id, show],
    queryFn: async () => (await api.get<BroadcastDetail>(`/api/email/broadcasts/${id}`, { params: { show } })).data,
    enabled: id != null,
    refetchInterval: (q) => live(q.state.data),
  });
export const useSuppressions = (q: string) =>
  useQuery({ queryKey: ["email", "suppressions", q], queryFn: async () => (await api.get<Suppression[]>("/api/email/broadcasts/suppressions/list", { params: { q } })).data });

export const audiencePreview = async (a: BroadcastAudience) => (await api.post<AudienceSummary>("/api/email/broadcasts/audience", a)).data;
export const broadcastPreview = async (b: { name: string; subject: string; body: string; audience: BroadcastAudience }) =>
  (await api.post<{ subject: string; html: string; as: string; sample: boolean }>("/api/email/broadcasts/preview", b)).data;
