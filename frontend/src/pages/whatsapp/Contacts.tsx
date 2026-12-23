/* WhatsApp Contacts: everyone you've messaged or who messaged you, saved in one place, plus contacts added by hand or
   imported. Tags, email and notes; open the chat, make a lead, block messages. */
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Ban, ChevronLeft, ChevronRight, Contact, Download, MessageCircle, Pencil, Plus, Search, Trash2, Upload, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Avatar, EmptyState, Modal, PageHeader, PageLoader, Spinner, StagePill } from "@/components/ui";
import { WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import {
  downloadWaExport,
  useAddWaContact,
  useDeleteWaContact,
  useEditWaContact,
  useImportWaContacts,
  useWaContacts,
  useWaLeadFromConv,
  useWaParse,
  waPhone,
  type WaContactRow,
  type WaContactShow,
  type WaParsedContact,
} from "@/lib/whatsapp";

const SHOW: [WaContactShow, string][] = [
  ["all", "All"],
  ["leads", "Leads"],
  ["not_leads", "Not a lead yet"],
  ["never_messaged", "Never messaged"],
  ["opted_out", "Blocked / opted out"],
];
const PAGE = 50;
const tagsOf = (s: string) => s.split(",").map((t) => t.trim()).filter(Boolean);

export default function WaContactsPage() {
  const { isManager } = useAuth();
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [show, setShow] = useState<WaContactShow>("all");
  const [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<WaContactRow | null>(null);
  const list = useWaContacts({ q, tag, show, offset });
  const d = list.data;

  const reset = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v);
    setOffset(0);
  };

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Contacts"
        subtitle="Everyone you've messaged on WhatsApp or who messaged you, saved in one place."
        actions={
          <div className="flex flex-wrap gap-2">
            {isManager && (
              <button className="btn-outline" onClick={() => downloadWaExport("contacts").catch((e) => toast.error(errorMessage(e)))}>
                <Download className="size-4" /> Export
              </button>
            )}
            <button className="btn-outline" onClick={() => setImporting(true)}><Upload className="size-4" /> Import</button>
            <button className="btn-primary" onClick={() => setAdding(true)}><Plus className="size-4" /> Add contact</button>
          </div>
        }
      />
      <WaModeBanner />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input className="input pl-9" placeholder="Search name, number, email, notes" value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        </label>
        {d && d.tags.length > 0 && (
          <select className="input w-auto py-2" value={tag} onChange={(e) => reset(setTag)(e.target.value)} aria-label="Filter by tag">
            <option value="">All tags</option>
            {d.tags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        )}
      </div>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {SHOW.map(([k, l]) => (
          <button key={k} onClick={() => reset(setShow)(k)}
            className={cn("chip py-1", show === k ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}>
            {l}
          </button>
        ))}
      </div>

      <div className="card overflow-hidden">
        {!d ? (
          <PageLoader />
        ) : d.items.length === 0 ? (
          <EmptyState icon={<Contact className="size-7" />} title={q || tag || show !== "all" ? "No contacts match" : "No contacts yet"}
            hint={q || tag || show !== "all" ? undefined : "When a customer messages you or you message someone, they're saved here. You can also add or import contacts."} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-4 py-2">Contact</th>
                    <th className="px-4 py-2">Tags</th>
                    <th className="px-4 py-2">How they came</th>
                    <th className="px-4 py-2">Lead</th>
                    <th className="px-4 py-2">Last message</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {d.items.map((c) => (
                    <tr key={c.id} className="hover:bg-stone-50/60">
                      <td className="px-4 py-2.5">
                        <button className="flex items-center gap-2.5 text-left" onClick={() => setEditing(c)}>
                          <Avatar name={c.name || waPhone(c.wa_id)} size="sm" />
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 font-semibold text-stone-800">
                              {c.name || waPhone(c.wa_id)}
                              {c.opted_out && <span className="rounded-full bg-rose-50 px-1.5 text-[10px] font-bold text-rose-700">Blocked</span>}
                            </span>
                            <span className="block text-xs tabular-nums text-stone-500">{waPhone(c.wa_id)}{c.email ? ` · ${c.email}` : ""}</span>
                          </span>
                        </button>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex max-w-48 flex-wrap gap-1">
                          {c.tags.map((t) => (
                            <button key={t} onClick={() => reset(setTag)(t)} className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600 hover:bg-brand-50">{t}</button>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-stone-600">
                        {c.source}
                        <span className="block text-[11px] text-stone-400">{relTime(c.created_at)}</span>
                      </td>
                      <td className="px-4 py-2.5">
                        {c.lead_id ? (
                          <Link to={`/leads/${c.lead_id}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 hover:underline">
                            <span className="max-w-28 truncate">{c.lead_name}</span>
                            {c.lead_stage && <StagePill stage={c.lead_stage} />}
                          </Link>
                        ) : (
                          <span className="text-xs text-stone-400">–</span>
                        )}
                      </td>
                      <td className="max-w-56 px-4 py-2.5">
                        {c.last_message_at ? (
                          <>
                            <span className="line-clamp-1 text-xs text-stone-600">{c.last_preview}</span>
                            <span className="text-[11px] text-stone-400">{relTime(c.last_message_at)} · {c.messages} msg</span>
                          </>
                        ) : (
                          <span className="text-xs text-stone-400">Never messaged</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex justify-end gap-1">
                          <Link to={`/whatsapp?c=${c.id}`} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-brand-700" title="Open chat" aria-label="Open chat">
                            <MessageCircle className="size-4" />
                          </Link>
                          <button className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700" title="Edit" aria-label="Edit" onClick={() => setEditing(c)}>
                            <Pencil className="size-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-stone-100 px-4 py-2.5 text-xs text-stone-500">
              <span>{offset + 1}–{Math.min(offset + PAGE, d.total)} of {d.total.toLocaleString("en-IN")}</span>
              <div className="flex gap-1">
                <button className="btn-ghost px-2 py-1" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} aria-label="Previous page"><ChevronLeft className="size-4" /></button>
                <button className="btn-ghost px-2 py-1" disabled={offset + PAGE >= d.total} onClick={() => setOffset(offset + PAGE)} aria-label="Next page"><ChevronRight className="size-4" /></button>
              </div>
            </div>
          </>
        )}
      </div>

      <AddModal open={adding} onClose={() => setAdding(false)} />
      <ImportModal open={importing} onClose={() => setImporting(false)} />
      <EditModal c={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function AddModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const add = useAddWaContact();
  const [f, setF] = useState({ name: "", phone: "", email: "", tags: "", notes: "" });
  const close = () => {
    setF({ name: "", phone: "", email: "", tags: "", notes: "" });
    onClose();
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await add.mutateAsync({ name: f.name || undefined, phone: f.phone, email: f.email || undefined, tags: tagsOf(f.tags), notes: f.notes || undefined });
      toast.success("Contact added");
      close();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open={open} onClose={close} title="Add contact">
      <form onSubmit={submit} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="ct-name">Name</label>
            <input id="ct-name" className="input" maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
          </div>
          <div>
            <label className="label" htmlFor="ct-phone">WhatsApp number</label>
            <input id="ct-phone" className="input" required placeholder="+91 98400 11111" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="ct-email">Email (optional)</label>
          <input id="ct-email" type="email" className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="ct-tags">Tags (comma separated)</label>
          <input id="ct-tags" className="input" placeholder="vip, expo 2026" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="ct-notes">Notes</label>
          <textarea id="ct-notes" className="input resize-none" rows={2} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={add.isPending}>{add.isPending ? <Spinner className="size-4 text-white" /> : <Plus className="size-4" />} Add</button>
        </div>
      </form>
    </Modal>
  );
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const parse = useWaParse();
  const imp = useImportWaContacts();
  const [found, setFound] = useState<WaParsedContact[] | null>(null);
  const [text, setText] = useState("");
  const [tags, setTags] = useState("");
  const close = () => {
    setFound(null);
    setText("");
    setTags("");
    onClose();
  };
  async function read(input: { file?: File; text?: string }) {
    try {
      const r = await parse.mutateAsync(input);
      if (!r.contacts.length) return void toast.error("No phone numbers found.");
      setFound(r.contacts);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function save() {
    try {
      const r = await imp.mutateAsync({ contacts: found!.map((c) => ({ name: c.name, phone: c.phone })), tags: tagsOf(tags) });
      toast.success(`${r.added} added, ${r.updated} already saved${r.invalid ? `, ${r.invalid} invalid` : ""}`);
      close();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Modal open={open} onClose={close} title="Import contacts" width="max-w-2xl">
      {!found ? (
        <div className="space-y-3">
          <p className="text-sm text-stone-500">Upload a CSV / Excel-saved CSV, a WhatsApp chat export (.txt), or paste numbers. Names next to numbers are kept.</p>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-stone-300 px-4 py-4 text-sm text-stone-600 hover:border-brand-300">
            {parse.isPending ? <Spinner className="size-4" /> : <Upload className="size-4 text-brand-600" />} Choose a file
            <input type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" onChange={(e) => e.target.files?.[0] && read({ file: e.target.files[0] })} />
          </label>
          <textarea className="input resize-y" rows={5} placeholder={"Ravi Kumar, +91 98400 11111\nMeena 9840022222"} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex justify-end">
            <button className="btn-primary" disabled={!text.trim() || parse.isPending} onClick={() => read({ text })}>Find numbers</button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-stone-800">{found.length} number{found.length === 1 ? "" : "s"} found</p>
          <ul className="max-h-56 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200 text-sm">
            {found.slice(0, 200).map((c) => (
              <li key={c.phone} className="flex justify-between gap-3 px-3 py-1.5">
                <span className="truncate text-stone-700">{c.name || "–"}</span>
                <span className="tabular-nums text-stone-500">{c.phone}</span>
              </li>
            ))}
          </ul>
          <div>
            <label className="label" htmlFor="imp-tags">Tag them (optional)</label>
            <input id="imp-tags" className="input" placeholder="expo 2026" value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-outline" onClick={() => setFound(null)}>Back</button>
            <button className="btn-primary" disabled={imp.isPending} onClick={save}>{imp.isPending && <Spinner className="size-4 text-white" />} Save {found.length} contacts</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function EditModal({ c, onClose }: { c: WaContactRow | null; onClose: () => void }) {
  const { isManager } = useAuth();
  const edit = useEditWaContact();
  const del = useDeleteWaContact();
  const mkLead = useWaLeadFromConv();
  const [f, setF] = useState({ name: "", email: "", tags: "", notes: "" });
  const [loaded, setLoaded] = useState<number | null>(null);
  if (c && loaded !== c.id) {
    setLoaded(c.id);
    setF({ name: c.name ?? "", email: c.email ?? "", tags: c.tags.join(", "), notes: c.notes ?? "" });
  }
  const close = () => {
    setLoaded(null);
    onClose();
  };
  if (!c) return null;
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await edit.mutateAsync({ id: c!.id, name: f.name, email: f.email, tags: tagsOf(f.tags), notes: f.notes });
      toast.success("Saved");
      close();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const block = () =>
    edit.mutateAsync({ id: c.id, opted_out: !c.opted_out }).then(
      () => {
        toast.success(c.opted_out ? "Messages allowed again" : "Blocked: no more messages to this number");
        close();
      },
      (e) => toast.error(errorMessage(e)),
    );
  return (
    <Modal open={!!c} onClose={close} title={c.name || waPhone(c.wa_id)}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs text-stone-500">{waPhone(c.wa_id)} · {c.source} {relTime(c.created_at)} · {c.messages} messages{c.assignee_name ? ` · ${c.assignee_name}` : ""}</p>
        <div className="flex flex-wrap gap-2">
          <Link to={`/whatsapp?c=${c.id}`} className="btn-outline py-1.5 text-xs"><MessageCircle className="size-3.5" /> Open chat</Link>
          {c.lead_id ? (
            <Link to={`/leads/${c.lead_id}`} className="btn-outline py-1.5 text-xs">Open lead</Link>
          ) : (
            <button type="button" className="btn-outline py-1.5 text-xs" disabled={mkLead.isPending}
              onClick={() => mkLead.mutateAsync(c.id).then(() => { toast.success("Lead created"); close(); }, (e) => toast.error(errorMessage(e)))}>
              <UserPlus className="size-3.5" /> Make lead
            </button>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="ed-name">Name</label>
            <input id="ed-name" className="input" maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="ed-email">Email</label>
            <input id="ed-email" type="email" className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="ed-tags">Tags (comma separated)</label>
          <input id="ed-tags" className="input" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="ed-notes">Notes</label>
          <textarea id="ed-notes" className="input resize-none" rows={3} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isManager && (
            <button type="button" className={cn("btn-ghost py-1.5 text-xs", c.opted_out ? "text-emerald-700" : "text-rose-600")} onClick={block}>
              <Ban className="size-3.5" /> {c.opted_out ? "Allow messages" : "Block messages"}
            </button>
          )}
          {c.messages === 0 && (
            <button type="button" className="btn-ghost py-1.5 text-xs text-rose-600"
              onClick={() => confirm("Delete this contact?") && del.mutateAsync(c.id).then(() => { toast.success("Deleted"); close(); }, (e) => toast.error(errorMessage(e)))}>
              <Trash2 className="size-3.5" /> Delete
            </button>
          )}
          <div className="flex-1" />
          <button type="button" className="btn-outline" onClick={close}>Cancel</button>
          <button className="btn-primary" disabled={edit.isPending}>{edit.isPending && <Spinner className="size-4 text-white" />} Save</button>
        </div>
      </form>
    </Modal>
  );
}
