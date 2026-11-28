import { useState } from "react";
import { Link } from "react-router";
import { CalendarCheck2, Check, Phone } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, PageHeader, PageLoader } from "@/components/ui";
import { errorMessage, type Task } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, dateTime, phoneDisplay, relTime } from "@/lib/format";
import { useTasks, useUpdateTask } from "@/lib/queries";

const TABS = [
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Later today" },
  { key: "upcoming", label: "Upcoming" },
  { key: "done", label: "Completed" },
] as const;

function TaskRow({ t, isManager }: { t: Task; isManager: boolean }) {
  const update = useUpdateTask();
  const overdue = !t.done && new Date(t.due_at) < new Date();
  async function toggle() {
    try {
      await update.mutateAsync({ id: t.id, done: !t.done });
      toast.success(t.done ? "Reopened" : "Marked done");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <li className="flex items-center gap-4 px-5 py-3.5 transition hover:bg-stone-50/70">
      <button
        onClick={toggle}
        disabled={update.isPending}
        aria-label={t.done ? "Mark as not done" : "Mark as done"}
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-lg border-2 transition",
          t.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-stone-300 hover:border-brand-500",
        )}
      >
        {t.done && <Check className="size-3.5" />}
      </button>
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-semibold", t.done ? "text-stone-400 line-through" : "text-stone-800")}>
          {t.lead_id ? <Link to={`/leads/${t.lead_id}`} className="hover:text-brand-700">{t.title}</Link> : t.title}
        </p>
        <p className="truncate text-xs text-stone-500">
          {t.lead_phone && <span className="tabular-nums">{phoneDisplay(t.lead_phone)} · </span>}
          {isManager && t.assignee_name && `${t.assignee_name} · `}
          {t.done && t.done_at ? `done ${relTime(t.done_at)}` : ""}
        </p>
      </div>
      {!t.done && (
        <span className={cn("whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold", overdue ? "bg-rose-50 text-rose-600" : "bg-stone-100 text-stone-600")}>
          {overdue ? `${relTime(t.due_at)}` : dateTime(t.due_at)}
        </span>
      )}
      {isManager && t.assignee_name && <Avatar name={t.assignee_name} size="sm" className="hidden sm:inline-grid" />}
      {t.lead_phone && !t.done && (
        <a href={`tel:${t.lead_phone}`} className="btn-outline px-3 py-1.5 text-xs">
          <Phone className="size-3.5" /> Call
        </a>
      )}
    </li>
  );
}

export default function FollowupsPage() {
  const { isManager } = useAuth();
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("overdue");
  const { data, isLoading } = useTasks(tab);
  const overdue = useTasks("overdue");
  const today = useTasks("today");
  const counts: Record<string, number | undefined> = { overdue: overdue.data?.length, today: today.data?.length };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Follow-ups" subtitle="Every promise made to a customer, in one list. Nothing slips." />
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-stone-100 p-1 sm:inline-flex">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold transition",
              tab === t.key ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700",
            )}
          >
            {t.label}
            {counts[t.key] !== undefined && (
              <span className={cn("rounded-full px-1.5 text-[11px]", t.key === "overdue" && counts[t.key] ? "bg-rose-500 text-white" : "bg-stone-200 text-stone-600")}>
                {counts[t.key]}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="card overflow-hidden">
        {isLoading ? (
          <PageLoader />
        ) : !data?.length ? (
          <EmptyState
            icon={<CalendarCheck2 className="size-6" />}
            title={tab === "overdue" ? "No overdue follow-ups 🎉" : "Nothing here"}
            hint={tab === "overdue" ? "You're keeping every promise. Great discipline." : "Follow-ups you schedule while logging calls show up here."}
          />
        ) : (
          <ul className="divide-y divide-stone-100">
            {data.map((t) => (
              <TaskRow key={t.id} t={t} isManager={isManager} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
