import { useState } from "react";
import { AlertTriangle, Building2, CheckCircle2, Globe, HelpCircle, Loader2, RefreshCw, FileText, Target, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { errorMessage, type Lead } from "@/lib/api";
import { cn, relTime } from "@/lib/format";
import { useAIStatus, useGenerateBrief, useLeadBrief } from "@/lib/queries";

const PRIORITY = {
  hot: "bg-rose-50 text-rose-700 ring-rose-200",
  warm: "bg-amber-50 text-amber-700 ring-amber-200",
  cold: "bg-sky-50 text-sky-700 ring-sky-200",
};

function List({ icon: Icon, title, items, tone }: { icon: typeof Target; title: string; items: string[]; tone: string }) {
  if (!items.length) return null;
  return (
    <div>
      <p className={cn("mb-1 flex items-center gap-1.5 text-xs font-bold", tone)}>
        <Icon className="size-3.5" /> {title}
      </p>
      <ul className="list-disc space-y-0.5 pl-4 text-sm text-stone-700">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

/** AI research brief for one lead: needs, signals, risks, pitch, questions; optional company website research. */
export function LeadBriefCard({ lead, bare = false }: { lead: Lead; bare?: boolean }) {
  const ai = useAIStatus();
  const { data, isLoading } = useLeadBrief(lead.id);
  const gen = useGenerateBrief(lead.id);
  const [website, setWebsite] = useState<string | null>(null);
  const site = website ?? data?.brief?.content.website ?? data?.suggested_website ?? "";
  const b = data?.brief?.content;
  const ready = !!ai.data?.llm.configured;

  async function run() {
    try {
      await gen.mutateAsync(site.trim() || null);
      toast.success("Lead brief ready");
    } catch (e) {
      toast.error(errorMessage(e, "Could not create the brief"));
    }
  }

  return (
    <div className={cn(!bare && "card p-5")}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          {bare ? "Pre-call brief" : <><Target className="size-4 text-brand-600" /> Pre-call brief</>}
        </h3>
        {b && (
          <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ring-1 ring-inset", PRIORITY[b.priority])} title={b.priority_reason}>
            {b.priority} · fit {b.fit_score}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="grid h-20 place-items-center">
          <Loader2 className="size-5 animate-spin text-brand-500" />
        </div>
      ) : b ? (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-stone-800">{b.snapshot}</p>
          <div className="rounded-xl border-l-4 border-brand-500 bg-brand-50/60 px-4 py-3 text-sm text-stone-800">
            <p className="mb-1 text-xs font-bold text-brand-800">Lead with this</p>
            {b.recommended_pitch}
          </div>
          <p className="text-sm">
            <span className="font-semibold text-stone-900">Next: </span>
            <span className="text-stone-700">{b.next_best_action}</span>
          </p>
          <List icon={Target} title="Needs" items={b.customer_needs} tone="text-stone-700" />
          <List icon={TrendingUp} title="Buying signals" items={b.buying_signals} tone="text-brand-700" />
          <List icon={AlertTriangle} title="Risks" items={b.risks} tone="text-rose-600" />
          <List icon={HelpCircle} title="Ask on the next call" items={b.questions_to_ask} tone="text-amber-700" />
          {b.company && (
            <div className="rounded-xl border border-stone-200 p-3 text-sm">
              <p className="mb-1 flex items-center gap-1.5 text-xs font-bold text-stone-700">
                <Building2 className="size-3.5" /> {b.company.name ?? "Company"}
                {b.company.industry && <span className="font-normal text-stone-500">· {b.company.industry}</span>}
              </p>
              {b.company.what_they_do && <p className="text-stone-700">{b.company.what_they_do}</p>}
              {b.company.services.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {b.company.services.map((s) => (
                    <span key={s} className="rounded-md bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-600">{s}</span>
                  ))}
                </div>
              )}
              {(b.company.size_hint || b.company.location_hint) && (
                <p className="mt-1.5 text-xs text-stone-500">{[b.company.size_hint, b.company.location_hint].filter(Boolean).join(" · ")}</p>
              )}
            </div>
          )}
          <p className="flex items-center gap-1 text-[11px] text-stone-400">
            <CheckCircle2 className="size-3" /> Updated {relTime(data!.brief!.created_at)}
            {b.website && ` · used ${b.website.replace(/^https?:\/\//, "")}`}
          </p>
        </div>
      ) : (
        <p className="text-sm text-stone-500">
          Get a one-page brief before you call: what {lead.name.split(" ")[0]} needs, buying signals, risks, and what to say first.
        </p>
      )}

      <div className="mt-4 space-y-2 border-t border-stone-100 pt-4">
        <label className="label flex items-center gap-1.5" htmlFor={`site-${lead.id}`}>
          <Globe className="size-3.5" /> Company website (optional, for B2B leads)
        </label>
        <input id={`site-${lead.id}`} className="input py-2" placeholder="example.com" value={site} onChange={(e) => setWebsite(e.target.value)} maxLength={300} />
        <button className="btn-primary w-full" disabled={!ready || gen.isPending} onClick={run}>
          {gen.isPending ? <Loader2 className="size-4 animate-spin" /> : b ? <RefreshCw className="size-4" /> : <FileText className="size-4" />}
          {gen.isPending ? (site.trim() ? "Researching website…" : "Writing brief…") : b ? "Refresh brief" : "Create brief"}
        </button>
        {ai.data && !ready && <p className="text-xs text-amber-700">Not set up yet: add GEMINI_API_KEY in backend/.env.</p>}
      </div>
    </div>
  );
}
