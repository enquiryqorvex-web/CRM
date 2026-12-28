import { useState } from "react";
import { useSearchParams } from "react-router";
import { BookOpen, ChevronDown, ChevronUp, Keyboard, LifeBuoy, Lightbulb, Plus, Search, Star } from "lucide-react";
import { Seg } from "@/components/hrui";
import { GLASS_INPUT } from "@/components/MoneyGlass";
import { FLOAT_GLASS, FLOAT_HOVER, PeopleStage } from "@/components/PeopleVisuals";
import { NewTicketModal, TicketPanel, TicketRow } from "@/components/tickets";
import { EmptyState, PageHeader, Spinner } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { useTicketStats, useTickets, type TicketFilter, type TicketType } from "@/lib/tickets";

type Kind = "all" | TicketType;
type Scope = "all" | "mine" | "assigned";

const TILES: [Exclude<TicketFilter, "active">, string, string][] = [
  ["open", "Open", "bg-sky-500/20 text-sky-200"],
  ["in_progress", "In progress", "bg-amber-500/20 text-amber-200"],
  ["overdue", "Overdue", "bg-rose-500/20 text-rose-200"],
  ["resolved", "Resolved", "bg-brand-500/20 text-brand-200"],
  ["closed", "Closed", "bg-white/10 text-stone-300"],
];

const FAQS = [
  { q: "How do I jump to any page quickly?", a: "Press Ctrl + K (or /) anywhere in the CRM to open the instant page switcher." },
  { q: "How does GST CGST+SGST vs IGST work on invoices?", a: "Set your company state in Money → Invoices → Billing settings. If the client's state or GSTIN matches yours, CGST+SGST is applied; otherwise IGST." },
  { q: "How do I onboard a hired candidate to Team?", a: "Open the hired candidate in People → AI Recruitment and click Onboard to Team to pre-fill their account." },
  { q: "How do I connect Meta or Google Sheets?", a: "Go to Integrations → Lead Sources and click any source node in the Live Capture Flow." },
];

export default function Tickets() {
  const { isManager } = useAuth();
  const [params, setParams] = useSearchParams();
  const [kind, setKind] = useState<Kind>("all");
  const [scope, setScope] = useState<Scope>("all");
  const [status, setStatus] = useState<TicketFilter | undefined>(undefined);
  const [q, setQ] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [newType, setNewType] = useState<TicketType | null>(null);
  const stats = useTicketStats();
  const list = useTickets({ type: kind === "all" ? undefined : kind, status_: status, scope, q: q.trim() || undefined });
  const openId = Number(params.get("id")) || null;
  const open = (id: number | null) => setParams(id ? { id: String(id) } : {}, { replace: true });

  return (
    <PeopleStage className="space-y-6">
      <PageHeader
        title="Support Desk"
        subtitle={isManager ? "Problems and requests from your team. Qorvex support sees them too." : "Stuck on something, or need something new? Raise it here."}
        actions={
          <>
            <button className="btn-outline" onClick={() => setNewType("request")}><Lightbulb className="size-4" /> New request</button>
            <button className="btn-primary" onClick={() => setNewType("support")}><Plus className="size-4" /> New ticket</button>
          </>
        }
      />

      {/* Dark-Jade Support Command Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-qorvex px-5 py-3.5 text-white shadow-[0_18px_45px_-18px_rgb(3_45_35/0.5)]">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="mr-1 inline-flex items-center gap-2 font-bold uppercase tracking-wider text-brand-200">
            <span className="size-2 animate-pulse rounded-full bg-brand-400" />
            Desk Status
          </span>
          {TILES.map(([k, label, tone]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatus((s) => (s === k ? undefined : k))}
              className={cn(
                "inline-flex items-center gap-2 rounded-full px-3 py-1 font-semibold transition",
                status === k ? "bg-white text-ink-950 shadow-xs" : cn(tone, "hover:bg-white/20"),
              )}
            >
              <span>{label}</span>
              <span className="font-bold tabular-nums">{stats.data?.[k] ?? "–"}</span>
            </button>
          ))}
        </div>
        {isManager && stats.data?.avg_rating != null && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-amber-200">
            <Star className="size-3.5 fill-amber-400 text-amber-400" />
            {stats.data.avg_rating.toFixed(1)} / 5 ({stats.data.rated})
          </span>
        )}
      </div>

      {/* 3 Floating Quick-Help Bento Cards */}
      <div className="grid gap-4 md:grid-cols-3">
        <button
          type="button"
          onClick={() => setNewType("support")}
          className={cn(FLOAT_GLASS, FLOAT_HOVER, "flex items-center gap-3.5 p-4 text-left")}
        >
          <span className="tile3d grid size-10 shrink-0 place-items-center rounded-2xl bg-linear-to-br from-brand-400 to-brand-600 text-white">
            <LifeBuoy className="size-5" />
          </span>
          <div>
            <p className="text-sm font-bold text-stone-900">Report a problem</p>
            <p className="text-xs text-stone-500">Bug, call audio, WhatsApp or sync issue</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setNewType("request")}
          className={cn(FLOAT_GLASS, FLOAT_HOVER, "flex items-center gap-3.5 p-4 text-left")}
        >
          <span className="tile3d grid size-10 shrink-0 place-items-center rounded-2xl bg-qorvex text-white">
            <Lightbulb className="size-5" />
          </span>
          <div>
            <p className="text-sm font-bold text-stone-900">Request a feature or seat</p>
            <p className="text-xs text-stone-500">New user, role change, or custom report</p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setShowGuide((g) => !g)}
          className={cn(
            FLOAT_GLASS,
            FLOAT_HOVER,
            "flex items-center justify-between gap-3.5 p-4 text-left",
            showGuide && "border-brand-300 bg-brand-50/60",
          )}
        >
          <div className="flex items-center gap-3.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-200/70">
              <BookOpen className="size-5" />
            </span>
            <div>
              <p className="text-sm font-bold text-stone-900">Quick answers & shortcuts</p>
              <p className="text-xs text-stone-500">Instant tips before raising a ticket</p>
            </div>
          </div>
          {showGuide ? <ChevronUp className="size-4 text-stone-400" /> : <ChevronDown className="size-4 text-stone-400" />}
        </button>
      </div>

      {showGuide && (
        <div className={cn(FLOAT_GLASS, "grid gap-3 p-5 sm:grid-cols-2")}>
          {FAQS.map((item) => (
            <div key={item.q} className="rounded-2xl border border-white/80 bg-white/60 p-3.5">
              <p className="flex items-center gap-1.5 text-xs font-bold text-stone-900">
                <Keyboard className="size-3.5 text-brand-600" /> {item.q}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-stone-600">{item.a}</p>
            </div>
          ))}
        </div>
      )}

      <div className={cn(FLOAT_GLASS, "overflow-hidden")}>
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/60 px-5 py-3">
          <Seg value={kind} onChange={setKind} options={[["all", "All"], ["support", "Tickets"], ["request", "Requests"]]} />
          {isManager && <Seg value={scope} onChange={setScope} options={[["all", "Everyone's"], ["assigned", "Assigned to me"], ["mine", "Raised by me"]]} />}
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
            <input className={cn("input py-2 pl-9", GLASS_INPUT)} placeholder="Search or #number" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {list.isLoading ? (
          <div className="grid place-items-center py-16"><Spinner /></div>
        ) : list.data?.length ? (
          <div className="divide-y divide-stone-200/50">
            {list.data.map((t) => <TicketRow key={t.id} t={t} onOpen={() => open(t.id)} />)}
          </div>
        ) : (
          <EmptyState
            icon={<LifeBuoy className="size-6" />}
            title={status || q || kind !== "all" ? "No tickets match" : "No tickets yet"}
            hint={status || q || kind !== "all" ? "Try another filter." : "When something goes wrong, raise a ticket and track it here."}
          />
        )}
      </div>

      {newType && <NewTicketModal open type={newType} onClose={() => setNewType(null)} onCreated={(id) => open(id)} />}
      {openId && <TicketPanel id={openId} onClose={() => open(null)} />}
    </PeopleStage>
  );
}
