import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, TOKEN_KEY, type Me } from "./api";
import { DESK_SEEN } from "@/lib/atRisk";
import { setEnabledModules } from "@/lib/modules";

interface AuthState {
  user: Me | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (input: SignupInput) => Promise<void>;
  logout: () => void;
  isManager: boolean;
}

export interface SignupInput {
  org_name: string;
  industry: string | null;
  name: string;
  email: string;
  phone: string | null;
  password: string;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();
  setEnabledModules(user?.org.enabled_modules); // before any page below asks for data

  useEffect(() => {
    let token: string | null = null;
    try {
      token = localStorage.getItem(TOKEN_KEY);
    } catch {
      /* storage unavailable */
    }
    if (!token) {
      setLoading(false);
      return;
    }
    api
      .get<Me>("/api/auth/me")
      .then((r) => setUser(r.data))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const startSession = useCallback((r: { data: { access_token: string; user: Me } }) => {
    try {
      localStorage.setItem(TOKEN_KEY, r.data.access_token);
      sessionStorage.removeItem(DESK_SEEN); // fresh login: reps land on the Call Desk again
    } catch {
      /* storage unavailable */
    }
    qc.clear();
    setUser(r.data.user);
  }, [qc]);

  const login = useCallback(
    async (email: string, password: string) => startSession(await api.post("/api/auth/login", { email, password })),
    [startSession],
  );

  const signup = useCallback(async (input: SignupInput) => startSession(await api.post("/api/auth/signup", input)), [startSession]);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
    qc.clear();
    setUser(null);
  }, [qc]);

  return (
    <AuthContext.Provider
      value={{ user, loading, login, signup, logout, isManager: user?.role === "admin" || user?.role === "manager" }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
