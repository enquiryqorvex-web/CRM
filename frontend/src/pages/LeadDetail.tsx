import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  Check,
  History,
  ChevronRight,
  Clock,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  RefreshCw,
  StickyNote,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { LeadContactBar } from "@/components/LeadContactBar";
import { LogCallPanel } from "@/components/LogCallPanel";
import { CallIntelligence } from "@/components/CallIntelligence";
import { LiveCallCoach } from "@/components/LiveCallCoach";
import { CallButton } from "@/components/CallDialer";
import { LeadBriefCard } from "@/components/LeadBriefCard";
import { Avatar, Modal, PageLoader, ScoreBadge } from "@/components/ui";
import { api, errorMessage, type Activity, type Lead, type Stage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { LOST_REASONS, OUTCOME_LABEL, STAGES } from "@/lib/constants";
import { cn, dateTime, duration, inr, phoneDisplay, relTime } from "@/lib/format";
import { useActivities, useLead, useLeadCalls, useUpdateLead, useUsers } from "@/lib/queries";
import { useQueryClient } from "@tanstack/react-query";
import { CustomFieldList } from "@/components/CustomFields";
import { EditLeadModal } from "@/components/EditLeadModal";
import { TemperaturePill } from "@/components/Temperature";
import { LeadInvoicesCard } from "@/components/invoices";
import { LeadAgreementsCard, LeadSlaBanner } from "@/components/agreements";
import { PassportCard } from "@/components/Health";
import { hasModule } from "@/lib/modules";

const ACT_ICON = { call: Phone, note: StickyNote, whatsapp: MessageCircle, email: Mail, stage_change: RefreshCw, system: Clock };
const ACT_TONE = {
  call: "bg-brand-50 text-brand-600",
  note: "bg-amber-50 text-amber-600",
  whatsapp: "bg-emerald-50 text-emerald-600",
  email: "bg-sky-50 text-sky-600",
  stage_change: "bg-violet-50 text-violet-600",
  system: "bg-stone-100 text-stone-500",
};

function StageStepper({ lead }: { lead: Lead }) {
  const update = useUpdateLead();
  const [lostOpen, setLostOpen] = useState(false);
  const [reason, setReason] = useState("");
  const flow = STAGES.filter((s) => s.key !== "lost");
  const idx = flow.findIndex((s) => s.key === lead.stage);

  async function move(stage: Stage, lost_reason?: string) {
    try {
      await update.mutateAsync({ id: lead.id, stage, lost_reason });
      toast.success(`Moved to ${STAGES.find((s) => s.key === stage)?.label}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-stretch gap-3">
        {/* Each stage is a segment of one progress bar; phones get a 3x2 grid. */}
        <div className="grid min-w-0 flex-1 grid-cols-3 gap-x-1.5 gap-y-3 md:flex">
          {flow.map((s, i) => {
            const current = s.key === lead.stage;
            const done = lead.stage !== "lost" && i < idx;
            return (
              <button
                key={s.key}
                disabled={update.isPending}
                onClick={() => !current && move(s.key)}
                title={current ? s.label : `Move to ${s.label}`}
                className="group min-w-0 text-left md:flex-1"
              >
                <span
                  className={cn(
                    "block h-1.5 rounded-full transition-colors",
                    current ? (s.key === "won" ? "bg-emerald-500" : "bg-ink-950") : done ? "bg-brand-500" : "bg-stone-200 group-hover:bg-stone-300",
                    lead.stage === "lost" && "bg-stone-200",
                  )}
                />
                <span
                  className={cn(
                    "mt-2 flex items-center gap-1 truncate text-xs",
                    current ? "font-bold text-stone-900" : done ? "font-medium text-brand-700" : "text-stone-400 group-hover:text-stone-600",
                  )}
                >
                  {done && <Check className="size-3 shrink-0" strokeWidth={3} />}
                  {s.label}
                </span>
              </button>
            );
          })}
        </div>
        <button
          onClick={() => (lead.stage === "lost" ? move("contacted") : setLostOpen(true))}
          className={cn(
            "btn w-full self-center px-3 py-1.5 text-xs md:w-auto",
            lead.stage === "lost" ? "bg-rose-600 text-white hover:bg-rose-700" : "text-stone-500 hover:bg-rose-50 hover:text-rose-600",
          )}
        >
          {lead.stage === "lost" ? "Lost · Reopen" : "Mark lost"}
        </button>
      </div>
      <Modal open={lostOpen} onClose={() => setLostOpen(false)} title="Why was this deal lost?">
        <p className="mb-4 text-sm text-stone-500">This feeds Lost Deal Intelligence, so the owner can see why revenue slips away.</p>
        <div className="flex flex-wrap gap-2">
          {LOST_REASONS.map((r) => (
            <button
              key={r}
              onClick={() => setReason(r)}
              className={cn("chip", reason === r ? "border-rose-400 bg-rose-50 text-rose-700" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
            >
              {r}
            </button>
          ))}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button className="btn-ghost" onClick={() => setLostOpen(false)}>Cancel</button>
          <button
            className="btn bg-rose-600 text-white hover:bg-rose-700"
            disabled={!reason || update.isPending}
            onClick={async () => {
              await move("lost", reason);
              setLostOpen(false);
            }}
          >
            Mark as lost
          </button>
        </div>
      </Modal>
    </>
  );
}

function Timeline({ items }: { items: Activity[] }) {
  return (
    <ol className="relative space-y-5 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-stone-200">
      {items.map((a) => {
        const Icon = ACT_ICON[a.type];
        return (
          <li key={a.id} className="relative flex gap-4">
            <span className={cn("relative z-10 grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-white", ACT_TONE[a.type])}>
              <Icon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1 pt-1">
              <p className="text-sm text-stone-800">
                {a.type === "call" && (
                  <span className="font-semibold">
                    Call · {a.outcome ? OUTCOME_LABEL[a.outcome] : "Logged"}
                    {a.duration_sec ? <span className="font-normal text-stone-500"> · {duration(a.duration_sec)}</span> : null}
                  </span>
                )}
                {a.type === "whatsapp" && <span className="font-semibold">WhatsApp</span>}
                {a.type === "note" && <span className="font-semibold">Note</span>}
                {a.type === "email" && <span className="font-semibold">Email</span>}
                {(a.type === "stage_change" || a.type === "system") && <span className="text-stone-600">{a.content}</span>}
              </p>
              {a.content && a.type !== "stage_change" && a.type !== "system" && (
                <p className="mt-1 whitespace-pre-wrap rounded-xl bg-stone-50 px-3 py-2 text-sm text-stone-700">{a.content}</p>
              )}
              <p className="mt-1 text-xs text-stone-400" title={new Date(a.created_at).toLocaleString("en-IN")}>
                {relTime(a.created_at)}
                {a.user_name && ` · ${a.user_name}`}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type Tab = "activity" | "calls" | "coach" | "brief";

function Detail({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn("py-2.5", wide ? "" : "flex items-baseline justify-between gap-4")}>
      <dt className="shrink-0 text-xs text-stone-500">{label}</dt>
      <dd className={cn("min-w-0 text-sm font-medium text-stone-800", wide ? "mt-1 whitespace-pre-wrap" : "truncate text-right")}>{children}</dd>
    </div>
  );
}

export default function LeadDetailPage() {
  const id = Number(useParams().id);
  const { user, isManager } = useAuth();
  const lead = useLead(id);
  const acts = useActivities(id);
  const callList = useLeadCalls(id);
  const users = useUsers();
  const update = useUpdateLead();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [composing, setComposing] = useState(false);
  const { hash } = useLocation();
  const [tab, setTab] = useState<Tab>(hash === "#ai" ? "calls" : "activity");
  // Links like /leads/12#ai jump straight to the call review.
  useEffect(() => {
    if (hash === "#ai" && lead.data) {
      setTab("calls");
      document.getElementById("lead-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [hash, lead.data]);

  if (lead.isLoading) return <PageLoader />;
  if (!lead.data)
    return (
      <div className="card p-10 text-center">
        <p className="font-semibold">Lead not found</p>
        <Link to="/leads" className="btn-primary mt-4">Back to leads</Link>
      </div>
    );
  const l = lead.data;
  const calls = acts.data?.filter((a) => a.type === "call") ?? [];
  const talk = calls.reduce((s, a) => s + (a.duration_sec ?? 0), 0);
  const recordings = callList.data ?? [];
  const toReview = recordings.filter((c) => c.status === "ready").length;
  const overdue = !!l.next_followup_at && new Date(l.next_followup_at) < new Date();

  async function remove() {
    if (!confirm(`Delete ${l.name}? It moves to the Recovery Center, where you can restore it.`)) return;
    try {
      await api.delete(`/api/leads/${l.id}`);
      qc.invalidateQueries();
      toast.success("Lead deleted. Restore it any time from the Recovery Center.");
      navigate("/leads");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const calling = hasModule("calling"); // AI Calling & Coach switched on for this company
  const tabs: { key: Tab; label: string; count?: number; dot?: boolean }[] = [
    { key: "activity", label: "Activity", count: acts.data?.length },
    { key: "calls", label: "Call recordings", count: recordings.length || undefined, dot: toReview > 0 },
    { key: "coach", label: "Live coach" },
    { key: "brief", label: "Pre-call brief" },
  ].filter((t) => t.key === "activity" || calling) as typeof tabs;

  return (
    <div className="animate-fade-in space-y-5">
      <nav className="flex items-center gap-1 text-sm text-stone-500">
        <Link to="/leads" className="font-medium hover:text-stone-800">Leads</Link>
        <ChevronRight className="size-3.5 text-stone-300" />
        <span className="truncate font-medium text-stone-800">{l.name}</span>
      </nav>

      {hasModule("money") && <LeadSlaBanner leadId={l.id} />}

      {/* Header */}
      <div className="card">
        <div className="flex flex-wrap items-start gap-4 p-6 pb-5">
          <Avatar name={l.name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-stone-900">{l.name}</h1>
              {l.temperature && <TemperaturePill value={l.temperature} />}
              <ScoreBadge score={l.score} />
              {l.tags.filter((t) => !(t === "hot" && l.temperature === "hot")).map((t) => (
                <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold text-stone-600">#{t}</span>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-stone-600">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold tabular-nums text-stone-800">
                <Phone className="size-3.5 text-stone-400" /> {phoneDisplay(l.phone)}
              </span>
              {l.email && (
                <a href={`mailto:${l.email}`} className="inline-flex min-w-0 items-center gap-1.5 break-all hover:text-brand-700">
                  <Mail className="size-3.5 shrink-0 text-stone-400" /> {l.email}
                </a>
              )}
              {l.city && (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <MapPin className="size-3.5 text-stone-400" /> {l.city}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-xs text-stone-400">
              Added {relTime(l.created_at)}
              {l.source && <> from <span className="font-medium text-stone-500">{l.source}</span></>}
              {l.lost_reason && l.stage === "lost" && <span className="font-semibold text-rose-600"> · Lost: {l.lost_reason}</span>}
            </p>
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            {calling && <CallButton lead={l} />}
            <LeadContactBar lead={l} from={user?.name} hideCall={calling} className="flex flex-1 gap-2 max-sm:[&>a]:flex-1 max-sm:[&>a]:px-3 sm:flex-none" />
            <button className="btn-outline px-3" onClick={() => setEditing(true)} title="Edit lead" aria-label="Edit lead">
              <Pencil className="size-4" />
            </button>
            {isManager && (
              <Link to={`/recovery?tab=history&lead=${l.id}`} className="btn-outline px-3" title="Change history" aria-label="Change history">
                <History className="size-4" />
              </Link>
            )}
            {isManager && (
              <button className="btn-outline px-3 text-stone-500 hover:bg-rose-50 hover:text-rose-600" onClick={remove} title="Delete lead" aria-label="Delete lead">
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
        </div>
        <div className="border-t border-stone-100 px-6 py-4">
          <StageStepper lead={l} />
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Main: tabs */}
        <div id="lead-tabs" className="card min-w-0 scroll-mt-6">
          <div className="flex gap-1 overflow-x-auto border-b border-stone-100 px-3" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-3.5 text-sm font-semibold transition-colors",
                  tab === t.key ? "text-stone-900" : "text-stone-500 hover:text-stone-800",
                )}
              >
                {t.label}
                {t.count != null && t.count > 0 && (
                  <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", tab === t.key ? "bg-qorvex text-white" : "bg-stone-100 text-stone-500")}>{t.count}</span>
                )}
                {t.dot && <span className="size-1.5 rounded-full bg-amber-500" title="Waiting for your review" />}
                {tab === t.key && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-stone-900" />}
              </button>
            ))}
          </div>

          {/* Panels stay mounted so a live call or a half-written note survives a tab switch. */}
          <div className={cn("p-5 sm:p-6", tab !== "activity" && "hidden")}>
            {composing ? (
              <div className="rounded-xl border border-stone-200 bg-stone-50/50 p-4 sm:p-5">
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-sm font-semibold text-stone-900">Log activity</p>
                  <button className="text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setComposing(false)}>Cancel</button>
                </div>
                <LogCallPanel lead={l} onDone={() => setComposing(false)} />
              </div>
            ) : (
              <button
                onClick={() => setComposing(true)}
                className="flex w-full items-center gap-3 rounded-xl border border-stone-200 px-4 py-3 text-left text-sm text-stone-400 transition hover:border-stone-300 hover:bg-stone-50/60"
              >
                <Avatar name={user?.name ?? "Me"} size="sm" />
                <span className="flex-1">Log a call, note or WhatsApp…</span>
                <span className="hidden items-center gap-3 text-stone-400 sm:flex">
                  <Phone className="size-4" /> <StickyNote className="size-4" /> <MessageCircle className="size-4" />
                </span>
              </button>
            )}
            <div className="mt-7">
              {acts.isLoading ? <PageLoader /> : <Timeline items={acts.data ?? []} />}
            </div>
          </div>
          <div className={cn("p-5 sm:p-6", tab !== "calls" && "hidden")}>
            <CallIntelligence lead={l} bare />
          </div>
          <div className={cn("p-5 sm:p-6", tab !== "coach" && "hidden")}>
            <LiveCallCoach lead={l} bare />
          </div>
          <div className={cn("p-5 sm:p-6", tab !== "brief" && "hidden")}>
            <LeadBriefCard lead={l} bare />
          </div>
        </div>

        {/* Sidebar */}
        <aside className="space-y-5 lg:sticky lg:top-6">
          <div className="card p-5">
            <h3 className="mb-1 flex items-center justify-between text-sm font-bold text-stone-900">
              About this deal
              <button className="text-xs font-semibold text-stone-500 hover:text-brand-700" onClick={() => setEditing(true)}>Edit</button>
            </h3>
            <dl className="divide-y divide-stone-100">
              <Detail label="Deal value">{l.deal_value ? inr(l.deal_value) : <span className="text-stone-400">—</span>}</Detail>
              <Detail label="Budget">{l.budget ?? <span className="text-stone-400">—</span>}</Detail>
              <Detail label="Company">{l.company ?? <span className="text-stone-400">—</span>}</Detail>
              <Detail label="Next follow-up">
                <span className={cn(overdue && "text-rose-600")}>{l.next_followup_at ? dateTime(l.next_followup_at) : <span className="text-stone-400">Not set</span>}</span>
              </Detail>
              <Detail label="Last contact">{l.last_contacted_at ? relTime(l.last_contacted_at) : <span className="text-stone-400">Never</span>}</Detail>
              <Detail label="Calls">{calls.length ? `${calls.length} · ${duration(talk)}` : <span className="text-stone-400">None yet</span>}</Detail>
              <div className="flex items-center justify-between gap-4 py-2.5">
                <dt className="text-xs text-stone-500">Owner</dt>
                {isManager ? (
                  <select
                    className="min-w-0 max-w-[60%] cursor-pointer truncate rounded-lg border-0 bg-transparent py-1 pl-2 pr-7 text-right text-sm font-medium text-stone-800 hover:bg-stone-50 focus:ring-2 focus:ring-brand-500"
                    value={l.owner_id ?? ""}
                    aria-label="Owner"
                    onChange={async (e) => {
                      try {
                        await update.mutateAsync({ id: l.id, owner_id: e.target.value ? Number(e.target.value) : null });
                        toast.success("Owner updated");
                      } catch (err) {
                        toast.error(errorMessage(err));
                      }
                    }}
                  >
                    <option value="">Unassigned</option>
                    {users.data?.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </select>
                ) : (
                  <dd className="text-sm font-medium text-stone-800">{l.owner_name ?? "Unassigned"}</dd>
                )}
              </div>
              {l.requirement && <Detail label="Requirement" wide>{l.requirement}</Detail>}
            </dl>
          </div>
          {l.stage !== "lost" && <PassportCard leadId={l.id} />}
          <div className="card p-5">
            <h3 className="mb-3 flex items-center justify-between text-sm font-bold text-stone-900">
              Business details
              <button className="text-xs font-semibold text-stone-500 hover:text-brand-700" onClick={() => setEditing(true)}>Edit</button>
            </h3>
            <CustomFieldList values={l.custom_fields} />
          </div>
          {hasModule("money") && <LeadInvoicesCard lead={l} />}
          {hasModule("money") && <LeadAgreementsCard lead={l} />}
        </aside>
      </div>

      <EditLeadModal key={l.updated_at} lead={l} open={editing} onClose={() => setEditing(false)} />
    </div>
  );
}
