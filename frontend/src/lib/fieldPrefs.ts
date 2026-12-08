import { useSyncExternalStore } from "react";
import { useAuth } from "./auth";

/**
 * The extra lead fields a user picked in "Edit fields", beyond the basics (name, phone, email, source, type).
 * One list drives the Leads table columns, the New lead form and the Edit lead form, so a field added in
 * any of them shows up in all three. Saved per user in this browser.
 */
const key = (userId: number | undefined) => `qorvex.fields.table.${userId ?? "anon"}`;

const cache = new Map<string, string[]>();
const listeners = new Set<() => void>();

function read(k: string): string[] {
  if (cache.has(k)) return cache.get(k)!;
  let v: string[] = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(k) ?? "[]");
    if (Array.isArray(parsed)) v = parsed.filter((x) => typeof x === "string");
  } catch {
    /* blocked or corrupt storage: start with the basics */
  }
  cache.set(k, v);
  return v;
}

function write(k: string, next: string[]) {
  cache.set(k, next);
  try {
    localStorage.setItem(k, JSON.stringify(next));
  } catch {
    /* storage blocked: the choice still applies until reload */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useFieldPrefs(): [string[], (next: string[]) => void] {
  const { user } = useAuth();
  const k = key(user?.id);
  const value = useSyncExternalStore(subscribe, () => read(k));
  return [value, (next) => write(k, next)];
}
