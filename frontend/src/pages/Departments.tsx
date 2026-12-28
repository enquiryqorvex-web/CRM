import { useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { ArrowLeft, Building2, Check, LayoutGrid, List, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Seg, Stat } from "@/components/hrui";
import { GLASS_CARD, GLASS_INPUT, STUDIO_INPUT } from "@/components/MoneyGlass";
import { DepartmentBentoGrid, PeopleStage } from "@/components/PeopleVisuals";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { fmtDate, useDepartment, useDepartments, useEmployees, useHRMutation, type Department } from "@/lib/hr";
import { invalidInputCls } from "@/lib/moneyValidation";
import { ROLE_LABEL, ROLE_STYLE, TodayDot } from "./Team";

function NewDepartment({ onClose }: { onClose: () => void }) {
  const people = (useEmployees().data ?? []).filter((p) => p.is_active);
  const deps = useDepartments().data ?? [];
  const [name, setName] = useState("");
  const [head, setHead] = useState("");
  const dup = !!name.trim() && deps.some((d) => d.name.toLowerCase() === name.trim().toLowerCase());
  const save = useHRMutation(async () => api.post("/api/hr/departments", { name: name.trim(), head_id: head ? Number(head) : null }));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (dup) return toast.error("A department with this name already exists");
        save.mutateAsync().then(() => { toast.success("Department added"); onClose(); }, (er) => toast.error(errorMessage(er)));
      }}
    >
      <div>
        <label className="label" htmlFor="d-name">Name</label>
        <input id="d-name" className={cn(STUDIO_INPUT, invalidInputCls(dup))} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Telecalling" autoFocus />
        {dup && <span className="mt-1 block text-[11px] text-rose-600">Already exists</span>}
      </div>
      <div>
        <label className="label" htmlFor="d-head">Department head</label>
        <select id="d-head" className={STUDIO_INPUT} value={head} onChange={(e) => setHead(e.target.value)}>
          <option value="">Not set</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <p className="mt-1 text-xs text-stone-400">The head is moved into this department.</p>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={save.isPending || dup}>{save.isPending && <Spinner className="size-4 text-white" />} Add department</button>
      </div>
    </form>
  );
}

function Row({ d }: { d: Department }) {
  const people = (useEmployees().data ?? []).filter((p) => p.is_active);
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(d.name);
  const [head, setHead] = useState(d.head_id ? String(d.head_id) : "");
  const save = useHRMutation(async () => api.patch(`/api/hr/departments/${d.id}`, { name: name.trim(), head_id: head ? Number(head) : null }));
  const del = useHRMutation(async () => api.delete(`/api/hr/departments/${d.id}`));

  if (edit)
    return (
      <tr className="border-b border-stone-100 bg-brand-50/30 last:border-0">
        <td className="px-5 py-2.5"><input className="input py-1.5" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Name" /></td>
        <td className="px-4 py-2.5">
          <select className="input py-1.5" value={head} onChange={(e) => setHead(e.target.value)} aria-label="Head">
            <option value="">Not set</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </td>
        <td className="px-4 py-2.5 text-right tabular-nums">{d.total_count}</td>
        <td className="px-4 py-2.5 text-stone-500">{fmtDate(d.created_at.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}</td>
        <td className="px-3 py-2.5 text-right">
          <button
            className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50"
            disabled={save.isPending || !name.trim()}
            onClick={() => save.mutateAsync().then(() => { toast.success("Department updated"); setEdit(false); }, (e) => toast.error(errorMessage(e)))}
            aria-label="Save"
          ><Check className="size-4" /></button>
          <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" onClick={() => { setEdit(false); setName(d.name); setHead(d.head_id ? String(d.head_id) : ""); }} aria-label="Cancel"><X className="size-4" /></button>
        </td>
      </tr>
    );

  return (
    <tr className="border-b border-stone-100 last:border-0 hover:bg-stone-50">
      <td className="px-5 py-3">
        <Link to={`/departments/${d.id}`} className="flex items-center gap-3 font-semibold text-stone-800 hover:underline">
          <span className="grid size-8 place-items-center rounded-lg bg-brand-50 text-brand-700"><Building2 className="size-4" /></span>
          {d.name}
        </Link>
      </td>
      <td className="px-4 py-3 text-stone-700">{d.head_name ?? <span className="text-stone-300">—</span>}</td>
      <td className="px-4 py-3 text-right tabular-nums text-stone-700">{d.total_count}</td>
      <td className="whitespace-nowrap px-4 py-3 text-stone-500">{fmtDate(d.created_at.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}</td>
      <td className="whitespace-nowrap px-3 py-3 text-right">
        <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700" onClick={() => setEdit(true)} aria-label={`Edit ${d.name}`}><Pencil className="size-4" /></button>
        <button
          className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"
          disabled={d.total_count > 0 || del.isPending}
          title={d.total_count > 0 ? "Move its members out before deleting" : "Delete"}
          onClick={() => confirm(`Delete ${d.name}?`) && del.mutateAsync().then(() => toast.success("Department deleted"), (e) => toast.error(errorMessage(e)))}
          aria-label={`Delete ${d.name}`}
        ><Trash2 className="size-4" /></button>
      </td>
    </tr>
  );
}

export default function DepartmentsPage() {
  const { isManager } = useAuth();
  const deps = useDepartments();
  const emps = useEmployees();
  const [q, setQ] = useState("");
  const [view, setView] = useState<"grid" | "table">("grid");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Department | null>(null);
  const del = useHRMutation(async (id: number) => api.delete(`/api/hr/departments/${id}`));
  if (!isManager) return <Navigate to="/" replace />;
  const allDeps = deps.data ?? [];
  const list = allDeps.filter((d) => !q || `${d.name} ${d.head_name ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <PeopleStage className="animate-fade-in space-y-5">
      <PageHeader
        title="Departments"
        subtitle="Group people into teams like Sales, Telecalling or Operations."
        actions={<button className="btn-primary" onClick={() => setAdding(true)}><Plus className="size-4" /> Add department</button>}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className={cn("input py-2 pl-9", GLASS_INPUT)} placeholder="Search departments" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Seg
          value={view}
          onChange={setView}
          options={[
            ["grid", <span key="g" className="inline-flex items-center gap-1"><LayoutGrid className="size-3.5" /> Cards</span> as unknown as string],
            ["table", <span key="t" className="inline-flex items-center gap-1"><List className="size-3.5" /> Table</span> as unknown as string],
          ]}
        />
      </div>
      {deps.isLoading ? (
        <PageLoader />
      ) : !deps.data?.length ? (
        <div className={GLASS_CARD}><EmptyState icon={<Building2 className="size-6" />} title="No departments yet" hint="Add your first department to group people." /></div>
      ) : view === "grid" ? (
        <DepartmentBentoGrid
          departments={list}
          employees={emps.data ?? []}
          onEdit={(d) => setEditing(d)}
          onDelete={(d) => confirm(`Delete ${d.name}?`) && del.mutateAsync(d.id).then(() => toast.success("Department deleted"), (e) => toast.error(errorMessage(e)))}
        />
      ) : (
      <div className={cn(GLASS_CARD, "overflow-hidden")}>
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="px-5 py-3">Department</th>
                  <th className="px-4 py-3">Head</th>
                  <th className="px-4 py-3 text-right">Members</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="w-24 px-3 py-3" />
                </tr>
              </thead>
              <tbody>
                {list.length === 0 && <tr><td colSpan={5} className="px-5 py-10 text-center text-stone-400">No departments match.</td></tr>}
                {list.map((d) => <Row key={d.id} d={d} />)}
              </tbody>
            </table>
          </div>
      </div>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} title="Add department">
        {adding && <NewDepartment onClose={() => setAdding(false)} />}
      </Modal>
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing ? `Edit ${editing.name}` : "Edit department"}>
        {editing && <EditDepartmentModal dep={editing} onClose={() => setEditing(null)} />}
      </Modal>
    </PeopleStage>
  );
}

function EditDepartmentModal({ dep, onClose }: { dep: Department; onClose: () => void }) {
  const people = (useEmployees().data ?? []).filter((p) => p.is_active);
  const [name, setName] = useState(dep.name);
  const [head, setHead] = useState(dep.head_id ? String(dep.head_id) : "");
  const save = useHRMutation(async () => api.patch(`/api/hr/departments/${dep.id}`, { name: name.trim(), head_id: head ? Number(head) : null }));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutateAsync().then(() => { toast.success("Department updated"); onClose(); }, (er) => toast.error(errorMessage(er)));
      }}
    >
      <div><label className="label">Name</label><input className={STUDIO_INPUT} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
      <div>
        <label className="label">Department head</label>
        <select className={STUDIO_INPUT} value={head} onChange={(e) => setHead(e.target.value)}>
          <option value="">Not set</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={save.isPending || !name.trim()}>Save</button>
      </div>
    </form>
  );
}

export function DepartmentDetailPage() {
  const { isManager } = useAuth();
  const { id } = useParams();
  const d = useDepartment(Number(id));
  if (!isManager) return <Navigate to="/" replace />;
  if (d.isLoading) return <PageLoader />;
  if (!d.data) return <EmptyState icon={<Building2 className="size-6" />} title="Department not found" action={<Link to="/departments" className="btn-outline">Back to departments</Link>} />;
  const dep = d.data;
  const active = dep.members.filter((m) => m.is_active);
  return (
    <div className="animate-fade-in">
      <Link to="/departments" className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-stone-500 hover:text-stone-800"><ArrowLeft className="size-4" /> Departments</Link>
      <PageHeader title={dep.name} subtitle={dep.head_name ? `Head: ${dep.head_name}` : "No head set"} />
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Members" value={active.length} hint={dep.total_count > active.length ? `${dep.total_count - active.length} inactive` : undefined} />
        <Stat label="Checked in today" value={active.filter((m) => m.today === "in" || m.today === "out").length} />
        <Stat label="On leave today" value={active.filter((m) => m.today === "leave").length} />
        <Stat label="Managers" value={active.filter((m) => m.role !== "rep").length} />
      </div>
      <div className="card overflow-hidden">
        {dep.members.length === 0 ? (
          <EmptyState icon={<Building2 className="size-6" />} title="No members yet" hint="Assign people from Team → Edit." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <th className="px-5 py-3">Member</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Reports to</th>
                  <th className="px-4 py-3">Today</th>
                </tr>
              </thead>
              <tbody>
                {dep.members.map((m) => (
                  <tr key={m.id} className={cn("border-b border-stone-100 last:border-0 hover:bg-stone-50", !m.is_active && "opacity-50")}>
                    <td className="px-5 py-3">
                      <Link to={`/team/${m.id}`} className="flex items-center gap-3">
                        <Avatar name={m.name} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-stone-800 hover:underline">{m.name}{m.id === dep.head_id && <span className="ml-2 rounded bg-amber-50 px-1.5 text-[10px] font-bold text-amber-700">HEAD</span>}</p>
                          <p className="truncate text-xs text-stone-400">{[m.employee_code, m.designation].filter(Boolean).join(" · ") || m.email}</p>
                        </div>
                      </Link>
                    </td>
                    <td className="px-4 py-3"><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-bold", ROLE_STYLE[m.role])}>{ROLE_LABEL[m.role]}</span></td>
                    <td className="px-4 py-3 text-stone-600">{m.reports_to ?? <span className="text-stone-300">—</span>}</td>
                    <td className="px-4 py-3"><TodayDot e={m} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
