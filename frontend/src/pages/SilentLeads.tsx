/* Silent Lead Leakage Detector: open leads nobody has touched for N days, with one-click follow-up / reassign. */
import { useState } from "react";
import { Link } from "react-router";
import { AlarmClock, BellRing, CalendarPlus, CheckCircle2, Hourglass, IndianRupee, UserRoundCog, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, StagePill, StatTile } from "@/components/ui";
import { Seg } from "@/components/hrui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateShort, fromLocalInput, inr, toLocalInput } from "@/lib/format";
import { useUsers } from "@/lib/queries";
import { useSaveSilentDays, useSilentFollowup, useSilentLeads, useSilentReassign, type SilentLead } from "@/lib/silent";

const WINDOWS = ["3", "5", "7", "14", "30"] as const;

function tomorrowAt10() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d);
}

/** How long it's been quiet: amber at the limit, rose at twice the limit. */
function SilentBadge({ days, limit }: { days: number; limit: number }) {
  const tone = days >= limit * 2 ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-amber-50 text-amber-800 ring-amber-200";
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold tabular-nums ring-1 ring-inset", tone)}>
      <Hourglass className="size-3.5" /> {days} days
    </span>
  );
}

function FollowupModal({ lead, onClose }: { lead: SilentLead; onClose: () => void }) {
  const { isManager } = useAuth();
  const users = useUsers();
  const save = useSilentFollowup();
  const [when, setWhen] = useState(tomorrowAt10);
  const [note, setNote] = useState("");
  const [who, setWho] = useState<number | "">(lead.owner_id ?? "");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!who) return toast.error("Pick who should follow up");
    try {
      await save.mutateAsync({ lead_id: lead.lead_id, due_at: fromLocalInput(when), note: note.trim() || undefined, assignee_id: who !== lead.owner_id ? who : undefined });
      toast.success(`Follow-up set for ${lead.name}`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not set the follow-up"));
    }
  }

  return (
    <Modal open onClose={onClose} title={`Follow up: ${lead.name}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-stone-500">
          Quiet for <b className="text-stone-800">{lead.days_silent} days</b>. A follow-up task goes to the person below and the lead leaves this list until then.
        </p>
        <div>
          <label className="label" htmlFor="sf-when">When</label>
          <input id="sf-when" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} required />
        </div>
        {isManager && (
          <div>
            <label className="label" htmlFor="sf-who">Who follows up</label>
            <select id="sf-who" className="input" value={who} onChange={(e) => setWho(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Pick a team member</option>
              {users.data?.filter((u) => u.is_active).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}{u.id === lead.owner_id ? " (current owner)" : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label className="label" htmlFor="sf-note">Note (optional)</label>
          <textarea id="sf-note" className="input min-h-20" maxLength={1000} placeholder="e.g. Ask if they saw the revised quote" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>
            <CalendarPlus className="size-4" /> {save.isPending ? "Saving…" : "Set follow-up"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ReassignModal({ lead, onClose }: { lead: SilentLead; onClose: () => void }) {
  const users = useUsers();
  const save = useSilentReassign();
  const [who, setWho] = useState<number | "">("");
  const [note, setNote] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!who) return toast.error("Pick a team member");
    try {
      const r = await save.mutateAsync({ lead_id: lead.lead_id, owner_id: who, note: note.trim() || undefined });
      toast.success(`${lead.name} moved to ${r.owner_name}`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not reassign"));
    }
  }

  return (
    <Modal open onClose={onClose} title={`Reassign: ${lead.name}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-stone-500">
          Now with <b className="text-stone-800">{lead.owner_name ?? "nobody"}</b>. Any open follow-up task moves with the lead.
        </p>
        <div>
          <label className="label" htmlFor="sr-who">Give it to</label>
          <select id="sr-who" className="input" value={who} onChange={(e) => setWho(e.target.value ? Number(e.target.value) : "")} required>
            <option value="">Pick a team member</option>
            {users.data?.filter((u) => u.is_active && u.id !== lead.owner_id).map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="sr-note">Reason (optional)</label>
          <textarea id="sr-note" className="input min-h-20" maxLength={1000} placeholder="e.g. Owner on leave this week" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>
            <UserRoundCog className="size-4" /> {save.isPending ? "Moving…" : "Reassign"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function SilentLeadsPage() {
  const { isManager } = useAuth();
  const [days, setDays] = useState<number | undefined>(undefined);
  const [owner, setOwner] = useState<number | undefined>(undefined);
  const { data, isLoading, isFetching } = useSilentLeads(days);
  const saveDays = useSaveSilentDays();
  const [follow, setFollow] = useState<SilentLead | null>(null);
  const [move, setMove] = useState<SilentLead | null>(null);
  if (isLoading || !data) return <PageLoader />;

  const limit = data.days;
  const s = data.summary;
  const winOpts: [string, string][] = WINDOWS.map((w) => [w, `${w} days`]);
  if (!WINDOWS.includes(String(limit) as (typeof WINDOWS)[number])) winOpts.push([String(limit), `${limit} days`]);
  const items = owner === undefined ? data.items : data.items.filter((l) => (l.owner_id ?? 0) === owner);
  const ownerName = owner === undefined ? null : s.by_owner.find((o) => (o.owner_id ?? 0) === owner)?.owner_name ?? "this person";

  async function makeDefault() {
    try {
      await saveDays.mutateAsync(limit);
      setDays(undefined);
      toast.success(`Leads now count as silent after ${limit} days`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not save"));
    }
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Silent Leads"
        subtitle={`Open leads nobody has called, messaged or noted for ${limit}+ days. Catch them before they go cold.`}
        actions={
          <>
            <Seg value={String(limit)} options={winOpts} onChange={(v) => setDays(Number(v))} />
            {isManager && limit !== data.default_days && (
              <button className="btn-outline" onClick={makeDefault} disabled={saveDays.isPending}>
                Make {limit} days the rule
              </button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Silent leads" value={s.count} tone={s.count ? "text-rose-600" : "text-brand-700"} icon={<BellRing />} hint={isFetching ? "Updating…" : `No touch in ${limit}+ days`} />
        <StatTile label="Deal value at risk" value={inr(s.value)} icon={<IndianRupee />} hint="Sum of their deal values" />
        <StatTile label="Longest silence" value={s.oldest ? `${s.oldest} days` : "—"} icon={<AlarmClock />} hint="Most neglected open lead" />
        <StatTile label={isManager ? "People affected" : "Your rule"} value={isManager ? s.by_owner.length : `${data.default_days} days`} icon={<UsersRound />} hint={isManager ? "Owners with a silent lead" : "Set by your manager"} />
      </div>

      <div className={cn("grid gap-6", isManager && s.by_owner.length > 0 && "lg:grid-cols-[1fr_280px]")}>
        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-5 py-3.5">
            <h3 className="text-sm font-bold text-stone-900">
              Follow-up required{ownerName ? <span className="font-medium text-stone-500"> · {ownerName}</span> : null}
            </h3>
            {owner !== undefined && (
              <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setOwner(undefined)}>
                Show everyone
              </button>
            )}
          </div>
          {items.length ? (
            <ul className="divide-y divide-stone-100">
              {items.map((l) => (
                <li key={l.lead_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 transition hover:bg-brand-50/40 xl:grid xl:grid-cols-[minmax(0,1fr)_150px_140px_100px_auto]">
                  <div className="min-w-0 flex-1 basis-56 xl:basis-auto">
                    <div className="flex items-center gap-2">
                      <Link to={`/leads/${l.lead_id}`} className="truncate font-semibold text-stone-900 hover:text-brand-700">{l.name}</Link>
                      <StagePill stage={l.stage} />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-stone-500">
                      {[l.company, l.deal_value ? inr(l.deal_value) : null].filter(Boolean).join(" · ") || "No company or value yet"}
                    </p>
                  </div>
                  <div className="flex min-w-36 items-center gap-2 text-sm xl:min-w-0">
                    {l.owner_name ? <Avatar name={l.owner_name} size="sm" /> : <span className="grid size-7 place-items-center rounded-full bg-stone-100 text-xs text-stone-400">?</span>}
                    <span className={cn("truncate", l.owner_name ? "text-stone-700" : "font-semibold text-rose-600")}>{l.owner_name ?? "Unassigned"}</span>
                  </div>
                  <div className="min-w-40 text-xs text-stone-500 xl:min-w-0">
                    <p className="font-medium text-stone-700">{l.last_activity ?? "Never contacted"}</p>
                    <p>{l.last_activity_at ? `on ${dateShort(l.last_activity_at)}` : "since the lead came in"}</p>
                  </div>
                  <div><SilentBadge days={l.days_silent} limit={limit} /></div>
                  <div className="ml-auto flex justify-end gap-2">
                    <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => setFollow(l)}>
                      <CalendarPlus className="size-3.5" /> Follow up
                    </button>
                    {isManager && (
                      <button className="btn-outline px-3 py-1.5 text-xs" onClick={() => setMove(l)}>
                        <UserRoundCog className="size-3.5" /> Reassign
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<CheckCircle2 className="size-6" />} title="No silent leads" hint={`Every open lead has been touched in the last ${limit} days, or has a follow-up planned.`} />
          )}
        </div>

        {isManager && s.by_owner.length > 0 && (
          <div className="card h-fit p-5">
            <h3 className="mb-1 text-sm font-bold text-stone-900">By salesperson</h3>
            <p className="mb-4 text-xs text-stone-500">Tap a name to see only their leads.</p>
            <div className="space-y-1.5">
              {s.by_owner.map((o) => {
                const key = o.owner_id ?? 0;
                const on = owner === key;
                return (
                  <button
                    key={key}
                    onClick={() => setOwner(on ? undefined : key)}
                    className={cn("key3d flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left", on ? "bg-qorvex text-white" : "hover:bg-brand-50")}
                    aria-pressed={on}
                  >
                    <Avatar name={o.owner_name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{o.owner_name}</span>
                      <span className={cn("block text-xs", on ? "text-white/70" : "text-stone-500")}>{inr(o.value)} at risk</span>
                    </span>
                    <span className={cn("rounded-full px-2 py-0.5 text-xs font-bold tabular-nums", on ? "bg-white/15" : "bg-rose-50 text-rose-700")}>{o.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {follow && <FollowupModal lead={follow} onClose={() => setFollow(null)} />}
      {move && <ReassignModal lead={move} onClose={() => setMove(null)} />}
    </div>
  );
}
