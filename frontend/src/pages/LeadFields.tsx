import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Download, Info, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, PageLoader, Spinner } from "@/components/ui";
import { downloadLeadTemplate, errorMessage, type LeadFieldDef } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useLeadFields, useSaveLeadFields } from "@/lib/queries";

/* Every business asks its leads different things: a builder needs BHK and location, an institute
   needs course and qualification, a car dealer needs model and fuel. Admins and managers pick the
   extra lead fields here; they show up in the lead forms, the lead page and the sample Excel. */

const TYPES: { value: LeadFieldDef["type"]; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "select", label: "Dropdown" },
];

type Row = LeadFieldDef & { optionsText: string; isNew?: boolean };

const toRows = (fields: LeadFieldDef[]): Row[] => fields.map((f) => ({ ...f, optionsText: f.options.join(", ") }));
const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "field";

export default function LeadFieldsPage() {
  const { isManager } = useAuth();
  const q = useLeadFields();
  const save = useSaveLeadFields();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [preset, setPreset] = useState("");

  useEffect(() => {
    if (q.data && rows === null) setRows(toRows(q.data.fields));
  }, [q.data, rows]);

  if (!q.data || !rows) return <PageLoader />;
  const data = q.data;
  const dirty = JSON.stringify(rows.map(({ label, type, optionsText }) => [label, type, optionsText])) !==
    JSON.stringify(toRows(data.fields).map(({ label, type, optionsText }) => [label, type, optionsText]));

  const patch = (i: number, p: Partial<Row>) => setRows((r) => r!.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const n = [...r!];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });

  async function submit() {
    const used = new Set<string>();
    const out: LeadFieldDef[] = [];
    for (const r of rows!) {
      const label = r.label.trim();
      if (!label) continue;
      // New fields get a key from their label; existing fields keep theirs so saved values stay linked.
      let key = r.isNew ? slug(label) : r.key;
      for (let n = 2; used.has(key); n++) key = `${slug(label)}_${n}`;
      used.add(key);
      out.push({ key, label, type: r.type, options: r.type === "select" ? r.optionsText.split(",").map((o) => o.trim()).filter(Boolean) : [] });
    }
    try {
      const d = await save.mutateAsync(out);
      setRows(toRows(d.fields));
      toast.success("Lead fields saved", { description: "Lead forms and the sample Excel now use these fields." });
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  }

  async function reset() {
    if (!confirm(`Go back to the default fields for ${data.industry ?? "your industry"}? Values already saved on leads are kept.`)) return;
    try {
      const d = await save.mutateAsync(null);
      setRows(toRows(d.fields));
      toast.success("Default fields restored");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="mx-auto max-w-4xl animate-fade-in">
      <PageHeader
        title="Lead fields"
        subtitle="The extra details your business collects for every lead. They appear in Add lead, Edit lead, the lead page and the sample Excel."
        actions={
          <button className="btn-outline" onClick={() => downloadLeadTemplate().catch((e) => toast.error(errorMessage(e, "Download failed")))} disabled={dirty} title={dirty ? "Save first" : undefined}>
            <Download className="size-4" /> Sample Excel
          </button>
        }
      />

      <div className="card mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <label className="label" htmlFor="preset">Start from a ready-made set</label>
          <select id="preset" className="input" value={preset} onChange={(e) => setPreset(e.target.value)} disabled={!isManager}>
            <option value="">Choose your business type…</option>
            {Object.keys(data.presets).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
        <button
          className="btn-outline shrink-0"
          disabled={!preset || !isManager}
          onClick={() => {
            const have = new Set(rows.map((r) => r.label.trim().toLowerCase()));
            const add = data.presets[preset].filter((f) => !have.has(f.label.toLowerCase()));
            setRows([...rows, ...toRows(add).map((r) => ({ ...r, isNew: true }))]);
            toast.success(add.length ? `${add.length} fields added. Review and save.` : "All of these fields are already in your list");
          }}
        >
          <Plus className="size-4" /> Add these fields
        </button>
      </div>

      <div className="card overflow-hidden">
        <div className="hidden grid-cols-[1fr_140px_1.3fr_auto] gap-3 border-b border-stone-100 bg-stone-50 px-4 py-2.5 text-xs font-semibold text-stone-500 md:grid">
          <span>Field name</span>
          <span>Type</span>
          <span>Dropdown choices (comma separated)</span>
          <span className="w-[104px]" />
        </div>
        {rows.length === 0 && <p className="p-6 text-center text-sm text-stone-500">No fields. Add one below or pick a ready-made set above.</p>}
        <ul className="divide-y divide-stone-100">
          {rows.map((r, i) => (
            <li key={i} className="grid gap-2 p-4 md:grid-cols-[1fr_140px_1.3fr_auto] md:items-center md:gap-3 md:py-3">
              <input className="input" placeholder="e.g. Course Interested" value={r.label} maxLength={60} onChange={(e) => patch(i, { label: e.target.value })} disabled={!isManager} aria-label="Field name" />
              <select className="input" value={r.type} onChange={(e) => patch(i, { type: e.target.value as Row["type"] })} disabled={!isManager} aria-label="Type">
                {TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              <input
                className={cn("input", r.type !== "select" && "opacity-40")}
                placeholder={r.type === "select" ? "Online, Offline, Hybrid" : "Only for Dropdown"}
                value={r.type === "select" ? r.optionsText : ""}
                disabled={r.type !== "select" || !isManager}
                onChange={(e) => patch(i, { optionsText: e.target.value })}
                aria-label="Dropdown choices"
              />
              {isManager && (
                <div className="flex justify-end gap-1">
                  <button className="btn-ghost px-2" disabled={i === 0} onClick={() => move(i, -1)} title="Move up"><ArrowUp className="size-4" /></button>
                  <button className="btn-ghost px-2" disabled={i === rows.length - 1} onClick={() => move(i, 1)} title="Move down"><ArrowDown className="size-4" /></button>
                  <button className="btn-ghost px-2 text-rose-600 hover:bg-rose-50" onClick={() => setRows(rows.filter((_, j) => j !== i))} title="Remove field"><Trash2 className="size-4" /></button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {isManager && (
          <div className="flex flex-col gap-2 border-t border-stone-100 bg-stone-50/60 p-4 sm:flex-row sm:items-center">
            <button className="btn-outline" onClick={() => setRows([...rows, { key: "", label: "", type: "text", options: [], optionsText: "", isNew: true }])}>
              <Plus className="size-4" /> Add field
            </button>
            <div className="flex-1" />
            {data.is_custom && (
              <button className="btn-ghost" onClick={reset} disabled={save.isPending}>
                <RotateCcw className="size-4" /> Default for {data.industry ?? "my industry"}
              </button>
            )}
            <button className="btn-primary" onClick={submit} disabled={!dirty || save.isPending}>
              {save.isPending ? <Spinner className="size-4 text-white" /> : <Save className="size-4" />} Save fields
            </button>
          </div>
        )}
      </div>

      <div className="mt-4 flex gap-3 rounded-xl bg-brand-50/60 p-4 text-sm text-brand-900/80">
        <Info className="mt-0.5 size-4 shrink-0 text-brand-600" />
        <p>
          Name, Mobile, Email, Company, City, Source, Requirement, Budget and Deal value are always there. Removing a field here only hides it from
          forms; details already saved on leads are kept. When you import an Excel sheet, columns we don't know are added here automatically, so no
          data is lost.
        </p>
      </div>
    </div>
  );
}
