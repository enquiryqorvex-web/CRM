/* WhatsApp module: types + TanStack Query hooks for /api/whatsapp. Every page imports from here. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Stage } from "@/lib/api";

// ------------------------------------------------------------------ types
export type WaMode = "test" | "live";

export interface WaAccount {
  mode: WaMode;
  status: "not_connected" | "connected" | "error";
  status_detail: string | null;
  phone_number_id: string | null;
  waba_id: string | null;
  display_phone: string | null;
  verified_name: string | null;
  quality_rating: string | null;
  has_token: boolean;
  token_unreadable: boolean;
  has_app_secret: boolean;
  webhook_url: string;
  verify_token: string;
  last_webhook_at: string | null;
  api_key_hint: string | null;
  graph_version: string;
}

export interface WaConversation {
  id: number;
  wa_id: string;
  name: string | null;
  lead_id: number | null;
  lead_name: string | null;
  lead_stage: Stage | null;
  assigned_to: number | null;
  assignee_name: string | null;
  status: "open" | "closed";
  needs_human: boolean;
  bot_paused: boolean;
  opted_out: boolean;
  unread: number;
  last_message_at: string | null;
  last_inbound_at: string | null;
  last_preview: string | null;
  window_open: boolean;
  window_closes_at: string | null;
}

export type WaMsgStatus = "received" | "queued" | "sent" | "delivered" | "read" | "failed" | "draft";
export interface WaMessage {
  id: number;
  direction: "in" | "out";
  type: string;
  body: string | null;
  template_name: string | null;
  status: WaMsgStatus;
  error: string | null;
  sender: "customer" | "user" | "assistant" | "campaign" | "api" | "flow";
  user_name: string | null;
  created_at: string;
  voice: WaVoice | null;
  has_audio: boolean;
  /** Incoming photo / video / document that can be opened (fetchWaMedia) */
  has_media: boolean;
  media_mime: string | null;
}

/** The bot handed this chat to a person: who got the WhatsApp alert and what happened. */
export interface WaHandoff {
  id: number;
  reason: string;
  reason_label: string;
  purpose: string | null;
  user_id: number | null;
  user_name: string | null;
  status: "sent" | "failed" | "no_phone" | "no_template" | "off" | "pending";
  error: string | null;
  outcome: string | null;
  done_at: string | null;
  created_at: string;
}
export interface WaHandoffSetup {
  template: WaTemplate | null;
  app_url: string;
  app_url_fixed: boolean;
  business_phone: string | null;
  people: { id: number; name: string; role: string; phone: string | null; has_whatsapp_number: boolean }[];
}

/** Voice Note Intelligence result on an incoming voice note. */
export interface WaVoice {
  status: "processing" | "done" | "failed";
  error?: string | null;
  transcript?: string;
  duration?: number;
  engine?: string;
  summary?: string;
  language?: string;
  intent?: string;
  interest?: "hot" | "warm" | "cold" | "unknown";
  sentiment?: "positive" | "neutral" | "concerned" | "upset";
  captured?: { field: string; label: string; value: string }[];
  applied?: string[];
  next_step?: string;
  suggested_reply?: string;
  needs_human?: boolean;
  reason?: string;
}

export type InboxFilter = "all" | "unread" | "needs_human" | "mine" | "unassigned" | "closed";
export interface WaInbox {
  items: WaConversation[];
  counts: Record<"all" | "unread" | "needs_human" | "mine" | "unassigned", number>;
}

export interface WaAssistantCfg {
  assistant_enabled: boolean;
  assistant_name: string;
  business_info: string | null;
  assistant_language: "auto" | "english" | "tanglish" | "tamil" | "hindi";
  handoff_keywords: string[];
  welcome_message: string | null;
  system_prompt: string | null;
  auto_create_leads: boolean;
  auto_fill_leads: boolean;
  handoff_alerts: boolean;
  /** Bot replies before a person takes over (0 = no limit) */
  handoff_after: number;
  handoff_on_hot: boolean;
  handoff_message: string | null;
  /** AI Support: AI replies wait as drafts until staff approve them */
  approve_mode: boolean;
  /** A customer complaint opens a Support Desk ticket */
  auto_ticket: boolean;
  /** Dashboard: staff minutes one AI reply saves, and ₹ per staff hour */
  minutes_per_reply: number;
  staff_hourly_cost: number;
}

export interface WaAssistantReply {
  reply: string;
  needs_human: boolean;
  reason: string;
  interest: "hot" | "warm" | "cold" | "unknown";
  captured: { field: string; value: string }[];
}

export interface WaButton {
  type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "FLOW" | "OTP";
  text: string;
  url?: string;
  phone?: string;
  /** FLOW: the Flow's ID from WhatsApp Manager, and the first screen to open */
  flow_id?: string;
  navigate_screen?: string;
  /** QUICK_REPLY only, CRM-side: when tapped, start a Flow Templates chatbot flow, or let the AI assistant reply */
  action?: WaButtonAction | null;
  start_flow?: number | null;
}
export type WaButtonAction = "flow" | "ai";
export type WaCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";
export type WaTemplateStatus = "PENDING" | "APPROVED" | "REJECTED" | "PAUSED" | "DISABLED";
export interface WaTemplate {
  id: number;
  name: string;
  language: string;
  category: WaCategory;
  header: string | null;
  body: string;
  footer: string | null;
  buttons: WaButton[];
  examples: string[];
  status: WaTemplateStatus;
  reason: string | null;
  variables: number;
  updated_at: string;
}
export interface WaTemplateIn {
  name: string;
  language: string;
  category: WaCategory;
  header?: string | null;
  body: string;
  footer?: string | null;
  buttons: WaButton[];
  examples: string[];
  /** AUTHENTICATION (OTP) templates only */
  otp_button_text?: string;
  security_recommendation?: boolean;
  code_expiration_minutes?: number | null;
}

export interface WaContact {
  name: string | null;
  phone: string;
  /** other Excel columns (City, Offer…), usable as template values */
  extra: Record<string, string>;
}
export interface WaAudience {
  /** "contacts" = numbers typed in or uploaded from Excel; "leads" = CRM leads */
  mode: "leads" | "contacts";
  contacts: WaContact[];
  stages: Stage[];
  sources: string[];
  owner_ids: number[];
  cities: string[];
  lead_ids: number[];
}
/** One value per template variable: a lead field (name, first_name, city, custom field key…) or fixed text. */
export interface WaVar {
  source: "field" | "text";
  value: string;
  fallback?: string | null;
}
export type WaCampaignStatus = "draft" | "scheduled" | "running" | "done" | "cancelled";
export interface WaCampaign {
  id: number;
  name: string;
  template_id: number | null;
  template_name: string | null;
  audience: Partial<WaAudience>;
  variables: WaVar[];
  status: WaCampaignStatus;
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  stats: { total: number; pending: number; sent: number; delivered: number; read: number; replied: number; failed: number };
}
export interface WaAudiencePreview {
  will_send: number;
  matched: number;
  opted_out: number;
  invalid_phone: number;
  missing_values: number;
  sample: { name: string; phone: string; params: string[] }[];
}
export interface WaRecipient {
  name: string | null;
  wa_id: string;
  lead_id: number | null;
  status: "pending" | "sent" | "delivered" | "read" | "replied" | "failed";
  error: string | null;
  sent_at: string | null;
}

export interface WaExtraction {
  name: string;
  email: string;
  city: string;
  company: string;
  requirement: string;
  budget: string;
  interest: "hot" | "warm" | "cold" | "unknown";
  next_step: string;
  summary: string;
  custom: { field: string; value: string }[];
  model: string;
}
export interface WaParsedContact {
  name: string | null;
  phone: string;
  messages: number;
  first_seen: string | null;
  last_seen: string | null;
  sample: string | null;
  existing_lead_id: number | null;
}
export interface WaStats {
  mode: WaMode;
  connected: boolean;
  unread: number;
  needs_human: number;
  open_chats: number;
  sent_7d: number;
  received_7d: number;
  assistant_replies_7d: number;
}

/** Lead fields a campaign variable can pull from (custom lead fields are added by the page). */
export const VAR_FIELDS: { value: string; label: string }[] = [
  { value: "first_name", label: "First name" },
  { value: "name", label: "Full name" },
  { value: "city", label: "City" },
  { value: "company", label: "Company" },
  { value: "requirement", label: "Requirement" },
  { value: "budget", label: "Budget" },
  { value: "source", label: "Lead source" },
  { value: "company_name", label: "Your company name" },
];

export const LANGUAGES: { code: string; label: string }[] = [
  { code: "en", label: "English" },
  { code: "en_US", label: "English (US)" },
  { code: "ta", label: "Tamil" },
  { code: "hi", label: "Hindi" },
  { code: "te", label: "Telugu" },
  { code: "kn", label: "Kannada" },
  { code: "ml", label: "Malayalam" },
  { code: "mr", label: "Marathi" },
  { code: "bn", label: "Bengali" },
  { code: "gu", label: "Gujarati" },
];

/** Fill {{1}}, {{2}}… for previews. */
export function renderVars(text: string, params: string[]): string {
  return text.replace(/\{\{(\d+)\}\}/g, (m, n) => params[Number(n) - 1] || m);
}

export const waPhone = (wa_id: string) => (wa_id.startsWith("91") && wa_id.length === 12 ? `+91 ${wa_id.slice(2, 7)} ${wa_id.slice(7)}` : `+${wa_id}`);

// ------------------------------------------------------------------ hooks
const K = {
  account: ["wa", "account"],
  stats: ["wa", "stats"],
  inbox: (f: InboxFilter, q: string) => ["wa", "inbox", f, q],
  thread: (id: number) => ["wa", "thread", id],
  assistant: ["wa", "assistant"],
  templates: ["wa", "templates"],
  campaigns: ["wa", "campaigns"],
  recipients: (id: number, s: string) => ["wa", "recipients", id, s],
};

function useInvalidateWa() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["wa"] });
}

export function useWaAccount() {
  return useQuery({ queryKey: K.account, queryFn: async () => (await api.get<WaAccount>("/api/whatsapp/account")).data });
}
export function useSaveWaAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Partial<Pick<WaAccount, "mode" | "phone_number_id" | "waba_id">> & { access_token?: string; app_secret?: string }) =>
      (await api.put<WaAccount>("/api/whatsapp/account", body)).data,
    onSuccess: (d) => {
      qc.setQueryData(K.account, d);
      qc.invalidateQueries({ queryKey: K.stats });
    },
  });
}
export function useTestWaAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<WaAccount>("/api/whatsapp/account/test")).data,
    onSuccess: (d) => qc.setQueryData(K.account, d),
  });
}
export function useRotateVerifyToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<WaAccount>("/api/whatsapp/account/rotate-verify-token")).data,
    onSuccess: (d) => qc.setQueryData(K.account, d),
  });
}
export function useWaApiKey() {
  const qc = useQueryClient();
  return {
    create: useMutation({
      mutationFn: async () => (await api.post<{ api_key: string }>("/api/whatsapp/account/api-key")).data,
      onSuccess: () => qc.invalidateQueries({ queryKey: K.account }),
    }),
    revoke: useMutation({
      mutationFn: async () => api.delete("/api/whatsapp/account/api-key"),
      onSuccess: () => qc.invalidateQueries({ queryKey: K.account }),
    }),
  };
}

export function useWaStats() {
  return useQuery({ queryKey: K.stats, queryFn: async () => (await api.get<WaStats>("/api/whatsapp/stats")).data, refetchInterval: 15_000 });
}

export function useWaInbox(filter: InboxFilter, q: string) {
  return useQuery({
    queryKey: K.inbox(filter, q),
    queryFn: async () => (await api.get<WaInbox>("/api/whatsapp/conversations", { params: { filter, q: q || undefined } })).data,
    refetchInterval: 5_000,
    placeholderData: keepPreviousData,
  });
}
export function useWaThread(id: number | null) {
  return useQuery({
    queryKey: K.thread(id ?? 0),
    queryFn: async () =>
      (await api.get<{ conversation: WaConversation; messages: WaMessage[]; handoff: WaHandoff | null }>(`/api/whatsapp/conversations/${id}`)).data,
    enabled: !!id,
    refetchInterval: 4_000,
  });
}
export function useWaSend(convId: number) {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (text: string) => (await api.post<WaMessage>(`/api/whatsapp/conversations/${convId}/messages`, { text })).data,
    onSuccess: () => inv(),
  });
}
export function useWaSendTemplate(convId: number) {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { template_id: number; params: string[] }) => (await api.post<WaMessage>(`/api/whatsapp/conversations/${convId}/template`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useWaUpdateConv(convId: number) {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: Partial<Pick<WaConversation, "assigned_to" | "status" | "bot_paused" | "needs_human" | "name">>) =>
      (await api.patch<WaConversation>(`/api/whatsapp/conversations/${convId}`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useWaStart() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { lead_id?: number; phone?: string; name?: string }) => (await api.post<WaConversation>("/api/whatsapp/conversations/start", body)).data,
    onSuccess: () => inv(),
  });
}
export function useWaLeadFromConv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (convId: number) => (await api.post<WaConversation>(`/api/whatsapp/conversations/${convId}/lead`)).data,
    onSuccess: () => qc.invalidateQueries(),
  });
}
export function useWaSimulate() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { phone: string; name?: string; text: string }) => (await api.post<WaConversation>("/api/whatsapp/simulate", body)).data,
    onSuccess: () => inv(),
  });
}

export function useWaSimulateVoice() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { phone: string; name?: string; file: Blob; filename: string }) => {
      const fd = new FormData();
      fd.append("phone", body.phone);
      if (body.name) fd.append("name", body.name);
      fd.append("file", body.file, body.filename);
      return (await api.post<WaConversation>("/api/whatsapp/simulate/voice", fd)).data;
    },
    onSuccess: () => inv(),
  });
}
export function useWaApproveDraft() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async ({ id, text }: { id: number; text?: string }) => (await api.post<WaMessage>(`/api/whatsapp/messages/${id}/approve`, { text })).data,
    onSuccess: () => inv(),
  });
}
export function useWaDiscardDraft() {
  const inv = useInvalidateWa();
  return useMutation({ mutationFn: async (id: number) => api.delete(`/api/whatsapp/messages/${id}`), onSuccess: () => inv() });
}

export function useWaSimulateMedia() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { phone: string; name?: string; caption?: string; file: File }) => {
      const fd = new FormData();
      fd.append("phone", body.phone);
      if (body.name) fd.append("name", body.name);
      if (body.caption) fd.append("caption", body.caption);
      fd.append("file", body.file, body.file.name);
      return (await api.post<WaConversation>("/api/whatsapp/simulate/media", fd)).data;
    },
    onSuccess: () => inv(),
  });
}
/** A photo / video / document the customer sent, as an object URL (needs the auth header). */
export async function fetchWaMedia(msgId: number): Promise<string> {
  const r = await api.get<Blob>(`/api/whatsapp/messages/${msgId}/media`, { responseType: "blob" });
  return URL.createObjectURL(r.data);
}

export function useWaHandoffSetup() {
  return useQuery({
    queryKey: ["wa", "handoff-setup"],
    queryFn: async () => (await api.get<WaHandoffSetup>("/api/whatsapp/handoff/setup", { params: { app_url: window.location.origin } })).data,
  });
}
export function useCreateWaHandoffTemplate() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async () => (await api.post<WaTemplate>("/api/whatsapp/handoff/template", { app_url: window.location.origin })).data,
    onSuccess: () => inv(),
  });
}
export function useTestWaHandoff() {
  return useMutation({ mutationFn: async () => (await api.post<WaHandoff>("/api/whatsapp/handoff/test")).data });
}

export function useWaVoiceRetry() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (msgId: number) => (await api.post<WaMessage>(`/api/whatsapp/messages/${msgId}/voice`)).data,
    onSuccess: () => inv(),
  });
}
/** The voice note audio as an object URL (needs the auth header, so it can't be a plain <audio src>). */
export async function fetchWaVoiceAudio(msgId: number): Promise<string> {
  const r = await api.get<Blob>(`/api/whatsapp/messages/${msgId}/audio`, { responseType: "blob" });
  return URL.createObjectURL(r.data);
}

export function useWaAssistant() {
  return useQuery({ queryKey: K.assistant, queryFn: async () => (await api.get<WaAssistantCfg>("/api/whatsapp/assistant")).data });
}
export function useSaveWaAssistant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: WaAssistantCfg) => (await api.put<WaAssistantCfg>("/api/whatsapp/assistant", body)).data,
    onSuccess: (d) => qc.setQueryData(K.assistant, d),
  });
}
export function useWaFullPrompt() {
  return useMutation({
    mutationFn: async (body: WaAssistantCfg) => (await api.post<{ prompt: string }>("/api/whatsapp/assistant/prompt", body)).data.prompt,
  });
}
export function useTryWaAssistant() {
  return useMutation({
    mutationFn: async (body: { messages: { role: "customer" | "business"; text: string }[]; config?: WaAssistantCfg }) =>
      (await api.post<WaAssistantReply>("/api/whatsapp/assistant/try", body)).data,
  });
}

export function useWaTemplates() {
  return useQuery({ queryKey: K.templates, queryFn: async () => (await api.get<WaTemplate[]>("/api/whatsapp/templates")).data });
}
export function useCreateWaTemplate() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: WaTemplateIn) => (await api.post<WaTemplate>("/api/whatsapp/templates", body)).data,
    onSuccess: () => inv(),
  });
}
export function useSyncWaTemplates() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<WaTemplate[]>("/api/whatsapp/templates/sync")).data,
    onSuccess: (d) => qc.setQueryData(K.templates, d),
  });
}
/** What each quick reply button does when tapped. CRM-only, so approved templates change instantly. */
export function useSetWaTemplateActions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, buttons }: { id: number; buttons: { action: WaButtonAction | null; start_flow: number | null }[] }) =>
      (await api.put<WaTemplate>(`/api/whatsapp/templates/${id}/actions`, { buttons })).data,
    onSuccess: (t) => qc.setQueryData<WaTemplate[]>(K.templates, (old) => old?.map((x) => (x.id === t.id ? t : x))),
  });
}
export function useDeleteWaTemplate() {
  const inv = useInvalidateWa();
  return useMutation({ mutationFn: async (id: number) => api.delete(`/api/whatsapp/templates/${id}`), onSuccess: () => inv() });
}

export function useWaCampaigns() {
  return useQuery({
    queryKey: K.campaigns,
    queryFn: async () => (await api.get<WaCampaign[]>("/api/whatsapp/campaigns")).data,
    // Poll while something is sending or scheduled.
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "running" || c.status === "scheduled") ? 3_000 : false),
  });
}
export function useWaAudiencePreview() {
  return useMutation({
    mutationFn: async (body: { audience: Partial<WaAudience>; variables: WaVar[] }) =>
      (await api.post<WaAudiencePreview>("/api/whatsapp/campaigns/preview", body)).data,
  });
}
export function useCreateWaCampaign() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { name: string; template_id: number; audience: Partial<WaAudience>; variables: WaVar[]; scheduled_at?: string | null; launch: boolean }) =>
      (await api.post<WaCampaign>("/api/whatsapp/campaigns", body)).data,
    onSuccess: () => inv(),
  });
}
export function useWaCampaignAction() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async ({ id, action, scheduled_at }: { id: number; action: "launch" | "cancel" | "delete"; scheduled_at?: string | null }) =>
      action === "delete"
        ? api.delete(`/api/whatsapp/campaigns/${id}`)
        : (await api.post<WaCampaign>(`/api/whatsapp/campaigns/${id}/${action}`, action === "launch" ? { scheduled_at: scheduled_at ?? null } : undefined)).data,
    onSuccess: () => inv(),
  });
}
export function useWaRecipients(id: number | null, status = "") {
  return useQuery({
    queryKey: K.recipients(id ?? 0, status),
    queryFn: async () => (await api.get<WaRecipient[]>(`/api/whatsapp/campaigns/${id}/recipients`, { params: { status: status || undefined } })).data,
    enabled: !!id,
    refetchInterval: 5_000,
  });
}

export function useWaExtract() {
  return useMutation({ mutationFn: async (convId: number) => (await api.post<WaExtraction>(`/api/whatsapp/tools/extract/${convId}`)).data });
}
export function useWaApplyExtract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ convId, ...body }: { convId: number; values: Record<string, string>; overwrite?: boolean; note?: string }) =>
      (await api.post<{ lead_id: number; changed: string[] }>(`/api/whatsapp/tools/extract/${convId}/apply`, body)).data,
    onSuccess: () => qc.invalidateQueries(),
  });
}
export function useWaParse() {
  return useMutation({
    mutationFn: async ({ file, text }: { file?: File; text?: string }) => {
      const fd = new FormData();
      if (file) fd.append("file", file);
      else fd.append("text", text ?? "");
      return (await api.post<{ contacts: WaParsedContact[]; lines: number }>("/api/whatsapp/tools/parse", fd)).data;
    },
  });
}
export interface WaContactsParsed {
  contacts: WaContact[];
  columns: string[];
  invalid: number;
  duplicates: number;
}
export function useWaParseCampaignContacts() {
  return useMutation({
    mutationFn: async ({ file, text }: { file?: File; text?: string }) => {
      const fd = new FormData();
      if (file) fd.append("file", file);
      else fd.append("text", text ?? "");
      return (await api.post<WaContactsParsed>("/api/whatsapp/campaigns/contacts/parse", fd)).data;
    },
  });
}
export async function downloadCampaignSample() {
  const r = await api.get<Blob>("/api/whatsapp/campaigns/contacts/sample", { responseType: "blob" });
  const url = URL.createObjectURL(r.data);
  const a = document.createElement("a");
  a.href = url;
  a.download = "campaign-numbers-sample.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function useWaImportContacts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { contacts: { name?: string | null; phone: string; note?: string | null }[]; source: string; assign_to_me: boolean }) =>
      (await api.post<{ created: number; duplicates: number; invalid: number }>("/api/whatsapp/tools/import", body)).data,
    onSuccess: () => qc.invalidateQueries(),
  });
}

/** Download a CSV through the authenticated client. */
export async function downloadWaExport(kind: "contacts" | "messages") {
  const r = await api.get<Blob>("/api/whatsapp/tools/export", { params: { kind }, responseType: "blob" });
  const url = URL.createObjectURL(r.data);
  const a = document.createElement("a");
  a.href = url;
  a.download = `whatsapp-${kind}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------------ flow templates (chatbot flows)
/** start = trigger node (first message), message = text + reply options, question = saves the answer into a lead field,
 *  handoff = passes the chat to a person, end = closes the flow, fallback = sent when a reply matches no option. */
export type FlowNodeType = "start" | "message" | "question" | "handoff" | "end" | "fallback";
export interface FlowOption {
  id: string;
  label: string; // max 24 chars (WhatsApp shows 20 on a button)
  next: string | null; // node id
}
export interface FlowNode {
  id: string;
  type: FlowNodeType;
  title: string;
  text: string;
  options: FlowOption[]; // message / start only, max 10
  next: string | null; // where to go when there are no options (message/start) or after the answer (question)
  save_to: string | null; // question only: lead field key (name, email, city, budget, requirement, company, or a custom field key)
  x: number;
  y: number;
}
export type FlowStatus = "live" | "standby";
export const FLOW_CATEGORIES = ["Customer Support", "Lead Generation", "Appointment Booking", "Sales", "Survey", "Onboarding", "Education", "Other"] as const;
export interface WaFlowIn {
  name: string;
  description: string | null;
  category: string;
  status: FlowStatus;
  keywords: string[];
  nodes: FlowNode[];
}
export interface WaFlow extends WaFlowIn {
  id: number;
  runs: number; // times started
  completed: number; // reached an end / handoff
  active: number; // chats inside this flow right now
  updated_at: string;
}
/** Built-in starter flows ("Master templates"): copy one to make your own. */
export interface WaFlowMaster extends WaFlowIn {
  key: string;
}
export interface WaFlowTestOut {
  replies: { text: string; options: string[] }[];
  node_id: string | null; // waiting here for the customer's reply; null = flow ended
  ended: boolean;
  effects: string[]; // e.g. "Saved city = Chennai", "Handed over to the team"
}

const FK = { list: ["wa", "flows"], one: (id: number) => ["wa", "flows", id], masters: ["wa", "flow-masters"] };
export function useWaFlows() {
  return useQuery({ queryKey: FK.list, queryFn: async () => (await api.get<WaFlow[]>("/api/whatsapp/flows")).data });
}
export function useWaFlowMasters() {
  return useQuery({
    queryKey: FK.masters,
    queryFn: async () => (await api.get<WaFlowMaster[]>("/api/whatsapp/flows/masters")).data,
    staleTime: Infinity,
    refetchInterval: false,
  });
}
export function useWaFlow(id: number | null) {
  return useQuery({
    queryKey: FK.one(id ?? 0),
    queryFn: async () => (await api.get<WaFlow>(`/api/whatsapp/flows/${id}`)).data,
    enabled: !!id,
    refetchInterval: false, // the editor keeps its own copy while you edit
  });
}
export function useSaveWaFlow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, body }: { id: number | null; body: WaFlowIn }) =>
      (id ? await api.put<WaFlow>(`/api/whatsapp/flows/${id}`, body) : await api.post<WaFlow>("/api/whatsapp/flows", body)).data,
    onSuccess: (d) => {
      qc.setQueryData(FK.one(d.id), d);
      qc.invalidateQueries({ queryKey: FK.list });
    },
  });
}
export function useWaFlowAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, action, status }: { id: number; action: "status" | "duplicate" | "delete"; status?: FlowStatus }) => {
      if (action === "delete") return void (await api.delete(`/api/whatsapp/flows/${id}`));
      if (action === "duplicate") return (await api.post<WaFlow>(`/api/whatsapp/flows/${id}/duplicate`)).data;
      return (await api.post<WaFlow>(`/api/whatsapp/flows/${id}/status`, { status })).data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: FK.list }),
  });
}
export function useTestWaFlow() {
  return useMutation({
    mutationFn: async (body: { nodes: FlowNode[]; node_id: string | null; text: string }) =>
      (await api.post<WaFlowTestOut>("/api/whatsapp/flows/test", body)).data,
  });
}
export function useGenerateWaFlow() {
  return useMutation({
    mutationFn: async (description: string) => (await api.post<WaFlowIn>("/api/whatsapp/flows/generate", { description })).data,
  });
}

/** Flow as JSON (for copying / pasting / sharing). Positions are kept so the canvas looks the same after import. */
export function flowToJson(f: Pick<WaFlowIn, "name" | "description" | "category" | "keywords" | "nodes">): string {
  const nodes = f.nodes.map(({ id, type, title, text, options, next, save_to, x, y }) => ({
    id,
    type,
    title,
    text,
    ...(options.length ? { options: options.map(({ label, next }) => ({ label, next })) } : {}),
    ...(next ? { next } : {}),
    ...(save_to ? { save_to } : {}),
    x: Math.round(x),
    y: Math.round(y),
  }));
  return JSON.stringify({ name: f.name, description: f.description, category: f.category, keywords: f.keywords, nodes }, null, 2);
}

/** A small hand-written example of the JSON format (shown in the import box). */
export const FLOW_JSON_SAMPLE = `{
  "name": "Site visit bot",
  "category": "Lead Generation",
  "keywords": ["hi", "visit"],
  "fallback": "Sorry, please tap one of the options.",
  "nodes": [
    { "id": "start", "type": "start", "text": "Hi! Do you want to book a site visit?",
      "options": [ { "label": "Yes, book", "next": "ask_name" }, { "label": "Talk to a person", "next": "team" } ] },
    { "id": "ask_name", "type": "question", "text": "Your name please?", "save_to": "name", "next": "ask_city" },
    { "id": "ask_city", "type": "question", "text": "Which city?", "save_to": "city", "next": "team" },
    { "id": "team", "type": "handoff", "text": "Thanks! Our team will call you shortly." }
  ]
}`;

export function useWaFlowFromJson() {
  return useMutation({
    mutationFn: async (json_text: string) => (await api.post<WaFlowIn>("/api/whatsapp/flows/from-json", { json_text })).data,
  });
}

// ------------------------------------------------------------------ contacts (everyone you message or who messages you)
export interface WaContactRow {
  id: number;
  name: string | null;
  wa_id: string;
  email: string | null;
  tags: string[];
  notes: string | null;
  lead_id: number | null;
  lead_name: string | null;
  lead_stage: Stage | null;
  assignee_name: string | null;
  opted_out: boolean;
  /** How they came in: Messaged you | You messaged | Broadcast | API | Added */
  source: string;
  messages: number;
  last_message_at: string | null;
  last_preview: string | null;
  created_at: string;
}
export type WaContactShow = "all" | "leads" | "not_leads" | "opted_out" | "never_messaged";
export function useWaContacts(p: { q?: string; tag?: string; show: WaContactShow; offset: number }) {
  return useQuery({
    queryKey: ["wa", "contacts", p],
    queryFn: async () =>
      (await api.get<{ items: WaContactRow[]; total: number; tags: string[] }>("/api/whatsapp/contacts", {
        params: { q: p.q || undefined, tag: p.tag || undefined, show: p.show, offset: p.offset, limit: 50 },
      })).data,
    placeholderData: keepPreviousData,
  });
}
export function useAddWaContact() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { name?: string; phone: string; email?: string; tags: string[]; notes?: string }) =>
      (await api.post<WaContactRow>("/api/whatsapp/contacts", body)).data,
    onSuccess: () => inv(),
  });
}
export function useEditWaContact() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; name?: string | null; email?: string | null; tags?: string[]; notes?: string | null; opted_out?: boolean }) =>
      (await api.patch<WaContactRow>(`/api/whatsapp/contacts/${id}`, body)).data,
    onSuccess: () => inv(),
  });
}
export function useDeleteWaContact() {
  const inv = useInvalidateWa();
  return useMutation({ mutationFn: async (id: number) => api.delete(`/api/whatsapp/contacts/${id}`), onSuccess: () => inv() });
}
export function useImportWaContacts() {
  const inv = useInvalidateWa();
  return useMutation({
    mutationFn: async (body: { contacts: { name?: string | null; phone: string }[]; tags: string[] }) =>
      (await api.post<{ added: number; updated: number; invalid: number }>("/api/whatsapp/contacts/import", body)).data,
    onSuccess: () => inv(),
  });
}
