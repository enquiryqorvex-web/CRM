import axios, { AxiosError } from "axios";
import { hasModule, MODULE_LABEL, moduleForApi } from "@/lib/modules";

export const TOKEN_KEY = "qorvex.token";

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export const api = axios.create({ baseURL: import.meta.env.VITE_API_URL ?? "" });

api.interceptors.request.use((config) => {
  // A module the owner switched off for this company: don't call it at all (the server would refuse anyway).
  const key = moduleForApi(config.url ?? "");
  if (!hasModule(key)) {
    return Promise.reject(Object.assign(new Error(`${MODULE_LABEL[key!]} is not part of your plan`), { config, moduleOff: key }));
  }
  const token = readToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (r) => r,
  (err: AxiosError) => {
    if (err.response?.status === 401 && !err.config?.url?.includes("/auth/login")) {
      try {
        localStorage.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
      if (location.pathname !== "/login") location.href = "/login";
    }
    return Promise.reject(err);
  },
);

export function errorMessage(err: unknown, fallback = "Something went wrong"): string {
  const e = err as AxiosError<{ detail?: unknown }>;
  const detail = e?.response?.data?.detail;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "message" in detail) return String((detail as { message: unknown }).message);
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg).replace(/^Value error, /, "");
  return fallback;
}

// ---------------------------------------------------------------- types
export type Role = "admin" | "manager" | "rep";
export type Stage = "new" | "contacted" | "interested" | "demo" | "negotiation" | "won" | "lost";
export type Outcome = "connected" | "no_answer" | "busy" | "callback" | "wrong_number" | "not_interested";
export type ActivityType = "call" | "note" | "whatsapp" | "email" | "stage_change" | "system";

export interface User {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
}
export interface Me extends User {
  org: { id: number; name: string; industry: string | null; timezone: string; wallet_balance: number; lead_field_defs: LeadFieldDef[]; enabled_modules: string[] };
}

/** An extra lead detail a business captures (Property Type, Course, Vehicle Model…). */
export interface LeadFieldDef {
  key: string;
  label: string;
  type: "text" | "number" | "date" | "select";
  options: string[];
}
export interface LeadFieldsSettings {
  industry: string | null;
  is_custom: boolean;
  fields: LeadFieldDef[];
  presets: Record<string, LeadFieldDef[]>;
}

export type Temperature = "hot" | "warm" | "cold";

export interface Lead {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  company: string | null;
  city: string | null;
  source: string | null;
  stage: Stage;
  deal_value: number;
  score: number;
  requirement: string | null;
  budget: string | null;
  temperature: Temperature | null;
  lost_reason: string | null;
  tags: string[];
  custom_fields: Record<string, string> | null;
  owner_id: number | null;
  owner_name: string | null;
  next_followup_at: string | null;
  expected_close_on: string | null; // YYYY-MM-DD, for the revenue forecast
  last_contacted_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface LeadPage {
  items: Lead[];
  total: number;
  page: number;
  page_size: number;
}

export interface Activity {
  id: number;
  lead_id: number;
  user_id: number | null;
  user_name: string | null;
  type: ActivityType;
  outcome: Outcome | null;
  duration_sec: number | null;
  content: string | null;
  created_at: string;
}

export interface Task {
  id: number;
  title: string;
  due_at: string;
  done: boolean;
  done_at: string | null;
  lead_id: number | null;
  lead_name: string | null;
  lead_phone: string | null;
  assignee_id: number;
  assignee_name: string | null;
}

export interface QueueItem {
  lead: Lead;
  reason: string;
  urgency: "overdue" | "today" | "new";
}

export interface ImportResult {
  created: number;
  duplicates: number;
  invalid: number;
  column_mapping: Record<string, string>;
  custom_columns: string[];
  errors: string[];
}

export interface Dashboard {
  kpis: {
    total_leads: number;
    open_leads: number;
    new_this_week: number;
    calls_today: number;
    connected_today: number;
    talk_time_today_min: number;
    followups_today: number;
    followups_overdue: number;
    pipeline_value: number;
    won_value_month: number;
    won_count_month: number;
    conversion_rate: number;
    going_cold: number;
  };
  funnel: { stage: Stage; count: number; value: number }[];
  calls_trend: { date: string; calls: number; connected: number }[];
  sources: { source: string; leads: number; won: number; won_value: number; conversion: number }[];
  lost_reasons: { reason: string; count: number }[];
  leaderboard: {
    user_id: number;
    name: string;
    calls_week: number;
    connected_week: number;
    talk_time_week_min: number;
    open_leads: number;
    won_month: number;
    won_value_month: number;
    overdue: number;
  }[];
  hot_leads: Lead[];
  going_cold: Lead[];
}

export interface LogActivityInput {
  type: ActivityType;
  outcome?: Outcome | null;
  duration_sec?: number | null;
  content?: string | null;
  new_stage?: Stage | null;
  lost_reason?: string | null;
  next_followup_at?: string | null;
}

// ---------------------------------------------------------------- AI Call Intelligence
export type CallStatus = "queued" | "transcribing" | "analyzing" | "ready" | "applied" | "failed";

export interface CallInsights {
  summary: string;
  call_outcome: Outcome;
  customer_language: string;
  interest_level: "hot" | "warm" | "cold" | "not_interested";
  sentiment: "positive" | "neutral" | "negative";
  requirement: string | null;
  budget: string | null;
  budget_value_inr: number | null;
  timeline: string | null;
  decision_makers: string | null;
  competitors: string[];
  objections: { objection: string; handled_well: boolean; suggested_response: string }[];
  customer_questions: string[];
  next_action: string;
  followup_at: string | null;
  followup_at_utc: string | null;
  followup_reason: string | null;
  suggested_stage: Stage | null;
  lost_reason: string | null;
  whatsapp_message: string;
  /** Lead fields the customer gave values for (key: name/email/company/city or "cf:<key>"). Older calls don't have it. */
  field_updates?: { field: string; value: string; evidence: string }[];
  scorecard: {
    asked_requirement: boolean;
    asked_budget: boolean;
    asked_timeline: boolean;
    handled_objections: boolean;
    set_next_step: boolean;
    score: number;
    strengths: string[];
    coaching_tips: string[];
  };
}

export interface CallAnalysis {
  id: number;
  lead_id: number;
  lead_name: string | null;
  user_id: number | null;
  user_name: string | null;
  status: CallStatus;
  source: "audio" | "transcript";
  original_filename: string | null;
  duration_sec: number | null;
  language: string | null;
  transcript: string | null;
  insights: CallInsights | null;
  error: string | null;
  stt_model: string | null;
  llm_model: string | null;
  has_audio: boolean;
  /** "phone" = synced by the Qorvex phone app after a SIM call. */
  origin: "upload" | "phone";
  call_at: string | null;
  direction: "outgoing" | "incoming" | null;
  created_at: string;
  applied_at: string | null;
}

export interface AIStatus {
  llm: { provider: string; model: string | null; configured: boolean; free_tier: boolean; hint: string | null };
  stt: { provider: string; model: string | null; loaded: boolean; device: string | null; configured: boolean };
  max_upload_mb: number;
  audio_extensions: string[];
}

export interface ApplyCallInput {
  apply_requirement?: boolean;
  apply_budget?: boolean;
  apply_deal_value: boolean;
  apply_stage: boolean;
  apply_followup: boolean;
  mark_hot?: boolean;
  temperature: Temperature | null;
  /** Rep-approved (possibly edited) values: name, email, company, city, requirement, budget or "cf:<key>". */
  field_values: Record<string, string>;
  followup_override: string | null;
  notes: string | null;
}

export const PROCESSING: CallStatus[] = ["queued", "transcribing", "analyzing"];

// ---------------------------------------------------------------- Saved AI output
export interface AIReportOut<T> {
  id: number;
  content: T;
  model: string | null;
  created_at: string;
}

// ---------------------------------------------------------------- Lead Research
export interface LeadBrief {
  snapshot: string;
  priority: "hot" | "warm" | "cold";
  priority_reason: string;
  fit_score: number;
  customer_needs: string[];
  buying_signals: string[];
  risks: string[];
  recommended_pitch: string;
  questions_to_ask: string[];
  next_best_action: string;
  company: {
    name: string | null;
    industry: string | null;
    what_they_do: string | null;
    services: string[];
    size_hint: string | null;
    location_hint: string | null;
  } | null;
  website: string | null;
}

export interface HealthList {
  count: number;
  items: Lead[];
}
export interface DataHealth {
  total_leads: number;
  leads_with_issues: number;
  avg_completeness: number;
  duplicates: { count: number; groups: { reason: string; leads: Lead[] }[] };
  invalid_contact: HealthList;
  unassigned: HealthList;
  missing_requirement: HealthList;
  missing_budget: HealthList;
  untouched: HealthList;
}

// ---------------------------------------------------------------- Copilot
export type CopilotLanguage = "tanglish" | "tamil" | "english" | "hindi";
export interface CopilotAnswer {
  what_customer_means: string;
  responses: { style: "empathise" | "value" | "question"; script: string; script_english: string }[];
  follow_up_question: string;
  avoid: string[];
  next_step: string;
}

// ---------------------------------------------------------------- Lost deals
export interface Bucket {
  label: string;
  count: number;
  value: number;
}
export interface LostDealInsights {
  headline: string;
  key_findings: string[];
  root_causes: { cause: string; evidence: string }[];
  actions: { action: string; owner: "owner" | "manager" | "sales team" | "marketing"; impact: "high" | "medium" | "low" }[];
  win_back_tip: string;
}
export interface LostDeals {
  days: number;
  lost_count: number;
  lost_value: number;
  won_count: number;
  loss_rate: number;
  avg_lost_value: number;
  by_reason: Bucket[];
  by_source: Bucket[];
  by_stage: Bucket[];
  by_owner: Bucket[];
  trend: { month: string; count: number; value: number }[];
  competitors: { label: string; count: number }[];
  objection_samples: string[];
  winback: (Lead & { lost_days_ago: number })[];
  insights: AIReportOut<LostDealInsights> | null;
}

// ---------------------------------------------------------------- Daily report
export interface DailyRow {
  user_id: number;
  name: string;
  calls: number;
  connected: number;
  talk_min: number;
  whatsapp: number;
  new_leads: number;
  stage_moves: number;
  won: number;
  won_value: number;
  lost: number;
  followups_done: number;
  followups_overdue: number;
  ai_calls: number;
  avg_call_score: number | null;
}
export interface DailySummary {
  headline: string;
  highlights: string[];
  concerns: string[];
  shoutout: string | null;
  tomorrow_focus: string[];
}
export interface DailyReport {
  date: string;
  is_today: boolean;
  scope: string;
  org: string;
  people: DailyRow[];
  total: Omit<DailyRow, "user_id" | "name"> & { connect_rate: number };
  summary: AIReportOut<DailySummary> | null;
}

/** Download the ready-to-fill Excel sheet for lead import (auth header needed, so not a plain link). */
export async function downloadLeadTemplate() {
  const r = await api.get<Blob>("/api/leads/import/template", { responseType: "blob" });
  const url = URL.createObjectURL(r.data);
  const a = document.createElement("a");
  a.href = url;
  a.download = "qorvex-leads-sample.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
