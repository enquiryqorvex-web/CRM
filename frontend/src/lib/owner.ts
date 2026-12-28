import axios, { AxiosError } from "axios";
import type { Role } from "./api";

/** Owner portal client: its own token, so owner and CRM sessions never mix. */
export const OWNER_TOKEN_KEY = "qorvex.owner_token";

export function getOwnerToken(): string | null {
  try {
    return localStorage.getItem(OWNER_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setOwnerToken(token: string | null) {
  try {
    if (token) localStorage.setItem(OWNER_TOKEN_KEY, token);
    else localStorage.removeItem(OWNER_TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export const ownerApi = axios.create({ baseURL: import.meta.env.VITE_API_URL ?? "" });

ownerApi.interceptors.request.use((config) => {
  const token = getOwnerToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

ownerApi.interceptors.response.use(
  (r) => r,
  (err: AxiosError) => {
    if (err.response?.status === 401 && !err.config?.url?.includes("/owner/login")) {
      setOwnerToken(null);
      if (location.pathname !== "/owner/login") location.href = "/owner/login";
    }
    return Promise.reject(err);
  },
);

export interface OwnerMe {
  id: number;
  name: string;
  email: string;
}

export interface OrgRow {
  id: number;
  name: string;
  industry: string | null;
  timezone: string;
  is_active: boolean;
  wallet_balance: number;
  signup_source: "owner" | "self";
  created_at: string;
  users: number;
  active_users: number;
  leads: number;
  admin_email: string | null;
  /** Modules switched on for this company. */
  modules: string[];
  /** True when the owner never limited it: every module, including ones added later. */
  all_modules: boolean;
}

/** A part of Qorvex the owner can switch on or off per company. */
export interface ModuleInfo {
  key: string;
  label: string;
  hint: string;
  requires?: string[];
}

export interface OwnerStats {
  companies: number;
  active_companies: number;
  users: number;
  leads: number;
  wallet_total: number;
}

export interface WalletTxn {
  id: number;
  amount: number;
  balance_after: number;
  reason: string;
  owner_name: string | null;
  created_at: string;
}

export interface OwnerRow {
  id: number;
  name: string;
  email: string;
  is_active: boolean;
  created_at: string;
}

export interface OrgUser {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
  created_at: string;
}
