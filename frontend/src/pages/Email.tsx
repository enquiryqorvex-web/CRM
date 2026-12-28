import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { AlertTriangle, CheckCircle2, Copy, Mail, Plus, RotateCcw, Send, Server, Trash2, Unplug } from "lucide-react";
import { toast } from "sonner";
import { EmailPreview, VariableChips } from "@/components/email";
import { BroadcastsTab } from "@/components/EmailBroadcasts";
import { Seg, Toggle } from "@/components/hrui";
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

type Tab = "templates" | "broadcasts" | "sent" | "mailbox";

const GOOGLE_RESULT: Record<string, [ok: boolean, text: string]> = {
  connected: [true, "Google connected. Emails now go out from your Gmail."],
  cancelled: [false, "Google sign-in was cancelled."],
  expired: [false, "The Google sign-in took too long. Please try again."],
  denied: [false, "Only an admin of this company can connect Google."],
  error: [false, "Google couldn't be connected."],
};

export default function EmailPage() {
  const { isManager } = useAuth();
  const status = useEmailStatus();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { tab: pathTab } = useParams();
  // Each tab has its own address (/email/sent …) so the AI Support menu can show them as tabs.
  const asked = (pathTab ?? params.get("tab")) as Tab | null;
  const tab: Tab = asked && ["templates", "broadcasts", "sent", "mailbox"].includes(asked) && (isManager || asked === "templates" || asked === "sent") ? asked : "templates";
  const setTab = (t: Tab) => nav(t === "templates" ? "/email" : `/email/${t}`);

  // Coming back from Google's sign-in screen
  const g = params.get("google");
  useEffect(() => {
    if (!g) return;
    const [ok, text] = GOOGLE_RESULT[g] ?? GOOGLE_RESULT.error;
    if (ok) toast.success(text, { id: "google-result" });
    else toast.error(text, { id: "google-result", description: params.get("reason") ?? undefined, duration: 10_000 });
    nav("/email/mailbox", { replace: true });
  }, [g]); // eslint-disable-line react-hooks/exhaustive-deps

  // Old links (/email?tab=sent) move to the new address.
  useEffect(() => {
    if (!g && !pathTab && asked && asked !== "templates") nav(`/email/${asked}`, { replace: true });
  }, [g, pathTab, asked]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="animate-fade-in space-y-5">
      <PageHeader title="Email" subtitle="Templates with lead details filled in, broadcasts to many people at once, sent from your company mailbox." />
      {status.data && !status.data.configured && (
        <div className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="size-5 shrink-0 text-amber-600" />
          <p className="flex-1">No mailbox connected yet, so emails can't be sent from the CRM. {isManager ? "Connect one in the Mailbox tab." : "Ask your admin to connect one."}</p>
          {isManager && <button className="btn-outline py-1.5 text-sm" onClick={() => setTab("mailbox")}>Set up</button>}
        </div>
      )}
      {tab === "templates" && <TemplatesTab canEdit={isManager} />}
      {tab === "broadcasts" && isManager && <BroadcastsTab />}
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
  const [view, setView] = useState<"google" | "smtp" | null>(null);
  if (!q.data) return <div className="grid place-items-center py-16"><Spinner /></div>;
  const s = q.data;
  const shown = view ?? (s.provider === "google" || (!s.configured && s.google_available) ? "google" : "smtp");
  return (
    <div className="space-y-5">
      {!isAdmin && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Only an admin can change the mailbox.</p>}
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="How to send email">
        <ProviderCard
          active={shown === "google"}
          inUse={s.configured && s.provider === "google"}
          onClick={() => setView("google")}
          icon={<GoogleMark />}
          title="Google (Gmail / Workspace)"
          text="Sign in with Google. No passwords to copy. Qorvex can only send, never read your inbox."
        />
        <ProviderCard
          active={shown === "smtp"}
          inUse={s.configured && s.provider === "smtp"}
          onClick={() => setView("smtp")}
          icon={<Server className="size-5 text-stone-600" />}
          title="Other mailbox (SMTP)"
          text="Zoho, Outlook / Microsoft 365, your hosting's mail, or Gmail with an app password."
        />
      </div>
      {shown === "google" ? <GoogleBox s={s} isAdmin={isAdmin} /> : <SmtpForm s={s} isAdmin={isAdmin} />}
    </div>
  );
}

function ProviderCard({ active, inUse, onClick, icon, title, text }: { active: boolean; inUse: boolean; onClick: () => void; icon: ReactNode; title: string; text: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn("card flex items-start gap-3 p-4 text-left transition", active ? "border-brand-500 ring-2 ring-brand-500/20" : "hover:border-stone-300")}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-50">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 text-sm font-bold text-stone-900">
          {title}
          {inUse && <span className="chip border-emerald-200 bg-emerald-50 text-emerald-700"><CheckCircle2 className="size-3" /> In use</span>}
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-stone-500">{text}</span>
      </span>
    </button>
  );
}

function GoogleMark({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z" />
      <path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
}

function GoogleBox({ s, isAdmin }: { s: EmailSettings; isAdmin: boolean }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ from_name: s.from_name, reply_to: s.reply_to, broadcast_daily_limit: s.broadcast_daily_limit });
  const [testTo, setTestTo] = useState("");
  useEffect(() => setF({ from_name: s.from_name, reply_to: s.reply_to, broadcast_daily_limit: s.broadcast_daily_limit }), [s.from_name, s.reply_to, s.broadcast_daily_limit]);
  const use = useEmailMutation(async () => (await api.post<EmailSettings>("/api/email/google/use")).data);
  const disconnect = useEmailMutation(async () => (await api.post<EmailSettings>("/api/email/google/disconnect")).data);
  const saveSender = useEmailMutation(async () => (await api.patch<EmailSettings>("/api/email/settings", { ...f, reply_to: f.reply_to || null })).data);
  const test = useEmailMutation(async () => (await api.post<{ to: string }>("/api/email/settings/test", { to: testTo || undefined })).data);

  async function connect() {
    setBusy(true);
    try {
      const { data } = await api.get<{ url: string }>("/api/email/google/start", { params: { return_to: window.location.origin } });
      window.location.assign(data.url);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  }
  const connected = !!s.google_email;
  const inUse = connected && s.provider === "google";

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
      <div className="card space-y-5 p-5">
        {!s.google_available ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">Google sign-in isn't switched on for this server yet.</p>
            <p className="mt-1 text-[13px]">Your technical team adds the Google client ID and secret (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) to the server settings. Until then, use the SMTP option.</p>
          </div>
        ) : connected ? (
          <div className="flex flex-wrap items-center gap-4">
            <span className="grid size-12 place-items-center rounded-2xl bg-stone-50"><GoogleMark className="size-6" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-bold text-stone-900">{s.google_email}</p>
              <p className="text-xs text-stone-500">
                {inUse ? "Connected and in use. Every CRM email is sent from this address." : "Connected, but SMTP is in use right now."}
                {s.google_connected_at && ` · since ${dateTime(s.google_connected_at)}`}
              </p>
            </div>
            {isAdmin && (
              <div className="flex flex-wrap gap-2">
                {!inUse && (
                  <button className="btn-primary" disabled={use.isPending} onClick={() => use.mutate(undefined, { onSuccess: () => toast.success("Now sending from Google"), onError: (e) => toast.error(errorMessage(e)) })}>
                    Use Google
                  </button>
                )}
                <button className="btn-ghost" onClick={connect} disabled={busy}>Switch account</button>
                <button
                  className="btn-ghost text-rose-600 hover:bg-rose-50"
                  disabled={disconnect.isPending}
                  onClick={() => {
                    if (!confirm(`Disconnect ${s.google_email}? The CRM stops sending from it until you connect again.`)) return;
                    disconnect.mutate(undefined, { onSuccess: () => toast.success("Google disconnected"), onError: (e) => toast.error(errorMessage(e)) });
                  }}
                >
                  <Unplug className="size-4" /> Disconnect
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <span className="grid size-14 place-items-center rounded-2xl bg-stone-50"><GoogleMark className="size-7" /></span>
            <div>
              <p className="text-base font-bold text-stone-900">Send from your Gmail in one click</p>
              <p className="mx-auto mt-1 max-w-md text-sm text-stone-500">Sign in with the company Google account (e.g. sales@yourcompany.com). Emails, invoices and broadcasts go out from it and land in its Sent folder.</p>
            </div>
            {isAdmin ? (
              <button className="btn-outline gap-2.5 px-5 py-2.5 text-[15px]" onClick={connect} disabled={busy}>
                {busy ? <Spinner className="size-4" /> : <GoogleMark />} Connect with Google
              </button>
            ) : (
              <p className="text-xs text-stone-400">Ask your admin to connect it.</p>
            )}
          </div>
        )}

        {connected && (
          <form
            className="grid gap-4 border-t border-stone-100 pt-5 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveSender.mutate(undefined, { onSuccess: () => toast.success("Saved"), onError: (err) => toast.error(errorMessage(err)) });
            }}
          >
            <fieldset disabled={!isAdmin} className="contents">
              <div><label className="label" htmlFor="g-name">Sender name</label><input id="g-name" className="input" value={f.from_name} onChange={(e) => setF({ ...f, from_name: e.target.value })} /></div>
              <div><label className="label" htmlFor="g-reply">Reply-to (optional)</label><input id="g-reply" type="email" className="input" value={f.reply_to} onChange={(e) => setF({ ...f, reply_to: e.target.value })} placeholder="Blank = replies go to the rep who sent it" /></div>
              <div>
                <label className="label" htmlFor="g-limit">Broadcast emails per day</label>
                <input id="g-limit" type="number" min={1} max={10000} className="input" value={f.broadcast_daily_limit} onChange={(e) => setF({ ...f, broadcast_daily_limit: Number(e.target.value) })} />
                <p className="mt-1 text-[11px] text-stone-400">Gmail allows about 500 a day (Workspace: 2,000) for everything. Keep some room for everyday emails.</p>
              </div>
            </fieldset>
            {isAdmin && <div className="flex items-end justify-end sm:col-span-1"><button className="btn-primary" disabled={saveSender.isPending}>{saveSender.isPending && <Spinner className="size-4" />} Save</button></div>}
          </form>
        )}
      </div>
      <div className="space-y-4">
        {isAdmin && inUse && (
          <div className="card space-y-2 p-5">
            <p className="text-sm font-bold text-stone-900">Check it works</p>
            <input className="input" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={`Send test to ${user?.email}`} />
            <button className="btn-outline w-full" disabled={test.isPending}
              onClick={() => test.mutate(undefined, { onSuccess: (r) => toast.success(`Test email sent to ${r.to}`), onError: (e) => toast.error(errorMessage(e)) })}>
              {test.isPending ? <Spinner className="size-4" /> : <Send className="size-4" />} Send test email
            </button>
          </div>
        )}
        <div className="card p-5 text-sm text-stone-600">
          <p className="font-bold text-stone-900">What Qorvex can do with Google</p>
          <ul className="mt-2 space-y-1.5 text-[13px]">
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> Send emails as this account</li>
            <li className="flex gap-2"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" /> See its email address and name</li>
            <li className="flex gap-2"><span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-stone-200 text-[10px] font-bold text-stone-500">✕</span> Never reads, deletes or changes your emails</li>
          </ul>
          <p className="mt-3 text-[12px] text-stone-400">You can remove access any time here, or from your Google Account → Security → Third-party access.</p>
        </div>
      </div>
    </div>
  );
}

function SmtpForm({ s, isAdmin }: { s: EmailSettings; isAdmin: boolean }) {
  const { user } = useAuth();
  const [f, setF] = useState<EmailSettings>(s);
  const [password, setPassword] = useState("");
  const [testTo, setTestTo] = useState("");
  useEffect(() => setF(s), [s]);
  const save = useEmailMutation(async () => (await api.put<EmailSettings>("/api/email/settings", { ...f, password: password || undefined })).data);
  const test = useEmailMutation(async () => (await api.post<{ to: string }>("/api/email/settings/test", { to: testTo || undefined })).data);
  const smtpInUse = s.configured && s.provider === "smtp";
  const hasSmtp = !!s.host;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (s.provider === "google" && s.google_email && !confirm(`Switch from Google (${s.google_email}) to this SMTP mailbox? Google stays connected so you can switch back.`)) return;
    save.mutate(undefined, { onSuccess: () => { toast.success("Mailbox saved"); setPassword(""); }, onError: (err) => toast.error(errorMessage(err)) });
  };
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
      <form onSubmit={submit} className="card space-y-4 p-5">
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
        {isAdmin && <div className="flex justify-end"><button className="btn-primary" disabled={save.isPending}>{save.isPending && <Spinner className="size-4" />} {smtpInUse || !s.google_email ? "Save" : "Save and use SMTP"}</button></div>}
      </form>
      <div className="space-y-4">
        <div className="card p-5">
          <p className="text-sm font-bold text-stone-900">Status</p>
          <p className={cn("mt-1 flex items-center gap-1.5 text-sm font-semibold", smtpInUse ? "text-emerald-700" : "text-stone-500")}>
            {smtpInUse ? <><CheckCircle2 className="size-4" /> In use · {s.from_email}</> : hasSmtp ? "Saved, not in use" : "Not set up"}
          </p>
          {isAdmin && smtpInUse && (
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
