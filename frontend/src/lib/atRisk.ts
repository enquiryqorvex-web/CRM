/* "Don't lose": open leads that are quietly slipping away (missed follow-up, gone quiet, bad last call …).
   Built by GET /api/queue/at-risk; used by the Don't Lose page, the Call Desk and the menu count. */
import { useQuery } from "@tanstack/react-query";
import { AlarmClockOff, CalendarX2, PhoneMissed, Snowflake, ThumbsDown, type LucideIcon } from "lucide-react";
import { api, type Lead } from "@/lib/api";

export type AtRiskKind = "missed" | "quiet" | "bad_call" | "not_reachable" | "no_next_step";

export interface AtRiskItem {
  lead: Lead;
  kind: AtRiskKind;
  reason: string;
  severity: number; // 0-100, higher = closer to being lost
}

export const RISK_KIND: Record<AtRiskKind, { label: string; icon: LucideIcon; cls: string; tip: string }> = {
  missed: { label: "Follow-up missed", icon: AlarmClockOff, cls: "bg-rose-50 text-rose-700", tip: "Apologise for the delay, then give them something new: a price, a slot, an offer." },
  quiet: { label: "Gone quiet", icon: Snowflake, cls: "bg-sky-50 text-sky-700", tip: "They were interested. Recap what they wanted and ask one clear question." },
  bad_call: { label: "Bad last call", icon: ThumbsDown, cls: "bg-amber-50 text-amber-800", tip: "Don't repeat the same pitch. Lead with the worry they raised last time." },
  not_reachable: { label: "Not picking up", icon: PhoneMissed, cls: "bg-violet-50 text-violet-700", tip: "Send a short WhatsApp first, then call at a different time of day." },
  no_next_step: { label: "No next step", icon: CalendarX2, cls: "bg-stone-100 text-stone-700", tip: "Call and end with a fixed date for the next talk or visit." },
};

export const RISK_ORDER: AtRiskKind[] = ["missed", "quiet", "bad_call", "not_reachable", "no_next_step"];

/** Query key sits under ["queue"], so logging a call (which refreshes the queue) refreshes this list too. */
export const useAtRisk = () =>
  useQuery({ queryKey: ["queue", "at-risk"], queryFn: async () => (await api.get<AtRiskItem[]>("/api/queue/at-risk")).data });

export const severityTone = (s: number) => (s >= 80 ? "bg-rose-500" : s >= 65 ? "bg-amber-500" : "bg-stone-300");

/** Set once a rep has seen the Call Desk in this browser session; until then Home sends reps there. */
export const DESK_SEEN = "qorvex.desk-seen";
