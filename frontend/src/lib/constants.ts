import type { Outcome, Stage } from "./api";

export const STAGES: { key: Stage; label: string; dot: string; pill: string }[] = [
  { key: "new", label: "New", dot: "bg-sky-500", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  { key: "contacted", label: "Contacted", dot: "bg-indigo-500", pill: "bg-indigo-50 text-indigo-700 ring-indigo-200" },
  { key: "interested", label: "Interested", dot: "bg-violet-500", pill: "bg-violet-50 text-violet-700 ring-violet-200" },
  { key: "demo", label: "Site visit / Demo", dot: "bg-amber-500", pill: "bg-amber-50 text-amber-700 ring-amber-200" },
  { key: "negotiation", label: "Negotiation", dot: "bg-orange-500", pill: "bg-orange-50 text-orange-700 ring-orange-200" },
  { key: "won", label: "Won", dot: "bg-emerald-500", pill: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  { key: "lost", label: "Lost", dot: "bg-rose-500", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
];
export const STAGE_MAP = Object.fromEntries(STAGES.map((s) => [s.key, s])) as Record<Stage, (typeof STAGES)[number]>;
export const OPEN_STAGES: Stage[] = ["new", "contacted", "interested", "demo", "negotiation"];

export const OUTCOMES: { key: Outcome; label: string; tone: string }[] = [
  { key: "connected", label: "Connected", tone: "emerald" },
  { key: "no_answer", label: "No answer", tone: "slate" },
  { key: "busy", label: "Busy", tone: "slate" },
  { key: "callback", label: "Call back", tone: "amber" },
  { key: "wrong_number", label: "Wrong number", tone: "rose" },
  { key: "not_interested", label: "Not interested", tone: "rose" },
];
export const OUTCOME_LABEL = Object.fromEntries(OUTCOMES.map((o) => [o.key, o.label])) as Record<Outcome, string>;

export const LOST_REASONS = [
  "Price too high",
  "Chose competitor",
  "No requirement now",
  "Postponed purchase",
  "Location not suitable",
  "Loan not approved",
  "Not reachable",
  "Wrong number / fake lead",
];

/** Quick follow-up presets — one tap instead of a date picker. */
export function followupPresets(): { label: string; at: Date }[] {
  const now = new Date();
  const at = (days: number, hour: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d;
  };
  return [
    { label: "In 2 hours", at: new Date(now.getTime() + 2 * 3600e3) },
    { label: "This evening", at: at(0, 18) },
    { label: "Tomorrow 11 AM", at: at(1, 11) },
    { label: "In 3 days", at: at(3, 11) },
    { label: "Next week", at: at(7, 11) },
  ].filter((p) => p.at.getTime() > now.getTime() + 15 * 60e3);
}
