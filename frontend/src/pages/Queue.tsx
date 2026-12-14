import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AlarmClock, ArrowRight, CalendarClock, ExternalLink, FileAudio, MessageSquareReply, PartyPopper, PhoneCall, SkipForward, Zap } from "lucide-react";
import { LeadContactBar } from "@/components/LeadContactBar";
import { CopilotBox } from "@/components/CopilotBox";
import { LiveCallCoach } from "@/components/LiveCallCoach";
import { LogCallPanel } from "@/components/LogCallPanel";
import { Avatar, EmptyState, PageHeader, PageLoader, ScoreBadge, StagePill } from "@/components/ui";
import type { QueueItem } from "@/lib/api";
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

export default function QueuePage() {
  const { user } = useAuth();
  const { data, isLoading } = useQueue();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [skipped, setSkipped] = useState<number[]>([]);
  const [doneCount, setDoneCount] = useState(0);

  const items: QueueItem[] = (data ?? []).filter((i) => !skipped.includes(i.lead.id));
  const current = items.find((i) => i.lead.id === selectedId) ?? items[0];

  useEffect(() => {
    if (current && current.lead.id !== selectedId) setSelectedId(current.lead.id);
  }, [current, selectedId]);

  function next() {
    const idx = items.findIndex((i) => i.lead.id === current?.lead.id);
    const nxt = items[idx + 1] ?? items.find((i) => i.lead.id !== current?.lead.id);
    setSelectedId(nxt?.lead.id ?? null);
  }

  if (isLoading) return <PageLoader />;

  const counts = { overdue: 0, today: 0, new: 0 };
  (data ?? []).forEach((i) => counts[i.urgency]++);

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Next Calls"
        subtitle="Ranked by urgency and AI priority score. Call, log the outcome in two taps, move on."
        actions={
          doneCount > 0 && (
            <span className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
              <PartyPopper className="size-4" /> {doneCount} done this session
            </span>
          )
        }
      />

      {!current ? (
        <div className="card">
          <EmptyState
            icon={<PartyPopper className="size-6" />}
            title="Queue cleared! 🎉"
            hint="No overdue or due follow-ups and no untouched new leads. Check the pipeline for warm leads to nudge."
            action={
              <Link to="/pipeline" className="btn-primary">
                Open pipeline <ArrowRight className="size-4" />
              </Link>
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
          {/* Queue list */}
          {/* On phones the current lead comes first; the list sits below it. */}
          <div className="card order-2 flex max-h-96 flex-col overflow-hidden lg:order-1 lg:max-h-[calc(100vh-264px)]">
            <div className="flex gap-2 border-b border-stone-100 p-4 text-xs font-semibold">
              <span className="rounded-lg bg-rose-50 px-2 py-1 text-rose-700">{counts.overdue} overdue</span>
              <span className="rounded-lg bg-amber-50 px-2 py-1 text-amber-700">{counts.today} today</span>
              <span className="rounded-lg bg-sky-50 px-2 py-1 text-sky-700">{counts.new} new</span>
            </div>
            <ul className="flex-1 overflow-y-auto p-2">
              {items.map((i, n) => {
                const U = URGENCY[i.urgency];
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
                      <span className={cn("rounded-full px-2.5 py-0.5 font-semibold", URGENCY[current.urgency].cls)}>{current.reason}</span>
                    </div>
                  </div>
                  <Link to={`/leads/${current.lead.id}`} className="btn-ghost px-2.5" title="Open full profile">
                    <ExternalLink className="size-4" />
                  </Link>
                </div>

                <div className="mt-6">
                  <LeadContactBar lead={current.lead} from={user?.name} size="lg" />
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

              <LiveCallCoach lead={current.lead} compact />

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
                  {current.urgency === "new"
                    ? "Fresh leads convert best within the first hour. Confirm the requirement and budget, then book a site visit while interest is high."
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
                  <PhoneCall className="size-4 text-brand-600" /> Log this call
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
                onDone={() => {
                  setDoneCount((c) => c + 1);
                  next();
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
