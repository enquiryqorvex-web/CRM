/* Phone calls reported by the call source (cloud telephony): call log, unmatched inbox, review counts. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CallAnalysis } from "./api";

export type PhoneCallStatus = "analysing" | "unmatched" | "logged" | "discarded";
export type PhoneDirection = "outgoing" | "incoming" | "missed" | "rejected";

export interface PhoneCall {
  id: number;
  user_id: number;
  user_name: string | null;
  phone: string | null;
  phone_raw: string;
  direction: PhoneDirection;
  started_at: string;
  duration_sec: number;
  status: PhoneCallStatus;
  note: string | null;
  lead_id: number | null;
  lead_name: string | null;
  call_analysis_id: number | null;
  has_audio: boolean;
}

export interface PhoneSummary {
  unmatched: number;
  to_review: number;
}

export const DIRECTION_LABEL: Record<PhoneDirection, string> = {
  outgoing: "Outgoing",
  incoming: "Incoming",
  missed: "Missed",
  rejected: "Rejected",
};

/** Badge counts for the sidebar: AI suggestions waiting for review + recordings with no lead yet. */
export const usePhoneSummary = () =>
  useQuery({
    queryKey: ["phone-summary"],
    queryFn: async () => (await api.get<PhoneSummary>("/api/phone-calls/summary")).data,
    refetchInterval: 60_000,
  });

export const usePhoneCalls = (status?: PhoneCallStatus) =>
  useQuery({
    queryKey: ["phone-calls", status ?? "all"],
    queryFn: async () => (await api.get<PhoneCall[]>("/api/phone-calls", { params: { status, limit: 300 } })).data,
    refetchInterval: 60_000,
  });


function useRefresh() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ["phone-calls", "phone-summary", "calls", "leads", "dashboard", "queue"].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

export function useLinkPhoneCall() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, lead_id }: { id: number; lead_id: number }) =>
      (await api.post<CallAnalysis>(`/api/phone-calls/${id}/link`, { lead_id })).data,
    onSuccess: refresh,
  });
}

export function useCreateLeadFromCall() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: number; name: string; city?: string; requirement?: string }) =>
      (await api.post<CallAnalysis>(`/api/phone-calls/${id}/create-lead`, body)).data,
    onSuccess: refresh,
  });
}

export function useDiscardPhoneCall() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (id: number) => (await api.post<PhoneCall>(`/api/phone-calls/${id}/discard`)).data,
    onSuccess: refresh,
  });
}

/* ---------------------------------------------------------------- calling from the CRM */

export interface TelephonyStatus {
  provider: string;
  enabled: boolean;
  /** Local demo: no real call; the customer is a recorded voice. */
  demo: boolean;
}

export const useTelephonyStatus = () =>
  useQuery({
    queryKey: ["telephony-status"],
    queryFn: async () => (await api.get<TelephonyStatus>("/api/telephony/status")).data,
    staleTime: 5 * 60_000,
    refetchInterval: false, // server setting; no need for the app-wide 5 s polling
    refetchOnWindowFocus: false,
  });

export type CallMode = "off" | "demo";

export const useCallSettings = () =>
  useQuery({
    queryKey: ["call-settings"],
    queryFn: async () => (await api.get<{ mode: CallMode }>("/api/telephony/settings")).data,
    refetchInterval: false,
  });

/** Admin: turn calling from the CRM on/off for the whole company. */
export function useSaveCallSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (mode: CallMode) => (await api.put<{ mode: CallMode }>("/api/telephony/settings", { mode })).data,
    onSuccess: () =>
      Promise.all([qc.invalidateQueries({ queryKey: ["call-settings"] }), qc.invalidateQueries({ queryKey: ["telephony-status"] })]),
  });
}

export interface DemoCallResult {
  phone_call: PhoneCall;
  call_analysis_id: number | null;
}

/** Demo dialer: report the finished call and its recording (real providers report through their webhook). */
export function useFinishDemoCall(leadId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { callId: string; startedAt: Date; durationSec: number; recording: Blob | null }) => {
      const fd = new FormData();
      fd.append("lead_id", String(leadId));
      fd.append("call_id", input.callId);
      fd.append("started_at", input.startedAt.toISOString());
      fd.append("duration_sec", String(input.durationSec));
      if (input.recording) fd.append("file", input.recording, "call.webm");
      return (await api.post<DemoCallResult>("/api/telephony/fake/calls", fd)).data;
    },
    onSuccess: () =>
      Promise.all(
        [["calls"], ["activities", leadId], ["lead", leadId], ["phone-calls"], ["phone-summary"]].map((k) => qc.invalidateQueries({ queryKey: k })),
      ),
  });
}
