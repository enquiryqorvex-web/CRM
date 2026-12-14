import { useState } from "react";
import { Search, ShieldCheck, X } from "lucide-react";
import { CopilotBox } from "@/components/CopilotBox";
import { Avatar, PageHeader, StagePill } from "@/components/ui";
import type { Lead } from "@/lib/api";
import { phoneDisplay } from "@/lib/format";
import { useLeads } from "@/lib/queries";

function LeadPicker({ value, onChange }: { value: Lead | null; onChange: (l: Lead | null) => void }) {
  const [q, setQ] = useState("");
  const { data } = useLeads({ q: q || undefined, page_size: 6, sort: "score" });
  if (value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-brand-200 bg-brand-50/50 p-3">
        <Avatar name={value.name} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-stone-900">{value.name}</p>
          <p className="truncate text-xs text-stone-500">{value.requirement ?? phoneDisplay(value.phone)}</p>
        </div>
        <StagePill stage={value.stage} />
        <button className="rounded-lg p-1.5 text-stone-400 hover:bg-white" onClick={() => onChange(null)} aria-label="Clear lead">
          <X className="size-4" />
        </button>
      </div>
    );
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
        <input className="input pl-9" placeholder="Optional: pick the customer for tailored answers" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {q && (
        <ul className="mt-1 overflow-hidden rounded-xl border border-stone-200 bg-white shadow-pop">
          {data?.items.map((l) => (
            <li key={l.id}>
              <button className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-stone-50" onClick={() => (onChange(l), setQ(""))}>
                <Avatar name={l.name} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-stone-800">{l.name}</span>
                <span className="text-xs text-stone-400">{l.city}</span>
              </button>
            </li>
          ))}
          {data && !data.items.length && <li className="px-3 py-2 text-sm text-stone-500">No matching leads</li>}
        </ul>
      )}
    </div>
  );
}

export default function CopilotPage() {
  const [lead, setLead] = useState<Lead | null>(null);
  return (
    <div className="max-w-4xl animate-fade-in">
      <PageHeader
        title="Objection Coach"
        subtitle="Customer raised an objection? Type what they said and get three honest replies you can say right now."
      />
      <div className="card space-y-5 p-6">
        <LeadPicker value={lead} onChange={setLead} />
        <CopilotBox key={lead?.id ?? 0} leadId={lead?.id ?? null} />
      </div>
      <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-stone-400">
        <ShieldCheck className="size-3.5" /> Copilot never invents discounts or offers. Confirm facts like prices and loan approvals before promising them.
      </p>
    </div>
  );
}
