/* Real-time simultaneous validation helpers for the People module (Team, Departments, Leave, Hiring). */
import { validateEmail, validatePhone } from "./moneyValidation";

export { validateEmail, validatePhone };

export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3; label: string; tone: string } {
  if (!pw) return { score: 0, label: "", tone: "text-stone-400" };
  let s = 0;
  if (pw.length >= 8) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  if (s <= 1) return { score: 1, label: pw.length < 8 ? `Need ${8 - pw.length} more chars` : "Weak", tone: "text-rose-600" };
  if (s === 2) return { score: 2, label: "Good", tone: "text-amber-700" };
  return { score: 3, label: "Strong", tone: "text-emerald-700" };
}

export function daysInclusive(start: string, end: string): number {
  if (!start || !end || end < start) return 0;
  const a = new Date(start + "T00:00:00").getTime();
  const b = new Date(end + "T00:00:00").getTime();
  return Math.round((b - a) / 86_400_000) + 1;
}
