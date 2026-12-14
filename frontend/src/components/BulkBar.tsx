/* Shown above the leads table when leads are ticked: one action for all of them, with an Undo in the toast. */
import { useState } from "react";
import { Tag, Trash2, UserRoundCog, X, Milestone } from "lucide-react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { LOST_REASONS, STAGES } from "@/lib/constants";
import { useUsers } from "@/lib/queries";
import { useBulkLeads, useUndo, type BulkAction } from "@/lib/recovery";
import type { Stage } from "@/lib/api";
import { Modal } from "./ui";

type Mode = null | "assign" | "stage" | "tag" | "delete";

export function BulkBar({ ids, onDone }: { ids: number[]; onDone: () => void }) {
  const { isManager, user } = useAuth();
  const users = useUsers();
  const bulk = useBulkLeads();
  const undo = useUndo();
  const [mode, setMode] = useState<Mode>(null);
  const [owner, setOwner] = useState<string>("");
  const [stage, setStage] = useState<Stage | "">("");
  const [reason, setReason] = useState(LOST_REASONS[0]);
  const [tag, setTag] = useState("");
  const n = ids.length;
  const word = `${n} lead${n > 1 ? "s" : ""}`;

  async function run(body: BulkAction, done: string) {
    try {
      const r = await bulk.mutateAsync({ ...body, ids });
      setMode(null);
      onDone();
      toast.success(done.replace("{n}", `${r.count} lead${r.count > 1 ? "s" : ""}`), {
        duration: 10_000,
        action: isManager
          ? {
              label: "Undo",
              onClick: () =>
                undo.mutateAsync({ batch: r.batch }).then(
                  (u) => toast.success(u.problems.length ? `Undone, ${u.problems.length} skipped (changed again since)` : "Undone"),
                  (e) => toast.error(errorMessage(e, "Could not undo")),
                ),
            }
          : undefined,
      });
    } catch (e) {
      toast.error(errorMessage(e, "Could not update the leads"));
    }
  }

  const btn = "btn-outline px-3 py-1.5 text-xs";
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-brand-100 bg-brand-50/70 px-5 py-2.5 animate-fade-in">
        <span className="mr-1 text-sm font-bold text-brand-900">{word} selected</span>
        <button className={btn} onClick={() => setMode("assign")}><UserRoundCog className="size-3.5" /> Assign</button>
        <button className={btn} onClick={() => setMode("stage")}><Milestone className="size-3.5" /> Change stage</button>
        <button className={btn} onClick={() => setMode("tag")}><Tag className="size-3.5" /> Add tag</button>
        {isManager && (
          <button className={`${btn} text-rose-600 hover:bg-rose-50`} onClick={() => setMode("delete")}><Trash2 className="size-3.5" /> Delete</button>
        )}
        <button className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={onDone}>
          <X className="size-3.5" /> Clear
        </button>
      </div>

      <Modal open={mode === "assign"} onClose={() => setMode(null)} title={`Assign ${word}`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run({ action: "assign", owner_id: owner === "none" ? null : Number(owner) }, "Assigned {n}"); }}>
          <div>
            <label className="label" htmlFor="bk-owner">Give them to</label>
            <select id="bk-owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value)} required>
              <option value="">Pick a team member</option>
              {(isManager ? users.data?.filter((u) => u.is_active) : users.data?.filter((u) => u.id === user?.id))?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              {isManager && <option value="none">Nobody (unassigned)</option>}
            </select>
          </div>
          <Footer onCancel={() => setMode(null)} busy={bulk.isPending} label="Assign" />
        </form>
      </Modal>

      <Modal open={mode === "stage"} onClose={() => setMode(null)} title={`Move ${word} to a stage`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (stage) run({ action: "stage", stage, lost_reason: stage === "lost" ? reason : undefined }, "Moved {n}"); }}>
          <div>
            <label className="label" htmlFor="bk-stage">Stage</label>
            <select id="bk-stage" className="input" value={stage} onChange={(e) => setStage(e.target.value as Stage)} required>
              <option value="">Pick a stage</option>
              {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          {stage === "lost" && (
            <div>
              <label className="label" htmlFor="bk-reason">Why were they lost?</label>
              <select id="bk-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
                {LOST_REASONS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </div>
          )}
          <Footer onCancel={() => setMode(null)} busy={bulk.isPending} label="Move" />
        </form>
      </Modal>

      <Modal open={mode === "tag"} onClose={() => setMode(null)} title={`Tag ${word}`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run({ action: "tag", tag: tag.trim() }, "Tagged {n}"); }}>
          <div>
            <label className="label" htmlFor="bk-tag">Tag</label>
            <input id="bk-tag" className="input" maxLength={40} placeholder="e.g. Diwali offer" value={tag} onChange={(e) => setTag(e.target.value)} required />
          </div>
          <Footer onCancel={() => setMode(null)} busy={bulk.isPending} label="Add tag" />
        </form>
      </Modal>

      <Modal open={mode === "delete"} onClose={() => setMode(null)} title={`Delete ${word}?`}>
        <div className="space-y-4">
          <p className="text-sm text-stone-600">
            They move to the <b>Recovery Center</b> and disappear from lists, reports and follow-ups. You can bring them back from there any time.
          </p>
          <div className="flex justify-end gap-2">
            <button className="btn-outline" onClick={() => setMode(null)}>Cancel</button>
            <button className="btn-primary bg-none bg-rose-600 hover:bg-rose-700" disabled={bulk.isPending} onClick={() => run({ action: "delete" }, "Deleted {n}. They're in the Recovery Center.")}>
              <Trash2 className="size-4" /> Delete {word}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

function Footer({ onCancel, busy, label }: { onCancel: () => void; busy: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <button type="button" className="btn-outline" onClick={onCancel}>Cancel</button>
      <button className="btn-primary" disabled={busy}>{busy ? "Saving…" : label}</button>
    </div>
  );
}
