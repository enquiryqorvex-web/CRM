/* AI Accounts: item & party masters, Order Taker, Approve Inbox, learning memory. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export interface AcctSettings {
  user_ids: number[];
  our_state: string;
  tally_company: string;
  sales_voucher_type: string;
  sales_ledger: string;
  cgst_ledger: string;
  sgst_ledger: string;
  igst_ledger: string;
  godown: string;
  rates_include_gst: boolean;
  confirm_to_dealer: boolean;
  wa_orders: boolean;
  wa_ack: boolean;
  confirm_template: string;
}
export interface AcctMeta { can_use: boolean; ai_ready: boolean; items?: number; parties?: number; settings?: AcctSettings }
export interface AcctItem {
  id: number; name: string; aliases: string[]; code: string | null; unit: string; rate: number | null; gst_rate: number; hsn: string | null;
  stock_qty: number | null; group: string | null; active: boolean; from_tally: boolean;
}
export interface AcctParty {
  id: number; name: string; kind: "customer" | "supplier"; phone: string | null; email: string | null; gstin: string | null; state: string | null;
  city: string | null; credit_limit: number | null; credit_days: number | null; outstanding: number; active: boolean; from_tally: boolean;
}
export interface LineOption { item_id: number; name: string; unit: string; rate: number | null; score: number }
export interface DraftLine {
  id: string; text: string; qty: number | null; unit: string | null; item_id: number | null; item_name: string | null; confidence: number; sure: boolean;
  learned: boolean; options: LineOption[]; rate: number | null; rate_set: boolean; gst_rate: number | null; amount: number; tax: number; issue: string | null;
}
export interface Flag { code: "party" | "credit" | "stock" | "duplicate" | "empty"; text: string }
export type DraftStatus = "needs_review" | "ready" | "approved" | "posting" | "posted" | "rejected" | "failed";
export interface Draft {
  id: number; code: string; status: DraftStatus; source: string; sender: string | null; created_at: string; party: AcctParty | null; party_text: string | null;
  party_confidence: number | null; subtotal: number; tax: number; total: number; confidence: number; flags: Flag[]; line_count: number; needs: number;
  gst_mode: "igst" | "cgst_sgst"; approved_at: string | null; tally_voucher_no: string | null; engine: string | null;
  tally_error: string | null; confirm_status: string | null;
}
export interface DraftFull extends Draft {
  raw_text: string; lines: DraftLine[]; narration: string | null; voucher_date: string | null; cgst: number; sgst: number; igst: number;
  reject_reason: string | null; error: string | null; posted_at: string | null; approved_by: string | null; created_by: string | null;
  history: { action: string; user: string | null; detail: Record<string, unknown> | null; at: string }[];
}
export interface AcctSummary {
  ready: number; needs_review: number; approved_today: number; approved_today_value: number; waiting_for_tally: number; tally_failed: number; in_tally_today: number; green_rate: number | null;
  orders_30d: number; learned: number;
}
export interface TallyStatus {
  connected: boolean; waiting: number; posting: number; failed: number;
  key_hint?: string; created_at?: string; last_seen_at?: string | null; online?: boolean; bridge_version?: string | null;
  tally_ok?: boolean; tally_error?: string | null; last_sync_at?: string | null; sync_requested?: boolean;
  last_sync?: { items?: SyncCounts | null; parties?: SyncCounts | null; pending?: string; error?: string | null } | null;
  recent?: { kind: string; status: string; error: string | null; at: string }[];
}
export interface SyncCounts { added: number; updated: number; removed: number }
export interface MemoryRow { id: number; phrase: string; item: string; party: string | null; uses: number; updated_at: string }

const K = ["accounts"];
const get = async <T,>(url: string, params?: object) => (await api.get<T>(url, { params })).data;

export const useAcctMeta = () => useQuery({ queryKey: [...K, "meta"], queryFn: () => get<AcctMeta>("/api/accounts/meta") });
export const useAcctSummary = (on = true) =>
  useQuery({ queryKey: [...K, "summary"], queryFn: () => get<AcctSummary>("/api/accounts/summary"), enabled: on, refetchInterval: 60_000 });
export const useDrafts = (view: "inbox" | "approved" | "rejected", on = true) =>
  useQuery({ queryKey: [...K, "drafts", view], queryFn: () => get<Draft[]>("/api/accounts/drafts", { view }), enabled: on, refetchInterval: view === "inbox" ? 30_000 : false });
export const useDraft = (id: number | null) =>
  useQuery({ queryKey: [...K, "draft", id], queryFn: () => get<DraftFull>(`/api/accounts/drafts/${id}`), enabled: id != null });
export const useAcctItems = (q = "", on = true) =>
  useQuery({ queryKey: [...K, "items", q], queryFn: () => get<AcctItem[]>("/api/accounts/items", { q: q || undefined, limit: 5000 }), enabled: on });
export const useAcctParties = (q = "", on = true) =>
  useQuery({ queryKey: [...K, "parties", q], queryFn: () => get<AcctParty[]>("/api/accounts/parties", { q: q || undefined, limit: 5000 }), enabled: on });
export const useTallyStatus = (fast = false) =>
  useQuery({ queryKey: [...K, "tally"], queryFn: () => get<TallyStatus>("/api/accounts/tally/status"), refetchInterval: fast ? 5_000 : 30_000 });
export const useAcctMemory = (on = true) => useQuery({ queryKey: [...K, "memory"], queryFn: () => get<MemoryRow[]>("/api/accounts/memory"), enabled: on });

export function useAcctAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ method, url, body }: { method: "post" | "put" | "patch" | "delete"; url: string; body?: unknown }) =>
      (await api.request({ method, url, data: body })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: K }),
  });
}

export async function downloadAcctTemplate(kind: "items" | "parties") {
  const r = await api.get(`/api/accounts/import/${kind}/template`, { responseType: "blob" });
  const url = URL.createObjectURL(r.data as Blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `qorvex-${kind}-template.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function downloadTallyBridge() {
  const r = await api.get("/api/accounts/tally/bridge-file", { responseType: "blob" });
  const url = URL.createObjectURL(r.data as Blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "Qorvex Tally Bridge.cmd";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const SOURCE_LABEL: Record<string, string> = { manual: "Pasted", whatsapp: "WhatsApp", email: "Email" };
export const ACTION_LABEL: Record<string, string> = { created: "AI prepared the entry", edited: "Corrected", approved: "Approved", rejected: "Rejected", posted: "Saved in Tally", failed: "Tally posting failed",
  tally_failed: "Tally turned it down", tally_retry: "Sent to Tally again", added_message: "Dealer added more on WhatsApp",
  confirm_sent: "Confirmation sent on WhatsApp", confirm_failed: "Confirmation not sent" };
