import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Clock,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  RefreshCw,
  StickyNote,
  Trash2,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { LeadContactBar } from "@/components/LeadContactBar";
import { LogCallPanel } from "@/components/LogCallPanel";
import { CallIntelligence } from "@/components/CallIntelligence";
import { LiveCallCoach } from "@/components/LiveCallCoach";
import { LeadBriefCard } from "@/components/LeadBriefCard";
import { Avatar, Modal, PageLoader, ScoreBadge, Spinner, StagePill } from "@/components/ui";
import { api, errorMessage, type Activity, type Lead, type Stage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { LOST_REASONS, OUTCOME_LABEL, STAGES } from "@/lib/constants";
import { cn, dateTime, duration, inr, phoneDisplay, relTime } from "@/lib/format";
import { useActivities, useLead, useUpdateLead, useUsers } from "@/lib/queries";
import { useQueryClient } from "@tanstack/react-query";
import { CustomFieldInputs, CustomFieldList } from "@/components/CustomFields";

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
      <div className="flex flex-wrap items-center gap-2">
        {/* Phones: all six stages visible as a 3x2 grid instead of a hidden sideways scroll. */}
        <div className="grid w-full grid-cols-3 gap-0.5 rounded-xl bg-stone-100 p-1 md:flex md:w-auto md:min-w-0 md:flex-1 md:overflow-x-auto">
          {flow.map((s, i) => {
            const done = lead.stage !== "lost" && i <= idx;
            return (
              <button
                key={s.key}
                disabled={update.isPending}
                onClick={() => s.key !== lead.stage && move(s.key)}
                title={s.label}
                className={cn(
                  "truncate whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold transition md:flex-1 md:px-3",
                  s.key === lead.stage
                    ? s.key === "won"
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-ink-950 text-white shadow-sm"
                    : done
                      ? "text-brand-700 hover:bg-white/70"
                      : "text-stone-500 hover:bg-white/70 hover:text-stone-700",
                )}
              >
                {done && s.key !== lead.stage && <Check className="mr-1 inline size-3" />}
                {s.label}
              </button>
            );
          })}
        </div>
        <button
          onClick={() => (lead.stage === "lost" ? move("contacted") : setLostOpen(true))}
          className={cn("btn w-full px-3 py-2 text-xs md:w-auto", lead.stage === "lost" ? "bg-rose-600 text-white" : "border border-rose-200 bg-white text-rose-600 hover:bg-rose-50")}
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

function EditLeadModal({ lead, open, onClose }: { lead: Lead; open: boolean; onClose: () => void }) {
  const update = useUpdateLead();
  const [f, setF] = useState({
    name: lead.name,
    phone: lead.phone ?? "",
    email: lead.email ?? "",
    company: lead.company ?? "",
    city: lead.city ?? "",
    source: lead.source ?? "",
    requirement: lead.requirement ?? "",
    budget: lead.budget ?? "",
    deal_value: lead.deal_value ? String(lead.deal_value / 100000) : "",
  });
  const [custom, setCustom] = useState<Record<string, string>>(lead.custom_fields ?? {});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await update.mutateAsync({
        id: lead.id,
        name: f.name.trim(),
        phone: f.phone.trim() || null,
        email: f.email.trim() || null,
        company: f.company.trim() || null,
        city: f.city.trim() || null,
        source: f.source.trim() || null,
        requirement: f.requirement.trim() || null,
        budget: f.budget.trim() || null,
        deal_value: f.deal_value ? parseFloat(f.deal_value) * 100000 : 0,
        custom_fields: custom,
      });
      toast.success("Lead updated");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const fields: [keyof typeof f, string, string?][] = [
    ["name", "Full name"],
    ["phone", "Mobile"],
    ["email", "Email"],
    ["company", "Company"],
    ["city", "City"],
    ["source", "Source"],
    ["budget", "Budget"],
    ["deal_value", "Deal value (₹ Lakhs)"],
  ];
  return (
    <Modal open={open} onClose={onClose} title="Edit lead" width="max-w-2xl">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {fields.map(([k, label]) => (
          <div key={k}>
            <label className="label" htmlFor={`e-${k}`}>{label}</label>
            <input id={`e-${k}`} className="input" value={f[k]} onChange={set(k)} required={k === "name"} />
          </div>
        ))}
        <div className="sm:col-span-2">
          <label className="label" htmlFor="e-req">Requirement</label>
          <textarea id="e-req" rows={2} className="input resize-none" value={f.requirement} onChange={set("requirement")} />
        </div>
        <CustomFieldInputs idPrefix="e" values={custom} onChange={setCustom} />
        <div className="flex justify-end gap-2 sm:col-span-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={update.isPending}>
            {update.isPending && <Spinner className="size-4 text-white" />} Save changes
          </button>
        </div>
      </form>
    </Modal>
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

export default function LeadDetailPage() {
  const id = Number(useParams().id);
  const { user, isManager } = useAuth();
  const lead = useLead(id);
  const acts = useActivities(id);
  const users = useUsers();
  const update = useUpdateLead();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const { hash } = useLocation();
  // Links like /leads/12#ai jump straight to Call Intelligence.
  useEffect(() => {
    if (hash === "#ai" && lead.data) document.getElementById("ai")?.scrollIntoView({ behavior: "smooth", block: "start" });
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

  async function remove() {
    if (!confirm(`Delete ${l.name}? This removes all activity history.`)) return;
    try {
      await api.delete(`/api/leads/${l.id}`);
      qc.invalidateQueries();
      toast.success("Lead deleted");
      navigate("/leads");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <button onClick={() => navigate(-1)} className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-500 hover:text-stone-800">
        <ArrowLeft className="size-4" /> Back
      </button>

      <div className="card p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar name={l.name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-stone-900">{l.name}</h1>
              <ScoreBadge score={l.score} />
              <StagePill stage={l.stage} />
              {l.tags.map((t) => (
                <span key={t} className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-600">#{t}</span>
              ))}
            </div>
            <p className="mt-1 flex flex-wrap gap-x-2 text-sm text-stone-500">
              <span className="whitespace-nowrap font-semibold text-stone-700 tabular-nums">{phoneDisplay(l.phone)}</span>
              {l.email && <span className="min-w-0 break-all">· {l.email}</span>}
              {l.city && <span className="whitespace-nowrap">· {l.city}</span>}
            </p>
            <p className="mt-0.5 text-xs text-stone-400">
              Added {relTime(l.created_at)} via {l.source ?? "unknown"}
              {l.lost_reason && l.stage === "lost" && <span className="font-semibold text-rose-600"> · Lost: {l.lost_reason}</span>}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <LeadContactBar lead={l} from={user?.name} />
            <button className="btn-outline px-3" onClick={() => setEditing(true)} title="Edit lead">
              <Pencil className="size-4" />
            </button>
            {isManager && (
              <button className="btn-outline px-3 text-rose-600 hover:bg-rose-50" onClick={remove} title="Delete lead">
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
        </div>
        <div className="mt-6">
          <StageStepper lead={l} />
        </div>
      </div>

      <LiveCallCoach lead={l} />

      <CallIntelligence lead={l} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[320px_minmax(0,1fr)_400px]">
        {/* Details */}
        <div className="space-y-6">
          <div className="card p-5">
            <h3 className="mb-4 text-sm font-bold text-stone-900">Deal details</h3>
            <dl className="space-y-3.5 text-sm">
              {[
                ["Deal value", inr(l.deal_value)],
                ["Budget", l.budget ?? "—"],
                ["Requirement", l.requirement ?? "—"],
                ["Company", l.company ?? "—"],
                ["Next follow-up", l.next_followup_at ? dateTime(l.next_followup_at) : "Not scheduled"],
                ["Last contact", relTime(l.last_contacted_at)],
                ["Calls", `${calls.length} · ${duration(talk)} talk time`],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-stone-500">{k}</dt>
                  <dd className={cn("font-medium text-stone-800", k === "Next follow-up" && l.next_followup_at && new Date(l.next_followup_at) < new Date() && "text-rose-600")}>{v}</dd>
                </div>
              ))}
              <div>
                <dt className="mb-1 flex items-center gap-1 text-xs text-stone-500"><UserRound className="size-3" /> Owner</dt>
                {isManager ? (
                  <select
                    className="input py-2"
                    value={l.owner_id ?? ""}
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
                  <dd className="font-medium text-stone-800">{l.owner_name ?? "Unassigned"}</dd>
                )}
              </div>
            </dl>
          </div>
          <div className="card p-5">
            <h3 className="mb-4 flex items-center justify-between text-sm font-bold text-stone-900">
              Business details
              <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setEditing(true)}>Edit</button>
            </h3>
            <CustomFieldList values={l.custom_fields} />
          </div>
          <LeadBriefCard lead={l} />
        </div>

        {/* Timeline */}
        <div className="card p-5">
          <h3 className="mb-5 flex items-center justify-between text-sm font-bold text-stone-900">
            Activity
            <span className="text-xs font-medium text-stone-400">{acts.data?.length ?? 0} events</span>
          </h3>
          {acts.isLoading ? <PageLoader /> : <Timeline items={acts.data ?? []} />}
        </div>

        {/* Log */}
        <div className="card h-fit p-5 xl:sticky xl:top-6">
          <h3 className="mb-4 flex items-center gap-2 text-sm font-bold text-stone-900">
            <CalendarClock className="size-4 text-brand-600" /> Log activity
          </h3>
          <LogCallPanel lead={l} />
        </div>
      </div>

      <EditLeadModal key={l.updated_at} lead={l} open={editing} onClose={() => setEditing(false)} />
    </div>
  );
}
