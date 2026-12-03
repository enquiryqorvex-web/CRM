import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useCreateLead, useSources, useUsers } from "@/lib/queries";
import { CustomFieldInputs } from "./CustomFields";
import { Modal, Spinner } from "./ui";

const DEFAULT_SOURCES = ["Facebook Ads", "Google Ads", "Website", "Walk-in", "Referral", "99acres", "MagicBricks", "Housing.com"];

export function LeadFormModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, isManager } = useAuth();
  const users = useUsers();
  const sources = useSources();
  const create = useCreateLead();
  const navigate = useNavigate();
  const [f, setF] = useState({ name: "", phone: "", email: "", company: "", city: "", source: "", requirement: "", budget: "", deal_value: "", owner_id: "" });
  const [custom, setCustom] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const allSources = [...new Set([...(sources.data ?? []), ...DEFAULT_SOURCES])];

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const lead = await create.mutateAsync({
        name: f.name.trim(),
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        company: f.company.trim() || null,
        city: f.city.trim() || null,
        source: f.source || null,
        requirement: f.requirement.trim() || null,
        budget: f.budget.trim() || null,
        deal_value: f.deal_value ? parseFloat(f.deal_value) * 100000 : 0,
        owner_id: f.owner_id ? Number(f.owner_id) : isManager ? null : user?.id,
        custom_fields: custom,
      });
      toast.success("Lead created", { description: lead.name });
      setF({ name: "", phone: "", email: "", company: "", city: "", source: "", requirement: "", budget: "", deal_value: "", owner_id: "" });
      setCustom({});
      onClose();
      navigate(`/leads/${lead.id}`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New lead" width="max-w-2xl">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="lf-name">Full name *</label>
          <input id="lf-name" className="input" required autoFocus value={f.name} onChange={set("name")} placeholder="e.g. Karthik Subramanian" />
        </div>
        <div>
          <label className="label" htmlFor="lf-phone">Mobile</label>
          <input id="lf-phone" className="input" inputMode="tel" value={f.phone} onChange={set("phone")} placeholder="98765 43210" />
        </div>
        <div>
          <label className="label" htmlFor="lf-email">Email</label>
          <input id="lf-email" type="email" className="input" value={f.email} onChange={set("email")} placeholder="name@example.com" />
        </div>
        <div>
          <label className="label" htmlFor="lf-city">City</label>
          <input id="lf-city" className="input" value={f.city} onChange={set("city")} placeholder="Chennai" />
        </div>
        <div>
          <label className="label" htmlFor="lf-source">Source</label>
          <select id="lf-source" className="input" value={f.source} onChange={set("source")}>
            <option value="">Select source</option>
            {allSources.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label" htmlFor="lf-req">Requirement</label>
          <input id="lf-req" className="input" value={f.requirement} onChange={set("requirement")} placeholder="3 BHK near OMR, ready to move" />
        </div>
        <div>
          <label className="label" htmlFor="lf-budget">Budget</label>
          <input id="lf-budget" className="input" value={f.budget} onChange={set("budget")} placeholder="60-75 L" />
        </div>
        <div>
          <label className="label" htmlFor="lf-value">Expected deal value (₹ Lakhs)</label>
          <input id="lf-value" className="input" inputMode="decimal" value={f.deal_value} onChange={(e) => setF((s) => ({ ...s, deal_value: e.target.value.replace(/[^\d.]/g, "") }))} placeholder="68" />
        </div>
        <CustomFieldInputs idPrefix="lf" values={custom} onChange={setCustom} />
        {isManager && (
          <div className="sm:col-span-2">
            <label className="label" htmlFor="lf-owner">Assign to</label>
            <select id="lf-owner" className="input" value={f.owner_id} onChange={set("owner_id")}>
              <option value="">Unassigned</option>
              {users.data?.filter((u) => u.is_active).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} {u.role !== "rep" ? `(${u.role})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={create.isPending || !f.name.trim()}>
            {create.isPending && <Spinner className="size-4 text-white" />} Create lead
          </button>
        </div>
      </form>
    </Modal>
  );
}
