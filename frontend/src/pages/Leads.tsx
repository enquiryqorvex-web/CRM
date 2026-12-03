import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight, FileSpreadsheet, Search, Upload, Users } from "lucide-react";
import { toast } from "sonner";
import { downloadLeadTemplate, errorMessage } from "@/lib/api";
import { Avatar, EmptyState, PageHeader, ScoreBadge, Spinner, StagePill } from "@/components/ui";
import type { Stage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { STAGES } from "@/lib/constants";
import { cn, dateTime, inr, phoneDisplay, relTime } from "@/lib/format";
import { useLeads, useSources, useUsers } from "@/lib/queries";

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
  const q = params.get("q") ?? "";
  const stages = params.getAll("stage") as Stage[];
  const owner = params.get("owner") ?? "";
  const source = params.get("source") ?? "";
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

  const toggleStage = (s: Stage) => update({ stage: stages.includes(s) ? stages.filter((x) => x !== s) : [...stages, s] });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Leads"
        subtitle={data ? `${data.total.toLocaleString("en-IN")} leads${isManager ? " across the team" : " assigned to you"}` : " "}
        actions={
          <>
            <button
              className="btn-outline"
              title="Download a sample Excel sheet with the right columns"
              onClick={() => downloadLeadTemplate().catch((e) => toast.error(errorMessage(e, "Download failed")))}
            >
              <FileSpreadsheet className="size-4 text-brand-600" /> Sample Excel
            </button>
            <Link to="/import" className="btn-outline">
              <Upload className="size-4" /> Import Excel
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
          <select className="input w-auto" value={sort} onChange={(e) => update({ sort: e.target.value })} aria-label="Sort">
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>Sort: {s.label}</option>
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
          {(stages.length > 0 || q || owner || source) && (
            <button className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          )}
          {isFetching && <Spinner className="size-4" />}
        </div>
      </div>

      <div className="card overflow-hidden">
        {isLoading ? (
          <div className="grid h-64 place-items-center"><Spinner className="size-7" /></div>
        ) : !data?.items.length ? (
          <EmptyState
            icon={<Users className="size-6" />}
            title="No leads found"
            hint={q || stages.length ? "Try a different search or clear the filters." : "Import your Excel sheet or add your first lead."}
            action={<Link to="/import" className="btn-primary"><Upload className="size-4" /> Import leads</Link>}
          />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[880px] text-sm">
                <thead>
                  <tr className="border-b border-stone-100 bg-stone-50/60 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                    <th className="px-5 py-3">Lead</th>
                    <th className="px-3 py-3">Stage</th>
                    <th className="px-3 py-3">Score</th>
                    <th className="px-3 py-3 text-right">Value</th>
                    {isManager && <th className="px-3 py-3">Owner</th>}
                    <th className="px-3 py-3">Source</th>
                    <th className="px-3 py-3">Next follow-up</th>
                    <th className="px-5 py-3">Last contact</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((l) => {
                    const overdue = l.next_followup_at && new Date(l.next_followup_at) < new Date();
                    return (
                      <tr key={l.id} onClick={() => navigate(`/leads/${l.id}`)} className="cursor-pointer border-b border-stone-50 transition last:border-0 hover:bg-brand-50/40">
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-3">
                            <Avatar name={l.name} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-stone-800">{l.name}</p>
                              <p className="truncate text-xs text-stone-500 tabular-nums">{phoneDisplay(l.phone)}{l.city ? ` · ${l.city}` : ""}</p>
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3"><StagePill stage={l.stage} /></td>
                        <td className="px-3 py-3"><ScoreBadge score={l.score} /></td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums text-stone-700">{inr(l.deal_value)}</td>
                        {isManager && <td className="whitespace-nowrap px-3 py-3 text-stone-600">{l.owner_name ?? <span className="text-stone-400">Unassigned</span>}</td>}
                        <td className="whitespace-nowrap px-3 py-3 text-stone-600">{l.source ?? "—"}</td>
                        <td className={cn("px-3 py-3 whitespace-nowrap", overdue ? "font-semibold text-rose-600" : "text-stone-600")}>
                          {l.next_followup_at ? dateTime(l.next_followup_at) : <span className="text-stone-400">—</span>}
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap text-stone-500">{relTime(l.last_contacted_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="divide-y divide-stone-100 md:hidden">
              {data.items.map((l) => (
                <li key={l.id}>
                  <Link to={`/leads/${l.id}`} className="flex items-center gap-3 px-4 py-3">
                    <Avatar name={l.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-stone-800">{l.name}</p>
                      <div className="mt-1 flex items-center gap-2">
                        <StagePill stage={l.stage} />
                        <span className="text-xs text-stone-500">{inr(l.deal_value)}</span>
                      </div>
                    </div>
                    <ScoreBadge score={l.score} />
                  </Link>
                </li>
              ))}
            </ul>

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
    </div>
  );
}
