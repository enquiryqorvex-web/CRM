import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Modal, PageHeader, PageLoader, PasswordInput, Spinner } from "@/components/ui";
import { api, errorMessage, type Role } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useDashboard, useUsers } from "@/lib/queries";

const ROLE_STYLE: Record<Role, string> = {
  admin: "bg-violet-50 text-violet-700",
  manager: "bg-sky-50 text-sky-700",
  rep: "bg-stone-100 text-stone-600",
};

export default function TeamPage() {
  const { user, isManager } = useAuth();
  const users = useUsers();
  const dash = useDashboard();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: "", email: "", phone: "", password: "", role: "rep" as Role });

  if (!isManager) return <Navigate to="/" replace />;
  if (users.isLoading) return <PageLoader />;
  const stats = Object.fromEntries((dash.data?.leaderboard ?? []).map((r) => [r.user_id, r]));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("/api/users", { ...f, phone: f.phone || null });
      toast.success(`${f.name} added to the team`);
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      setF({ name: "", email: "", phone: "", password: "", role: "rep" });
      setOpen(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Team"
        subtitle={`${users.data?.length ?? 0} members in ${user?.org.name}`}
        actions={
          <button className="btn-primary" onClick={() => setOpen(true)}>
            <UserPlus className="size-4" /> Add member
          </button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {users.data?.map((u) => {
          const s = stats[u.id];
          return (
            <div key={u.id} className="card p-5">
              <div className="flex items-center gap-3">
                <Avatar name={u.name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-stone-800">{u.name}</p>
                  <p className="truncate text-xs text-stone-500">{u.email}</p>
                </div>
                <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize", ROLE_STYLE[u.role])}>{u.role}</span>
              </div>
              {s && (
                <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-stone-50 p-3 text-center">
                  <div>
                    <p className="text-lg font-bold tabular-nums text-stone-900">{s.calls_week}</p>
                    <p className="text-[11px] text-stone-500">calls / wk</p>
                  </div>
                  <div>
                    <p className="text-lg font-bold tabular-nums text-stone-900">{s.open_leads}</p>
                    <p className="text-[11px] text-stone-500">open leads</p>
                  </div>
                  <div>
                    <p className="text-lg font-bold tabular-nums text-emerald-600">{s.won_month}</p>
                    <p className="text-[11px] text-stone-500">won / mo</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="Add team member">
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="t-name">Name</label>
            <input id="t-name" className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="t-email">Email</label>
            <input id="t-email" type="email" className="input" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label" htmlFor="t-phone">Mobile</label>
              <input id="t-phone" className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="t-role">Role</label>
              <select id="t-role" className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
                <option value="rep">Sales rep / Telecaller</option>
                <option value="manager">Manager</option>
                {user?.role === "admin" && <option value="admin">Admin</option>}
              </select>
            </div>
          </div>
          <div>
            <label className="label" htmlFor="t-pw">Temporary password</label>
            <PasswordInput id="t-pw" required minLength={8} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="At least 8 characters" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={busy}>
              {busy && <Spinner className="size-4 text-white" />} Add member
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
