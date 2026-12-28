/* Real-time validation helpers for the Money module (Invoices, Billing, Agreements, SLA, Public Sign). */
import { GSTIN_RE } from "./invoices";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[\d\s\-()]{7,20}$/;
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_RE = /^[\w.-]{2,}@[a-zA-Z]{2,}$/;
const PIN_RE = /^[1-9]\d{5}$/;
const HSN_RE = /^\d{4}(\d{2})?(\d{2})?$/;
const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function gstinChecksumOk(gstin: string): boolean {
  if (!GSTIN_RE.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const val = GSTIN_CHARS.indexOf(gstin[i]);
    if (val < 0) return false;
    const prod = val * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  const expected = GSTIN_CHARS[(36 - (sum % 36)) % 36];
  return gstin[14] === expected;
}

export interface GstinCheck {
  error: string | null;
  warning: string | null;
  state: string | undefined;
  pan: string | undefined;
}

export function validateGstin(raw: string | null | undefined, stateCodes?: Record<string, string>): GstinCheck {
  const v = (raw ?? "").trim().toUpperCase();
  if (!v) return { error: null, warning: null, state: undefined, pan: undefined };
  if (v.length < 15) {
    return { error: `Enter all 15 characters (${v.length}/15)`, warning: null, state: stateCodes?.[v.slice(0, 2)], pan: undefined };
  }
  if (!GSTIN_RE.test(v)) {
    return { error: "Format must be like 33ABCDE1234F1Z5", warning: null, state: undefined, pan: undefined };
  }
  const state = stateCodes?.[v.slice(0, 2)];
  if (stateCodes && !state) {
    return { error: `Unknown state code "${v.slice(0, 2)}"`, warning: null, state: undefined, pan: undefined };
  }
  const warning = gstinChecksumOk(v) ? null : "Check digit looks unusual — double-check the GSTIN";
  return { error: null, warning, state, pan: v.slice(2, 12) };
}

export function validatePan(raw: string | null | undefined, gstin?: string | null): string | null {
  const v = (raw ?? "").trim().toUpperCase();
  if (!v) return null;
  if (v.length < 10) return `Enter all 10 characters (${v.length}/10)`;
  if (!PAN_RE.test(v)) return "PAN must look like ABCDE1234F";
  const g = (gstin ?? "").trim().toUpperCase();
  if (GSTIN_RE.test(g) && g.slice(2, 12) !== v) {
    return `Doesn't match GSTIN's PAN (${g.slice(2, 12)})`;
  }
  return null;
}

export function validateEmail(raw: string | null | undefined, required = false): string | null {
  const v = (raw ?? "").trim();
  if (!v) return required ? "Email is required" : null;
  return EMAIL_RE.test(v) ? null : "Enter a valid email address";
}

export function validateEmailList(raw: string | null | undefined, required = false): string | null {
  const v = (raw ?? "").trim();
  if (!v) return required ? "Enter at least one email" : null;
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return required ? "Enter at least one email" : null;
  const bad = parts.find((p) => !EMAIL_RE.test(p));
  return bad ? `Invalid email: ${bad}` : null;
}

export function validatePhone(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  const digits = v.replace(/\D/g, "");
  if (!PHONE_RE.test(v) || digits.length < 7 || digits.length > 15) {
    return "Enter a valid 7–15 digit phone number";
  }
  return null;
}

export function validateIfsc(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toUpperCase();
  if (!v) return null;
  if (v.length < 11) return `IFSC must be 11 characters (${v.length}/11)`;
  return IFSC_RE.test(v) ? null : "IFSC must look like HDFC0001234";
}

export function validateUpi(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  return UPI_RE.test(v) ? null : "UPI ID must look like name@bank";
}

export function validatePincode(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  return PIN_RE.test(v) ? null : "Enter a valid 6-digit PIN code";
}

export function validateHsn(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  return HSN_RE.test(v) ? null : "4, 6 or 8 digits";
}

export function findUnknownTags(body: string, allowedTags: { tag: string }[]): string[] {
  const allowed = new Set(allowedTags.map((t) => t.tag));
  const unknown: string[] = [];
  const re = /\{\{([^}]*)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const tag = m[1].trim();
    if (tag && !allowed.has(tag) && !unknown.includes(tag)) unknown.push(tag);
  }
  return unknown;
}

export const invalidInputCls = (hasError: boolean) =>
  hasError ? "border-rose-400 focus:border-rose-500 focus:ring-rose-200" : "";
