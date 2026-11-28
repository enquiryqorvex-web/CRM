import { useState } from "react";
import { Link } from "react-router";
import { CheckCircle2, Copy, GitMerge, Loader2, PhoneOff, Search, UserX, Wallet, ClipboardList, Clock } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, PageHeader, PageLoader, ScoreBadge, StagePill } from "@/components/ui";
import { errorMessage, type Lead } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateShort, inr, phoneDisplay, relTime } from "@/lib/format";
import { useDataHealth, useMergeLeads } from "@/lib/queries";

type Tab = "duplicates" | "invalid_contact" | "untouched" | "missing_requirement" | "missing_budget" | "unassigned";

const TABS: { key: Tab; label: string; icon: typeof Copy; hint: string; manager?: boolean }[] = [
  { key: "duplicates", label: "Duplicates", icon: Copy, hint: "Same phone, same email, or same name in the same city. Merge them so history isn't split." },
  { key: "invalid_contact", label: "Bad contact", icon: PhoneOff, hint: "No phone and no email, or a phone number that isn't valid. These can't be called." },
  { key: "untouched", label: "Not contacted", icon: Clock, hint: "Open leads never called after 2 days, or not contacted for 14+ days. Biggest deals first." },
  { key: "missing_requirement", label: "No requirement", icon: ClipboardList, hint: "Open leads where we don't know what the customer wants yet." },
  { key: "missing_budget", label: "No budget", icon: Wallet, hint: "Open leads without a budget or deal value, so the pipeline value is understated." },
  { key: "unassigned", label: "Unassigned", icon: UserX, hint: "Open leads nobody owns. Assign them so someone calls.", manager: true },
];

function LeadLine({ l, extra }: { l: Lead; extra?: React.ReactNode }) {
  return (
    <Link to={`/leads/${l.id}`} className="flex flex-wrap items-center gap-3 px-5 py-3 transition hover:bg-stone-50">
      <Avatar name={l.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-stone-800">{l.name}</p>
        <p className="truncate text-xs text-stone-500">
          {phoneDisplay(l.phone)}
          {l.email && ` · ${l.email}`}
          {l.city && ` · ${l.city}`}
        </p>
      </div>
      {extra}
      <StagePill stage={l.stage} />
      <ScoreBadge score={l.score} />
    </Link>
  );
}

function DuplicateGroup({ reason, leads, canMerge }: { reason: string; leads: Lead[]; canMerge: boolean }) {
  const merge = useMergeLeads();
  const [keep, setKeep] = useState(leads[0].id);
  async function run() {
    const others = leads.filter((l) => l.id !== keep);
    const primary = leads.find((l) => l.id === keep)!;
    if (!confirm(`Merge ${others.length} duplicate(s) into "${primary.name}"? Their calls, notes and tasks move to the kept lead, then the duplicates are deleted.`)) return;
    try {
      await merge.mutateAsync({ primary_id: keep, duplicate_ids: others.map((l) => l.id) });
      toast.success("Leads merged", { description: `Kept ${primary.name}` });
    } catch (e) {
      toast.error(errorMessage(e, "Merge failed"));
    }
  }
  return (
    <div className="rounded-2xl border border-stone-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-4 py-2.5">
        <span className="text-xs font-bold text-amber-700">{reason}</span>
        {canMerge && (
          <button className="btn-primary py-1.5 text-xs" disabled={merge.isPending} onClick={run}>
            {merge.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <GitMerge className="size-3.5" />} Merge into selected
          </button>
        )}
      </div>
      <ul className="divide-y divide-stone-50">
        {leads.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            {canMerge && (
              <input
                type="radio"
                name={`keep-${leads[0].id}`}
                className="size-4 accent-brand-600"
                checked={keep === l.id}
                onChange={() => setKeep(l.id)}
                aria-label={`Keep ${l.name}`}
              />
            )}
            <div className="min-w-0 flex-1">
              <Link to={`/leads/${l.id}`} className="text-sm font-semibold text-stone-800 hover:text-brand-700">
                {l.name}
              </Link>
              <p className="truncate text-xs text-stone-500">
                {phoneDisplay(l.phone)}
                {l.email && ` · ${l.email}`}
                {` · ${l.city ?? "—"} · ${l.owner_name ?? "Unassigned"} · added ${dateShort(l.created_at)}`}
              </p>
            </div>
            {canMerge && keep === l.id && <span className="rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700">Keep</span>}
            <StagePill stage={l.stage} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ResearchPage() {
  const { isManager } = useAuth();
  const { data, isLoading } = useDataHealth();
  const [tab, setTab] = useState<Tab>("duplicates");
  if (isLoading || !data) return <PageLoader />;
  const tabs = TABS.filter((t) => !t.manager || isManager);
  const count = (t: Tab) => (t === "duplicates" ? data.duplicates.count : data[t].count);
  const active = tabs.find((t) => t.key === tab) ?? tabs[0];
  const healthy = data.total_leads ? Math.round((100 * (data.total_leads - data.leads_with_issues)) / data.total_leads) : 100;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Lead Research"
        subtitle="Clean data = better calling. Fix duplicates and gaps here; open any lead for its AI research brief."
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          { label: "Leads checked", value: data.total_leads.toLocaleString("en-IN"), sub: isManager ? "Whole team" : "Your leads" },
          { label: "Healthy leads", value: `${healthy}%`, sub: `${data.leads_with_issues} need attention` },
          { label: "Profile completeness", value: `${data.avg_completeness}%`, sub: "Contact, city, source, need, budget, owner" },
          { label: "Duplicate groups", value: data.duplicates.count, sub: data.duplicates.count ? "Merge to keep one history" : "None found" },
        ].map((s) => (
          <div key={s.label} className="card p-5">
            <p className="text-xs font-semibold text-stone-500">{s.label}</p>
            <p className="mt-2 text-[26px] font-extrabold leading-none tabular-nums text-stone-900">{s.value}</p>
            <p className="mt-2 text-xs text-stone-500">{s.sub}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-stone-100 p-1 sm:inline-flex">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold transition",
              active.key === t.key ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
            )}
          >
            <t.icon className="size-4" /> {t.label}
            <span className={cn("rounded-full px-1.5 text-[11px]", count(t.key) ? "bg-amber-100 text-amber-800" : "bg-stone-200 text-stone-500")}>{count(t.key)}</span>
          </button>
        ))}
      </div>

      <div className="card overflow-hidden">
        <p className="border-b border-stone-100 bg-stone-50/60 px-5 py-3 text-xs text-stone-600">{active.hint}</p>
        {active.key === "duplicates" ? (
          data.duplicates.groups.length ? (
            <div className="space-y-3 p-4">
              {data.duplicates.groups.map((g) => (
                <DuplicateGroup key={g.leads.map((l) => l.id).join("-")} reason={g.reason} leads={g.leads} canMerge={isManager} />
              ))}
              {!isManager && <p className="text-center text-xs text-stone-500">Ask your manager to merge duplicates.</p>}
            </div>
          ) : (
            <EmptyState icon={<CheckCircle2 className="size-6" />} title="No duplicates found" hint="Every lead looks unique. 🎉" />
          )
        ) : data[active.key].items.length ? (
          <ul className="divide-y divide-stone-100">
            {data[active.key].items.map((l) => (
              <li key={l.id}>
                <LeadLine
                  l={l}
                  extra={
                    active.key === "untouched" ? (
                      <span className="text-xs text-stone-500">
                        {inr(l.deal_value)} · {l.last_contacted_at ? `last contact ${relTime(l.last_contacted_at)}` : "never called"}
                      </span>
                    ) : null
                  }
                />
              </li>
            ))}
            {data[active.key].count > data[active.key].items.length && (
              <li className="px-5 py-3 text-center text-xs text-stone-500">
                Showing {data[active.key].items.length} of {data[active.key].count}
              </li>
            )}
          </ul>
        ) : (
          <EmptyState icon={<Search className="size-6" />} title="Nothing to fix here" hint="All good in this category." />
        )}
      </div>
    </div>
  );
}
