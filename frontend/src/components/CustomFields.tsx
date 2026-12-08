import { Link } from "react-router";
import { Settings2 } from "lucide-react";
import type { LeadFieldDef } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useLeadFields } from "@/lib/queries";

const titleCase = (k: string) => k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Company fields first, then any other details the lead already has (e.g. from an old import). */
export function fieldsWithExtras(fields: LeadFieldDef[], values: Record<string, string> | null | undefined): LeadFieldDef[] {
  const known = new Set(fields.map((f) => f.key));
  const extras = Object.keys(values ?? {})
    .filter((k) => !known.has(k))
    .map((k): LeadFieldDef => ({ key: k, label: titleCase(k), type: "text", options: [] }));
  return [...fields, ...extras];
}

/** One input for a company field (text, number, date or select). */
export function CustomFieldInput({ field: f, value: v, onChange, id }: { field: LeadFieldDef; value: string; onChange: (v: string) => void; id: string }) {
  if (f.type === "select")
    return (
      <select id={id} className="input bg-white" value={v} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select</option>
        {/* keep an old value that is no longer an option */}
        {v && !f.options.includes(v) && <option value={v}>{v}</option>}
        {f.options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    );
  return (
    <input
      id={id}
      className="input bg-white"
      type={f.type === "date" ? "date" : "text"}
      inputMode={f.type === "number" ? "decimal" : undefined}
      value={v}
      onChange={(e) => onChange(f.type === "number" ? e.target.value.replace(/[^\d.,-]/g, "") : e.target.value)}
    />
  );
}

/** Inputs for the company's own lead details, used by the new-lead and edit-lead forms. */
export function CustomFieldInputs({
  values,
  onChange,
  idPrefix,
}: {
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  idPrefix: string;
}) {
  const { isManager } = useAuth();
  const q = useLeadFields();
  const fields = fieldsWithExtras(q.data?.fields ?? [], values);
  const set = (k: string, v: string) => onChange({ ...values, [k]: v });

  if (!q.data) return null;
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-4 sm:col-span-2">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-stone-500">Business details</p>
        {isManager && (
          <Link to="/settings/lead-fields" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
            <Settings2 className="size-3.5" /> Edit fields
          </Link>
        )}
      </div>
      {fields.length === 0 ? (
        <p className="text-xs text-stone-500">No extra fields yet.{isManager && " Add fields like Course, Property Type or Vehicle Model from Edit fields."}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.key} className="min-w-0">
              <label className="label" htmlFor={`${idPrefix}-${f.key}`}>{f.label}</label>
              <CustomFieldInput id={`${idPrefix}-${f.key}`} field={f} value={values[f.key] ?? ""} onChange={(v) => set(f.key, v)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Read-only list for the lead page. */
export function CustomFieldList({ values }: { values: Record<string, string> | null }) {
  const q = useLeadFields();
  const fields = fieldsWithExtras(q.data?.fields ?? [], values);
  const shown = fields.filter((f) => values?.[f.key]);
  if (!shown.length) return <p className="text-sm text-stone-400">No details yet. Use the edit button to add them.</p>;
  return (
    <dl className="space-y-3.5 text-sm">
      {shown.map((f) => (
        <div key={f.key}>
          <dt className="text-xs text-stone-500">{f.label}</dt>
          <dd className="break-words font-medium text-stone-800">
            {f.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(values![f.key])
              ? new Date(values![f.key] + "T00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
              : values![f.key]}
          </dd>
        </div>
      ))}
    </dl>
  );
}
