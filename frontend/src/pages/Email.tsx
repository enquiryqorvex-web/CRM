import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Copy, Mail, Plus, RotateCcw, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { EmailPreview, VariableChips } from "@/components/email";
import { Seg, Tabs, Toggle } from "@/components/hrui";
import { EmptyState, PageHeader, PasswordInput, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  CATEGORY_LABEL,
  useEmailLogs,
  useEmailMutation,
  useEmailSettings,
  useEmailStatus,
  useEmailTemplates,
  type EmailCategory,
  type EmailSettings,
  type EmailTemplate,
} from "@/lib/email";
import { cn, dateTime } from "@/lib/format";

type Tab = "templates" | "sent" | "mailbox";

export default function EmailPage() {
  const { isManager } = useAuth();
  const status = useEmailStatus();
  const [tab, setTab] = useState<Tab>("templates");
  const tabs: [Tab, string][] = [["templates", "Templates"], ["sent", "Sent log"]];
  if (isManager) tabs.push(["mailbox", "Mailbox"]);
  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader title="Email" subtitle="Templates with lead details filled in, sent from your company mailbox and logged on each lead." />
      {status.data && !status.data.configured && (
        <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="size-5 shrink-0 text-amber-600" />
          <p className="flex-1">No mailbox connected yet, so emails can't be sent from the CRM. {isManager ? "Connect one in the Mailbox tab." : "Ask your admin to connect one."}</p>
          {isManager && <button className="btn-outline py-1.5 text-sm" onClick={() => setTab("mailbox")}>Set up</button>}
        </div>
      )}
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "templates" && <TemplatesTab canEdit={isManager} />}
      {tab === "sent" && <SentTab />}
      {tab === "mailbox" && isManager && <MailboxTab />}
    </div>
  );
}

/* ------------------------------------------------------------------ templates */
function TemplatesTab({ canEdit }: { canEdit: boolean }) {
  const list = useEmailTemplates();
  const [cat, setCat] = useState<EmailCategory | "all">("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const create = useEmailMutation(async () => (await api.post<EmailTemplate>("/api/email/templates", {
    name: "New template", category: "general", subject: "Hello {{lead.first_name}}", body: "Hi {{lead.first_name}},\n\n\n\nRegards,\n{{owner.name}}\n{{company.name}}", enabled: true,
  })).data);

  if (list.isLoading) return <div className="grid place-items-center py-16"><Spinner /></div>;
  const rows = (list.data ?? []).filter((t) => cat === "all" || t.category === cat);
  const open = list.data?.find((t) => t.key === openKey) ?? null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Seg value={cat} onChange={setCat} options={[["all", "All"], ...(Object.entries(CATEGORY_LABEL) as [EmailCategory, string][])]} />
        {canEdit && (
          <button
            className="btn-primary"
            disabled={creating || create.isPending}
            onClick={() => {
              setCreating(true);
              create.mutate(undefined, { onSuccess: (t) => setOpenKey(t.key), onSettled: () => setCreating(false), onError: (e) => toast.error(errorMessage(e)) });
            }}
          >
            <Plus className="size-4" /> New template
          </button>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((t) => (
          <button key={t.key} onClick={() => setOpenKey(t.key)} className="card p-4 text-left transition hover:border-stone-300">
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold text-stone-900">{t.name}</p>
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold", t.enabled ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500")}>
                {t.enabled ? "On" : "Off"}
              </span>
            </div>
            <p className="mt-1 truncate text-xs text-stone-500">{t.subject}</p>
            <p className="mt-2 text-[11px] text-stone-400">
              {CATEGORY_LABEL[t.category]} · {t.builtin ? (t.edited ? "Built-in, edited" : "Built-in") : "Custom"}
            </p>
          </button>
        ))}
      </div>
      {open && <TemplateEditor key={open.key} t={open} canEdit={canEdit} onClose={() => setOpenKey(null)} />}
    </div>
  );
}

function TemplateEditor({ t, canEdit, onClose }: { t: EmailTemplate; canEdit: boolean; onClose: () => void }) {
  const [f, setF] = useState({ name: t.name, category: t.category, subject: t.subject, body: t.body, enabled: t.enabled });
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjRef = useRef<HTMLInputElement>(null);
  const [focus, setFocus] = useState<"subject" | "body">("body");
  const save = useEmailMutation(async () => (await api.put<EmailTemplate>(`/api/email/templates/${t.key}`, f)).data);
  const remove = useEmailMutation(async () => api.delete(`/api/email/templates/${t.key}`));
  const dup = useEmailMutation(async () => (await api.post<EmailTemplate>(`/api/email/templates/${t.key}/duplicate`)).data);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => toast.success("Template saved"), onError: (err) => toast.error(errorMessage(err)) });
  };
  const dirty = f.name !== t.name || f.subject !== t.subject || f.body !== t.body || f.enabled !== t.enabled || f.category !== t.category;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-stone-900/30 animate-fade-in" onClick={onClose} />
      <form onSubmit={submit} className="relative flex h-full w-full max-w-6xl animate-fade-in flex-col bg-white shadow-pop" role="dialog" aria-label="Edit template">
        <header className="flex items-center gap-3 border-b border-stone-100 px-6 py-4">
          <Mail className="size-5 text-stone-400" />
          <input className="flex-1 bg-transparent text-lg font-bold text-stone-900 outline-none" value={f.name} disabled={!canEdit} maxLength={120}
            onChange={(e) => setF({ ...f, name: e.target.value })} aria-label="Template name" />
          <span className="text-xs text-stone-400">{t.builtin ? "Built-in" : "Custom"}</span>
          <button type="button" className="btn-ghost px-2" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="grid flex-1 gap-6 overflow-y-auto p-6 lg:grid-cols-2">
          <fieldset disabled={!canEdit} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="tp-cat">Category</label>
                <select id="tp-cat" className="input" value={f.category} disabled={t.builtin} onChange={(e) => setF({ ...f, category: e.target.value as EmailCategory })}>
                  {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="flex items-end pb-2">
                <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="In use" hint={t.category === "invoice" || t.category === "agreement" ? "Off = not sent automatically" : undefined} />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="tp-sub">Subject</label>
              <input id="tp-sub" ref={subjRef} className="input" required maxLength={300} value={f.subject} onFocus={() => setFocus("subject")}
                onChange={(e) => setF({ ...f, subject: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="tp-body">Message</label>
              <textarea id="tp-body" ref={bodyRef} className="input min-h-72" required value={f.body} onFocus={() => setFocus("body")}
                onChange={(e) => setF({ ...f, body: e.target.value })} />
              <p className="mt-1 text-[11px] text-stone-400">Leave a blank line between paragraphs. Links become clickable.</p>
            </div>
            <div>
              <p className="label">Insert a detail (into the {focus})</p>
              <VariableChips
                vars={t.variables}
                target={focus === "subject" ? subjRef : bodyRef}
                onInsert={(v) => setF((x) => (focus === "subject" ? { ...x, subject: v } : { ...x, body: v }))}
              />
            </div>
          </fieldset>
          <div>
            <p className="label">Preview</p>
            <EmailPreview subject={f.subject} body={f.body} />
          </div>
        </div>
        {canEdit && (
          <footer className="flex flex-wrap items-center gap-2 border-t border-stone-100 px-6 py-3">
            {t.builtin ? (
              t.edited && (
                <button type="button" className="btn-ghost text-sm" disabled={remove.isPending}
                  onClick={() => remove.mutate(undefined, { onSuccess: () => { toast.success("Back to the default text"); onClose(); } })}>
                  <RotateCcw className="size-4" /> Reset to default
                </button>
              )
            ) : (
              <button type="button" className="btn-ghost text-sm text-rose-600" disabled={remove.isPending}
                onClick={() => confirm(`Delete "${t.name}"?`) && remove.mutate(undefined, { onSuccess: () => { toast.success("Template deleted"); onClose(); } })}>
                <Trash2 className="size-4" /> Delete
              </button>
            )}
            <button type="button" className="btn-ghost text-sm" disabled={dup.isPending}
              onClick={() => dup.mutate(undefined, { onSuccess: () => toast.success("Copy created"), onError: (e) => toast.error(errorMessage(e)) })}>
              <Copy className="size-4" /> Duplicate
            </button>
            <button className="btn-primary ml-auto" disabled={save.isPending || !dirty}>{save.isPending && <Spinner className="size-4" />} Save</button>
          </footer>
        )}
      </form>
    </div>
  );
}

/* ------------------------------------------------------------------ sent log */
function SentTab() {
  const [st, setSt] = useState<"all" | "sent" | "failed">("all");
  const logs = useEmailLogs({ status_: st === "all" ? undefined : st });
  return (
    <div className="space-y-3">
      <Seg value={st} onChange={setSt} options={[["all", "All"], ["sent", "Sent"], ["failed", "Failed"]]} />
      <div className="card overflow-hidden">
        {logs.isLoading ? (
          <div className="grid place-items-center py-16"><Spinner /></div>
        ) : !logs.data?.length ? (
          <EmptyState icon={<Send className="size-6" />} title="No emails yet" hint="Emails sent from leads, invoices and agreements are listed here." />
        ) : (
          <div className="divide-y divide-stone-100">
            {logs.data.map((l) => (
              <div key={l.id} className="flex items-center gap-4 px-5 py-3">
                {l.status === "sent" ? <CheckCircle2 className="size-4 shrink-0 text-emerald-500" /> : <AlertTriangle className="size-4 shrink-0 text-rose-500" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-stone-900">{l.subject}</p>
                  <p className="truncate text-xs text-stone-500">
                    To {l.to}{l.cc ? ` · cc ${l.cc}` : ""}{l.lead_name ? ` · ${l.lead_name}` : ""}{l.attachments ? ` · 📎 ${l.attachments}` : ""}
                  </p>
                  {l.error && <p className="truncate text-xs text-rose-600">{l.error}</p>}
                </div>
                <p className="hidden text-right text-xs text-stone-500 sm:block">{l.sent_by ?? "System"}<br />{dateTime(l.created_at)}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ mailbox */
const PRESETS: Record<string, Partial<EmailSettings>> = {
  Gmail: { host: "smtp.gmail.com", port: 587, security: "starttls" },
  "Zoho Mail": { host: "smtp.zoho.in", port: 465, security: "ssl" },
  "Outlook / Microsoft 365": { host: "smtp.office365.com", port: 587, security: "starttls" },
};

function MailboxTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const q = useEmailSettings();
  const [f, setF] = useState<EmailSettings | null>(null);
  const [password, setPassword] = useState("");
  const [testTo, setTestTo] = useState("");
  useEffect(() => {
    if (q.data) setF(q.data);
  }, [q.data]);
  const save = useEmailMutation(async () => (await api.put<EmailSettings>("/api/email/settings", { ...f, password: password || undefined })).data);
  const test = useEmailMutation(async () => (await api.post<{ to: string }>("/api/email/settings/test", { to: testTo || undefined })).data);
  if (!f) return <div className="grid place-items-center py-16"><Spinner /></div>;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(undefined, { onSuccess: () => { toast.success("Mailbox saved"); setPassword(""); }, onError: (err) => toast.error(errorMessage(err)) });
  };
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
      <form onSubmit={submit} className="card space-y-4 p-5">
        {!isAdmin && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Only an admin can change the mailbox.</p>}
        <fieldset disabled={!isAdmin} className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-stone-500">Quick fill:</span>
            {Object.entries(PRESETS).map(([k, v]) => (
              <button key={k} type="button" className="chip border-stone-200 text-stone-600 hover:border-stone-300" onClick={() => setF({ ...f, ...v })}>{k}</button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_110px_150px]">
            <div><label className="label" htmlFor="mb-host">SMTP server</label><input id="mb-host" className="input" required value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="smtp.gmail.com" /></div>
            <div><label className="label" htmlFor="mb-port">Port</label><input id="mb-port" type="number" className="input" required value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} /></div>
            <div>
              <label className="label" htmlFor="mb-sec">Security</label>
              <select id="mb-sec" className="input" value={f.security} onChange={(e) => setF({ ...f, security: e.target.value as EmailSettings["security"] })}>
                <option value="starttls">STARTTLS (587)</option>
                <option value="ssl">SSL (465)</option>
                <option value="none">None</option>
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label className="label" htmlFor="mb-from">From address</label><input id="mb-from" type="email" className="input" required value={f.from_email} onChange={(e) => setF({ ...f, from_email: e.target.value })} placeholder="sales@yourcompany.com" /></div>
            <div><label className="label" htmlFor="mb-name">From name</label><input id="mb-name" className="input" value={f.from_name} onChange={(e) => setF({ ...f, from_name: e.target.value })} /></div>
            <div><label className="label" htmlFor="mb-user">Username</label><input id="mb-user" className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="Same as the from address" /></div>
            <div>
              <label className="label" htmlFor="mb-pass">Password {f.has_password && <span className="font-normal text-stone-400">(saved, leave blank to keep)</span>}</label>
              <PasswordInput id="mb-pass" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={f.has_password ? "••••••••" : "App password"} autoComplete="new-password" />
            </div>
            <div className="sm:col-span-2"><label className="label" htmlFor="mb-reply">Reply-to (optional)</label><input id="mb-reply" type="email" className="input" value={f.reply_to} onChange={(e) => setF({ ...f, reply_to: e.target.value })} placeholder="Blank = replies go to the rep who sent it" /></div>
          </div>
          <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Send emails from the CRM" />
        </fieldset>
        {isAdmin && <div className="flex justify-end"><button className="btn-primary" disabled={save.isPending}>{save.isPending && <Spinner className="size-4" />} Save</button></div>}
      </form>
      <div className="space-y-4">
        <div className="card p-5">
          <p className="text-sm font-bold text-stone-900">Status</p>
          <p className={cn("mt-1 flex items-center gap-1.5 text-sm font-semibold", f.configured ? "text-emerald-700" : "text-stone-500")}>
            {f.configured ? <><CheckCircle2 className="size-4" /> Connected · {f.from_email}</> : "Not connected"}
          </p>
          {isAdmin && f.configured && (
            <div className="mt-4 space-y-2">
              <input className="input" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={`Send test to ${user?.email}`} />
              <button className="btn-outline w-full" disabled={test.isPending}
                onClick={() => test.mutate(undefined, { onSuccess: (r) => toast.success(`Test email sent to ${r.to}`), onError: (e) => toast.error(errorMessage(e)) })}>
                {test.isPending ? <Spinner className="size-4" /> : <Send className="size-4" />} Send test email
              </button>
            </div>
          )}
        </div>
        <div className="card p-5 text-sm text-stone-600">
          <p className="font-bold text-stone-900">Using Gmail?</p>
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-[13px]">
            <li>Turn on 2-step verification for the Google account.</li>
            <li>Open Google Account → Security → App passwords and create one for "Mail".</li>
            <li>Paste that 16-letter password here (not your normal password).</li>
          </ol>
          <p className="mt-2 text-[12px] text-stone-400">The password is stored encrypted and never shown again.</p>
        </div>
      </div>
    </div>
  );
}
