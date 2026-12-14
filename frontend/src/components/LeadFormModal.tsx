import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { errorMessage, type Temperature } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useFieldPrefs } from "@/lib/fieldPrefs";
import { useCreateLead } from "@/lib/queries";
import { FieldPicker } from "./FieldPicker";
import { EMPTY_EXTRA, ExtraFieldInputs, SourceSelect, useFormFieldOptions, type ExtraValues } from "./LeadExtraFields";
import { TemperaturePicker } from "./Temperature";
import { Modal, Spinner } from "./ui";
import { DupBlocked, DupWarning } from "./Duplicates";
import { dupBlock, useDupCheck, type DupBlock } from "@/lib/duplicates";

const EMPTY_BASIC = { name: "", phone: "", email: "", source: "" };

/**
 * New lead: the basics (name, mobile, email, source, hot/warm/cold) plus the fields picked in
 * "Edit fields", the same list the Leads table and Edit lead use.
 */
export function LeadFormModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, isManager } = useAuth();
  const create = useCreateLead();
  const navigate = useNavigate();
  const [picked, setPicked] = useFieldPrefs();
  const options = useFormFieldOptions();
  const [f, setF] = useState(EMPTY_BASIC);
  const [extra, setExtra] = useState<ExtraValues>(EMPTY_EXTRA);
  const [temperature, setTemperature] = useState<Temperature | null>(null);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [blocked, setBlocked] = useState<DupBlock | null>(null);
  const live = useDupCheck({ name: f.name, phone: f.phone, email: f.email }, open && !blocked);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  function close() {
    setBlocked(null);
    onClose();
  }

  async function submit(e: FormEvent | null, override_reason?: string) {
    e?.preventDefault();
    try {
      const lead = await create.mutateAsync({
        override_reason,
        name: f.name.trim(),
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        source: f.source || null,
        temperature,
        company: extra.company.trim() || null,
        city: extra.city.trim() || null,
        requirement: extra.requirement.trim() || null,
        budget: extra.budget.trim() || null,
        deal_value: extra.deal_value ? parseFloat(extra.deal_value) * 100000 : 0,
        expected_close_on: extra.expected_close_on || null,
        owner_id: extra.owner_id ? Number(extra.owner_id) : isManager ? null : user?.id,
        custom_fields: custom,
      });
      toast.success("Lead created", { description: lead.name });
      setF(EMPTY_BASIC);
      setExtra(EMPTY_EXTRA);
      setTemperature(null);
      setCustom({});
      setBlocked(null);
      onClose();
      navigate(`/leads/${lead.id}`);
    } catch (err) {
      const b = dupBlock(err);
      if (b) setBlocked(b);
      else toast.error(errorMessage(err));
    }
  }

  return (
    <Modal open={open} onClose={close} title="New lead" width="max-w-2xl">
      {blocked ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <DupBlocked block={blocked} busy={create.isPending} onOverride={(r) => submit(null, r)} onClose={close} />
        </div>
      ) : (
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <FieldPicker className="sm:col-span-2" inline hint="Add the basics now. You can fill in the rest later." options={options} selected={picked} onChange={setPicked} />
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
          <label className="label" htmlFor="lf-source">Source</label>
          <SourceSelect id="lf-source" value={f.source} onChange={(v) => setF((s) => ({ ...s, source: v }))} />
        </div>
        <div>
          <p className="label">Lead type</p>
          <TemperaturePicker value={temperature} onChange={setTemperature} />
        </div>
        <ExtraFieldInputs keys={picked} values={extra} onChange={setExtra} custom={custom} onCustomChange={setCustom} idPrefix="lf" />
        {live.data && <DupWarning matches={live.data.matches} className="sm:col-span-2" />}

        <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
          <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={create.isPending || !f.name.trim()}>
            {create.isPending && <Spinner className="size-4 text-white" />} Create lead
          </button>
        </div>
      </form>
      )}
    </Modal>
  );
}
