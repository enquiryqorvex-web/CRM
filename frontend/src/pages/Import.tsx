import { useRef, useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, Copy, Download, FileSpreadsheet, Sparkles, UploadCloud, XCircle } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Spinner } from "@/components/ui";
import { api, downloadLeadTemplate, errorMessage, type ImportResult } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";

const FIELD_LABEL: Record<string, string> = {
  name: "Name",
  phone: "Mobile",
  email: "Email",
  company: "Company",
  city: "City",
  source: "Source",
  requirement: "Requirement",
  budget: "Budget",
  deal_value: "Deal value",
};

export default function ImportPage() {
  const { isManager } = useAuth();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [assign, setAssign] = useState(isManager ? "round_robin" : "me");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  function pick(f: File | undefined) {
    if (!f) return;
    if (!/\.(xlsx|xlsm|csv)$/i.test(f.name)) {
      toast.error("Please upload a .xlsx or .csv file");
      return;
    }
    setFile(f);
    setResult(null);
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await api.post<ImportResult>("/api/leads/import", fd, { params: { assign, source: source || undefined } });
      setResult(r.data);
      qc.invalidateQueries();
      toast.success(`${r.data.created} leads imported`);
    } catch (e) {
      toast.error(errorMessage(e, "Import failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl animate-fade-in">
      <PageHeader title="Import leads" subtitle="Drop in any Excel or CSV. Qorvex finds the columns, cleans phone numbers and skips duplicates." />

      <div className="card space-y-6 p-6">
        <div className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-stone-50/70 p-4 sm:flex-row sm:items-center">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
            <FileSpreadsheet className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-stone-800">First time? Start from our sample sheet</p>
            <p className="text-xs text-stone-500">Standard columns plus your business's own lead fields, with 8 example leads and a "How to fill" tab.</p>
          </div>
          <button
            className="btn-outline shrink-0"
            onClick={() => downloadLeadTemplate().catch((e) => toast.error(errorMessage(e, "Download failed")))}
          >
            <Download className="size-4" /> Download sample Excel
          </button>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files[0]);
          }}
          onClick={() => input.current?.click()}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition",
            drag ? "border-brand-400 bg-brand-50" : file ? "border-emerald-300 bg-emerald-50/50" : "border-stone-200 hover:border-brand-300 hover:bg-stone-50",
          )}
        >
          <input ref={input} type="file" accept=".xlsx,.xlsm,.csv" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          {file ? (
            <>
              <FileSpreadsheet className="size-10 text-emerald-600" />
              <p className="mt-3 font-semibold text-stone-800">{file.name}</p>
              <p className="text-xs text-stone-500">{file.size < 1024 ? "< 1" : (file.size / 1024).toFixed(0)} KB · click to choose another file</p>
            </>
          ) : (
            <>
              <UploadCloud className="size-10 text-brand-500" />
              <p className="mt-3 font-semibold text-stone-800">Drag your Excel file here, or click to browse</p>
              <p className="mt-1 text-xs text-stone-500">.xlsx or .csv, up to 10 MB. First row should be the column headers.</p>
            </>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="assign">Assign leads to</label>
            <select id="assign" className="input" value={assign} onChange={(e) => setAssign(e.target.value)} disabled={!isManager}>
              {isManager && <option value="round_robin">Distribute equally to all reps</option>}
              <option value="me">Me</option>
              {isManager && <option value="unassigned">Leave unassigned</option>}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="src">Lead source (optional)</label>
            <input id="src" className="input" placeholder="Uses the file's Source column if empty" value={source} onChange={(e) => setSource(e.target.value)} />
          </div>
        </div>

        <button className="btn-primary w-full py-3" disabled={!file || busy} onClick={upload}>
          {busy ? <Spinner className="size-4 text-white" /> : <UploadCloud className="size-4" />}
          {busy ? "Importing…" : "Import leads"}
        </button>

        <div className="flex gap-3 rounded-xl bg-brand-50/60 p-4 text-sm text-brand-900/80">
          <Sparkles className="mt-0.5 size-4 shrink-0 text-brand-600" />
          <p>
            Column names like <b>Customer Name</b>, <b>Mobile No</b>, <b>Location</b> or <b>Remarks</b> are recognised automatically. Numbers are converted to{" "}
            <b>+91</b> format, and duplicates already in your CRM are skipped. Any other column (Course, Property Type, Vehicle Model…) is
            kept as a business detail on the lead, so nothing in your sheet is lost.
          </p>
        </div>
      </div>

      {result && (
        <div className="card mt-6 animate-fade-in p-6">
          <h3 className="text-sm font-bold text-stone-900">Import summary</h3>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {[
              { icon: CheckCircle2, label: "Imported", value: result.created, cls: "text-emerald-600 bg-emerald-50" },
              { icon: Copy, label: "Duplicates skipped", value: result.duplicates, cls: "text-amber-600 bg-amber-50" },
              { icon: XCircle, label: "Invalid rows", value: result.invalid, cls: "text-rose-600 bg-rose-50" },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-stone-100 p-4">
                <span className={cn("grid size-8 place-items-center rounded-lg", s.cls)}>
                  <s.icon className="size-4" />
                </span>
                <p className="mt-3 text-2xl font-extrabold tabular-nums text-stone-900">{s.value}</p>
                <p className="text-xs text-stone-500">{s.label}</p>
              </div>
            ))}
          </div>
          <div className="mt-5">
            <p className="label">Columns we matched</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(result.column_mapping).map(([field, header]) => (
                <span key={field} className="rounded-lg bg-stone-100 px-2.5 py-1 text-xs text-stone-600">
                  “{header}” → <b className="text-stone-800">{FIELD_LABEL[field] ?? field}</b>
                </span>
              ))}
            </div>
            {result.custom_columns?.length > 0 && (
              <>
                <p className="label mt-4">Saved as business details</p>
                <div className="flex flex-wrap gap-2">
                  {result.custom_columns.map((h) => (
                    <span key={h} className="rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-800">{h}</span>
                  ))}
                </div>
                <p className="mt-2 text-xs text-stone-500">
                  These show on each lead under Business details.{isManager && <> Manage them in <Link to="/settings/lead-fields" className="font-semibold text-brand-700 hover:underline">Lead fields</Link>.</>}
                </p>
              </>
            )}
          </div>
          {result.errors.length > 0 && (
            <div className="mt-5 rounded-xl bg-rose-50/60 p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
                <AlertTriangle className="size-3.5" /> Rows we couldn't import
              </p>
              <ul className="mt-2 space-y-1 text-xs text-rose-700/80">
                {result.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          <Link to="/leads?sort=created" className="btn-primary mt-6">
            View imported leads <ArrowRight className="size-4" />
          </Link>
        </div>
      )}
    </div>
  );
}
