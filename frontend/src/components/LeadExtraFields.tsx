import type { ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { useLeadFields, useSources, useUsers } from "@/lib/queries";
import { CustomFieldInput } from "./CustomFields";
import type { FieldOption } from "./FieldPicker";

/**
 * Optional lead fields that can appear in the New lead and Edit lead forms. Which ones show is the same
 * list the user picked in "Edit fields" (shared with the Leads table columns).
 */
export interface ExtraValues {
  city: string;
  company: string;
  requirement: string;
  budget: string;
  deal_value: string; // in lakhs
  owner_id: string;
  expected_close_on: string; // YYYY-MM-DD
}

export const EMPTY_EXTRA: ExtraValues = { city: "", company: "", requirement: "", budget: "", deal_value: "", owner_id: "", expected_close_on: "" };

/** Fields a form can edit (table-only columns like Score or Last contact are left out). */
export function useFormFieldOptions(): FieldOption[] {
  const { isManager } = useAuth();
  const defs = useLeadFields().data?.fields ?? [];
  return [
    { key: "city", label: "City" },
    { key: "company", label: "Company" },
    { key: "requirement", label: "Requirement" },
    { key: "budget", label: "Budget" },
    { key: "deal_value", label: "Value (₹ Lakhs)" },
    { key: "expected_close_on", label: "Expected close" },
    ...(isManager ? [{ key: "owner", label: "Owner" }] : []),
    ...defs.map((d) => ({ key: `cf:${d.key}`, label: d.label })),
  ];
}

export function ExtraFieldInputs({
  keys,
  values,
  onChange,
  custom,
  onCustomChange,
  idPrefix,
}: {
  keys: string[];
  values: ExtraValues;
  onChange: (v: ExtraValues) => void;
  custom: Record<string, string>;
  onCustomChange: (v: Record<string, string>) => void;
  idPrefix: string;
}) {
  const users = useUsers();
  const defs = useLeadFields().data?.fields ?? [];
  const options = useFormFieldOptions();
  const set = (k: keyof ExtraValues) => (e: { target: { value: string } }) => onChange({ ...values, [k]: e.target.value });

  const input = (k: string, id: string): ReactNode => {
    switch (k) {
      case "city":
        return <input id={id} className="input" value={values.city} onChange={set("city")} placeholder="Chennai" />;
      case "company":
        return <input id={id} className="input" value={values.company} onChange={set("company")} />;
      case "requirement":
        return <input id={id} className="input" value={values.requirement} onChange={set("requirement")} placeholder="3 BHK near OMR, ready to move" />;
      case "budget":
        return <input id={id} className="input" value={values.budget} onChange={set("budget")} placeholder="60-75 L" />;
      case "deal_value":
        return (
          <input
            id={id}
            className="input"
            inputMode="decimal"
            value={values.deal_value}
            onChange={(e) => onChange({ ...values, deal_value: e.target.value.replace(/[^\d.]/g, "") })}
            placeholder="68"
          />
        );
      case "expected_close_on":
        return <input id={id} type="date" className="input" value={values.expected_close_on} onChange={set("expected_close_on")} />;
      case "owner":
        return (
          <select id={id} className="input" value={values.owner_id} onChange={set("owner_id")}>
            <option value="">Unassigned</option>
            {users.data?.filter((u) => u.is_active || String(u.id) === values.owner_id).map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} {u.role !== "rep" ? `(${u.role})` : ""}
              </option>
            ))}
          </select>
        );
      default: {
        const def = defs.find((d) => `cf:${d.key}` === k);
        if (!def) return null;
        return <CustomFieldInput id={id} field={def} value={custom[def.key] ?? ""} onChange={(v) => onCustomChange({ ...custom, [def.key]: v })} />;
      }
    }
  };

  return (
    <>
      {keys
        .map((k) => options.find((o) => o.key === k))
        .filter((o): o is FieldOption => !!o)
        .map((o) => {
          const id = `${idPrefix}-${o.key.replace(":", "-")}`;
          return (
            <div key={o.key} className={o.key === "requirement" ? "sm:col-span-2" : undefined}>
              <label className="label" htmlFor={id}>{o.label}</label>
              {input(o.key, id)}
            </div>
          );
        })}
    </>
  );
}

const DEFAULT_SOURCES = ["Facebook Ads", "Google Ads", "Website", "Walk-in", "Referral", "99acres", "MagicBricks", "Housing.com"];

/** Lead source picker: the org's sources plus common ones, keeping a value that isn't in either list. */
export function SourceSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const sources = useSources();
  const all = [...new Set([...(sources.data ?? []), ...DEFAULT_SOURCES, ...(value ? [value] : [])])];
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Select source</option>
      {all.map((s) => (
        <option key={s}>{s}</option>
      ))}
    </select>
  );
}
