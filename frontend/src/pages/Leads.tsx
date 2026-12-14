import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight, FileSpreadsheet, Pencil, Plus, Search, Upload, Users } from "lucide-react";
import { toast } from "sonner";
import { downloadLeadTemplate, errorMessage } from "@/lib/api";
import { Avatar, EmptyState, PageHeader, ScoreBadge, Spinner, StagePill } from "@/components/ui";
import type { Lead, Stage } from "@/lib/api";
import { EditLeadModal } from "@/components/EditLeadModal";
import { LeadFormModal } from "@/components/LeadFormModal";
import { TEMPERATURES, TemperaturePill } from "@/components/Temperature";
import { useAuth } from "@/lib/auth";
import { STAGES } from "@/lib/constants";
import { cn, dateTime, inr, phoneDisplay, relTime } from "@/lib/format";
import { useLeadFields, useLeads, useSources, useUsers } from "@/lib/queries";
import { useFieldPrefs } from "@/lib/fieldPrefs";
import { FieldPicker } from "@/components/FieldPicker";
import { BulkBar } from "@/components/BulkBar";

interface Column {
  key: string;
  label: string;
  right?: boolean;
  cell: (l: Lead) => ReactNode;
}

const SORTS = [
  { key: "score", label: "Priority score" },
  { key: "followup", label: "Next follow-up" },
  { key: "created", label: "Newest" },
  { key: "updated", label: "Recently updated" },
  { key: "value", label: "Deal value" },
  { key: "name", label: "Name A–Z" },
];

export default function LeadsPage() {
  const { isManager } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Lead | null>(null);
  const [creating, setCreating] = useState(false);
  const q = params.get("q") ?? "";
  const stages = params.getAll("stage") as Stage[];
  const owner = params.get("owner") ?? "";
  const source = params.get("source") ?? "";
  const temperature = params.get("temperature") ?? "";
  const sort = params.get("sort") ?? "score";
  const page = Number(params.get("page") ?? 1);
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);

  const users = useUsers();
  const sources = useSources();
  const { data, isLoading, isFetching } = useLeads({
    q: q || undefined,
    stage: stages.length ? stages : undefined,
    owner_id: owner ? Number(owner) : undefined,
    source: source || undefined,
    temperature: temperature || undefined,
    sort,
    page,
    page_size: 25,
  });

  function update(patch: Record<string, string | string[] | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      p.delete(k);
      if (Array.isArray(v)) v.forEach((x) => p.append(k, x));
      else if (v) p.set(k, v);
    }
    if (!("page" in patch)) p.delete("page");
    setParams(p, { replace: true });
  }

  // Debounced search
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => update({ q: text.trim() || null }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  // Ticked leads for a bulk action. Cleared whenever the list itself changes (filters, page).
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const listKey = params.toString();
  useEffect(() => setPicked(new Set()), [listKey]);
  const pageIds = data?.items.map((l) => l.id) ?? [];
  const allPicked = pageIds.length > 0 && pageIds.every((id) => picked.has(id));
  const togglePick = (id: number) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const togglePage = () => setPicked(allPicked ? new Set() : new Set(pageIds));

  const toggleStage = (s: Stage) => update({ stage: stages.includes(s) ? stages.filter((x) => x !== s) : [...stages, s] });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  // Columns: the basics are always shown; "Edit fields" adds more (saved per user).
  const leadFields = useLeadFields();
  const customDefs = leadFields.data?.fields ?? [];
  const [extraCols, setExtraCols] = useFieldPrefs();
  const dash = <span className="text-stone-400">—</span>;
  const basicCols: Column[] = [
    {
      key: "name",
      label: "Name",
      cell: (l) => (
        <div className="flex min-w-44 items-center gap-3">
          <Avatar name={l.name} size="sm" />
          <span className="font-semibold text-stone-900 group-hover:text-brand-700">{l.name}</span>
        </div>
      ),
    },
    { key: "phone", label: "Phone", cell: (l) => (l.phone ? <span className="tabular-nums text-stone-700">{phoneDisplay(l.phone)}</span> : dash) },
    { key: "email", label: "Email", cell: (l) => (l.email ? <span className="text-stone-600">{l.email}</span> : dash) },
    { key: "source", label: "Source", cell: (l) => (l.source ? <span className="text-stone-600">{l.source}</span> : dash) },
    { key: "temperature", label: "Type", cell: (l) => <TemperaturePill value={l.temperature} /> },
  ];
  const optionalCols: Column[] = [
    { key: "stage", label: "Stage", cell: (l) => <StagePill stage={l.stage} /> },
    { key: "score", label: "Score", cell: (l) => <ScoreBadge score={l.score} /> },
    { key: "deal_value", label: "Value", right: true, cell: (l) => <span className="font-semibold tabular-nums text-stone-700">{inr(l.deal_value)}</span> },
    ...(isManager ? [{ key: "owner", label: "Owner", cell: (l: Lead) => (l.owner_name ? <span className="text-stone-600">{l.owner_name}</span> : <span className="text-stone-400">Unassigned</span>) }] : []),
    { key: "city", label: "City", cell: (l) => l.city ?? dash },
    { key: "company", label: "Company", cell: (l) => l.company ?? dash },
    { key: "requirement", label: "Requirement", cell: (l) => (l.requirement ? <span className="block max-w-64 truncate" title={l.requirement}>{l.requirement}</span> : dash) },
    { key: "budget", label: "Budget", cell: (l) => l.budget ?? dash },
    {
      key: "next_followup",
      label: "Next follow-up",
      cell: (l) =>
        l.next_followup_at ? (
          <span className={new Date(l.next_followup_at) < new Date() ? "font-semibold text-rose-600" : "text-stone-600"}>{dateTime(l.next_followup_at)}</span>
        ) : (
          dash
        ),
    },
    { key: "expected_close_on", label: "Expected close", cell: (l) => (l.expected_close_on ? <span className="tabular-nums text-stone-600">{new Date(l.expected_close_on + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</span> : dash) },
    { key: "last_contact", label: "Last contact", cell: (l) => <span className="text-stone-500">{relTime(l.last_contacted_at)}</span> },
    ...customDefs.map(
      (d): Column => ({ key: `cf:${d.key}`, label: d.label, cell: (l) => (l.custom_fields?.[d.key] ? <span className="text-stone-600">{l.custom_fields[d.key]}</span> : dash) }),
    ),
  ];
  const columnOptions = optionalCols.map((c) => ({ key: c.key, label: c.label }));
  const columns = [...basicCols, ...extraCols.map((k) => optionalCols.find((c) => c.key === k)).filter((c): c is Column => !!c)];
  const empty = (
    <EmptyState
      icon={<Users className="size-6" />}
      title="No leads found"
      hint={q || stages.length || source || temperature || owner ? "Try a different search or clear the filters." : "Add your first lead or import your Excel sheet."}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <button className="btn-primary" onClick={() => setCreating(true)}><Plus className="size-4" /> New lead</button>
          <Link to="/import" className="btn-outline"><Upload className="size-4" /> Import leads</Link>
        </div>
      }
    />
  );

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Leads"
        subtitle={data ? `${data.total.toLocaleString("en-IN")} leads${isManager ? " across the team" : " assigned to you"}` : " "}
        actions={
          <>
            <button
              className="btn-ghost px-2.5 py-1.5 text-xs"
              title="Download a sample Excel sheet with the right columns"
              onClick={() => downloadLeadTemplate().catch((e) => toast.error(errorMessage(e, "Download failed")))}
            >
              <FileSpreadsheet className="size-3.5 text-brand-600" /> Sample Excel
            </button>
            <Link to="/import" className="btn-outline px-3 py-1.5 text-xs" title="Import leads from Excel or CSV">
              <Upload className="size-3.5" /> Import leads
            </Link>
          </>
        }
      />

      <div className="card mb-4 space-y-3 p-4">
        <div className="flex flex-wrap gap-3">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className="input pl-9" placeholder="Search name, phone, email, city…" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <button className="btn-primary shrink-0" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New lead
          </button>
          {isManager && (
            <select className="input w-auto" value={owner} onChange={(e) => update({ owner: e.target.value || null })} aria-label="Owner">
              <option value="">All owners</option>
              {users.data?.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          )}
          <select className="input w-auto" value={source} onChange={(e) => update({ source: e.target.value || null })} aria-label="Source">
            <option value="">All sources</option>
            {sources.data?.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <select className="input w-auto" value={temperature} onChange={(e) => update({ temperature: e.target.value || null })} aria-label="Lead type">
            <option value="">All types</option>
            {TEMPERATURES.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {STAGES.map((s) => {
            const on = stages.includes(s.key);
            return (
              <button
                key={s.key}
                onClick={() => toggleStage(s.key)}
                className={cn("chip", on ? "border-brand-300 bg-brand-50 text-brand-700" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
              >
                <span className={cn("size-1.5 rounded-full", s.dot)} />
                {s.label}
              </button>
            );
          })}
          {(stages.length > 0 || q || owner || source || temperature) && (
            <button className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          )}
          <select className="input ml-auto w-auto py-1.5 text-xs" value={sort} onChange={(e) => update({ sort: e.target.value })} aria-label="Sort">
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>Sort: {s.label}</option>
            ))}
          </select>
          {/* On phones there is no table header, so the button stays here */}
          <FieldPicker options={columnOptions} selected={extraCols} onChange={setExtraCols} className="md:hidden" />
          {isFetching && <Spinner className="size-4" />}
        </div>
      </div>

      <div className="card overflow-hidden">
        {picked.size > 0 && <BulkBar ids={[...picked]} onDone={() => setPicked(new Set())} />}
        {isLoading ? (
          <div className="grid h-64 place-items-center"><Spinner className="size-7" /></div>
        ) : (
          <>
            {/* Desktop table: the basics, plus the columns picked in "Edit fields" */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    <th className="w-10 py-3 pl-5">
                      <input type="checkbox" className="size-4 accent-brand-600" checked={allPicked} onChange={togglePage} aria-label="Select all leads on this page" disabled={!pageIds.length} />
                    </th>
                    {columns.map((c) => (
                      <th key={c.key} className={cn("whitespace-nowrap px-5 py-3", c.right && "text-right")}>{c.label}</th>
                    ))}
                    <th className="sticky right-0 w-16 bg-stone-50 px-4 py-1.5 text-right">
                      <FieldPicker options={columnOptions} selected={extraCols} onChange={setExtraCols} iconOnly className="inline-block" />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {!data?.items.length ? (
                    <tr>
                      <td colSpan={columns.length + 2}>{empty}</td>
                    </tr>
                  ) : (
                    data.items.map((l) => (
                      <tr key={l.id} onClick={() => navigate(`/leads/${l.id}`)} className={cn("group cursor-pointer border-b border-stone-100 text-stone-600 transition-colors last:border-0 hover:bg-stone-50", picked.has(l.id) && "bg-brand-50/60")}>
                        <td className="py-3.5 pl-5" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" className="size-4 accent-brand-600" checked={picked.has(l.id)} onChange={() => togglePick(l.id)} aria-label={`Select ${l.name}`} />
                        </td>
                        {columns.map((c) => (
                          <td key={c.key} className={cn("whitespace-nowrap px-5 py-3.5", c.right && "text-right")}>{c.cell(l)}</td>
                        ))}
                        <td className="sticky right-0 bg-white px-4 py-2 text-right transition-colors group-hover:bg-stone-50">
                          <button
                            className="rounded-lg p-2 text-stone-400 transition hover:bg-white hover:text-brand-700 hover:shadow-card"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditing(l);
                            }}
                            title={`Edit ${l.name}`}
                            aria-label={`Edit ${l.name}`}
                          >
                            <Pencil className="size-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            {!data?.items.length ? (
              <div className="md:hidden">{empty}</div>
            ) : (
              <ul className="divide-y divide-stone-100 md:hidden">
                {data.items.map((l) => (
                  <li key={l.id}>
                    <Link to={`/leads/${l.id}`} className="flex items-center gap-3 px-4 py-3">
                      <Avatar name={l.name} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-stone-800">{l.name}</p>
                        <p className="truncate text-xs tabular-nums text-stone-500">
                          {phoneDisplay(l.phone)}
                          {l.source ? ` · ${l.source}` : ""}
                        </p>
                      </div>
                      {l.temperature && <TemperaturePill value={l.temperature} />}
                      <button
                        className="rounded-lg p-2 text-stone-400 hover:bg-stone-100 hover:text-brand-700"
                        onClick={(e) => {
                          e.preventDefault();
                          setEditing(l);
                        }}
                        aria-label={`Edit ${l.name}`}
                      >
                        <Pencil className="size-4" />
                      </button>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center justify-between border-t border-stone-100 px-5 py-3 text-sm text-stone-500">
              <span>
                Page {page} of {pages}
              </span>
              <div className="flex gap-1">
                <button className="btn-ghost px-2.5 py-1.5" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })} aria-label="Previous page">
                  <ChevronLeft className="size-4" />
                </button>
                <button className="btn-ghost px-2.5 py-1.5" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })} aria-label="Next page">
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      <LeadFormModal open={creating} onClose={() => setCreating(false)} />
      {editing && <EditLeadModal key={editing.id} lead={editing} open onClose={() => setEditing(null)} />}
    </div>
  );
}
