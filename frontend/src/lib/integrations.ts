/* Lead integrations: JustDial today; IndiaMART, Google Sheets, Meta Lead Ads, Shopify next. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type Provider = "justdial" | "indiamart" | "google_sheets" | "meta" | "shopify";
export type AssignMode = "round_robin" | "owner" | "unassigned";
export type EventStatus = "created" | "matched" | "skipped" | "failed";

export interface CatalogItem {
  provider: Provider;
  label: string;
  group: string;
  how: "push" | "pull";
  ready: boolean;
  blurb: string;
}

export interface Integration {
  id: number;
  provider: Provider;
  label: string;
  name: string;
  enabled: boolean;
  capture_path: string;
  capture_url: string | null;
  assign_mode: AssignMode;
  assign_user_ids: number[];
  owner_id: number | null;
  tags: string[];
  config: Record<string, unknown>;
  has_secret: Record<string, boolean>;
  leads_created: number;
  leads_24h: number;
  failed_24h: number;
  last_event_at: string | null;
  last_sync_at: string | null;
  last_try_at: string | null;
  next_sync_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_at: string;
}

export interface IntegrationEvent {
  id: number;
  external_id: string;
  status: EventStatus;
  lead_id: number | null;
  summary: string | null;
  error: string | null;
  payload: Record<string, unknown> | null;
  test: boolean;
  created_at: string;
}

export interface IntegrationInput {
  name?: string | null;
  enabled?: boolean;
  assign_mode?: AssignMode;
  assign_user_ids?: number[];
  owner_id?: number | null;
  tags?: string[];
  /** Secrets: a string replaces, "" removes, absent keeps. */
  config?: Record<string, string | string[] | boolean | null>;
}

export interface SyncResult {
  created: number;
  matched: number;
  duplicate: number;
  failed: number;
  skipped: number;
  fetched: number;
  baseline?: number; // sheet rows there before connecting, left out
  left?: number; // more to import next time
}

const STATIC = { staleTime: 60_000, refetchInterval: false as const, refetchOnWindowFocus: false };

export const useCatalog = () =>
  useQuery({ queryKey: ["integrations", "catalog"], queryFn: async () => (await api.get<CatalogItem[]>("/api/integrations/catalog")).data, staleTime: Infinity, refetchInterval: false });
export const useIntegrations = () =>
  useQuery({ queryKey: ["integrations", "list"], queryFn: async () => (await api.get<Integration[]>("/api/integrations")).data, refetchInterval: 30_000 });
export const useIntegration = (id: number) =>
  useQuery({ queryKey: ["integrations", "one", id], queryFn: async () => (await api.get<Integration>(`/api/integrations/${id}`)).data, ...STATIC, refetchInterval: 15_000 });
export const useIntegrationEvents = (id: number, status?: EventStatus) =>
  useQuery({
    queryKey: ["integrations", "events", id, status ?? "all"],
    queryFn: async () => (await api.get<IntegrationEvent[]>(`/api/integrations/${id}/events`, { params: { status_: status } })).data,
    refetchInterval: 15_000,
  });

export function useIntegrationMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    // Also after an error: a failed sync is saved on the connection, so the card should show it.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["integrations"] });
      qc.invalidateQueries({ queryKey: ["leads"] });
    },
  });
}

/** The full URL to paste into the source. Uses PUBLIC_API_URL from the server when set, else this site's own address. */
export const captureUrl = (i: Integration) => i.capture_url ?? `${window.location.origin}${i.capture_path}`;

export const EVENT_STATUS: Record<EventStatus, { label: string; cls: string }> = {
  created: { label: "New lead", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  matched: { label: "Existing lead", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
  skipped: { label: "Paused", cls: "bg-stone-100 text-stone-600 ring-stone-200" },
  failed: { label: "Failed", cls: "bg-rose-50 text-rose-700 ring-rose-200" },
};

/** The Google Apps Script a customer pastes into their sheet (Extensions → Apps Script). It keeps the sheet private:
 *  every minute (and on each Google Form answer) it posts new rows to the capture URL, remembering the last row sent. */
export function appsScript(url: string, tab: string, sendExisting: boolean): string {
  return `// Qorvex: new rows in this sheet become leads in Qorvex.
// 1. Extensions → Apps Script → delete what's there, paste this, click Save.
// 2. In the toolbar pick "setup" and click Run. Allow access when Google asks (it's your own script).
// That's it: new rows are sent every minute, Google Form answers at once.

const QORVEX_URL = ${JSON.stringify(url)};
const TAB = ${JSON.stringify(tab.trim())}; // tab name; empty = the first tab
const SEND_EXISTING = ${sendExisting ? "true" : "false"}; // also send rows already in the sheet when you run setup

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("sendNewRows").timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger("sendNewRows").forSpreadsheet(SpreadsheetApp.getActive()).onFormSubmit().create();
  const props = PropertiesService.getScriptProperties();
  props.setProperty("lastRow", String(SEND_EXISTING ? 1 : tab_().getLastRow()));
  sendNewRows();
}

function tab_() {
  const ss = SpreadsheetApp.getActive();
  const sh = TAB ? ss.getSheetByName(TAB) : ss.getSheets()[0];
  if (!sh) throw new Error("No tab named " + TAB);
  return sh;
}

function sendNewRows() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const sh = tab_();
    const last = sh.getLastRow();
    let done = Number(props.getProperty("lastRow") || 1);
    if (last <= done) return;
    const width = sh.getLastColumn();
    const headers = sh.getRange(1, 1, 1, width).getDisplayValues()[0];
    const rows = sh.getRange(done + 1, 1, last - done, width).getDisplayValues();
    for (let i = 0; i < rows.length; i++) {
      const rowNo = done + 1;
      const filled = rows[i].some(function (v) { return String(v).trim() !== ""; });
      const hasContact = rows[i].some(function (v) { return /@/.test(v) || String(v).replace(/\\D/g, "").length >= 10; });
      if (filled && !hasContact && rowNo === last) break; // still being typed: wait for the phone or email
      if (filled) {
        const body = { _sheet: sh.getName(), _row: rowNo };
        headers.forEach(function (h, c) { if (h) body[h] = rows[i][c]; });
        const res = UrlFetchApp.fetch(QORVEX_URL, { method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true });
        const code = res.getResponseCode();
        if (code === 404) throw new Error("Qorvex doesn't know this URL any more. Copy the new script from Qorvex.");
        if (code === 429 || code >= 500) break; // try again next minute
      }
      done = rowNo;
      props.setProperty("lastRow", String(done));
    }
  } finally {
    lock.releaseLock();
  }
}
`;
}
