/* Duplicate Prevention Lock UI bits: the live "already exists" warning and the blocked-on-save panel. */
import { useState } from "react";
import { Link } from "react-router";
import { ArchiveRestore, ExternalLink, Send, ShieldAlert, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import { cn, relTime } from "@/lib/format";
import { useRequestApproval, type DupBlock, type DupField, type DupMatch } from "@/lib/duplicates";
import { StagePill } from "./ui";

const FIELD: Record<DupField, string> = { phone: "same mobile", email: "same email", name: "same name" };

function MatchRow({ m }: { m: DupMatch }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-stone-900">
          {m.name}
          {m.company && <span className="font-normal text-stone-500"> · {m.company}</span>}
        </p>
        <p className="text-xs text-stone-600">
          {m.match.map((f) => FIELD[f]).join(", ")} · owner <b className="text-stone-800">{m.owner_name ?? "nobody"}</b> · added {relTime(m.created_at)}
        </p>
      </div>
      {m.in_bin ? (
        <Link to="/recovery?tab=bin" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
          <ArchiveRestore className="size-3.5" /> In Recovery Center
        </Link>
      ) : (
        <StagePill stage={m.stage} />
      )}
      {m.can_open && (
        <Link to={`/leads/${m.id}`} target="_blank" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
          Open <ExternalLink className="size-3" />
        </Link>
      )}
    </li>
  );
}

/** Shown under the form while typing. Hard matches (phone/email) in amber-red, name-only matches as a soft note. */
export function DupWarning({ matches, className }: { matches: DupMatch[]; className?: string }) {
  if (!matches.length) return null;
  const hard = matches.some((m) => m.hard);
  return (
    <div className={cn("rounded-2xl p-3.5 ring-1 animate-fade-in", hard ? "bg-rose-50/80 ring-rose-200" : "bg-amber-50/80 ring-amber-200", className)} role="status">
      <p className={cn("flex items-center gap-2 text-sm font-bold", hard ? "text-rose-800" : "text-amber-900")}>
        <TriangleAlert className="size-4" />
        {hard ? "This customer is already in the CRM" : "Similar name found, check it's not the same person"}
      </p>
      <ul className="mt-1 divide-y divide-stone-200/60">
        {matches.slice(0, 4).map((m) => <MatchRow key={m.id} m={m} />)}
      </ul>
    </div>
  );
}

/** Saving was blocked. Managers can add it anyway with a reason; reps can ask a manager to approve. */
export function DupBlocked({ block, busy, onOverride, onClose }: { block: DupBlock; busy: boolean; onOverride: (reason: string) => void; onClose: () => void }) {
  const ask = useRequestApproval();
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);

  async function request() {
    try {
      await ask.mutateAsync({ id: block.attempt_id, note: note.trim() || undefined });
      setSent(true);
      toast.success("Sent to your manager for approval");
    } catch (e) {
      toast.error(errorMessage(e, "Could not send"));
    }
  }

  return (
    <div className="space-y-4 sm:col-span-2">
      <div className="flex gap-3 rounded-2xl bg-rose-50 p-4 ring-1 ring-rose-200">
        <span className="tile3d grid size-10 shrink-0 place-items-center rounded-xl bg-rose-500 text-white"><ShieldAlert className="size-5" /></span>
        <div className="min-w-0">
          <p className="text-sm font-bold text-rose-900">Duplicate blocked</p>
          <p className="text-sm text-rose-800">{block.message}.</p>
        </div>
      </div>
      <ul className="divide-y divide-stone-100 rounded-2xl px-4 ring-1 ring-stone-200">
        {block.matches.filter((m) => m.hard).map((m) => <MatchRow key={m.id} m={m} />)}
      </ul>
      {sent ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-brand-50 p-4 text-sm text-brand-900 ring-1 ring-brand-200">
          <span>Request sent. You'll find the answer under <b>Leads &amp; Deals → Duplicate Lock</b>.</span>
          <button type="button" className="btn-primary" onClick={onClose}>Done</button>
        </div>
      ) : (
        <div>
          <label className="label" htmlFor="dup-note">{block.can_override ? "Reason to add it anyway" : "Why is this a different customer? (for your manager)"}</label>
          <textarea id="dup-note" className="input min-h-20" maxLength={block.can_override ? 300 : 500} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={block.can_override ? "e.g. Second branch of the same company" : "e.g. Same office number, different buyer"} />
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-outline" onClick={onClose}>Don't add</button>
            {block.can_override ? (
              <button type="button" className="btn-primary" disabled={busy || note.trim().length < 3} onClick={() => onOverride(note.trim())}>
                Add anyway
              </button>
            ) : (
              <button type="button" className="btn-primary" disabled={ask.isPending} onClick={request}>
                <Send className="size-4" /> Ask manager to approve
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
