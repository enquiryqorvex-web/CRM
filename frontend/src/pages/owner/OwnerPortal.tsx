import { useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Building2,
  CheckCircle2,
  Coins,
  Contact,
  KeyRound,
  LifeBuoy,
  LogOut,
  Minus,
  Plus,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { Logo } from "@/components/Logo";
import { Avatar, EmptyState, Modal, PageLoader, PasswordInput, Spinner } from "@/components/ui";
import { errorMessage, type Role } from "@/lib/api";
import { cn, dateShort, dateTime } from "@/lib/format";
import { useOwnerTickets } from "@/lib/tickets";
import OwnerAiSpend, { CompanyAiTab } from "./OwnerAiSpend";
import OwnerTickets from "./OwnerTickets";
import { getOwnerToken, ownerApi, setOwnerToken, type ModuleInfo, type OrgRow, type OrgUser, type OwnerMe, type OwnerRow, type OwnerStats, type WalletTxn } from "@/lib/owner";

const credits = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const INDUSTRIES = ["Real Estate", "IT Services / Software", "Education", "Insurance / Finance", "Healthcare", "Automobile", "Retail", "Other"];
const ROLE_STYLE: Record<Role, string> = {
  admin: "bg-violet-50 text-violet-700",
  manager: "bg-sky-50 text-sky-700",
  rep: "bg-stone-100 text-stone-600",
};

function useOwnerQuery<T>(key: unknown[], url: string, enabled = true) {
  return useQuery({ queryKey: ["owner", ...key], queryFn: async () => (await ownerApi.get<T>(url)).data, enabled });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["owner"] });
}

/* ------------------------------------------------------------------ page */

export default function OwnerPortal() {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [ownersOpen, setOwnersOpen] = useState(false);
  const [view, setView] = useState<"companies" | "ai" | "tickets">("companies");
  const me = useOwnerQuery<OwnerMe>(["me"], "/api/owner/me", !!getOwnerToken());
  const stats = useOwnerQuery<OwnerStats>(["stats"], "/api/owner/stats", !!me.data);
  const orgs = useOwnerQuery<OrgRow[]>(["orgs", q], `/api/owner/orgs${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`, !!me.data);
  const activeTickets = useOwnerTickets({ status_: "active" }, !!me.data);

  if (!getOwnerToken()) return <Navigate to="/owner/login" replace />;
  if (me.isLoading) return <PageLoader />;

  function signOut() {
    setOwnerToken(null);
    nav("/owner/login", { replace: true });
  }

  const s = stats.data;
  return (
    <div className="min-h-full bg-paper">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo className="text-ink-950" sub={false} />
            <span className="inline-flex items-center gap-1 rounded-full bg-ink-950 px-2.5 py-0.5 text-[11px] font-bold text-white">
              <ShieldCheck className="size-3" /> Owner
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-stone-600 sm:block">{me.data?.name}</span>
            <button className="btn-outline px-2.5 py-1.5 text-sm" onClick={() => setOwnersOpen(true)} title="Owner logins and passwords">
              <KeyRound className="size-4" /> <span className="hidden sm:inline">Owner logins</span>
            </button>
            <button className="btn-ghost px-2.5 text-sm" onClick={signOut} title="Sign out">
              <LogOut className="size-4" /> <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className="mb-6 inline-flex rounded-xl bg-stone-100 p-1">
          {(
            [
              ["companies", "Companies", null],
              ["ai", "AI Spend", null],
              ["tickets", "Support tickets", activeTickets.data?.length || null],
            ] as const
          ).map(([k, label, n]) => (
            <button
              key={k}
              onClick={() => setView(k)}
              className={cn("inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition", view === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
            >
              {k === "tickets" ? <LifeBuoy className="size-4" /> : k === "ai" ? <Coins className="size-4" /> : <Building2 className="size-4" />} {label}
              {n ? <span className="rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{n}</span> : null}
            </button>
          ))}
        </div>
        {view === "ai" ? <OwnerAiSpend /> : view === "tickets" ? <OwnerTickets orgs={orgs.data ?? []} /> : (<>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat icon={Building2} label="Companies" value={s ? `${s.active_companies} / ${s.companies}` : "…"} hint="active / total" />
          <Stat icon={Users} label="Users" value={s ? String(s.users) : "…"} />
          <Stat icon={Contact} label="Leads" value={s ? s.leads.toLocaleString("en-IN") : "…"} />
          <Stat icon={Wallet} label="Credits issued" value={s ? credits(s.wallet_total) : "…"} hint="sum of all wallets" />
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="input pl-9" placeholder="Search companies…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New company
          </button>
        </div>

        <div className="card mt-4 overflow-hidden">
          {orgs.isLoading ? (
            <PageLoader />
          ) : !orgs.data?.length ? (
            <EmptyState icon={<Building2 className="size-6" />} title="No companies yet" hint="Create one here, or companies appear when they sign up." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-4 py-3">Company</th>
                    <th className="px-4 py-3">Admin</th>
                    <th className="px-4 py-3 text-right">Users</th>
                    <th className="px-4 py-3 text-right">Leads</th>
                    <th className="px-4 py-3">Modules</th>
                    <th className="px-4 py-3 text-right">Credits</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {orgs.data.map((o) => (
                    <tr key={o.id} className="cursor-pointer transition hover:bg-brand-50/40" onClick={() => setOpenId(o.id)}>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-stone-900">{o.name}</p>
                        <p className="text-xs text-stone-500">
                          {o.industry ?? "No industry"} · {o.signup_source === "self" ? "Self sign-up" : "Created by owner"}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-stone-600">{o.admin_email ?? "—"}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{o.active_users}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{o.leads.toLocaleString("en-IN")}</td>
                      <td className="px-4 py-3">
                        {o.all_modules ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">All</span>
                        ) : (
                          <span className="text-xs text-stone-600" title={o.modules.join(", ")}>{o.modules.length ? `${o.modules.length} on` : "None"}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums">{credits(o.wallet_balance)}</td>
                      <td className="px-4 py-3">
                        <StatusPill active={o.is_active} />
                      </td>
                      <td className="px-4 py-3 text-stone-500">{dateShort(o.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </>)}
      </main>

      <CreateCompany open={creating} onClose={() => setCreating(false)} onCreated={(id) => setOpenId(id)} />
      {ownersOpen && me.data && <OwnersModal me={me.data} onClose={() => setOwnersOpen(false)} />}
      {openId !== null && <CompanyModal orgId={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function Stat({ icon: Icon, label, value, hint }: { icon: typeof Building2; label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
        <Icon className="size-3.5" /> {label}
      </p>
      <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-stone-900">{value}</p>
      {hint && <p className="text-[11px] text-stone-400">{hint}</p>}
    </div>
  );
}

function StatusPill({ active }: { active: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
        active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700",
      )}
    >
      {active ? <CheckCircle2 className="size-3" /> : <Ban className="size-3" />}
      {active ? "Active" : "Suspended"}
    </span>
  );
}

/* ------------------------------------------------------------------ create company */

function CreateCompany({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const invalidate = useInvalidate();
  const empty = { name: "", industry: "", opening_credits: "", admin_name: "", admin_email: "", admin_password: "" };
  const [f, setF] = useState(empty);
  const catalog = useModuleCatalog();
  const all = (catalog.data ?? []).map((m) => m.key);
  const [mods, setMods] = useState<string[] | null>(null); // null = everything
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const create = useMutation({
    mutationFn: async () =>
      (
        await ownerApi.post<OrgRow>("/api/owner/orgs", {
          ...f,
          industry: f.industry || null,
          opening_credits: Number(f.opening_credits) || 0,
          modules: mods && mods.length < all.length ? mods : null,
        })
      ).data,
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const org = await create.mutateAsync();
      toast.success(`${org.name} created`, { description: `Admin login: ${org.admin_email}` });
      invalidate();
      setF(empty);
      setMods(null);
      onClose();
      onCreated(org.id);
    } catch (err) {
      toast.error(errorMessage(err, "Could not create the company"));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New company" width="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Company name" className="sm:col-span-2">
            <input className="input" required minLength={2} value={f.name} onChange={set("name")} />
          </Field>
          <Field label="Industry">
            <select className="input" value={f.industry} onChange={set("industry")}>
              <option value="">Select…</option>
              {INDUSTRIES.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          </Field>
          <Field label="Opening credits">
            <input className="input" type="number" min={0} step="any" value={f.opening_credits} onChange={set("opening_credits")} placeholder="0" />
          </Field>
        </div>
        <p className="border-t border-stone-100 pt-4 text-xs font-bold uppercase tracking-wide text-stone-400">Company admin login</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Admin name">
            <input className="input" required value={f.admin_name} onChange={set("admin_name")} />
          </Field>
          <Field label="Admin email">
            <input className="input" type="email" required value={f.admin_email} onChange={set("admin_email")} />
          </Field>
          <Field label="Temporary password" className="sm:col-span-2">
            <PasswordInput required minLength={8} autoComplete="new-password" value={f.admin_password} onChange={set("admin_password")} placeholder="Min 8 characters, share it securely" />
          </Field>
        </div>
        <p className="border-t border-stone-100 pt-4 text-xs font-bold uppercase tracking-wide text-stone-400">What this company can use</p>
        {catalog.data ? <ModulePicker catalog={catalog.data} value={mods ?? all} onChange={setMods} /> : <Spinner className="size-5" />}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={create.isPending}>
            {create.isPending && <Spinner className="size-4 text-white" />} Create company
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Field({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={cn("block", className)}>
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

/* ------------------------------------------------------------------ company detail */

type Tab = "overview" | "modules" | "wallet" | "ai" | "users";

function CompanyModal({ orgId, onClose }: { orgId: number; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const org = useOwnerQuery<OrgRow>(["org", orgId], `/api/owner/orgs/${orgId}`);
  const o = org.data;
  return (
    <Modal open onClose={onClose} title={o?.name ?? "Company"} width="max-w-3xl">
      {!o ? (
        <PageLoader />
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <StatusPill active={o.is_active} />
            <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-600">{o.industry ?? "No industry"}</span>
            <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
              <Wallet className="mr-1 inline size-3" />
              {credits(o.wallet_balance)} credits
            </span>
          </div>
          <div className="mb-5 inline-flex rounded-xl bg-stone-100 p-1">
            {(
              [
                ["overview", "Overview"],
                ["modules", o.all_modules ? "Modules (all)" : `Modules (${o.modules.length})`],
                ["wallet", "Wallet"],
                ["ai", "AI usage"],
                ["users", `Users (${o.active_users})`],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold transition", tab === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "overview" && <Overview org={o} />}
          {tab === "modules" && <ModulesTab org={o} />}
          {tab === "wallet" && <WalletTab org={o} />}
          {tab === "ai" && <CompanyAiTab orgId={o.id} />}
          {tab === "users" && <UsersTab org={o} />}
        </>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ modules (what each company may use) */
function useModuleCatalog() {
  return useOwnerQuery<ModuleInfo[]>(["modules"], "/api/owner/modules");
}

const PRESETS: [string, string[] | null][] = [
  ["Everything", null],
  ["WhatsApp only", ["whatsapp"]],
  ["Calling + Coach", ["leads", "calling"]],
  ["Sales CRM", ["leads", "calling", "reports", "email"]],
];

/** One card per module. Turning on a module turns on what it needs; turning off a needed one turns off what needs it. */
function ModulePicker({ catalog, value, onChange }: { catalog: ModuleInfo[]; value: string[]; onChange: (v: string[]) => void }) {
  const on = new Set(value);
  const order = catalog.map((m) => m.key);
  const sorted = (s: Set<string>) => order.filter((k) => s.has(k));
  function toggle(m: ModuleInfo) {
    const next = new Set(on);
    if (next.has(m.key)) {
      next.delete(m.key);
      for (const other of catalog) if (other.requires?.includes(m.key)) next.delete(other.key);
    } else {
      next.add(m.key);
      for (const r of m.requires ?? []) next.add(r);
    }
    onChange(sorted(next));
  }
  const same = (a: string[]) => a.length === value.length && a.every((k) => on.has(k));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map(([label, keys]) => (
          <button
            key={label}
            type="button"
            onClick={() => onChange(keys ?? order)}
            className={cn("chip py-1", same(keys ?? order) ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {catalog.map((m) => {
          const checked = on.has(m.key);
          const needs = m.requires?.map((r) => catalog.find((c) => c.key === r)?.label).filter(Boolean);
          return (
            <label
              key={m.key}
              className={cn("flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition", checked ? "border-brand-300 bg-brand-50/50" : "border-stone-200 hover:border-stone-300")}
            >
              <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={checked} onChange={() => toggle(m)} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-stone-900">{m.label}</span>
                <span className="block text-xs text-stone-500">{m.hint}</span>
                {needs?.length ? <span className="mt-0.5 block text-[11px] text-stone-400">Needs {needs.join(", ")}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      <p className="text-xs text-stone-500">Always included: login, home page, Team (logins) and the Support Desk.</p>
    </div>
  );
}

function ModulesTab({ org }: { org: OrgRow }) {
  const invalidate = useInvalidate();
  const catalog = useModuleCatalog();
  const [mods, setMods] = useState<string[]>(org.modules);
  const save = useMutation({
    mutationFn: async (modules: string[] | null) => (await ownerApi.patch<OrgRow>(`/api/owner/orgs/${org.id}`, { modules })).data,
    onSuccess: invalidate,
  });
  if (!catalog.data) return <PageLoader />;
  const all = catalog.data.map((m) => m.key);
  const changed = mods.length !== org.modules.length || mods.some((k) => !org.modules.includes(k));
  async function submit() {
    try {
      await save.mutateAsync(mods.length === all.length ? null : mods);
      toast.success("Modules saved", { description: "The company's users see the change the next time they open Qorvex." });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-600">
        Choose which parts of Qorvex <b>{org.name}</b> can use. Switched-off parts disappear from their menu and are blocked on the server too. Their data is kept,
        so switching a module back on brings everything back.
      </p>
      <ModulePicker catalog={catalog.data} value={mods} onChange={setMods} />
      <div className="flex justify-end gap-2">
        <button className="btn-ghost" disabled={!changed} onClick={() => setMods(org.modules)}>Undo</button>
        <button className="btn-primary" disabled={!changed || save.isPending} onClick={submit}>
          {save.isPending && <Spinner className="size-4 text-white" />} Save modules
        </button>
      </div>
    </div>
  );
}

function Overview({ org }: { org: OrgRow }) {
  const invalidate = useInvalidate();
  const [name, setName] = useState(org.name);
  const [industry, setIndustry] = useState(org.industry ?? "");
  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => (await ownerApi.patch<OrgRow>(`/api/owner/orgs/${org.id}`, body)).data,
    onSuccess: invalidate,
  });

  async function update(body: Record<string, unknown>, msg: string) {
    try {
      await save.mutateAsync(body);
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-4 rounded-xl bg-stone-50 p-4 text-sm sm:grid-cols-4">
        <Info label="Admin" value={org.admin_email ?? "—"} />
        <Info label="Users" value={`${org.active_users} active / ${org.users}`} />
        <Info label="Leads" value={org.leads.toLocaleString("en-IN")} />
        <Info label="Created" value={`${dateShort(org.created_at)} · ${org.signup_source === "self" ? "self sign-up" : "by owner"}`} />
      </dl>

      <form
        className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          update({ name, industry: industry || null }, "Company updated");
        }}
      >
        <Field label="Company name">
          <input className="input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Industry">
          <select className="input" value={industry} onChange={(e) => setIndustry(e.target.value)}>
            <option value="">—</option>
            {[...new Set([...INDUSTRIES, ...(org.industry ? [org.industry] : [])])].map((i) => (
              <option key={i}>{i}</option>
            ))}
          </select>
        </Field>
        <button className="btn-outline" disabled={save.isPending || (name === org.name && industry === (org.industry ?? ""))}>
          Save
        </button>
      </form>

      <div className={cn("rounded-xl border p-4", org.is_active ? "border-rose-100 bg-rose-50/40" : "border-emerald-100 bg-emerald-50/40")}>
        <p className="text-sm font-semibold text-stone-800">{org.is_active ? "Suspend this company" : "Company is suspended"}</p>
        <p className="mt-0.5 text-xs text-stone-500">
          {org.is_active
            ? "All its users are signed out immediately and can't log in. Data is kept; you can re-activate any time."
            : "Its users can't log in. Re-activate to restore access."}
        </p>
        <button
          className={cn("mt-3 py-1.5 text-xs", org.is_active ? "btn-outline border-rose-200 text-rose-700 hover:bg-rose-50" : "btn-jade")}
          disabled={save.isPending}
          onClick={() => {
            if (org.is_active && !confirm(`Suspend ${org.name}? All its users will be logged out.`)) return;
            update({ is_active: !org.is_active }, org.is_active ? "Company suspended" : "Company re-activated");
          }}
        >
          {org.is_active ? <Ban className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
          {org.is_active ? "Suspend company" : "Re-activate company"}
        </button>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">{label}</dt>
      <dd className="mt-0.5 truncate font-medium text-stone-800" title={value}>
        {value}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------------------ wallet */

function WalletTab({ org }: { org: OrgRow }) {
  const invalidate = useInvalidate();
  const history = useOwnerQuery<WalletTxn[]>(["wallet", org.id], `/api/owner/orgs/${org.id}/wallet`);
  const [mode, setMode] = useState<"add" | "deduct">("add");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const adjust = useMutation({
    mutationFn: async (body: { amount: number; reason: string }) => (await ownerApi.post<WalletTxn>(`/api/owner/orgs/${org.id}/wallet`, body)).data,
    onSuccess: invalidate,
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(amount);
    if (!n || n <= 0) return toast.error("Enter an amount greater than 0");
    try {
      const t = await adjust.mutateAsync({ amount: mode === "add" ? n : -n, reason: reason.trim() });
      toast.success(`${mode === "add" ? "Added" : "Deducted"} ${credits(n)} credits`, { description: `New balance: ${credits(t.balance_after)}` });
      setAmount("");
      setReason("");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-5">
      <form onSubmit={submit} className="rounded-xl border border-stone-200 p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-stone-800">Adjust wallet</p>
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5">
            {(["add", "deduct"] as const).map((m) => (
              <button
                type="button"
                key={m}
                onClick={() => setMode(m)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition",
                  mode === m ? (m === "add" ? "bg-emerald-600 text-white" : "bg-rose-600 text-white") : "text-stone-500",
                )}
              >
                {m === "add" ? <Plus className="size-3" /> : <Minus className="size-3" />}
                {m === "add" ? "Add" : "Deduct"}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-[140px_1fr_auto]">
          <input className="input" type="number" min={0} step="any" required placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input className="input" required minLength={2} maxLength={300} placeholder={mode === "add" ? "Reason, e.g. Paid ₹5,000 via UPI" : "Reason, e.g. Refund"} value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className={mode === "add" ? "btn-jade" : "btn-outline border-rose-200 text-rose-700 hover:bg-rose-50"} disabled={adjust.isPending}>
            {adjust.isPending && <Spinner className="size-4" />}
            {mode === "add" ? "Add credits" : "Deduct"}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-stone-400">1 credit = ₹1. AI actions are taken from this wallet automatically when "Charge wallets" is on (AI Spend tab). Balance can't go below 0.</p>
      </form>

      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">History</p>
        {history.isLoading ? (
          <PageLoader />
        ) : !history.data?.length ? (
          <p className="rounded-xl bg-stone-50 p-4 text-center text-sm text-stone-500">No wallet activity yet.</p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
            {history.data.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-stone-800">{t.reason}</p>
                  <p className="text-xs text-stone-400">
                    {dateTime(t.created_at)}
                    {t.owner_name && ` · ${t.owner_name}`}
                  </p>
                </div>
                <div className="text-right">
                  <p className={cn("font-bold tabular-nums", t.amount > 0 ? "text-emerald-600" : "text-rose-600")}>
                    {t.amount > 0 ? "+" : "−"}
                    {credits(Math.abs(t.amount))}
                  </p>
                  <p className="text-[11px] tabular-nums text-stone-400">bal {credits(t.balance_after)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ users */

function UsersTab({ org }: { org: OrgRow }) {
  const invalidate = useInvalidate();
  const users = useOwnerQuery<OrgUser[]>(["users", org.id], `/api/owner/orgs/${org.id}/users`);
  const [adding, setAdding] = useState(false);
  const [resetFor, setResetFor] = useState<OrgUser | null>(null);
  const empty = { name: "", email: "", phone: "", role: "rep" as Role, password: "" };
  const [f, setF] = useState(empty);
  const create = useMutation({
    mutationFn: async () => (await ownerApi.post<OrgUser>(`/api/owner/orgs/${org.id}/users`, { ...f, phone: f.phone || null })).data,
    onSuccess: invalidate,
  });
  const patch = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Record<string, unknown> }) => (await ownerApi.patch<OrgUser>(`/api/owner/orgs/${org.id}/users/${id}`, body)).data,
    onSuccess: invalidate,
  });

  async function addUser(e: FormEvent) {
    e.preventDefault();
    try {
      const u = await create.mutateAsync();
      toast.success(`${u.name} added to ${org.name}`);
      setF(empty);
      setAdding(false);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function change(u: OrgUser, body: Record<string, unknown>, msg: string) {
    try {
      await patch.mutateAsync({ id: u.id, body });
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-4">
      {adding ? (
        <form onSubmit={addUser} className="space-y-3 rounded-xl border border-brand-200 bg-brand-50/30 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name">
              <input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="Email (login)">
              <input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            </Field>
            <Field label="Mobile">
              <input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
            </Field>
            <Field label="Role">
              <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
                <option value="rep">Sales rep / Telecaller</option>
                <option value="manager">Manager</option>
                <option value="admin">Admin</option>
              </select>
            </Field>
            <Field label="Temporary password" className="sm:col-span-2">
              <PasswordInput required minLength={8} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Min 8 characters" />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="btn-primary" disabled={create.isPending}>
              {create.isPending && <Spinner className="size-4 text-white" />} Add user
            </button>
          </div>
        </form>
      ) : (
        <button className="btn-outline" onClick={() => setAdding(true)}>
          <UserPlus className="size-4" /> Add user
        </button>
      )}

      {users.isLoading ? (
        <PageLoader />
      ) : (
        <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
          {users.data?.map((u) => (
            <li key={u.id} className={cn("flex flex-wrap items-center gap-3 px-4 py-3", !u.is_active && "opacity-60")}>
              <Avatar name={u.name} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-stone-800">
                  {u.name} {!u.is_active && <span className="ml-1 text-xs font-medium text-rose-600">(deactivated)</span>}
                </p>
                <p className="truncate text-xs text-stone-500">{u.email}</p>
              </div>
              <select
                className={cn("rounded-full border-0 px-2.5 py-1 text-xs font-semibold capitalize", ROLE_STYLE[u.role])}
                value={u.role}
                disabled={patch.isPending}
                onChange={(e) => change(u, { role: e.target.value }, `${u.name} is now ${e.target.value}`)}
                aria-label={`Role for ${u.name}`}
              >
                <option value="rep">rep</option>
                <option value="manager">manager</option>
                <option value="admin">admin</option>
              </select>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setResetFor(u)} title="Set a new password">
                <KeyRound className="size-3.5" /> Password
              </button>
              <button
                className={cn("btn-ghost px-2 py-1 text-xs", u.is_active ? "text-rose-600" : "text-emerald-700")}
                disabled={patch.isPending}
                onClick={() => change(u, { is_active: !u.is_active }, u.is_active ? `${u.name} deactivated` : `${u.name} re-activated`)}
              >
                {u.is_active ? "Deactivate" : "Activate"}
              </button>
            </li>
          ))}
        </ul>
      )}

      {resetFor && <ResetPassword user={resetFor} onClose={() => setResetFor(null)} onSave={(pw) => change(resetFor, { password: pw }, `Password changed for ${resetFor.name}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ owner logins */

function OwnersModal({ me, onClose }: { me: OwnerMe; onClose: () => void }) {
  const invalidate = useInvalidate();
  const owners = useOwnerQuery<OwnerRow[]>(["owners"], "/api/owner/owners");
  const [adding, setAdding] = useState(false);
  const [resetFor, setResetFor] = useState<OwnerRow | null>(null);
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const create = useMutation({
    mutationFn: async () => (await ownerApi.post<OwnerRow>("/api/owner/owners", f)).data,
    onSuccess: invalidate,
  });
  const patch = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: Record<string, unknown> }) => (await ownerApi.patch<OwnerRow>(`/api/owner/owners/${id}`, body)).data,
    onSuccess: invalidate,
  });
  const changeMine = useMutation({
    mutationFn: async () => ownerApi.post("/api/owner/me/password", { current_password: pw.current, new_password: pw.next }),
  });

  async function addOwner(e: FormEvent) {
    e.preventDefault();
    try {
      const o = await create.mutateAsync();
      toast.success(`Owner login created for ${o.email}`);
      setF({ name: "", email: "", password: "" });
      setAdding(false);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function change(o: OwnerRow, body: Record<string, unknown>, msg: string) {
    try {
      await patch.mutateAsync({ id: o.id, body });
      toast.success(msg);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function submitMine(e: FormEvent) {
    e.preventDefault();
    if (pw.next !== pw.confirm) return toast.error("New passwords don't match");
    try {
      await changeMine.mutateAsync();
      toast.success("Your password is changed");
      setPw({ current: "", next: "", confirm: "" });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Modal open onClose={onClose} title="Owner logins" width="max-w-2xl">
      <div className="space-y-6">
        <form onSubmit={submitMine} className="rounded-xl border border-stone-200 p-4">
          <p className="text-sm font-semibold text-stone-800">Change my password</p>
          <p className="text-xs text-stone-500">{me.email}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <PasswordInput required autoComplete="current-password" placeholder="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
            <PasswordInput required minLength={8} autoComplete="new-password" placeholder="New (min 8)" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            <PasswordInput required minLength={8} autoComplete="new-password" placeholder="Confirm new" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          </div>
          <div className="mt-3 flex justify-end">
            <button className="btn-primary py-1.5 text-sm" disabled={changeMine.isPending}>
              {changeMine.isPending && <Spinner className="size-4 text-white" />} Change password
            </button>
          </div>
        </form>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wide text-stone-400">All owner logins</p>
            {!adding && (
              <button className="btn-outline py-1.5 text-xs" onClick={() => setAdding(true)}>
                <UserPlus className="size-3.5" /> New owner login
              </button>
            )}
          </div>
          {adding && (
            <form onSubmit={addOwner} className="mb-3 space-y-3 rounded-xl border border-brand-200 bg-brand-50/30 p-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <input className="input" required placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
                <input className="input" type="email" required placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
                <PasswordInput required minLength={8} autoComplete="new-password" placeholder="Password (min 8)" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
              </div>
              <p className="text-[11px] text-amber-700">An owner login can see and change every company. Only give it to people you fully trust.</p>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>
                  Cancel
                </button>
                <button className="btn-primary" disabled={create.isPending}>
                  {create.isPending && <Spinner className="size-4 text-white" />} Create owner login
                </button>
              </div>
            </form>
          )}
          {owners.isLoading ? (
            <PageLoader />
          ) : (
            <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
              {owners.data?.map((o) => (
                <li key={o.id} className={cn("flex flex-wrap items-center gap-3 px-4 py-3", !o.is_active && "opacity-60")}>
                  <Avatar name={o.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-stone-800">
                      {o.name}
                      {o.id === me.id && <span className="ml-1.5 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-bold text-stone-500">YOU</span>}
                      {!o.is_active && <span className="ml-1 text-xs font-medium text-rose-600">(deactivated)</span>}
                    </p>
                    <p className="truncate text-xs text-stone-500">{o.email}</p>
                  </div>
                  {o.id !== me.id && (
                    <>
                      <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setResetFor(o)}>
                        <KeyRound className="size-3.5" /> Reset password
                      </button>
                      <button
                        className={cn("btn-ghost px-2 py-1 text-xs", o.is_active ? "text-rose-600" : "text-emerald-700")}
                        disabled={patch.isPending}
                        onClick={() => change(o, { is_active: !o.is_active }, o.is_active ? `${o.name} deactivated` : `${o.name} re-activated`)}
                      >
                        {o.is_active ? "Deactivate" : "Activate"}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {resetFor && (
          <ResetPassword user={resetFor} onClose={() => setResetFor(null)} onSave={(p) => change(resetFor, { password: p }, `Password reset for ${resetFor.email}`)} />
        )}
      </div>
    </Modal>
  );
}

function ResetPassword({ user, onClose, onSave }: { user: { name: string }; onClose: () => void; onSave: (pw: string) => Promise<void> }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
      <p className="text-sm font-semibold text-stone-800">New password for {user.name}</p>
      <form
        className="mt-3 flex flex-wrap gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await onSave(pw);
          setBusy(false);
          onClose();
        }}
      >
        <div className="min-w-48 flex-1">
          <PasswordInput required minLength={8} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Min 8 characters" />
        </div>
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-primary" disabled={busy}>
          Save password
        </button>
      </form>
    </div>
  );
}
