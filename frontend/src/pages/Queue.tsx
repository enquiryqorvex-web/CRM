/* AI Calls → Call Desk: work through calls one lead at a time. Read the AI brief, call with the phone on speaker while the
   live coach listens, then save with a next step so the lead can't be forgotten. Two lists: due now, and leads slipping away. */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, ArrowRight, CalendarCheck2, CalendarClock, ExternalLink, FileAudio, MessageSquareReply, PartyPopper, PhoneCall, ShieldAlert, SkipForward, Sparkles, Zap, type LucideIcon } from "lucide-react";
import { LeadBriefCard } from "@/components/LeadBriefCard";
import { LeadContactBar } from "@/components/LeadContactBar";
import { CopilotBox } from "@/components/CopilotBox";
import { LogCallPanel } from "@/components/LogCallPanel";
import { Avatar, EmptyState, PageHeader, PageLoader, ScoreBadge, StagePill } from "@/components/ui";
import { api, type Lead } from "@/lib/api";
import { DESK_SEEN, RISK_KIND, useAtRisk } from "@/lib/atRisk";
import { useAuth } from "@/lib/auth";
import { OUTCOME_LABEL } from "@/lib/constants";
import { cn, dateTime, inr, phoneDisplay, relTime } from "@/lib/format";
import { useActivities, useQueue } from "@/lib/queries";

const URGENCY = {
  overdue: { label: "Overdue", cls: "bg-rose-50 text-rose-700", icon: AlarmClock },
  today: { label: "Today", cls: "bg-amber-50 text-amber-700", icon: CalendarClock },
  new: { label: "New lead", cls: "bg-sky-50 text-sky-700", icon: Zap },
};

function LastTouch({ leadId }: { leadId: number }) {
  const { data } = useActivities(leadId);
  const last = data?.filter((a) => a.type !== "system" && a.type !== "stage_change").slice(0, 3) ?? [];
  if (!last.length)
    return <p className="text-sm text-stone-500">First call. Introduce yourself and understand the requirement.</p>;
  return (
    <ul className="space-y-3">
      {last.map((a) => (
        <li key={a.id} className="flex gap-3 text-sm">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-stone-300" />
          <div>
            <p className="text-stone-700">{a.content || (a.outcome ? OUTCOME_LABEL[a.outcome] : a.type)}</p>
            <p className="text-xs text-stone-400">
              {relTime(a.created_at)} · {a.user_name ?? "System"}
              {a.outcome && ` · ${OUTCOME_LABEL[a.outcome]}`}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

interface DeskItem {
  lead: Lead;
  reason: string;
  tag: { label: string; cls: string; icon: LucideIcon };
  tip?: string; // how to open this call
}


const STEPS: [LucideIcon, string, string][] = [
  [Sparkles, "Know the lead", "Requirement, last talk, AI brief below"],
  [PhoneCall, "Press Call", "Phone on speaker: the AI listens and coaches you live"],
  [CalendarCheck2, "Set the next step", "Every lead leaves with a date, so none get lost"],
];

export default function QueuePage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const listKey: "due" | "risk" = params.get("list") === "risk" ? "risk" : "due";
  const pinId = Number(params.get("lead")) || null;
  const queue = useQueue();
  const risk = useAtRisk();
  const [selectedId, setSelectedId] = useState<number | null>(pinId);
  const [skipped, setSkipped] = useState<number[]>([]);
  const [doneCount, setDoneCount] = useState(0);
  useEffect(() => sessionStorage.setItem(DESK_SEEN, "1"), []);

  const due: DeskItem[] = (queue.data ?? []).map((i) => ({ lead: i.lead, reason: i.reason, tag: { ...URGENCY[i.urgency] },
    tip: i.urgency === "new" ? "Fresh leads convert best within the first hour. Confirm the requirement and budget, then book a site visit while interest is high." : undefined }));
  const slipping: DeskItem[] = (risk.data ?? []).map((i) => ({ lead: i.lead, reason: i.reason, tag: RISK_KIND[i.kind], tip: RISK_KIND[i.kind].tip }));
  // A lead opened from elsewhere (Don't Lose, a link) that isn't in the list, e.g. a manager calling a rep's lead.
  const inList = (listKey === "risk" ? slipping : due).some((i) => i.lead.id === pinId);
  const pin = useQuery({
    queryKey: ["lead", pinId],
    queryFn: async () => (await api.get<Lead>(`/api/leads/${pinId}`)).data,
    enabled: !!pinId && !queue.isLoading && !risk.isLoading && !inList,
  });
  const base = listKey === "risk" ? slipping : due;
  const withPin = pin.data && !inList
    ? [{ lead: pin.data, reason: "Opened to call now", tag: { label: "Picked", cls: "bg-brand-50 text-brand-700", icon: PhoneCall } }, ...base]
    : base;
  const items = withPin.filter((i) => !skipped.includes(i.lead.id));
  const current = items.find((i) => i.lead.id === selectedId) ?? items[0];
  const setList = (k: "due" | "risk") => {
    setParams(k === "risk" ? { list: "risk" } : {}, { replace: true });
    setSelectedId(null);
  };

  useEffect(() => {
    if (pin.isFetching) return; // keep the picked lead selected while it loads
    if (current && current.lead.id !== selectedId) setSelectedId(current.lead.id);
  }, [current, selectedId, pin.isFetching]);

  // Saved from the call screen or the quick log: count it, drop it from the list, move on.
  function markDone(id: number) {
    setDoneCount((c) => c + 1);
    setSkipped((s) => [...s, id]);
    next();
  }

  function next() {
    const idx = items.findIndex((i) => i.lead.id === current?.lead.id);
    const nxt = items[idx + 1] ?? items.find((i) => i.lead.id !== current?.lead.id);
    setSelectedId(nxt?.lead.id ?? null);
  }

  if (queue.isLoading || risk.isLoading || (pinId && pin.isLoading && pin.fetchStatus !== "idle")) return <PageLoader />;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Call Desk"
        subtitle="One lead at a time: read the brief, call with the AI coach listening, set the next step. No lead gets forgotten."
        actions={
          doneCount > 0 && (
            <span className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
              <PartyPopper className="size-4" /> {doneCount} done this session
            </span>
          )
        }
      />

      <ListSwitch value={listKey} onChange={setList} due={due.length} risk={slipping.length} />

      {!current ? (
        <div className="card">
          {listKey === "due" && slipping.length > 0 ? (
            <EmptyState
              icon={<PartyPopper className="size-6" />}
              title="Nothing due right now"
              hint={`But ${slipping.length} lead${slipping.length === 1 ? " is" : "s are"} slipping away. Call them before a competitor does.`}
              action={
                <button className="btn-primary" onClick={() => setList("risk")}>
                  <ShieldAlert className="size-4" /> Call slipping leads <ArrowRight className="size-4" />
                </button>
              }
            />
          ) : (
            <EmptyState
              icon={<PartyPopper className="size-6" />}
              title="All clear 🎉"
              hint={listKey === "risk" ? "No lead is slipping. Every open lead has a follow-up date and recent contact." : "No follow-ups due, no new leads waiting, and no lead slipping away."}
              action={<Link to="/leads" className="btn-outline">See all leads <ArrowRight className="size-4" /></Link>}
            />
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
          {/* Queue list */}
          {/* On phones the current lead comes first; the list sits below it. */}
          <div className="card order-2 flex max-h-96 flex-col overflow-hidden lg:order-1 lg:max-h-[calc(100vh-264px)]">
            <p className="border-b border-stone-100 px-4 py-3 text-xs text-stone-500">
              {listKey === "risk" ? "Worst first: missed follow-ups and interested leads gone quiet." : "Overdue follow-ups first, then due today, then new leads."}
            </p>
            <ul className="flex-1 overflow-y-auto p-2">
              {items.map((i, n) => {
                const U = i.tag;
                const active = i.lead.id === current.lead.id;
                return (
                  <li key={i.lead.id}>
                    <button
                      onClick={() => {
                        setSelectedId(i.lead.id);
                        if (window.innerWidth < 1024) window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition",
                        active ? "bg-brand-50 ring-1 ring-brand-200" : "hover:bg-stone-50",
                      )}
                    >
                      <span className="w-4 text-center text-[11px] font-bold text-stone-400">{n + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className={cn("truncate text-sm font-semibold", active ? "text-brand-800" : "text-stone-800")}>{i.lead.name}</p>
                        <p className="truncate text-xs text-stone-500">{i.reason}</p>
                      </div>
                      <span className={cn("grid size-6 place-items-center rounded-md", U.cls)} title={U.label}>
                        <U.icon className="size-3.5" />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Focus card */}
          <div key={current.lead.id} className="order-1 grid animate-slide-in grid-cols-1 gap-6 lg:order-2 xl:grid-cols-[minmax(0,1fr)_380px]">
            <div className="space-y-6">
              <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {STEPS.map(([Icon, title, hint], n) => (
                  <li key={title} className="flex items-start gap-2.5 rounded-xl bg-white/70 px-3 py-2.5 ring-1 ring-stone-200/70">
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><Icon className="size-4" /></span>
                    <span className="min-w-0">
                      <span className="block text-xs font-bold text-stone-900">{n + 1}. {title}</span>
                      <span className="block text-[11px] leading-snug text-stone-500">{hint}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <div className="card p-6">
                <div className="flex flex-wrap items-start gap-4">
                  <Avatar name={current.lead.name} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold text-stone-900">{current.lead.name}</h2>
                      <ScoreBadge score={current.lead.score} />
                    </div>
                    <p className="mt-1 text-lg font-semibold tracking-wide text-stone-700 tabular-nums">{phoneDisplay(current.lead.phone)}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <StagePill stage={current.lead.stage} />
                      <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold", current.tag.cls)}>
                        <current.tag.icon className="size-3" />{current.reason}
                      </span>
                    </div>
                  </div>
                  <Link to={`/leads/${current.lead.id}`} className="btn-ghost px-2.5" title="Open full profile">
                    <ExternalLink className="size-4" />
                  </Link>
                </div>

                <div className="mt-6">
                  <LeadContactBar lead={current.lead} from={user?.name} size="lg" onCallLogged={() => markDone(current.lead.id)} />
                </div>

                <dl className="mt-6 grid grid-cols-2 gap-4 rounded-xl bg-stone-50 p-4 text-sm">
                  <div>
                    <dt className="text-xs text-stone-500">Deal value</dt>
                    <dd className="font-semibold text-stone-800">{inr(current.lead.deal_value)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">Budget</dt>
                    <dd className="font-semibold text-stone-800">{current.lead.budget ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">City</dt>
                    <dd className="font-semibold text-stone-800">{current.lead.city ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">Source</dt>
                    <dd className="font-semibold text-stone-800">{current.lead.source ?? "—"}</dd>
                  </div>
                  {current.lead.requirement && (
                    <div className="col-span-full">
                      <dt className="text-xs text-stone-500">Requirement</dt>
                      <dd className="font-medium text-stone-800">{current.lead.requirement}</dd>
                    </div>
                  )}
                </dl>
              </div>

              <LeadBriefCard lead={current.lead} />

              <div className="card p-6">
                <h3 className="mb-4 text-sm font-bold text-stone-900">Last conversations</h3>
                <LastTouch leadId={current.lead.id} />
                {current.lead.next_followup_at && (
                  <p className="mt-4 text-xs text-stone-500">Follow-up was scheduled for {dateTime(current.lead.next_followup_at)}</p>
                )}
              </div>

              <div className="card p-6">
                <h3 className="mb-1 flex items-center gap-2 text-sm font-bold text-stone-900">
                  <MessageSquareReply className="size-4 text-brand-600" /> Sales Copilot
                </h3>
                <p className="mb-4 text-xs text-stone-500">
                  {current.tip
                    ? current.tip
                    : current.lead.stage === "negotiation"
                      ? "In negotiation: if price comes up, explain the value (location, amenities, appreciation) before offering any discount. Ask what would make them decide this week."
                      : "Recap what they told you last time before pitching. It builds trust. Close the call with a specific next step and date."}
                </p>
                <CopilotBox key={current.lead.id} leadId={current.lead.id} compact />
              </div>
            </div>

            <div className="card h-fit p-6 xl:sticky xl:top-0">
              <div className="mb-5 flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
                  <PhoneCall className="size-4 text-brand-600" /> Quick log (no answer, busy…)
                </h3>
                <button
                  className="btn-ghost px-2.5 py-1.5 text-xs"
                  onClick={() => {
                    setSkipped((s) => [...s, current.lead.id]);
                    next();
                  }}
                >
                  <SkipForward className="size-3.5" /> Skip
                </button>
              </div>
              <Link
                to={`/leads/${current.lead.id}#ai`}
                className="mb-5 flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2.5 text-xs font-semibold text-brand-800 transition hover:bg-brand-100"
              >
                <FileAudio className="size-4 text-brand-600" /> Have the recording? Let AI fill this in
                <ArrowRight className="ml-auto size-3.5" />
              </Link>
              <LogCallPanel
                lead={current.lead}
                submitLabel="Save & next lead"
                requireNextStep
                onDone={() => markDone(current.lead.id)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ListSwitch({ value, onChange, due, risk }: { value: "due" | "risk"; onChange: (v: "due" | "risk") => void; due: number; risk: number }) {
  const opts: ["due" | "risk", string, number, LucideIcon][] = [
    ["due", "Due now", due, AlarmClock],
    ["risk", "Don't lose", risk, ShieldAlert],
  ];
  return (
    <div className="mb-5 inline-flex rounded-xl bg-stone-100 p-1 ring-1 ring-inset ring-stone-200/70">
      {opts.map(([k, label, n, Icon]) => (
        <button key={k} onClick={() => onChange(k)}
          className={cn("flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition", value === k ? "bg-white text-ink-900 shadow-sm ring-1 ring-stone-200" : "text-stone-500 hover:text-stone-900")}>
          <Icon className={cn("size-4", value === k && (k === "risk" ? "text-rose-600" : "text-brand-700"))} />
          {label}
          <span className={cn("rounded-full px-1.5 text-[11px] leading-[18px]", value === k ? (k === "risk" ? "bg-rose-100 text-rose-700" : "bg-brand-100 text-brand-800") : "bg-stone-200 text-stone-600")}>{n}</span>
        </button>
      ))}
    </div>
  );
}
