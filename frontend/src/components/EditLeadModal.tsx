import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { errorMessage, type Lead, type Temperature } from "@/lib/api";
import { useFieldPrefs } from "@/lib/fieldPrefs";
import { useUpdateLead } from "@/lib/queries";
import { FieldPicker } from "./FieldPicker";
import { ExtraFieldInputs, SourceSelect, useFormFieldOptions, type ExtraValues } from "./LeadExtraFields";
import { TemperaturePicker } from "./Temperature";
import { Modal, Spinner } from "./ui";

/**
 * Edit a lead: the basics plus the fields picked in "Edit fields" (the same list as the Leads table and
 * New lead). Only the fields on screen are saved, so hidden details are never wiped.
 */
export function EditLeadModal({ lead, open, onClose }: { lead: Lead; open: boolean; onClose: () => void }) {
  const update = useUpdateLead();
  const [picked, setPicked] = useFieldPrefs();
  const options = useFormFieldOptions();
  const [f, setF] = useState({ name: lead.name, phone: lead.phone ?? "", email: lead.email ?? "", source: lead.source ?? "" });
  const [extra, setExtra] = useState<ExtraValues>({
    city: lead.city ?? "",
    company: lead.company ?? "",
    requirement: lead.requirement ?? "",
    budget: lead.budget ?? "",
    deal_value: lead.deal_value ? String(lead.deal_value / 100000) : "",
    owner_id: lead.owner_id ? String(lead.owner_id) : "",
    expected_close_on: lead.expected_close_on ?? "",
  });
  const [temperature, setTemperature] = useState<Temperature | null>(lead.temperature ?? null);
  const [custom, setCustom] = useState<Record<string, string>>(lead.custom_fields ?? {});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const shown = new Set(picked.filter((k) => options.some((o) => o.key === k)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Parameters<typeof update.mutateAsync>[0] = {
      id: lead.id,
      name: f.name.trim(),
      phone: f.phone.trim() || null,
      email: f.email.trim() || null,
      source: f.source.trim() || null,
      temperature,
    };
    if (shown.has("city")) body.city = extra.city.trim() || null;
    if (shown.has("company")) body.company = extra.company.trim() || null;
    if (shown.has("requirement")) body.requirement = extra.requirement.trim() || null;
    if (shown.has("budget")) body.budget = extra.budget.trim() || null;
    if (shown.has("deal_value")) body.deal_value = extra.deal_value ? parseFloat(extra.deal_value) * 100000 : 0;
    if (shown.has("expected_close_on")) body.expected_close_on = extra.expected_close_on || null;
    if (shown.has("owner")) body.owner_id = extra.owner_id ? Number(extra.owner_id) : null;
    // The server replaces the whole set, so send every value: edited ones plus the hidden ones as they were.
    if ([...shown].some((k) => k.startsWith("cf:"))) body.custom_fields = { ...(lead.custom_fields ?? {}), ...custom };
    try {
      await update.mutateAsync(body);
      toast.success("Lead updated");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Edit lead" width="max-w-2xl">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <FieldPicker className="sm:col-span-2" inline hint="Showing the same fields as your Leads table." options={options} selected={picked} onChange={setPicked} />
        <div className="sm:col-span-2">
          <label className="label" htmlFor="e-name">Full name *</label>
          <input id="e-name" className="input" required value={f.name} onChange={set("name")} />
        </div>
        <div>
          <label className="label" htmlFor="e-phone">Mobile</label>
          <input id="e-phone" className="input" inputMode="tel" value={f.phone} onChange={set("phone")} />
        </div>
        <div>
          <label className="label" htmlFor="e-email">Email</label>
          <input id="e-email" type="email" className="input" value={f.email} onChange={set("email")} />
        </div>
        <div>
          <label className="label" htmlFor="e-source">Source</label>
          <SourceSelect id="e-source" value={f.source} onChange={(v) => setF((s) => ({ ...s, source: v }))} />
        </div>
        <div>
          <p className="label">Lead type</p>
          <TemperaturePicker value={temperature} onChange={setTemperature} />
        </div>
        <ExtraFieldInputs keys={picked} values={extra} onChange={setExtra} custom={custom} onCustomChange={setCustom} idPrefix="e" />

        <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={update.isPending || !f.name.trim()}>
            {update.isPending && <Spinner className="size-4 text-white" />} Save changes
          </button>
        </div>
      </form>
    </Modal>
  );
}
