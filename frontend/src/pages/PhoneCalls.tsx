import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileAudio,
  Headphones,
  Hourglass,
  Link2,
  Loader2,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Play,
  Search,
  Trash2,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { Stat, Tabs } from "@/components/hrui";
import { EmptyState, Modal, PageHeader, PageLoader } from "@/components/ui";
import { api, errorMessage, PROCESSING, type CallAnalysis } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, duration, phoneDisplay, relTime } from "@/lib/format";
import {
  DIRECTION_LABEL,
  useCreateLeadFromCall,
  useDiscardPhoneCall,
  useLinkPhoneCall,
  usePhoneCalls,
  usePhoneSummary,
  useCallSettings,
  useSaveCallSettings,
  type CallMode,
  type PhoneCall,
  type PhoneDirection,
} from "@/lib/phone";
import { useLeads, useRecentCalls } from "@/lib/queries";

type Tab = "review" | "unmatched" | "log" | "settings";


function DirectionIcon({ d, className }: { d: PhoneDirection | null; className?: string }) {
  const Icon = d === "incoming" ? PhoneIncoming : d === "missed" || d === "rejected" ? PhoneMissed : PhoneOutgoing;
  return <Icon className={cn("size-4", d === "missed" || d === "rejected" ? "text-rose-500" : "text-stone-500", className)} />;
}

function Count({ n }: { n: number }) {
  return n ? <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-px text-[11px] font-bold text-amber-800">{n}</span> : null;
}

/* ------------------------------------------------------------------ to review */

function ReviewTab() {
  const { data, isLoading } = useRecentCalls();
  if (isLoading) return <PageLoader />;
  const rows = (data ?? []).filter((c) => c.status === "ready" || PROCESSING.includes(c.status));
  if (!rows.length)
    return (
      <EmptyState
        icon={<CheckCircle2 className="size-6" />}
        title="All caught up"
        hint="When a call is analysed, what the AI captured shows up here for you to check, edit and save to the lead."
      />
    );
  return (
    <ul className="card divide-y divide-stone-100 overflow-hidden">
      {rows.map((c: CallAnalysis) => {
        const busy = PROCESSING.includes(c.status);
        const captured = c.insights ? (c.insights.field_updates?.length ?? 0) + (c.insights.requirement ? 1 : 0) + (c.insights.budget ? 1 : 0) : 0;
        return (
          <li key={c.id}>
            <Link to={`/leads/${c.lead_id}#ai`} className="flex flex-wrap items-center gap-4 px-5 py-4 transition hover:bg-stone-50">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50">
                {c.origin === "phone" ? <DirectionIcon d={c.direction} className="text-brand-700" /> : <FileAudio className="size-4 text-brand-700" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-stone-800">{c.lead_name}</p>
                <p className="truncate text-sm text-stone-500">{busy ? "AI is reading the call…" : (c.insights?.summary ?? "")}</p>
                <p className="mt-0.5 text-xs text-stone-400">
                  {c.origin === "phone" ? `${DIRECTION_LABEL[c.direction ?? "outgoing"]} call · ${dateTime(c.call_at)}` : `Uploaded ${relTime(c.created_at)}`}
                  {c.user_name && ` · ${c.user_name}`}
                  {c.duration_sec ? ` · ${duration(c.duration_sec)}` : ""}
                </p>
              </div>
              {busy ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-bold text-brand-700">
                  <Loader2 className="size-3 animate-spin" /> Analysing
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800">
                  {captured ? `${captured} details captured · ` : ""}Review <ArrowRight className="size-3.5" />
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ unmatched */

function PhoneAudio({ id }: { id: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (url) return <audio controls autoPlay src={url} className="h-9 w-full sm:w-72" />;
  return (
    <button
      className="btn-outline py-1.5 text-xs"
      disabled={loading}
      onClick={async () => {
        setLoading(true);
        try {
          const r = await api.get(`/api/phone-calls/${id}/audio`, { responseType: "blob" });
          setUrl(URL.createObjectURL(r.data));
        } catch (e) {
          toast.error(errorMessage(e, "Could not load the recording"));
        } finally {
          setLoading(false);
        }
      }}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} Play
    </button>
  );
}

function LinkModal({ call, onClose }: { call: PhoneCall; onClose: () => void }) {
  const [q, setQ] = useState("");
  const leads = useLeads({ q: q.trim() || undefined, page_size: 8, sort: "updated" });
  const link = useLinkPhoneCall();
  async function pick(leadId: number, name: string) {
    try {
      await link.mutateAsync({ id: call.id, lead_id: leadId });
      toast.success(`Linked to ${name}`, { description: "AI is reading the call. You'll find the suggestions on the lead." });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e, "Could not link the call"));
    }
  }
  return (
    <Modal open onClose={onClose} title="Link this call to a lead">
      <div className="space-y-3 p-6">
        <p className="text-sm text-stone-500">
          {DIRECTION_LABEL[call.direction]} call with <b className="text-stone-800">{phoneDisplay(call.phone ?? call.phone_raw)}</b> · {dateTime(call.started_at)}
        </p>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input autoFocus className="input pl-9" placeholder="Search leads by name, phone, city…" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <ul className="max-h-80 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200">
          {leads.isLoading ? (
            <li className="grid h-24 place-items-center">
              <Loader2 className="size-5 animate-spin text-brand-500" />
            </li>
          ) : !leads.data?.items.length ? (
            <li className="p-4 text-center text-sm text-stone-500">No leads found</li>
          ) : (
            leads.data.items.map((l) => (
              <li key={l.id}>
                <button
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-stone-50 disabled:opacity-50"
                  disabled={link.isPending}
                  onClick={() => pick(l.id, l.name)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-stone-800">{l.name}</p>
                    <p className="truncate text-xs text-stone-500">
                      {phoneDisplay(l.phone)}
                      {l.city && ` · ${l.city}`}
                      {l.owner_name && ` · ${l.owner_name}`}
                    </p>
                  </div>
                  <Link2 className="size-4 shrink-0 text-stone-400" />
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </Modal>
  );
}

function NewLeadModal({ call, onClose }: { call: PhoneCall; onClose: () => void }) {
  const create = useCreateLeadFromCall();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [requirement, setRequirement] = useState("");
  async function submit() {
    try {
      const c = await create.mutateAsync({ id: call.id, name: name.trim(), city: city.trim() || undefined, requirement: requirement.trim() || undefined });
      toast.success("Lead created", { description: "AI is reading the call and will suggest the rest of the details." });
      onClose();
      return c;
    } catch (e) {
      toast.error(errorMessage(e, "Could not create the lead"));
    }
  }
  return (
    <Modal open onClose={onClose} title="New lead from this call">
      <form
        className="space-y-4 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) submit();
        }}
      >
        <div>
          <p className="label">Phone</p>
          <p className="text-sm font-semibold text-stone-800">{phoneDisplay(call.phone)}</p>
        </div>
        <div>
          <label className="label" htmlFor="nl-name">Name</label>
          <input id="nl-name" autoFocus required className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="nl-city">City (optional)</label>
            <input id="nl-city" className="input" value={city} onChange={(e) => setCity(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="nl-req">Requirement (optional)</label>
            <input id="nl-req" className="input" value={requirement} onChange={(e) => setRequirement(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-stone-500">The AI fills in the other details from the call. You check them before they're saved.</p>
        <button className="btn-primary w-full" disabled={!name.trim() || create.isPending}>
          {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />} Create lead and analyse call
        </button>
      </form>
    </Modal>
  );
}

function UnmatchedTab() {
  const { isManager } = useAuth();
  const { data, isLoading } = usePhoneCalls("unmatched");
  const discard = useDiscardPhoneCall();
  const [linking, setLinking] = useState<PhoneCall | null>(null);
  const [creating, setCreating] = useState<PhoneCall | null>(null);
  if (isLoading) return <PageLoader />;
  if (!data?.length)
    return (
      <EmptyState
        icon={<Link2 className="size-6" />}
        title="No unmatched calls"
        hint="Recorded calls with numbers that aren't a lead yet land here. Link them to a lead or create a new one."
      />
    );
  return (
    <>
      <ul className="card divide-y divide-stone-100 overflow-hidden">
        {data.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100">
              <DirectionIcon d={c.direction} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-stone-800">{c.phone ? phoneDisplay(c.phone) : "Hidden number"}</p>
              <p className="text-xs text-stone-500">
                {DIRECTION_LABEL[c.direction]} · {dateTime(c.started_at)} · {duration(c.duration_sec)}
                {isManager && c.user_name && ` · ${c.user_name}`}
              </p>
              {c.note && <p className="mt-0.5 text-xs text-amber-700">{c.note}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {c.has_audio && <PhoneAudio id={c.id} />}
              <button className="btn-outline py-1.5 text-xs" onClick={() => setLinking(c)}>
                <Link2 className="size-3.5" /> Link to lead
              </button>
              {c.phone && (
                <button className="btn-outline py-1.5 text-xs" onClick={() => setCreating(c)}>
                  <UserPlus className="size-3.5" /> New lead
                </button>
              )}
              <button
                className="rounded-lg p-2 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
                aria-label="Discard call"
                title="Not a sales call: delete the recording"
                disabled={discard.isPending}
                onClick={async () => {
                  if (!confirm("Not a sales call? The recording will be deleted.")) return;
                  try {
                    await discard.mutateAsync(c.id);
                    toast.success("Recording deleted");
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {linking && <LinkModal call={linking} onClose={() => setLinking(null)} />}
      {creating && <NewLeadModal call={creating} onClose={() => setCreating(null)} />}
    </>
  );
}

/* ------------------------------------------------------------------ call log */

const STATUS_PILL: Record<PhoneCall["status"], [string, string]> = {
  analysing: ["AI analysed", "bg-brand-50 text-brand-700"],
  unmatched: ["No lead yet", "bg-amber-50 text-amber-800"],
  logged: ["Logged", "bg-stone-100 text-stone-600"],
  discarded: ["Discarded", "bg-stone-100 text-stone-400"],
};

function LogTab() {
  const { isManager } = useAuth();
  const { data, isLoading } = usePhoneCalls();
  if (isLoading) return <PageLoader />;
  if (!data?.length)
    return <EmptyState icon={<PhoneOutgoing className="size-6" />} title="No calls yet" hint="Calls show up here once calling is set up for your team." />;
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-b border-stone-100 text-left text-[11px] font-bold uppercase tracking-wider text-stone-400">
            <th className="px-5 py-3">When</th>
            <th className="px-3 py-3">Lead / number</th>
            <th className="px-3 py-3">Call</th>
            {isManager && <th className="px-3 py-3">By</th>}
            <th className="px-5 py-3 text-right">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {data.map((c) => {
            const [label, cls] = STATUS_PILL[c.status];
            return (
              <tr key={c.id}>
                <td className="whitespace-nowrap px-5 py-3 text-stone-600">{dateTime(c.started_at)}</td>
                <td className="px-3 py-3">
                  {c.lead_id ? (
                    <Link to={`/leads/${c.lead_id}`} className="font-semibold text-stone-800 hover:text-brand-700">
                      {c.lead_name}
                    </Link>
                  ) : (
                    <span className="font-semibold text-stone-800">{c.phone ? phoneDisplay(c.phone) : "Hidden number"}</span>
                  )}
                  {c.note && <p className="text-xs text-stone-400">{c.note}</p>}
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-stone-600">
                  <span className="inline-flex items-center gap-1.5">
                    <DirectionIcon d={c.direction} className="size-3.5" /> {DIRECTION_LABEL[c.direction]} · {duration(c.duration_sec)}
                  </span>
                </td>
                {isManager && <td className="whitespace-nowrap px-3 py-3 text-stone-600">{c.user_name}</td>}
                <td className="px-5 py-3 text-right">
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-bold", cls)}>{label}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ settings (admin) */

const MODES: { k: CallMode; title: string; text: string; soon?: boolean }[] = [
  { k: "off", title: "Off", text: "No Call button in the CRM. Reps call from their own phones." },
  {
    k: "demo",
    title: "Demo calling",
    text: "Try the full flow with no account and no cost: a recorded customer answers, the live coach listens, and AI fills in the lead from the recording. No real phone call is made.",
  },
];

function SettingsTab() {
  const { user } = useAuth();
  const settings = useCallSettings();
  const save = useSaveCallSettings();
  const isAdmin = user?.role === "admin";
  if (settings.isLoading) return <PageLoader />;
  const mode = settings.data?.mode ?? "off";

  async function choose(k: CallMode) {
    if (k === mode) return;
    try {
      await save.mutateAsync(k);
      toast.success(k === "off" ? "Calling from the CRM is off" : "Demo calling is on", {
        description: k === "off" ? undefined : "Open any lead with a phone number and click Call.",
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="card p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <Headphones className="size-4 text-brand-600" /> Calling from the CRM
        </h3>
        <p className="mt-1 text-sm text-stone-600">
          Reps call leads from the browser with a headset. The live coach listens to both sides as they talk (no speaker needed), and
          AI fills in the lead from the recording after the call.
        </p>
        {!isAdmin && <p className="mt-2 text-xs text-amber-700">Only an admin can change this.</p>}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {MODES.map((m) => (
            <button
              key={m.k}
              disabled={!isAdmin || save.isPending}
              onClick={() => choose(m.k)}
              className={cn(
                "rounded-xl border-2 p-4 text-left transition disabled:cursor-not-allowed",
                mode === m.k ? "border-brand-500 bg-brand-50/60" : "border-stone-200 hover:border-stone-300 disabled:hover:border-stone-200",
              )}
            >
              <p className="flex items-center gap-2 text-sm font-bold text-stone-900">
                <span className={cn("grid size-4 place-items-center rounded-full border-2", mode === m.k ? "border-brand-600" : "border-stone-300")}>
                  {mode === m.k && <span className="size-2 rounded-full bg-brand-600" />}
                </span>
                {m.title}
              </p>
              <p className="mt-1.5 text-xs text-stone-600">{m.text}</p>
            </button>
          ))}
        </div>
        <div className="mt-3 rounded-xl border border-dashed border-stone-200 p-4 text-xs text-stone-500">
          <b className="text-stone-700">Real calls (Exotel / Plivo)</b> are added once your company picks a calling provider and shares its
          account details. Customers then see your company number, and every call is recorded by the provider.
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ page */

export default function PhoneCallsPage() {
  const { isManager } = useAuth();
  const summary = usePhoneSummary();
  const log = usePhoneCalls();
  const s = summary.data ?? { unmatched: 0, to_review: 0 };
  const [tab, setTab] = useState<Tab>(() => (s.to_review ? "review" : s.unmatched ? "unmatched" : "review"));
  const today = new Date().toDateString();
  const callsToday = (log.data ?? []).filter((c) => new Date(c.started_at).toDateString() === today).length;
  const tabs: [Tab, ReactNode][] = [
    ["review", <>To review<Count n={s.to_review} /></>],
    ["unmatched", <>Unmatched<Count n={s.unmatched} /></>],
    ["log", "Call log"],
    ...(isManager ? ([["settings", "Settings"]] as [Tab, ReactNode][]) : []),
  ];

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Call Review"
        subtitle="AI reads each recorded call and fills in the lead. You check it before it's saved."
      />
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Waiting for your review" value={s.to_review} tone={s.to_review ? "text-amber-700" : undefined} icon={<Hourglass className="size-3.5" />} />
        <Stat label="Calls with no lead" value={s.unmatched} tone={s.unmatched ? "text-amber-700" : undefined} icon={<AlertTriangle className="size-3.5" />} />
        <Stat label="Calls today" value={callsToday} icon={<PhoneOutgoing className="size-3.5" />} />
      </div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "review" && <ReviewTab />}
      {tab === "unmatched" && <UnmatchedTab />}
      {tab === "log" && <LogTab />}
      {tab === "settings" && <SettingsTab />}
    </div>
  );
}
