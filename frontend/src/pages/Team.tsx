import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, KeyRound, LayoutGrid, List, LocateFixed, Network, Pencil, Search, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Seg, Tabs, Toggle } from "@/components/hrui";
import { GLASS_CARD, GLASS_INPUT, GLASS_SUB, GlassModal, STUDIO_INPUT } from "@/components/MoneyGlass";
import { OrgChartView, PeopleStage, PresencePulseStrip, TeamCardGrid } from "@/components/PeopleVisuals";
import { Avatar, Modal, PageHeader, PageLoader, PasswordInput, Spinner } from "@/components/ui";
import { api, errorMessage, type Role } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { currentPosition, fmtDate, fmtTime, PRESENCE, useDepartments, useEmployees, useHRMutation, useHRSettings, WEEKDAYS, type Employee, type HRSettings } from "@/lib/hr";
import { hasModule } from "@/lib/modules";
import { invalidInputCls } from "@/lib/moneyValidation";
import { passwordStrength, validateEmail, validatePhone } from "@/lib/peopleValidation";

type Tab = "members" | "settings";

export const ROLE_STYLE: Record<Role, string> = {
  admin: "bg-violet-50 text-violet-700",
  manager: "bg-sky-50 text-sky-700",
  rep: "bg-stone-100 text-stone-600",
};
export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", manager: "Manager", rep: "Sales rep" };

export function TodayDot({ e }: { e: Employee }) {
  if (e.today === "leave") return <span className="text-xs font-semibold text-sky-700">On leave</span>;
  if (e.today === "in") {
    const p = PRESENCE[e.presence];
    return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700"><span className={cn("size-1.5 rounded-full", p.dot)} />{p.label} · in {fmtTime(e.today_check_in)}</span>;
  }
  if (e.today === "out") return <span className="text-xs text-stone-500">Checked out</span>;
  return <span className="text-xs text-stone-300">—</span>;
}

/* ------------------------------------------------------------------ members */
function AddMember({
  open,
  onClose,
  initial,
}: {
  open: boolean;
  onClose: () => void;
  initial?: { name?: string; email?: string; phone?: string };
}) {
  const { user } = useAuth();
  const emps = useEmployees().data ?? [];
  const [f, setF] = useState({ name: initial?.name ?? "", email: initial?.email ?? "", phone: initial?.phone ?? "", password: "", role: "rep" as Role });
  useEffect(() => {
    if (open && (initial?.name || initial?.email || initial?.phone)) {
      setF((s) => ({ ...s, name: initial.name ?? s.name, email: initial.email ?? s.email, phone: initial.phone ?? s.phone }));
    }
  }, [open, initial?.name, initial?.email, initial?.phone]);

  const add = useHRMutation(async (body: typeof f) => (await api.post("/api/users", { ...body, phone: body.phone || null })).data);

  const nameErr = f.name.trim().length > 0 && f.name.trim().length < 2 ? "At least 2 characters" : null;
  const emailErr = validateEmail(f.email, false);
  const dupEmail = !!f.email.trim() && emps.some((e) => e.email.toLowerCase() === f.email.trim().toLowerCase());
  const phoneErr = validatePhone(f.phone);
  const pwInfo = passwordStrength(f.password);
  const hasErr = !!(nameErr || emailErr || dupEmail || phoneErr || (f.password.length > 0 && f.password.length < 8));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.name.trim().length < 2) return toast.error("Name must be at least 2 characters");
    if (emailErr || !f.email.trim()) return toast.error(emailErr || "Email is required");
    if (dupEmail) return toast.error("A team member with this email already exists");
    if (phoneErr) return toast.error(phoneErr);
    if (f.password.length < 8) return toast.error("Password must be at least 8 characters");
    try {
      await add.mutateAsync(f);
      toast.success(`${f.name} added to the team`, { description: "Set their department and designation from the Edit button." });
      setF({ name: "", email: "", phone: "", password: "", role: "rep" });
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <GlassModal open={open} onClose={onClose} title="Add team member" subtitle="Create account with live validation & ID badge preview" width="max-w-3xl">
      <form onSubmit={submit} className="grid gap-5 md:grid-cols-[1fr_240px]">
        <div className={cn(GLASS_SUB, "space-y-3.5 p-4")}>
          <div>
            <label className="label" htmlFor="t-name">Full name *</label>
            <input id="t-name" className={cn(STUDIO_INPUT, invalidInputCls(!!nameErr))} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Karthik S" />
            {nameErr && <span className="mt-1 block text-[11px] text-rose-600">{nameErr}</span>}
          </div>
          <div>
            <label className="label" htmlFor="t-email">Work email *</label>
            <input id="t-email" type="email" className={cn(STUDIO_INPUT, invalidInputCls(!!emailErr || dupEmail))} required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="name@qorvex.demo" />
            {(emailErr || dupEmail) && <span className="mt-1 block text-[11px] text-rose-600">{dupEmail ? "Already in team" : emailErr}</span>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="t-phone">Mobile</label>
              <input id="t-phone" className={cn(STUDIO_INPUT, invalidInputCls(!!phoneErr))} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+91 98765 43210" />
              {phoneErr && <span className="mt-1 block text-[11px] text-rose-600">{phoneErr}</span>}
            </div>
            <div>
              <label className="label" htmlFor="t-role">Role</label>
              <select id="t-role" className={STUDIO_INPUT} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
                <option value="rep">Sales rep / Telecaller</option>
                <option value="manager">Manager</option>
                {user?.role === "admin" && <option value="admin">Admin</option>}
              </select>
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="label" htmlFor="t-pw">Temporary password *</label>
              {pwInfo.label && <span className={cn("text-[11px] font-semibold", pwInfo.tone)}>{pwInfo.label}</span>}
            </div>
            <PasswordInput id="t-pw" required minLength={8} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="At least 8 characters" />
          </div>
        </div>

        {/* Live Employee ID Badge Preview */}
        <aside className="flex flex-col justify-between overflow-hidden rounded-3xl border border-white/80 bg-white/80 shadow-[0_18px_45px_-18px_rgb(3_45_35/0.25)] backdrop-blur-xl">
          <div>
            <div className="bg-qorvex px-4 py-4 text-center text-white">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-brand-200">{user?.org.name ?? "Qorvex Solution"}</p>
              <div className="mt-3 flex justify-center">
                <Avatar name={f.name.trim() || "New Member"} size="lg" />
              </div>
              <p className="mt-2.5 truncate text-sm font-bold">{f.name.trim() || "New Member"}</p>
              <span className="mt-1 inline-block rounded-full bg-brand-500/25 px-2.5 py-0.5 text-[10px] font-bold text-brand-200">
                {ROLE_LABEL[f.role]}
              </span>
            </div>
            <div className="space-y-1.5 p-4 text-xs text-stone-600">
              <p className="truncate"><span className="text-stone-400">Email:</span> {f.email.trim() || "—"}</p>
              <p className="truncate"><span className="text-stone-400">Phone:</span> {f.phone.trim() || "—"}</p>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-stone-200/60 bg-white/60 p-3">
            <button type="button" className="btn-ghost py-1.5 text-xs" onClick={onClose}>Cancel</button>
            <button className="btn-primary py-1.5 text-xs" disabled={add.isPending || hasErr}>{add.isPending && <Spinner className="size-3.5 text-white" />} Add member</button>
          </div>
        </aside>
      </form>
    </GlassModal>
  );
}

export function EditEmployee({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const { user } = useAuth();
  const deps = useDepartments().data ?? [];
  const people = (useEmployees().data ?? []).filter((p) => p.id !== emp.id && p.is_active);
  const [f, setF] = useState({
    name: emp.name,
    phone: emp.phone ?? "",
    role: emp.role,
    department_id: emp.department_id ? String(emp.department_id) : "",
    designation: emp.designation ?? "",
    employee_code: emp.employee_code ?? "",
    joining_date: emp.joining_date ?? "",
    reports_to_id: emp.reports_to_id ? String(emp.reports_to_id) : "",
  });
  const save = useHRMutation(async (body: object) => (await api.patch(`/api/hr/employees/${emp.id}`, body)).data);
  const self = emp.id === user?.id;
  const lockedAdmin = (emp.role === "admin" || f.role === "admin") && user?.role !== "admin";

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await save.mutateAsync({
        ...f,
        phone: f.phone || null,
        department_id: f.department_id ? Number(f.department_id) : null,
        reports_to_id: f.reports_to_id ? Number(f.reports_to_id) : null,
        joining_date: f.joining_date || null,
        ...(self ? { role: undefined } : {}),
      });
      toast.success("Employee updated");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-center gap-3 rounded-xl bg-stone-50 p-3">
        <Avatar name={emp.name} />
        <div className="min-w-0">
          <p className="truncate font-semibold text-stone-900">{emp.name}</p>
          <p className="truncate text-xs text-stone-500">{emp.email}</p>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label className="label" htmlFor="e-name">Name</label><input id="e-name" className="input" required value={f.name} onChange={set("name")} /></div>
        <div><label className="label" htmlFor="e-phone">Mobile</label><input id="e-phone" className="input" value={f.phone} onChange={set("phone")} /></div>
        <div><label className="label" htmlFor="e-code">Employee ID</label><input id="e-code" className="input" maxLength={30} value={f.employee_code} onChange={set("employee_code")} placeholder="SR007" /></div>
        <div><label className="label" htmlFor="e-join">Joining date</label><input id="e-join" type="date" className="input" value={f.joining_date} onChange={set("joining_date")} /></div>
        <div>
          <label className="label" htmlFor="e-dep">Department</label>
          <select id="e-dep" className="input" value={f.department_id} onChange={set("department_id")}>
            <option value="">No department</option>
            {deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="e-desig">Designation</label><input id="e-desig" className="input" maxLength={100} value={f.designation} onChange={set("designation")} placeholder="Senior Telecaller" /></div>
        <div>
          <label className="label" htmlFor="e-boss">Reports to</label>
          <select id="e-boss" className="input" value={f.reports_to_id} onChange={set("reports_to_id")}>
            <option value="">Nobody</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="e-role">Role</label>
          <select id="e-role" className="input" value={f.role} onChange={set("role")} disabled={self || lockedAdmin}>
            <option value="rep">Sales rep / Telecaller</option>
            <option value="manager">Manager</option>
            {(user?.role === "admin" || emp.role === "admin") && <option value="admin">Admin</option>}
          </select>
        </div>
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={save.isPending || lockedAdmin}>{save.isPending && <Spinner className="size-4 text-white" />} Save</button>
      </div>
    </form>
  );
}

function ResetPassword({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const save = useHRMutation(async () => api.post(`/api/hr/employees/${emp.id}/password`, { password: pw }));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutateAsync().then(() => { toast.success(`Password changed for ${emp.name}`, { description: "Share it with them privately." }); onClose(); }, (er) => toast.error(errorMessage(er)));
      }}
    >
      <p className="text-sm text-stone-600">Set a new password for <b>{emp.name}</b>. They can log in with it straight away.</p>
      <PasswordInput required minLength={8} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="At least 8 characters" />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={save.isPending || pw.length < 8}>Change password</button>
      </div>
    </form>
  );
}

function Members() {
  const { user } = useAuth();
  const emps = useEmployees();
  const deps = useDepartments().data ?? [];
  const [q, setQ] = useState("");
  const [dep, setDep] = useState<string>("all");
  const [presenceFilter, setPresenceFilter] = useState<"all" | "in" | "out" | "leave" | "none">("all");
  const [view, setView] = useState<"list" | "grid" | "org">("grid");
  const [editing, setEditing] = useState<Employee | null>(null);
  const [pwFor, setPwFor] = useState<Employee | null>(null);
  const [removing, setRemoving] = useState<Employee | null>(null);
  const access = useHRMutation(async ({ id, active }: { id: number; active: boolean }) => (await api.patch(`/api/hr/employees/${id}`, { is_active: active })).data);
  if (emps.isLoading) return <PageLoader />;
  const all = emps.data ?? [];
  const inDep = (e: Employee) => dep === "all" || String(e.department_id ?? "none") === dep;
  const inPresence = (e: Employee) =>
    presenceFilter === "all" || (presenceFilter === "none" ? !e.today : e.today === presenceFilter);
  const list = all.filter(
    (e) =>
      inDep(e) &&
      inPresence(e) &&
      (!q || `${e.name} ${e.email} ${e.designation ?? ""} ${e.employee_code ?? ""}`.toLowerCase().includes(q.toLowerCase())),
  );
  const chips: [string, string, number][] = [
    ["all", "All members", all.length],
    ...deps.map((d) => [String(d.id), d.name, all.filter((e) => e.department_id === d.id).length] as [string, string, number]),
    ["none", "No department", all.filter((e) => !e.department_id).length],
  ];
  const isAdmin = user?.role === "admin";

  async function toggleAccess(e: Employee) {
    const next = !e.is_active;
    if (!next && !confirm(`Turn off login for ${e.name}? They won't be able to sign in. Their history is kept.`)) return;
    try {
      await access.mutateAsync({ id: e.id, active: next });
      toast.success(next ? `${e.name} can log in again` : `${e.name}'s login is turned off`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-4">
      <PresencePulseStrip members={all} filter={presenceFilter} onFilter={setPresenceFilter} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className={cn("input py-2 pl-9", GLASS_INPUT)} placeholder="Search name, ID, designation, email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="flex items-center gap-2">
          {presenceFilter !== "all" && (
            <button type="button" onClick={() => setPresenceFilter("all")} className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
              Clear status ✕
            </button>
          )}
          <Seg
            value={view}
            onChange={setView}
            options={[
              ["list", <span key="l" className="inline-flex items-center gap-1"><List className="size-3.5" /> List</span> as unknown as string],
              ["grid", <span key="g" className="inline-flex items-center gap-1"><LayoutGrid className="size-3.5" /> Cards</span> as unknown as string],
              ["org", <span key="o" className="inline-flex items-center gap-1"><Network className="size-3.5" /> Org Chart</span> as unknown as string],
            ]}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {chips.filter(([k, , n]) => k === "all" || n > 0 || k !== "none").map(([k, label, n]) => (
          <button key={k} onClick={() => setDep(k)} className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition", dep === k ? "bg-qorvex text-white ring-stone-900" : "bg-white/80 text-stone-600 ring-stone-200 hover:ring-stone-300")}>
            {label}
            <span className={cn("rounded-full px-1.5 tabular-nums", dep === k ? "bg-white/20" : "bg-stone-100 text-stone-500")}>{n}</span>
          </button>
        ))}
      </div>

      {view === "org" ? (
        <OrgChartView members={list.filter((e) => e.is_active)} onEdit={setEditing} />
      ) : view === "grid" ? (
        <TeamCardGrid members={list} onEdit={setEditing} />
      ) : (
      <div className={cn(GLASS_CARD, "overflow-hidden")}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-stone-200/70 bg-white/50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                <th className="px-5 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Joined</th>
                <th className="px-4 py-3">Today</th>
                <th className="px-4 py-3">Login access</th>
                <th className="sticky right-0 bg-white/80 px-4 py-3 text-right backdrop-blur-sm">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 && <tr><td colSpan={7} className="px-5 py-10 text-center text-stone-400">No employees match.</td></tr>}
              {list.map((e) => {
                const self = e.id === user?.id;
                const lockedAdmin = e.role === "admin" && !isAdmin;
                return (
                  <tr key={e.id} className="group border-b border-stone-200/50 last:border-0 hover:bg-white/70">
                    <td className="px-5 py-3">
                      <Link to={`/team/${e.id}`} className="flex items-center gap-3">
                        <Avatar name={e.name} size="sm" className={cn(!e.is_active && "opacity-50")} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-stone-800 hover:underline">{e.name}</p>
                          <p className="truncate text-xs text-stone-400">{[e.employee_code, e.designation, e.email].filter(Boolean).join(" · ")}</p>
                        </div>
                      </Link>
                    </td>
                    <td className="px-4 py-3"><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold", ROLE_STYLE[e.role])}>{ROLE_LABEL[e.role]}</span></td>
                    <td className="whitespace-nowrap px-4 py-3 text-stone-700">{e.department ?? <span className="text-stone-300">—</span>}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-stone-600">{fmtDate((e.joining_date ?? e.created_at).slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}</td>
                    <td className="whitespace-nowrap px-4 py-3"><TodayDot e={e} /></td>
                    <td className="px-4 py-3">
                      <button
                        disabled={self || lockedAdmin || access.isPending}
                        onClick={() => toggleAccess(e)}
                        title={self ? "You can't turn off your own login" : lockedAdmin ? "Only admins can change admins" : e.is_active ? "Turn off login" : "Allow login"}
                        className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset disabled:cursor-not-allowed",
                          e.is_active ? "bg-emerald-50 text-emerald-700 ring-emerald-200 hover:bg-emerald-100" : "bg-stone-100 text-stone-500 ring-stone-200 hover:bg-stone-200")}
                      >
                        <span className={cn("size-1.5 rounded-full", e.is_active ? "bg-emerald-500" : "bg-stone-400")} />
                        {e.is_active ? "Active" : "Inactive"}
                      </button>
                    </td>
                    <td className="sticky right-0 bg-white/75 px-3 py-2 text-right backdrop-blur-sm group-hover:bg-white/95">
                      <div className="inline-flex">
                        <Link to={`/team/${e.id}`} className="rounded-lg p-2 text-stone-400 hover:bg-white hover:text-brand-700" title="Report" aria-label={`Report for ${e.name}`}><BarChart3 className="size-4" /></Link>
                        <button className="rounded-lg p-2 text-stone-400 hover:bg-white hover:text-brand-700" onClick={() => setEditing(e)} title="Edit" aria-label={`Edit ${e.name}`}><Pencil className="size-4" /></button>
                        {isAdmin && <button className="rounded-lg p-2 text-stone-400 hover:bg-white hover:text-brand-700" onClick={() => setPwFor(e)} title="Reset password" aria-label={`Reset password for ${e.name}`}><KeyRound className="size-4" /></button>}
                        {isAdmin && !self && (
                          <button className="rounded-lg p-2 text-stone-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => setRemoving(e)} title="Delete user" aria-label={`Delete ${e.name}`}>
                            <Trash2 className="size-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title="Edit employee" width="max-w-2xl">
        {editing && <EditEmployee key={editing.id} emp={editing} onClose={() => setEditing(null)} />}
      </Modal>
      <Modal open={!!pwFor} onClose={() => setPwFor(null)} title="Reset password">
        {pwFor && <ResetPassword emp={pwFor} onClose={() => setPwFor(null)} />}
      </Modal>
      <Modal open={!!removing} onClose={() => setRemoving(null)} title="Delete user">
        {removing && <DeleteEmployee key={removing.id} emp={removing} people={all} onClose={() => setRemoving(null)} />}
      </Modal>
    </div>
  );
}

/** Admin removes a person: whatever they still own goes to someone else first. History keeps their name. */
function DeleteEmployee({ emp, people, onClose }: { emp: Employee; people: Employee[]; onClose: () => void }) {
  const qc = useQueryClient();
  const work = useQuery({
    queryKey: ["hr", "workload", emp.id],
    queryFn: async () => (await api.get<Record<"leads" | "open_tasks" | "chats" | "open_tickets" | "integrations", number>>(`/api/hr/employees/${emp.id}/workload`)).data,
  });
  const takers = people.filter((p) => p.id !== emp.id && p.is_active);
  const [to, setTo] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const w = work.data;
  const items = w
    ? ([[w.leads, "lead"], [w.open_tasks, "open task"], [w.chats, "WhatsApp chat"], [w.open_tickets, "open ticket"], [w.integrations, "lead source"]] as [number, string][]).filter(([n]) => n > 0)
    : [];
  const needsTaker = items.length > 0;

  async function remove() {
    if (needsTaker && !to) return void toast.error("Pick who takes over first");
    setBusy(true);
    try {
      await api.delete(`/api/hr/employees/${emp.id}`, { params: to ? { transfer_to: Number(to) } : {} });
      await qc.invalidateQueries();
      toast.success(`${emp.name} deleted${to ? `; work moved to ${takers.find((p) => String(p.id) === to)?.name}` : ""}`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Avatar name={emp.name} />
        <div className="min-w-0">
          <p className="font-semibold text-stone-900">{emp.name}</p>
          <p className="truncate text-xs text-stone-500">{emp.email} · {ROLE_LABEL[emp.role]}</p>
        </div>
      </div>
      {!w ? (
        <Spinner className="size-5" />
      ) : needsTaker ? (
        <>
          <p className="text-sm text-stone-600">
            {emp.name} still has{" "}
            <b>{items.map(([n, l]) => `${n} ${l}${n === 1 ? "" : "s"}`).join(", ")}</b>. Who should take over?
          </p>
          <select className="input" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move work to">
            <option value="">Pick a person…</option>
            {takers.map((p) => <option key={p.id} value={p.id}>{p.name} · {ROLE_LABEL[p.role]}</option>)}
          </select>
        </>
      ) : (
        <p className="text-sm text-stone-600">{emp.name} has no leads, tasks or chats left.</p>
      )}
      <ul className="space-y-1 rounded-xl bg-stone-50 p-3 text-xs text-stone-600">
        <li>• They can't log in any more and leave every list.</li>
        <li>• Past calls, notes, attendance and reports keep their name.</li>
        <li>• Their email becomes free to use for a new account.</li>
        <li>• Only want to pause them? Use <b>Active → Inactive</b> instead; that can be undone.</li>
      </ul>
      <div className="flex justify-end gap-2">
        <button className="btn-outline" onClick={onClose}>Cancel</button>
        <button className="btn-primary bg-rose-600 hover:bg-rose-700" disabled={busy || !w || (needsTaker && !to)} onClick={remove}>
          {busy ? <Spinner className="size-4 text-white" /> : <Trash2 className="size-4" />} Delete {emp.name.split(" ")[0]}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ HR settings */
function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="card p-5 sm:p-6">
      <p className="text-sm font-bold text-stone-900">{title}</p>
      {hint && <p className="mb-4 text-xs text-stone-500">{hint}</p>}
      <div className={hint ? "" : "mt-4"}>{children}</div>
    </div>
  );
}

function Num({ id, label, value, onChange, min = 0, max, step = 1, disabled }: { id: string; label: string; value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number; disabled?: boolean }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} type="number" min={min} max={max} step={step} className="input" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))} />
    </div>
  );
}

function SettingsForm({ initial }: { initial: HRSettings }) {
  const [s, setS] = useState(initial);
  const [locating, setLocating] = useState(false);
  const save = useHRMutation(async (body: object) => (await api.put("/api/hr/settings", body)).data);
  const ro = !initial.can_edit;
  const m = s.monitoring;
  const setM = (patch: Partial<HRSettings["monitoring"]>) => setS({ ...s, monitoring: { ...m, ...patch } });

  async function useHere() {
    setLocating(true);
    try {
      const p = await currentPosition();
      setS({ ...s, office: { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), radius_m: s.office?.radius_m ?? 200, label: s.office?.label ?? "Office" } });
      toast.success("Office location set to where you are now", { description: `Accuracy ±${p.accuracy} m. Save to apply.` });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't get location");
    } finally {
      setLocating(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const { leave_types: _t, timezone: _z, today: _d, livekit_configured: _l, can_edit: _c, holidays: _h, ...body } = s;
    try {
      await save.mutateAsync(body);
      toast.success("HR settings saved");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <form onSubmit={submit}>
      {ro && <p className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Only an admin can change these rules. You can see them here.</p>}
      <fieldset disabled={ro} className="grid gap-5 xl:grid-cols-2">
        <Section title="Working hours" hint="Check-ins after start + grace are late. Fewer hours than required is a short day.">
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label" htmlFor="s-start">Start</label><input id="s-start" type="time" className="input" required value={s.work_start} onChange={(e) => setS({ ...s, work_start: e.target.value })} /></div>
            <div><label className="label" htmlFor="s-end">End</label><input id="s-end" type="time" className="input" required value={s.work_end} onChange={(e) => setS({ ...s, work_end: e.target.value })} /></div>
            <Num id="s-grace" label="Late after (min)" value={s.grace_min} max={180} onChange={(v) => setS({ ...s, grace_min: v })} />
            <Num id="s-req" label="Required hours" value={s.required_hours} max={16} step={0.5} onChange={(v) => setS({ ...s, required_hours: v })} />
            <Num id="s-half" label="Half day below (h)" value={s.half_day_hours} max={12} step={0.5} onChange={(v) => setS({ ...s, half_day_hours: v })} />
          </div>
          <p className="label mt-5">Weekly off</p>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((w, i) => {
              const on = s.weekly_off.includes(i);
              return (
                <button type="button" key={w} onClick={() => setS({ ...s, weekly_off: on ? s.weekly_off.filter((x) => x !== i) : [...s.weekly_off, i].sort() })}
                  className={cn("w-12 rounded-lg border py-1.5 text-xs font-semibold", on ? "border-transparent bg-qorvex text-white" : "border-stone-200 text-stone-600 hover:border-stone-300")}>{w}</button>
              );
            })}
          </div>
          <p className="mt-4 text-xs text-stone-500">Holidays are managed in <Link to="/attendance" className="font-semibold text-brand-700 hover:underline">Attendance → Holidays</Link>.</p>
        </Section>

        <Section title="Check-in window" hint="When people can check in, and what happens when someone is late.">
          <Toggle
            checked={s.late_checkin_approval}
            onChange={(v) => setS({ ...s, late_checkin_approval: v })}
            label="Late check-in needs approval"
            hint={`After ${s.work_start} + ${s.grace_min} min, people must give a reason. Their check-in counts only once their TL (reports-to, else department head) or an admin approves. Rejected = absent.`}
          />
          <div className="my-4 border-t border-stone-100" />
          <Toggle checked={s.checkin_window} onChange={(v) => setS({ ...s, checkin_window: v })} label="Restrict check-in to a window" hint={s.late_checkin_approval ? "With approval on, people can still check in after the window closes, with a reason." : "A check-in after the window needs an approved permission."} />
          <div className={cn("mt-4 grid grid-cols-3 gap-4", !s.checkin_window && "opacity-50")}>
            <Num id="w-open" label="Opens before start (min)" value={s.checkin_open_before_min} max={720} onChange={(v) => setS({ ...s, checkin_open_before_min: v })} disabled={!s.checkin_window} />
            <Num id="w-close" label="Closes after start (min)" value={s.checkin_close_after_min} max={720} onChange={(v) => setS({ ...s, checkin_close_after_min: v })} disabled={!s.checkin_window} />
            <Num id="w-off" label="On offs/holidays (min)" value={s.offday_close_after_min} max={720} onChange={(v) => setS({ ...s, offday_close_after_min: v })} disabled={!s.checkin_window} />
          </div>
        </Section>

        <Section title="Breaks and check-out" hint="Forgotten check-outs are closed at the person's last activity.">
          <div className="grid grid-cols-2 gap-4">
            <Num id="b-max" label="Break allowed per day (min)" value={s.max_break_min} max={480} onChange={(v) => setS({ ...s, max_break_min: v })} />
            <div><label className="label" htmlFor="b-hard">Always check out by</label><input id="b-hard" type="time" className="input" value={s.hard_checkout} onChange={(e) => setS({ ...s, hard_checkout: e.target.value })} /></div>
          </div>
          <div className="mt-4 space-y-3">
            <Toggle checked={s.auto_checkout} onChange={(v) => setS({ ...s, auto_checkout: v })} label="Auto check-out" hint={`If someone is inactive ${s.auto_checkout_buffer_min} min after shift end, check them out at their last activity.`} />
            {s.auto_checkout && <div className="max-w-48"><Num id="b-buf" label="Wait after shift end (min)" value={s.auto_checkout_buffer_min} max={480} onChange={(v) => setS({ ...s, auto_checkout_buffer_min: v })} /></div>}
          </div>
        </Section>

        <Section title="Leave rules" hint="Turn off the balance if your company doesn't count leave days.">
          <div className="space-y-3">
            <Toggle checked={s.leave_balance_enabled} onChange={(v) => setS({ ...s, leave_balance_enabled: v })} label="Track leave balance" hint="Off = no yearly limit; any amount of leave can be requested." />
            <Toggle checked={s.comp_off_enabled} onChange={(v) => setS({ ...s, comp_off_enabled: v })} label="Comp off" hint={`Working on an off day earns 1 day (½ day if under ${s.required_hours}h).`} />
          </div>
          <div className={cn("mt-4 grid grid-cols-3 gap-4", !s.leave_balance_enabled && "opacity-50")}>
            {(["casual", "sick", "earned"] as const).map((k) => (
              <Num key={k} id={`q-${k}`} label={`${k[0].toUpperCase()}${k.slice(1)} / year`} value={s.leave_quota[k]} max={365} step={0.5} disabled={!s.leave_balance_enabled} onChange={(v) => setS({ ...s, leave_quota: { ...s.leave_quota, [k]: v } })} />
            ))}
          </div>
        </Section>

        <Section title="Office location" hint="Check-ins within the radius show as “Office”; others show how far away they were.">
          <Toggle checked={s.require_location} onChange={(v) => setS({ ...s, require_location: v })} label="Require location to check in and out" />
          <div className="mt-4">
            {s.office ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2"><label className="label" htmlFor="o-label">Name</label><input id="o-label" className="input" maxLength={80} value={s.office.label ?? ""} onChange={(e) => setS({ ...s, office: { ...s.office!, label: e.target.value } })} /></div>
                <Num id="o-lat" label="Latitude" value={s.office.lat} min={-90} max={90} step={0.000001} onChange={(v) => setS({ ...s, office: { ...s.office!, lat: v } })} />
                <Num id="o-lng" label="Longitude" value={s.office.lng} min={-180} max={180} step={0.000001} onChange={(v) => setS({ ...s, office: { ...s.office!, lng: v } })} />
                <Num id="o-r" label="Radius (metres)" value={s.office.radius_m} min={25} max={20000} onChange={(v) => setS({ ...s, office: { ...s.office!, radius_m: v } })} />
                <div className="flex items-end gap-2">
                  <button type="button" className="btn-outline whitespace-nowrap py-2.5 text-sm" onClick={useHere} disabled={locating}>{locating ? <Spinner className="size-4" /> : <LocateFixed className="size-4" />} Use my location</button>
                  <button type="button" className="btn-ghost py-2.5 text-sm text-stone-500" onClick={() => setS({ ...s, office: null })}>Remove</button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-outline py-2 text-sm" onClick={useHere} disabled={locating}>{locating ? <Spinner className="size-4" /> : <LocateFixed className="size-4" />} Set office to my current location</button>
            )}
          </div>
        </Section>

        <Section title="Live monitoring" hint="Camera and screen sharing while people are checked in and working.">
          {!s.livekit_configured && (
            <p className="mb-4 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
              The streaming server isn't set up yet. Add LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET to the backend .env and restart it.
            </p>
          )}
          <Toggle checked={m.enabled} onChange={(v) => setM({ enabled: v })} label="Turn on monitoring" hint="Monitored people must share their camera and entire screen to keep working." />
          <div className={cn("mt-4 space-y-4", !m.enabled && "pointer-events-none opacity-50")}>
            <div>
              <p className="label">Monitor by default</p>
              <div className="flex flex-wrap gap-4">
                {(["rep", "manager"] as const).map((r) => (
                  <label key={r} className="flex items-center gap-2 text-sm text-stone-700">
                    <input type="checkbox" className="size-4 accent-brand-600" checked={m.roles[r]} onChange={(e) => setM({ roles: { ...m.roles, [r]: e.target.checked } })} /> {ROLE_LABEL[r]}s
                  </label>
                ))}
                <span className="text-xs text-stone-400">Admins are never monitored. Per-person changes are on the Monitoring page.</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm text-stone-700"><input type="checkbox" className="size-4 accent-brand-600" checked={m.screen} onChange={(e) => setM({ screen: e.target.checked })} /> Entire screen</label>
              <label className="flex items-center gap-2 text-sm text-stone-700"><input type="checkbox" className="size-4 accent-brand-600" checked={m.camera} onChange={(e) => setM({ camera: e.target.checked })} /> Camera</label>
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Num id="m-alert" label="Re-share alert every (s)" value={m.screen_alert_sec} min={5} max={600} onChange={(v) => setM({ screen_alert_sec: v })} />
              <Num id="m-idle" label="Away after (min)" value={m.idle_notice_min} min={1} max={120} onChange={(v) => setM({ idle_notice_min: v })} />
              <Num id="m-grace" label="Idle allowance / day (min)" value={m.idle_grace_min} max={480} onChange={(v) => setM({ idle_grace_min: v })} />
              <Num id="m-pct" label="Compliant at (%)" value={m.min_monitored_pct} max={100} onChange={(v) => setM({ min_monitored_pct: v })} />
              <Num id="m-gs" label="Time to start streams (s)" value={m.grace_sec} max={1800} onChange={(v) => setM({ grace_sec: v })} />
            </div>
            <Toggle checked={m.unmonitored_counts_as_idle} onChange={(v) => setM({ unmonitored_counts_as_idle: v })} label="Count unmonitored time as idle" />
          </div>
        </Section>
      </fieldset>
      {!ro && (
        <div className="mt-5 flex justify-end">
          <button className="btn-primary px-6" disabled={save.isPending}>{save.isPending && <Spinner className="size-4 text-white" />} Save settings</button>
        </div>
      )}
    </form>
  );
}

function Settings() {
  const s = useHRSettings();
  if (!s.data) return <PageLoader />;
  return <SettingsForm key={JSON.stringify(s.data)} initial={s.data} />;
}

/* ------------------------------------------------------------------ page */
export default function TeamPage() {
  const { user, isManager } = useAuth();
  const emps = useEmployees();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>("members");
  const onboardName = params.get("onboardName") ?? undefined;
  const onboardEmail = params.get("onboardEmail") ?? undefined;
  const onboardPhone = params.get("onboardPhone") ?? undefined;
  const [adding, setAdding] = useState(() => !!(onboardName || onboardEmail));
  if (!isManager) return <Navigate to="/" replace />;
  const active = emps.data?.filter((e) => e.is_active).length ?? 0;

  return (
    <PeopleStage className="animate-fade-in">
      <PageHeader
        title="Team"
        subtitle={`${active} active members in ${user?.org.name}`}
        actions={<button className="btn-primary" onClick={() => setAdding(true)}><UserPlus className="size-4" /> Add member</button>}
      />
      {hasModule("hr") && <Tabs tabs={[["members", "Members"], ["settings", "HR settings"]]} value={tab} onChange={setTab} />}
      {tab === "members" && <Members />}
      {tab === "settings" && <Settings />}
      <AddMember
        open={adding}
        initial={onboardName || onboardEmail || onboardPhone ? { name: onboardName, email: onboardEmail, phone: onboardPhone } : undefined}
        onClose={() => {
          setAdding(false);
          if (onboardName || onboardEmail || onboardPhone) setParams({}, { replace: true });
        }}
      />
    </PeopleStage>
  );
}
