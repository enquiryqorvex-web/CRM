/* Shared ticket UI: list row, detail panel (CRM + owner portal), new-ticket form. */
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router";
import { AlertTriangle, Download, FileText, Lock, MessageSquare, Paperclip, Send, Star, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Spinner } from "@/components/ui";
import { GLASS_SUB, GlassModal, STUDIO_INPUT } from "@/components/MoneyGlass";
import { invalidInputCls } from "@/lib/moneyValidation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage, type User } from "@/lib/api";
import { cn, dateTime, relTime } from "@/lib/format";
import {
  ATTACH_ACCEPT,
  ATTACH_MAX_MB,
  PRIORITY_LABEL,
  PRIORITY_TONE,
  STATUS_LABEL,
  STATUS_TONE,
  fetchAttachment,
  fileSize,
  useAttachFile,
  useCreateTicket,
  useDeleteAttachment,
  useReplyTicket,
  useTicket,
  useTicketFeedback,
  useTicketMeta,
  useUpdateTicket,
  type Ticket,
  type TicketAttachment,
  type TicketDetail,
  type TicketPriority,
  type TicketStatus,
  type TicketType,
} from "@/lib/tickets";

const PRIORITIES: TicketPriority[] = ["low", "medium", "high", "urgent"];
const STATUSES: TicketStatus[] = ["open", "in_progress", "resolved", "closed"];

export function StatusBadge({ status }: { status: TicketStatus }) {
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", STATUS_TONE[status])}>{STATUS_LABEL[status]}</span>;
}

function dueText(t: Ticket) {
  if (t.status === "resolved" || t.status === "closed") return t.resolved_at ? `Done ${relTime(t.resolved_at)}` : "Done";
  const ms = new Date(t.due_at).getTime() - Date.now();
  const h = Math.round(Math.abs(ms) / 36e5);
  const span = h >= 24 ? `${Math.round(h / 24)}d` : `${Math.max(h, 1)}h`;
  return ms < 0 ? `Overdue by ${span}` : `Due in ${span}`;
}

export function TicketRow({ t, onOpen, showOrg }: { t: Ticket; onOpen: () => void; showOrg?: boolean }) {
  return (
    <button onClick={onOpen} className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition hover:bg-stone-50">
      <span className="w-12 shrink-0 text-xs font-bold tabular-nums text-stone-400">#{t.number}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-stone-900">
          {showOrg && t.org_name && <span className="mr-2 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-semibold text-stone-600">{t.org_name}</span>}
          {t.subject}
        </p>
        <p className="mt-0.5 truncate text-xs text-stone-500">
          {t.type === "request" ? "Request" : "Support"} · {t.category_label} · {t.created_by?.name ?? "—"} · {relTime(t.created_at)}
          {t.reply_count > 0 && (
            <span className="ml-2 inline-flex items-center gap-0.5">
              <MessageSquare className="size-3" /> {t.reply_count}
            </span>
          )}
          {t.attachment_count > 0 && (
            <span className="ml-2 inline-flex items-center gap-0.5" title={`${t.attachment_count} file${t.attachment_count > 1 ? "s" : ""}`}>
              <Paperclip className="size-3" /> {t.attachment_count}
            </span>
          )}
          {t.rating != null && (
            <span className="ml-2 inline-flex items-center gap-0.5 font-semibold text-amber-600" title={`Rated ${t.rating} of 5`}>
              <Star className="size-3 fill-current" /> {t.rating}
            </span>
          )}
        </p>
      </div>
      <span className={cn("hidden w-16 text-xs font-semibold sm:block", PRIORITY_TONE[t.priority])}>{PRIORITY_LABEL[t.priority]}</span>
      <span className="hidden w-28 truncate text-xs text-stone-500 md:block">{t.assignee?.name ?? "Unassigned"}</span>
      <span className={cn("hidden w-28 text-xs lg:block", t.overdue ? "font-semibold text-rose-600" : "text-stone-500")}>{dueText(t)}</span>
      <StatusBadge status={t.status} />
    </button>
  );
}

/** Checks size before sending, so a 50 MB video fails fast instead of after uploading. */
function tooBig(f: File) {
  return f.size > ATTACH_MAX_MB * 1024 * 1024;
}

function Thumb({ side, ticketId, a, onOpen }: { side: "crm" | "owner"; ticketId: number; a: TicketAttachment; onOpen: (url: string) => void }) {
  const img = useQuery({
    queryKey: ["ticket-file", side, a.id],
    queryFn: async () => URL.createObjectURL(await fetchAttachment(side, ticketId, a.id)),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
  return img.data ? (
    <button type="button" onClick={() => onOpen(img.data!)} className="block size-11 shrink-0 overflow-hidden rounded-lg ring-1 ring-stone-200" aria-label={`View ${a.filename}`}>
      <img src={img.data} alt="" className="size-full object-cover" />
    </button>
  ) : (
    <div className="grid size-11 shrink-0 place-items-center rounded-lg bg-stone-100">{img.isError ? <FileText className="size-5 text-stone-400" /> : <Spinner className="size-4" />}</div>
  );
}

function Files({ t, side }: { t: TicketDetail; side: "crm" | "owner" }) {
  const del = useDeleteAttachment(t.id, side);
  const [view, setView] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  if (!t.attachments.length) return null;

  const download = async (a: TicketAttachment) => {
    setBusy(a.id);
    try {
      const url = URL.createObjectURL(await fetchAttachment(side, t.id, a.id));
      const link = document.createElement("a");
      link.href = url;
      link.download = a.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast.error(errorMessage(err, "Could not download the file"));
    } finally {
      setBusy(null);
    }
  };
  const remove = (a: TicketAttachment) => {
    if (!confirm(`Remove ${a.filename}?`)) return;
    del.mutate(a.id, { onError: (err) => toast.error(errorMessage(err, "Could not remove the file")) });
  };

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-3">
      <p className="mb-2 flex items-center gap-1.5 px-1 text-xs font-semibold text-stone-500">
        <Paperclip className="size-3.5" /> Files ({t.attachments.length})
      </p>
      <ul className="space-y-1.5">
        {t.attachments.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-xl px-1 py-1 hover:bg-stone-50">
            {a.content_type.startsWith("image/") ? (
              <Thumb side={side} ticketId={t.id} a={a} onOpen={(url) => setView({ url, name: a.filename })} />
            ) : (
              <div className="grid size-11 shrink-0 place-items-center rounded-lg bg-stone-100"><FileText className="size-5 text-stone-500" /></div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-stone-800">{a.filename}</p>
              <p className="truncate text-[11px] text-stone-500">{fileSize(a.size)} · {a.uploaded_by} · {relTime(a.created_at)}</p>
            </div>
            <button type="button" onClick={() => download(a)} disabled={busy === a.id} className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100" aria-label={`Download ${a.filename}`}>
              {busy === a.id ? <Spinner className="size-4" /> : <Download className="size-4" />}
            </button>
            {a.can_delete && (
              <button type="button" onClick={() => remove(a)} disabled={del.isPending} className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600" aria-label={`Remove ${a.filename}`}>
                <Trash2 className="size-4" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {view && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-stone-900/80 p-6" onClick={() => setView(null)} role="dialog" aria-label={view.name}>
          <button className="absolute right-4 top-4 rounded-lg p-2 text-white/80 hover:bg-white/10" aria-label="Close"><X className="size-6" /></button>
          <img src={view.url} alt={view.name} className="max-h-full max-w-full rounded-lg shadow-pop" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </div>
  );
}

function Stars({ value, onPick, size = "size-5" }: { value: number; onPick?: (n: number) => void; size?: string }) {
  return (
    <div className="flex gap-0.5" role={onPick ? "radiogroup" : undefined} aria-label={onPick ? "Rating" : `Rated ${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const icon = <Star className={cn(size, n <= value ? "fill-amber-400 text-amber-400" : "text-stone-300")} />;
        return onPick ? (
          <button key={n} type="button" role="radio" aria-checked={n === value} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => onPick(n)} className="rounded p-0.5 hover:scale-110">
            {icon}
          </button>
        ) : <span key={n}>{icon}</span>;
      })}
    </div>
  );
}

const RATING_WORD = ["", "Poor", "Not great", "Okay", "Good", "Excellent"];

function Feedback({ t, canRate }: { t: TicketDetail; canRate: boolean }) {
  const send = useTicketFeedback(t.id);
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  if (t.rating == null && !canRate) return null;

  if (t.rating != null && !editing) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
        <div className="flex items-center gap-2">
          <Stars value={t.rating} size="size-4" />
          <span className="text-sm font-semibold text-stone-800">{RATING_WORD[t.rating]}</span>
          <span className="text-xs text-stone-500">· {t.created_by?.name ?? "Requester"}{t.rated_at ? ` · ${relTime(t.rated_at)}` : ""}</span>
          {canRate && (
            <button className="ml-auto text-xs font-semibold text-brand-700 hover:underline" onClick={() => { setRating(t.rating!); setComment(t.feedback ?? ""); setEditing(true); }}>
              Change
            </button>
          )}
        </div>
        {t.feedback && <p className="mt-2 whitespace-pre-wrap text-sm text-stone-700">{t.feedback}</p>}
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!rating) return;
    send.mutate(
      { rating, comment: comment.trim() || undefined },
      { onSuccess: () => { setEditing(false); toast.success("Thanks for the feedback"); }, onError: (err) => toast.error(errorMessage(err, "Could not send feedback")) },
    );
  };
  return (
    <form onSubmit={submit} className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4">
      <p className="text-sm font-semibold text-stone-800">How was the fix?</p>
      <div className="mt-2 flex items-center gap-3">
        <Stars value={rating} onPick={setRating} />
        {rating > 0 && <span className="text-sm text-stone-600">{RATING_WORD[rating]}</span>}
      </div>
      <textarea className="input mt-3 min-h-16 resize-y bg-white" placeholder="Anything to add? (optional)" maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="mt-2 flex justify-end gap-2">
        {editing && <button type="button" className="btn-ghost py-2" onClick={() => setEditing(false)}>Cancel</button>}
        <button className="btn-primary py-2" disabled={!rating || send.isPending}>{send.isPending && <Spinner className="size-4" />} Send feedback</button>
      </div>
    </form>
  );
}

/** Right-side panel with the whole conversation. side="owner" = Qorvex support view. */
export function TicketPanel({ id, side = "crm", onClose }: { id: number; side?: "crm" | "owner"; onClose: () => void }) {
  const q = useTicket(id, side);
  const update = useUpdateTicket(id, side);
  const reply = useReplyTicket(id, side);
  const attach = useAttachFile(id, side);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  // Team list for the assignee picker (CRM side only: the owner has no CRM token).
  const users = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await api.get<User[]>("/api/users")).data,
    enabled: side === "crm",
    staleTime: 60_000,
  });
  const [msg, setMsg] = useState("");
  const [internal, setInternal] = useState(false);
  const t = q.data;
  const owner = side === "owner";
  const allowed = owner ? { statuses: STATUSES, manage: true, internal: true, attach: true, rate: false } : t?.allowed;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const change = (body: Parameters<typeof update.mutate>[0]) =>
    update.mutate(body, { onError: (e) => toast.error(errorMessage(e, "Could not update the ticket")) });

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!msg.trim()) return;
    reply.mutate(
      { message: msg.trim(), is_internal: internal },
      { onSuccess: () => { setMsg(""); setInternal(false); }, onError: (err) => toast.error(errorMessage(err, "Could not send")) },
    );
  };

  const pickFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    for (const f of files) {
      if (tooBig(f)) {
        toast.error(`${f.name} is over ${ATTACH_MAX_MB} MB`);
        continue;
      }
      setUploading((n) => n + 1);
      try {
        await attach.mutateAsync(f);
      } catch (err) {
        toast.error(`${f.name}: ${errorMessage(err, "could not attach")}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-2xl animate-fade-in flex-col bg-white shadow-pop" role="dialog" aria-label="Ticket">
        {!t ? (
          <div className="grid flex-1 place-items-center"><Spinner /></div>
        ) : (
          <>
            <header className="border-b border-stone-100 px-6 py-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-stone-400">
                    #{t.number} · {t.type === "request" ? "Request" : "Support"} · {t.category_label}
                    {owner && t.org_name ? ` · ${t.org_name}` : ""}
                  </p>
                  <h2 className="mt-0.5 text-lg font-bold text-stone-900">{t.subject}</h2>
                  <p className="mt-1 text-xs text-stone-500">
                    Raised by {t.created_by?.name ?? "—"} · {dateTime(t.created_at)}
                    {t.lead && !owner && (
                      <> · Lead <Link to={`/leads/${t.lead.id}`} className="font-semibold text-brand-700 hover:underline">{t.lead.name}</Link></>
                    )}
                  </p>
                </div>
                <button onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Close"><X className="size-5" /></button>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <label className="text-xs">
                  <span className="label">Status</span>
                  {allowed && allowed.statuses.length > 0 ? (
                    <select className="input py-2" value={t.status} disabled={update.isPending} onChange={(e) => change({ status: e.target.value as TicketStatus })}>
                      {[t.status, ...allowed.statuses.filter((s) => s !== t.status)].map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                    </select>
                  ) : <div className="py-2"><StatusBadge status={t.status} /></div>}
                </label>
                <label className="text-xs">
                  <span className="label">Priority</span>
                  {allowed?.manage ? (
                    <select className="input py-2" value={t.priority} disabled={update.isPending} onChange={(e) => change({ priority: e.target.value as TicketPriority })}>
                      {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                    </select>
                  ) : <p className={cn("py-2 text-sm font-semibold", PRIORITY_TONE[t.priority])}>{PRIORITY_LABEL[t.priority]}</p>}
                </label>
                {!owner && (
                  <label className="text-xs">
                    <span className="label">Assigned to</span>
                    {allowed?.manage ? (
                      <select
                        className="input py-2"
                        value={t.assignee?.id ?? ""}
                        disabled={update.isPending}
                        onChange={(e) => change(e.target.value ? { assignee_id: Number(e.target.value) } : { unassign: true })}
                      >
                        <option value="">Unassigned</option>
                        {(users.data ?? []).filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    ) : <p className="py-2 text-sm text-stone-700">{t.assignee?.name ?? "Unassigned"}</p>}
                  </label>
                )}
                {owner && (
                  <div className="text-xs">
                    <span className="label">Assigned to</span>
                    <p className="py-2 text-sm text-stone-700">{t.assignee?.name ?? "Unassigned"}</p>
                  </div>
                )}
              </div>
              <p className={cn("mt-3 flex items-center gap-1.5 text-xs", t.overdue ? "font-semibold text-rose-600" : "text-stone-500")}>
                {t.overdue && <AlertTriangle className="size-3.5" />}
                {dueText(t)} {t.status !== "resolved" && t.status !== "closed" && <span className="text-stone-400">· target {dateTime(t.due_at)}</span>}
              </p>
            </header>

            <div className="flex-1 space-y-4 overflow-y-auto bg-stone-50/60 px-6 py-5">
              <div className="rounded-2xl border border-stone-200 bg-white p-4">
                <p className="whitespace-pre-wrap text-sm text-stone-800">{t.description}</p>
              </div>
              <Files t={t} side={side} />
              {t.replies.map((r) => (
                <div key={r.id} className={cn("flex gap-3", r.mine && "flex-row-reverse")}>
                  <Avatar name={r.author} size="sm" />
                  <div
                    className={cn(
                      "max-w-[80%] rounded-2xl border px-4 py-2.5",
                      r.is_internal ? "border-amber-200 bg-amber-50" : r.mine ? "border-brand-100 bg-brand-50" : r.from_support ? "border-indigo-100 bg-indigo-50" : "border-stone-200 bg-white",
                    )}
                  >
                    <p className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-500">
                      {r.is_internal && <Lock className="size-3 text-amber-600" />}
                      {r.author} · {relTime(r.created_at)}
                      {r.is_internal && <span className="text-amber-700">· internal note</span>}
                    </p>
                    <p className="mt-0.5 whitespace-pre-wrap text-sm text-stone-800">{r.message}</p>
                  </div>
                </div>
              ))}
              {t.replies.length === 0 && <p className="py-6 text-center text-xs text-stone-400">No replies yet.</p>}
              <Feedback t={t} canRate={!!allowed?.rate} />
            </div>

            {t.status === "closed" && !allowed?.internal ? (
              <div className="border-t border-stone-100 px-6 py-4 text-center text-sm text-stone-500">
                This ticket is closed.{" "}
                {allowed?.statuses.includes("open") && (
                  <button className="font-semibold text-brand-700 hover:underline" onClick={() => change({ status: "open" })}>Reopen it</button>
                )}
              </div>
            ) : (
              <form onSubmit={send} className="border-t border-stone-100 px-6 py-4">
                <textarea
                  className={cn("input min-h-20 resize-y", internal && "border-amber-300 bg-amber-50/40")}
                  placeholder={internal ? "Internal note — only your team sees this" : "Write a reply…"}
                  value={msg}
                  maxLength={5000}
                  onChange={(e) => setMsg(e.target.value)}
                />
                <div className="mt-2 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-4">
                    {allowed?.attach && (
                      <>
                        <input ref={fileInput} type="file" multiple accept={ATTACH_ACCEPT} className="hidden" onChange={pickFiles} />
                        <button type="button" className="flex items-center gap-1.5 text-xs font-semibold text-stone-600 hover:text-brand-700 disabled:opacity-50"
                          disabled={uploading > 0} onClick={() => fileInput.current?.click()} title={`Images, PDF, Office, text, ZIP or MP4 · up to ${ATTACH_MAX_MB} MB`}>
                          {uploading > 0 ? <Spinner className="size-3.5" /> : <Paperclip className="size-3.5" />} {uploading > 0 ? "Uploading…" : "Attach files"}
                        </button>
                      </>
                    )}
                    {allowed?.internal && (
                      <label className="flex items-center gap-2 text-xs font-semibold text-stone-600">
                        <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
                        <Lock className="size-3" /> Internal note
                      </label>
                    )}
                  </div>
                  <button className="btn-primary py-2" disabled={!msg.trim() || reply.isPending}>
                    {reply.isPending ? <Spinner className="size-4" /> : <Send className="size-4" />} Send
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

export function NewTicketModal({ open, onClose, type, leadId, onCreated }: { open: boolean; onClose: () => void; type: TicketType; leadId?: number; onCreated?: (id: number) => void }) {
  const meta = useTicketMeta();
  const create = useCreateTicket();
  const qc = useQueryClient();
  const cats = meta.data?.categories[type] ?? [];
  const blank = { category: type === "support" ? "general" : "new_feature", priority: "medium" as TicketPriority, subject: "", description: "" };
  const [f, setF] = useState(blank);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (open) {
      setF({ ...blank });
      setFiles([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, type]);

  const addFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    const big = picked.filter(tooBig);
    if (big.length) toast.error(`Over ${ATTACH_MAX_MB} MB: ${big.map((x) => x.name).join(", ")}`);
    setFiles((cur) => [...cur, ...picked.filter((x) => !tooBig(x))].slice(0, 10));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      const t = await create.mutateAsync({ type, ...f, subject: f.subject.trim(), description: f.description.trim(), ...(leadId ? { lead_id: leadId } : {}) });
      const failed: string[] = [];
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        try {
          await api.post(`/api/tickets/${t.id}/attachments`, form);
        } catch (err) {
          failed.push(`${file.name} (${errorMessage(err, "failed")})`);
        }
      }
      qc.invalidateQueries({ queryKey: ["tickets"] });
      toast.success(`Ticket #${t.number} raised`);
      if (failed.length) toast.error(`Not attached: ${failed.join(", ")}`);
      onClose();
      onCreated?.(t.id);
    } catch (err) {
      toast.error(errorMessage(err, "Could not raise the ticket"));
    } finally {
      setSending(false);
    }
  };

  const sla = meta.data?.sla_hours[f.priority];
  const subErr = f.subject.trim().length > 0 && f.subject.trim().length < 3 ? "At least 3 characters" : null;
  const descErr = f.description.trim().length > 0 && f.description.trim().length < 10 ? "Add a bit more detail (10+ chars)" : null;
  const hasErr = !!(subErr || descErr || f.subject.trim().length < 3 || f.description.trim().length < 10);

  const templates = type === "support"
    ? [
        { label: "Call / mic issue", category: cats[0]?.key ?? "general", priority: "high" as TicketPriority, subject: "Call audio / microphone not working", description: "1. Page (Call Queue / Lead):\n2. Browser:\n3. What happened:" },
        { label: "WhatsApp / Email", category: cats[0]?.key ?? "general", priority: "high" as TicketPriority, subject: "Messages not sending or syncing", description: "1. Channel (WhatsApp / Email):\n2. Error shown:\n3. Lead/Number affected:" },
        { label: "Import / Data", category: cats[0]?.key ?? "general", priority: "medium" as TicketPriority, subject: "Excel import or lead data issue", description: "1. File name / rows:\n2. What happened:\n3. Expected result:" },
      ]
    : [
        { label: "Add team user", category: cats[0]?.key ?? "new_feature", priority: "medium" as TicketPriority, subject: "Add new user seat / role change", description: "Name:\nEmail:\nRole (Rep / Manager):" },
        { label: "Custom report", category: cats[0]?.key ?? "new_feature", priority: "low" as TicketPriority, subject: "New report or dashboard metric", description: "What metric do you need?\nWho will use it?" },
      ];

  return (
    <GlassModal
      open={open}
      onClose={onClose}
      title={type === "support" ? "New support ticket" : "New feature / access request"}
      subtitle="Pick a quick template or describe what you need"
      width="max-w-4xl"
    >
      <form onSubmit={submit} className="grid gap-5 md:grid-cols-[1fr_260px]">
        <div className={cn(GLASS_SUB, "space-y-4 p-4")}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-stone-400">Quick fill:</span>
            {templates.map((tp) => (
              <button
                key={tp.label}
                type="button"
                onClick={() => setF({ ...f, category: tp.category, priority: tp.priority, subject: tp.subject, description: tp.description })}
                className="rounded-full border border-white/85 bg-white/75 px-2.5 py-0.5 text-[11px] font-semibold text-stone-600 transition hover:border-brand-300 hover:text-brand-700"
              >
                {tp.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="tk-cat">Category</label>
              <select id="tk-cat" className={STUDIO_INPUT} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                {cats.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Priority</label>
              <div className="grid grid-cols-4 gap-1.5">
                {PRIORITIES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setF({ ...f, priority: p })}
                    className={cn(
                      "rounded-xl border py-1.5 text-[11px] font-bold transition",
                      f.priority === p
                        ? "border-brand-500 bg-brand-500 text-white shadow-xs"
                        : "border-white/80 bg-white/70 text-stone-600 hover:bg-white",
                    )}
                  >
                    {PRIORITY_LABEL[p]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="tk-sub">Subject *</label>
            <input
              id="tk-sub"
              className={cn(STUDIO_INPUT, invalidInputCls(!!subErr))}
              required
              minLength={3}
              maxLength={200}
              value={f.subject}
              onChange={(e) => setF({ ...f, subject: e.target.value })}
              placeholder={type === "support" ? "e.g. Call recording not uploading" : "e.g. Add 3 more users"}
            />
            {subErr && <span className="mt-1 block text-[11px] text-rose-600">{subErr}</span>}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label className="label" htmlFor="tk-desc">Details *</label>
              <span className="text-[10px] tabular-nums text-stone-400">{f.description.length}/5000</span>
            </div>
            <textarea
              id="tk-desc"
              className={cn(STUDIO_INPUT, "min-h-28", invalidInputCls(!!descErr))}
              required
              maxLength={5000}
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              placeholder="What happened, what you expected, steps to repeat it…"
            />
            {descErr && <span className="mt-1 block text-[11px] text-rose-600">{descErr}</span>}
          </div>

          <div>
            <label className="flex w-fit cursor-pointer items-center gap-1.5 rounded-full border border-white/80 bg-white/75 px-3 py-1.5 text-xs font-semibold text-stone-700 transition hover:border-brand-300 hover:text-brand-700">
              <Paperclip className="size-3.5" /> Attach screenshots or files ({files.length}/10)
              <input type="file" multiple accept={ATTACH_ACCEPT} className="hidden" onChange={addFiles} />
            </label>
            {files.length > 0 && (
              <ul className="mt-2 space-y-1">
                {files.map((file, i) => (
                  <li key={i} className="flex items-center gap-2 rounded-xl bg-white/75 px-3 py-1.5 text-xs">
                    <FileText className="size-3.5 shrink-0 text-stone-400" />
                    <span className="min-w-0 flex-1 truncate">{file.name}</span>
                    <span className="text-[11px] text-stone-400">{fileSize(file.size)}</span>
                    <button type="button" className="text-stone-400 hover:text-rose-600" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Live SLA & Ticket Preview */}
        <aside className="flex flex-col justify-between overflow-hidden rounded-3xl border border-white/80 bg-white/80 shadow-[0_18px_45px_-18px_rgb(3_45_35/0.25)] backdrop-blur-xl">
          <div>
            <div className="bg-qorvex px-4 py-3.5 text-white">
              <p className="text-[10px] font-bold uppercase tracking-wider text-brand-200">
                {type === "support" ? "Support Ticket" : "Feature Request"}
              </p>
              <p className="mt-1 line-clamp-2 text-sm font-bold">{f.subject.trim() || "Your subject"}</p>
            </div>
            <div className="space-y-3 p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-stone-400">Priority</span>
                <span className={cn("font-bold", PRIORITY_TONE[f.priority])}>{PRIORITY_LABEL[f.priority]}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-stone-400">Category</span>
                <span className="font-semibold text-stone-700">{cats.find((c) => c.key === f.category)?.label ?? f.category}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-stone-400">Attachments</span>
                <span className="font-semibold text-stone-700">{files.length} file(s)</span>
              </div>
              {sla && (
                <div className="rounded-2xl bg-brand-50/80 p-3 text-brand-900">
                  <p className="text-[10px] font-bold uppercase tracking-wide opacity-75">Expected response</p>
                  <p className="mt-0.5 text-sm font-bold">
                    Within {sla >= 24 ? `${sla / 24} day${sla > 24 ? "s" : ""}` : `${sla} hours`}
                  </p>
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-stone-200/60 bg-white/60 p-3">
            <button type="button" className="btn-ghost py-1.5 text-xs" onClick={onClose}>Cancel</button>
            <button className="btn-primary py-1.5 text-xs" disabled={sending || hasErr}>{sending && <Spinner className="size-3.5" />} {sending && files.length ? "Uploading…" : "Raise"}</button>
          </div>
        </aside>
      </form>
    </GlassModal>
  );
}
