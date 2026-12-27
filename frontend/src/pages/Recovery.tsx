/* Undo & Recovery Center: bring back deleted leads, see who changed what, undo a change or a whole bulk action. */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArchiveRestore, ChevronDown, History, Info, Lock, Search, Trash2, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, PageHeader, PageLoader, StagePill } from "@/components/ui";
import { Seg, Tabs } from "@/components/hrui";
import { GLASS_INPUT } from "@/components/MoneyGlass";
import { FLOAT_GLASS, PeopleStage } from "@/components/PeopleVisuals";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { STAGE_MAP } from "@/lib/constants";
import { cn, dateTime, inr, phoneDisplay, relTime } from "@/lib/format";
import { useUsers } from "@/lib/queries";
import {
  useHistory, usePurgeLeads, useRecycleBin, useRestoreLeads, useUndo,
  type AuditAction, type AuditBatch, type AuditEntry, type Problem,
} from "@/lib/recovery";
import type { Stage } from "@/lib/api";

type Tab = "bin" | "history";

const ACTION: Record<AuditAction, { label: string; pill: string }> = {
  create: { label: "Added", pill: "bg-sky-50 text-sky-700 ring-sky-200" },
  update: { label: "Edited", pill: "bg-amber-50 text-amber-800 ring-amber-200" },
  delete: { label: "Deleted", pill: "bg-rose-50 text-rose-700 ring-rose-200" },
  restore: { label: "Restored", pill: "bg-brand-50 text-brand-700 ring-brand-200" },
  purge: { label: "Deleted forever", pill: "bg-stone-100 text-stone-600 ring-stone-200" },
};

const FIELD: Record<string, string> = {
  name: "Name", phone: "Phone", email: "Email", company: "Company", city: "City", source: "Source", stage: "Stage",
  deal_value: "Deal value", requirement: "Requirement", budget: "Budget", temperature: "Type", lost_reason: "Lost reason",
  tags: "Tags", custom_fields: "Extra fields", owner_id: "Owner", next_followup_at: "Next follow-up",
};

const SOURCE: Record<string, string> = { undo: "Undo", recovery: "Recovery Center" };

function reportProblems(problems: Problem[]) {
  if (!problems.length) return;
  const first = problems.slice(0, 3).map((p) => `${p.name ?? "Lead"}: ${p.reason}`).join("\n");
  toast.warning(`${problems.length} skipped`, { description: first + (problems.length > 3 ? `\n…and ${problems.length - 3} more` : ""), duration: 10_000 });
}

/* ------------------------------------------------------------------ recycle bin */
function Bin() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const { data, isLoading } = useRecycleBin(q);
  const restore = useRestoreLeads();
  const purge = usePurgeLeads();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  if (isLoading || !data) return <PageLoader />;

  const ids = data.items.map((l) => l.id);
  const all = ids.length > 0 && ids.every((i) => picked.has(i));

  async function doRestore(list: number[]) {
    try {
      const r = await restore.mutateAsync(list);
      setPicked(new Set());
      if (r.restored) toast.success(`Restored ${r.restored} lead${r.restored > 1 ? "s" : ""}`);
      reportProblems(r.skipped);
    } catch (e) {
      toast.error(errorMessage(e, "Could not restore"));
    }
  }
  async function doPurge(list: number[]) {
    if (!confirm(`Delete ${list.length} lead${list.length > 1 ? "s" : ""} forever? Their calls, notes and history go too. This can't be undone.`)) return;
    try {
      const r = await purge.mutateAsync(list);
      setPicked(new Set());
      toast.success(`Deleted ${r.purged} forever`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not delete"));
    }
  }

  return (
    <div className="space-y-5">
      {data.groups.map((g) => (
        <div key={g.batch} className="flex flex-wrap items-center gap-3 rounded-2xl bg-rose-50/70 p-4 ring-1 ring-rose-200/70">
          <span className="tile3d grid size-10 place-items-center rounded-xl bg-rose-500 text-white"><Trash2 className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-stone-900">{g.deleted_by_name} deleted {g.count} leads together</p>
            <p className="text-xs text-stone-500">{dateTime(g.deleted_at)} · {relTime(g.deleted_at)}</p>
          </div>
          <button className="btn-primary px-3 py-1.5 text-xs" disabled={restore.isPending} onClick={() => doRestore(data.items.filter((l) => l.batch === g.batch).map((l) => l.id))}>
            <ArchiveRestore className="size-3.5" /> Restore all {g.count}
          </button>
        </div>
      ))}

      <div className={cn(FLOAT_GLASS, "overflow-hidden")}>
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/60 px-5 py-3">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className={cn("input pl-9", GLASS_INPUT)} placeholder="Search deleted leads by name, phone, company" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search deleted leads" />
          </div>
          {ids.length > 0 && (
            <button
              type="button"
              onClick={() => setPicked(all ? new Set() : new Set(ids))}
              className="rounded-full border border-stone-200 bg-white/80 px-3 py-1.5 text-xs font-semibold text-stone-600 hover:bg-white"
            >
              {all ? "Clear selection" : `Select all (${ids.length})`}
            </button>
          )}
          {picked.size > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-brand-900">{picked.size} selected</span>
              <button className="btn-primary px-3 py-1.5 text-xs" disabled={restore.isPending} onClick={() => doRestore([...picked])}>
                <ArchiveRestore className="size-3.5" /> Restore
              </button>
              {isAdmin && (
                <button className="btn-outline px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-50" disabled={purge.isPending} onClick={() => doPurge([...picked])}>
                  <Trash2 className="size-3.5" /> Delete forever
                </button>
              )}
            </div>
          )}
        </div>
        {data.items.length ? (
          <div className="grid gap-3.5 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {data.items.map((l) => {
              const on = picked.has(l.id);
              return (
                <div
                  key={l.id}
                  className={cn(
                    "group relative flex flex-col justify-between rounded-2xl border p-4 transition duration-200",
                    on
                      ? "border-brand-400 bg-brand-50/75 shadow-sm ring-1 ring-brand-400/40"
                      : "border-white/85 bg-white/70 hover:-translate-y-0.5 hover:border-brand-300/70 hover:bg-white/95 hover:shadow-md",
                  )}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex min-w-0 cursor-pointer items-center gap-2.5">
                        <input
                          type="checkbox"
                          className="size-4 accent-brand-600"
                          checked={on}
                          aria-label={`Select ${l.name}`}
                          onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}
                        />
                        <Avatar name={l.name} size="sm" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-bold text-stone-900">{l.name}</span>
                          <span className="block truncate text-[11px] tabular-nums text-stone-500">
                            {[phoneDisplay(l.phone), l.company].filter((x) => x && x !== "—").join(" · ") || "—"}
                          </span>
                        </span>
                      </label>
                      <StagePill stage={l.stage} />
                    </div>
                    <div className="mt-3 flex items-center justify-between text-[11px] text-stone-500">
                      <span>Owner: <b className="text-stone-700">{l.owner_name ?? "Unassigned"}</b></span>
                      {l.deal_value ? <span className="font-bold text-stone-800">{inr(l.deal_value)}</span> : null}
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-stone-200/60 pt-2.5">
                    <span className="truncate text-[11px] text-stone-400" title={dateTime(l.deleted_at)}>
                      By {l.deleted_by_name} · {relTime(l.deleted_at)}
                    </span>
                    <button className="btn-primary px-3 py-1 text-xs" disabled={restore.isPending} onClick={() => doRestore([l.id])}>
                      <ArchiveRestore className="size-3.5" /> Restore
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState icon={<ArchiveRestore className="size-6" />} title={q ? "No deleted lead matches" : "Nothing deleted"} hint="Deleted leads wait here so you can bring them back." />
        )}
      </div>
      <p className="flex items-center gap-2 text-xs text-stone-400">
        <Info className="size-3.5" /> Deleted leads stay here until {isAdmin ? "you delete" : "an admin deletes"} them forever. A lead can't come back while another lead uses its phone number.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ change log */
function useFormat(users: Record<string, string>) {
  return (field: string, v: unknown): string => {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return "—";
    if (field === "owner_id") return users[String(v)] ?? `#${v}`;
    if (field === "stage") return STAGE_MAP[v as Stage]?.label ?? String(v);
    if (field === "deal_value") return inr(Number(v), false);
    if (field === "next_followup_at") return dateTime(String(v));
    if (Array.isArray(v)) return v.join(", ");
    if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${x}`).join(", ") || "—";
    return String(v);
  };
}

function EntryRow({ e, fmt, onUndo, busy }: { e: AuditEntry; fmt: (f: string, v: unknown) => string; onUndo: () => void; busy: boolean }) {
  const a = ACTION[e.action];
  const fields = Object.entries(e.changes);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3">
      <span className={cn("mt-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", a.pill)}>{a.label}</span>
      <div className="min-w-0 flex-1">
        {e.action === "purge" ? (
          <p className="font-semibold text-stone-800">{e.lead_name}</p>
        ) : (
          <Link to={e.action === "delete" ? "/recovery?tab=bin" : `/leads/${e.lead_id}`} className="font-semibold text-stone-800 hover:text-brand-700">{e.lead_name}</Link>
        )}
        {e.action === "update" && fields.length > 0 && (
          <ul className="mt-1 space-y-0.5 text-xs text-stone-600">
            {fields.map(([f, [o, n]]) => (
              <li key={f}>
                <span className="font-semibold text-stone-700">{FIELD[f] ?? f}:</span>{" "}
                <span className="text-stone-400 line-through decoration-stone-300">{fmt(f, o)}</span> → <span className="font-medium text-stone-900">{fmt(f, n)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {e.undone_at ? (
        <span className="text-xs font-semibold text-stone-400">Undone {relTime(e.undone_at)}</span>
      ) : e.action !== "purge" ? (
        <button className="text-xs font-semibold text-brand-700 hover:underline disabled:opacity-50" disabled={busy} onClick={onUndo}>Undo</button>
      ) : null}
    </li>
  );
}

function BatchCard({ b, fmt, open, onToggle }: { b: AuditBatch; fmt: (f: string, v: unknown) => string; open: boolean; onToggle: () => void }) {
  const undo = useUndo();
  async function run(body: { batch?: string; entry_id?: number }, many: boolean) {
    if (many && b.count > 1 && !confirm(`Undo all ${b.count} changes by ${b.user_name}? Anything changed again since is left as it is.`)) return;
    try {
      const r = await undo.mutateAsync(body);
      toast.success(`Undid ${r.undone} change${r.undone === 1 ? "" : "s"}`);
      reportProblems(r.problems);
    } catch (e) {
      toast.error(errorMessage(e, "Could not undo"));
    }
  }
  const lead = b.count === 1 ? b.entries[0].lead_name : null;
  return (
    <div className={cn(FLOAT_GLASS, "overflow-hidden", b.undone && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
        <Avatar name={b.user_name} size="sm" />
        <button className="min-w-0 flex-1 text-left" onClick={onToggle} aria-expanded={open}>
          <p className="text-sm text-stone-700">
            <b className="text-stone-900">{b.user_name}</b> {b.summary}
            {lead && <> · <span className="font-semibold text-stone-900">{lead}</span></>}
          </p>
          <p className="text-xs text-stone-500">
            {dateTime(b.at)} · {relTime(b.at)}
            {SOURCE[b.source] && <span className="ml-2 rounded-full bg-stone-100 px-2 py-0.5 font-semibold text-stone-600">{SOURCE[b.source]}</span>}
          </p>
        </button>
        {b.undone ? (
          <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-bold text-stone-500">Undone</span>
        ) : b.undoable ? (
          <button className="btn-outline px-3 py-1.5 text-xs" disabled={undo.isPending} onClick={() => run({ batch: b.batch }, true)}>
            <Undo2 className="size-3.5" /> {b.count > 1 ? `Undo all ${b.count}` : "Undo"}
          </button>
        ) : null}
        <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" onClick={onToggle} aria-label={open ? "Hide details" : "Show details"}>
          <ChevronDown className={cn("size-4 transition", open && "rotate-180")} />
        </button>
      </div>
      {open && (
        <ul className="divide-y divide-stone-100 border-t border-stone-100 bg-stone-50/40">
          {b.entries.map((e) => <EntryRow key={e.id} e={e} fmt={fmt} busy={undo.isPending} onUndo={() => run({ entry_id: e.id }, false)} />)}
          {b.count > b.entries.length && <li className="px-5 py-2 text-xs text-stone-500">…and {b.count - b.entries.length} more</li>}
        </ul>
      )}
    </div>
  );
}

function HistoryTab({ leadId, clearLead }: { leadId?: number; clearLead: () => void }) {
  const users = useUsers();
  const [who, setWho] = useState("");
  const [action, setAction] = useState("");
  const [days, setDays] = useState("30");
  const { data, isLoading, isFetching } = useHistory({ lead_id: leadId, user_id: who === "" ? undefined : Number(who), action: action || undefined, days: Number(days) });
  const [open, setOpen] = useState<string | null>(null);
  const fmt = useFormat(data?.users ?? {});
  if (isLoading || !data) return <PageLoader />;
  const leadName = leadId ? data.batches.flatMap((b) => b.entries).find((e) => e.lead_id === leadId)?.lead_name : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto py-2 text-sm" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Changed by">
          <option value="">Everyone</option>
          {users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          <option value="0">System / integrations</option>
        </select>
        <select className="input w-auto py-2 text-sm" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Kind of change">
          <option value="">All changes</option>
          {(Object.keys(ACTION) as AuditAction[]).map((a) => <option key={a} value={a}>{ACTION[a].label}</option>)}
        </select>
        <Seg value={days} options={[["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]} onChange={setDays} />
        {leadId && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-qorvex py-1 pl-3 pr-1.5 text-xs font-semibold text-white">
            Lead: {leadName ?? `#${leadId}`}
            <button className="rounded-full p-0.5 hover:bg-white/15" onClick={clearLead} aria-label="Show all leads"><X className="size-3.5" /></button>
          </span>
        )}
        {isFetching && <span className="text-xs text-stone-400">Updating…</span>}
      </div>
      {data.batches.length ? (
        <div className="relative space-y-3 pl-6 before:absolute before:bottom-3 before:left-2.5 before:top-3 before:w-0.5 before:bg-linear-to-b before:from-brand-400 before:via-brand-200 before:to-transparent">
          {data.batches.map((b) => (
            <div key={b.batch} className="relative">
              <span className={cn("absolute -left-[19px] top-4 size-3 rounded-full ring-4 ring-paper", b.undone ? "bg-stone-300" : "bg-brand-500")} />
              <BatchCard b={b} fmt={fmt} open={open === b.batch} onToggle={() => setOpen(open === b.batch ? null : b.batch)} />
            </div>
          ))}
        </div>
      ) : (
        <div className={FLOAT_GLASS}><EmptyState icon={<History className="size-6" />} title="No changes in this period" hint="Every edit, delete and import on leads shows up here." /></div>
      )}
    </div>
  );
}

export default function RecoveryPage() {
  const { isManager } = useAuth();
  if (!isManager)
    return (
      <div className="card animate-fade-in">
        <EmptyState icon={<Lock className="size-6" />} title="Recovery Center is for managers" hint="Ask your admin or manager to bring back a deleted lead or undo a change." />
      </div>
    );
  return <RecoveryCenter />;
}

function RecoveryCenter() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "bin";
  const leadId = params.get("lead") ? Number(params.get("lead")) : undefined;
  const bin = useRecycleBin("");
  const hist = useHistory({ days: 7 });
  const set = (p: Record<string, string | null>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  };
  const deletedWeek = hist.data?.batches.filter((b) => b.entries.some((e) => e.action === "delete")).length ?? 0;
  const undoneWeek = hist.data?.batches.filter((b) => b.undone).length ?? 0;

  return (
    <PeopleStage className="space-y-6 animate-fade-in">
      <PageHeader title="Recovery Center" subtitle="Bring back deleted leads, see who changed what, and undo mistakes, even a 50-lead bulk change." />
      {/* Dark-Jade Time-Machine Command Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-qorvex px-5 py-3.5 text-white shadow-[0_18px_45px_-18px_rgb(3_45_35/0.5)]">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-2 font-bold uppercase tracking-wider text-brand-200">
            <span className="size-2 animate-pulse rounded-full bg-brand-400" />
            Time Machine
          </span>
          <button
            type="button"
            onClick={() => set({ tab: "bin", lead: null })}
            className={cn("rounded-full px-3 py-1 font-semibold transition", tab === "bin" ? "bg-white text-ink-950 shadow-xs" : "bg-white/10 text-stone-200 hover:bg-white/20")}
          >
            <b>{bin.data?.items.length ?? "—"}</b> in recycle bin
          </button>
          <button
            type="button"
            onClick={() => set({ tab: "history" })}
            className={cn("rounded-full px-3 py-1 font-semibold transition", tab === "history" ? "bg-white text-ink-950 shadow-xs" : "bg-white/10 text-stone-200 hover:bg-white/20")}
          >
            <b>{hist.data?.batches.length ?? "—"}</b> changes this week
          </button>
          <span className="hidden rounded-full bg-white/10 px-3 py-1 font-semibold text-amber-200 sm:inline-flex">
            <b>{deletedWeek}</b> deletes
          </span>
          <span className="hidden rounded-full bg-white/10 px-3 py-1 font-semibold text-brand-200 sm:inline-flex">
            <b>{undoneWeek}</b> undone
          </span>
        </div>
      </div>
      <Tabs<Tab>
        tabs={[["bin", <><Trash2 className="size-4" /> Deleted leads</>], ["history", <><History className="size-4" /> Change history</>]]}
        value={tab}
        onChange={(t) => set({ tab: t, lead: t === "bin" ? null : params.get("lead") })}
      />
      {tab === "bin" ? <Bin /> : <HistoryTab leadId={leadId} clearLead={() => set({ lead: null })} />}
    </PeopleStage>
  );
}
