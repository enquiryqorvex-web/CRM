/* Email: mailbox settings, templates, preview, send to a lead, sent log. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type EmailCategory = "lead" | "meeting" | "invoice" | "agreement" | "general";

export interface EmailSettings {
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
