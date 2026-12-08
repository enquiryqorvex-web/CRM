import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Link2,
  Lock,
  MessageSquare,
  Plug,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader, PageLoader, PasswordInput, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import {
  useRotateVerifyToken,
  useSaveWaAccount,
  useTestWaAccount,
  useWaAccount,
  useWaApiKey,
  useWaSimulate,
  type WaAccount,
  type WaConversation,
} from "@/lib/whatsapp";

type Tab = "connection" | "webhook" | "api" | "simulator";
const TABS: { id: Tab; label: string; icon: typeof Plug }[] = [
  { id: "connection", label: "Connection", icon: Plug },
  { id: "webhook", label: "Webhook", icon: Webhook },
  { id: "api", label: "API & docs", icon: Code2 },
  { id: "simulator", label: "Test simulator", icon: FlaskConical },
];

function copy(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(
    () => toast.success(what),
    () => toast.error("Couldn't copy"),
  );
}

function CopyField({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="label">{label}</p>
      <div className="flex items-stretch gap-2">
        <code className={cn("min-w-0 flex-1 break-all rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-[13px] text-stone-800", !mono && "font-sans")}>{value}</code>
        <button className="btn-outline shrink-0 px-3" onClick={() => copy(value, `${label} copied`)} aria-label={`Copy ${label}`}>
          <ClipboardCopy className="size-4" />
        </button>
      </div>
    </div>
  );
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline">
      {children} <ExternalLink className="size-3" />
    </a>
  );
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-3">
      {items.map((it, i) => (
        <li key={i} className="flex gap-3 text-sm text-stone-600">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">{i + 1}</span>
          <div className="min-w-0 pt-0.5">{it}</div>
        </li>
      ))}
    </ol>
  );
}

function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl bg-ink-950 p-4 pr-12 text-[12.5px] leading-relaxed text-stone-200">
        <code>{code}</code>
      </pre>
      <button className="absolute right-2 top-2 rounded-lg p-1.5 text-stone-400 hover:bg-white/10 hover:text-white" onClick={() => copy(code)} aria-label="Copy code">
        <ClipboardCopy className="size-4" />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ connection
function StatusCard({ a }: { a: WaAccount }) {
  const tone =
    a.status === "connected" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : a.status === "error" ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-stone-100 text-stone-600 ring-stone-200";
  const Icon = a.status === "connected" ? CheckCircle2 : a.status === "error" ? XCircle : Plug;
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-bold", a.mode === "live" ? "bg-brand-500 text-white" : "bg-amber-100 text-amber-800")}>
          {a.mode === "live" ? "LIVE" : "TEST MODE"}
        </span>
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1 ring-inset", tone)}>
          <Icon className="size-3" /> {a.status === "connected" ? "Connected" : a.status === "error" ? "Error" : "Not connected"}
        </span>
        <span className="ml-auto text-[11px] text-stone-400">Graph API {a.graph_version}</span>
      </div>
      {a.status_detail && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{a.status_detail}</p>}
      <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        {[
          ["Number", a.display_phone ?? "—"],
          ["Display name", a.verified_name ?? "—"],
          ["Quality", a.quality_rating ?? "—"],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-stone-500">{k}</dt>
            <dd className={cn("break-words font-semibold text-stone-800", k === "Quality" && v === "GREEN" && "text-emerald-700", k === "Quality" && v === "RED" && "text-rose-700")}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ConnectionTab({ a }: { a: WaAccount }) {
  const save = useSaveWaAccount();
  const test = useTestWaAccount();
  const [pnid, setPnid] = useState(a.phone_number_id ?? "");
  const [waba, setWaba] = useState(a.waba_id ?? "");
  const [token, setToken] = useState("");
  const [secret, setSecret] = useState("");

  const changes: Parameters<typeof save.mutateAsync>[0] = {};
  if (pnid.trim() !== (a.phone_number_id ?? "")) changes.phone_number_id = pnid.trim();
  if (waba.trim() !== (a.waba_id ?? "")) changes.waba_id = waba.trim();
  if (token.trim()) changes.access_token = token.trim();
  if (secret.trim()) changes.app_secret = secret.trim();
  const dirty = Object.keys(changes).length > 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await save.mutateAsync(changes);
      setToken("");
      setSecret("");
      toast.success("Saved. Now click Test connection.");
    } catch (err) {
      toast.error(errorMessage(err, "Could not save"));
    }
  }

  async function remove(field: "access_token" | "app_secret") {
    if (!confirm(field === "access_token" ? "Remove the saved access token? Live messages will stop." : "Remove the app secret? Webhook signatures won't be checked.")) return;
    try {
      await save.mutateAsync({ [field]: "" });
      toast.success("Removed");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function runTest() {
    try {
      const r = await test.mutateAsync();
      if (r.status === "connected") toast.success("Connected to Meta", { description: `${r.verified_name ?? ""} ${r.display_phone ?? ""}` });
      else toast.error(r.status_detail ?? "Connection failed");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function setMode(mode: "test" | "live") {
    if (mode === a.mode) return;
    const msg =
      mode === "live"
        ? "Go LIVE? Messages, assistant replies and campaigns will be sent to real customers through your Meta number, and Meta may charge for conversations."
        : "Switch to TEST mode? Nothing will be sent to WhatsApp, and incoming Meta messages are ignored until you go live again.";
    if (!confirm(msg)) return;
    try {
      await save.mutateAsync({ mode });
      toast.success(mode === "live" ? "WhatsApp is live" : "Test mode on");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-6">
        <StatusCard a={a} />

        <form onSubmit={submit} className="card space-y-4 p-5">
          <h3 className="text-sm font-bold text-stone-900">Meta credentials</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="pnid">Phone number ID</label>
              <input id="pnid" className="input" inputMode="numeric" value={pnid} onChange={(e) => setPnid(e.target.value)} placeholder="e.g. 109876543210987" />
            </div>
            <div>
              <label className="label" htmlFor="waba">WhatsApp Business Account ID</label>
              <input id="waba" className="input" inputMode="numeric" value={waba} onChange={(e) => setWaba(e.target.value)} placeholder="e.g. 102345678901234" />
            </div>
          </div>
          <div>
            <div className="flex items-end justify-between gap-2">
              <label className="label" htmlFor="tok">Permanent access token</label>
              {a.has_token && (
                <button type="button" className="mb-1.5 text-xs font-semibold text-rose-600 hover:underline" onClick={() => remove("access_token")}>
                  Remove token
                </button>
              )}
            </div>
            <PasswordInput id="tok" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={a.has_token ? "Saved — leave blank to keep" : "EAAG…"} />
            {a.token_unreadable && (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold text-rose-600">
                <AlertTriangle className="size-3.5" /> The saved token can't be read (server key changed). Re-enter the token.
              </p>
            )}
          </div>
          <div>
            <div className="flex items-end justify-between gap-2">
              <label className="label" htmlFor="sec">App secret <span className="font-normal text-stone-400">(optional, verifies webhook signatures)</span></label>
              {a.has_app_secret && (
                <button type="button" className="mb-1.5 text-xs font-semibold text-rose-600 hover:underline" onClick={() => remove("app_secret")}>
                  Remove
                </button>
              )}
            </div>
            <PasswordInput id="sec" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={a.has_app_secret ? "Saved — leave blank to keep" : "Meta App → Settings → Basic → App secret"} />
          </div>
          <p className="flex gap-2 text-xs text-stone-500">
            <Lock className="mt-0.5 size-3.5 shrink-0" /> Tokens are stored encrypted and are never shown again.
          </p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={!dirty || save.isPending}>
              {save.isPending ? <Spinner className="size-4 text-white" /> : <Save className="size-4" />} Save
            </button>
            <button type="button" className="btn-outline" onClick={runTest} disabled={test.isPending || dirty || !a.has_token}>
              {test.isPending ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />} Test connection
            </button>
          </div>
        </form>

        <div className="card p-5">
          <h3 className="text-sm font-bold text-stone-900">Mode</h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(
              [
                ["test", FlaskConical, "Test mode", "Try inbox, assistant, templates and campaigns. Nothing reaches WhatsApp."],
                ["live", Send, "Live", "Real messages through your Meta number. Needs Phone number ID + token."],
              ] as const
            ).map(([m, Icon, title, hint]) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                disabled={save.isPending}
                className={cn(
                  "rounded-xl border p-4 text-left transition",
                  a.mode === m ? "border-brand-400 bg-brand-50/60 ring-2 ring-brand-200" : "border-stone-200 hover:border-stone-300 hover:bg-stone-50",
                )}
              >
                <p className="flex items-center gap-2 text-sm font-bold text-stone-900">
                  <Icon className="size-4 text-brand-600" /> {title}
                  {a.mode === m && <CheckCircle2 className="ml-auto size-4 text-brand-600" />}
                </p>
                <p className="mt-1 text-xs text-stone-500">{hint}</p>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="card h-fit min-w-0 p-5">
        <h3 className="mb-4 flex items-center gap-2 text-sm font-bold text-stone-900">
          <BookOpen className="size-4 text-brand-600" /> How to add your number from Meta
        </h3>
        <Steps
          items={[
            <>
              Create a <b>Meta Business portfolio</b> at <Ext href="https://business.facebook.com">business.facebook.com</Ext> (use your real business name and details).
            </>,
            <>
              At <Ext href="https://developers.facebook.com/apps">developers.facebook.com</Ext> click <b>Create App</b> → type <b>Business</b> → link it to your business portfolio.
            </>,
            <>
              In the app, <b>Add product → WhatsApp</b>. Meta gives you a free test number to start.
            </>,
            <>
              Go to <b>WhatsApp → API Setup → Add phone number</b> and verify it by SMS/call. The number <b>must not be active on the WhatsApp or WhatsApp Business app</b>; delete that account first
              or migrate the number.
            </>,
            <>
              From API Setup copy the <b>Phone number ID</b> and the <b>WhatsApp Business Account ID</b> and paste them here.
            </>,
            <>
              In <Ext href="https://business.facebook.com/settings/system-users">Business Settings → System users</Ext>, add a system user with <b>Admin</b> role. Assign it your app and your WhatsApp
              account with <b>full control</b>.
            </>,
            <>
              Click <b>Generate token</b> for that system user, choose your app, expiry <b>Never</b>, and tick <code className="rounded bg-stone-100 px-1">whatsapp_business_messaging</code> and{" "}
              <code className="rounded bg-stone-100 px-1">whatsapp_business_management</code>. Paste the token here, Save, then <b>Test connection</b>.
            </>,
            <>
              Set up the <b>Webhook</b> (next tab) so customer replies and delivery ticks reach the CRM.
            </>,
            <>
              In WhatsApp Manager add a <b>payment method</b> for conversations beyond the free tier (<Ext href="https://developers.facebook.com/docs/whatsapp/pricing">pricing</Ext>).
            </>,
            <>
              Complete <b>Business verification</b> and get your <b>display name</b> approved to unlock higher messaging limits and the green tick eligibility.
            </>,
            <>
              Switch the mode to <b>Live</b>.
            </>,
          ]}
        />
        <p className="mt-5 text-xs text-stone-500">
          Official guide: <Ext href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started">Cloud API get started</Ext>
        </p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ webhook
function WebhookTab({ a }: { a: WaAccount }) {
  const rotate = useRotateVerifyToken();
  const local = /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(a.webhook_url);
  const http = a.webhook_url.startsWith("http://");
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div className="card min-w-0 space-y-4 p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <Link2 className="size-4 text-brand-600" /> Paste these in Meta
        </h3>
        <CopyField label="Callback URL" value={a.webhook_url} />
        <CopyField label="Verify token" value={a.verify_token} />
        {(local || http) && (
          <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <p>
              Meta needs a <b>public HTTPS</b> address and can't reach {local ? "localhost" : "plain http"}. Deploy the backend on your domain, or for testing run a tunnel (
              <code>cloudflared tunnel --url http://localhost:8000</code> or <code>ngrok http 8000</code>) and set <code>PUBLIC_API_URL</code> in <code>backend/.env</code> to the https address.
            </p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t border-stone-100 pt-4 text-sm">
          <span className="text-stone-500">
            Last event received: <b className="text-stone-800">{a.last_webhook_at ? relTime(a.last_webhook_at) : "never"}</b>
          </span>
          <button
            className="btn-ghost ml-auto text-xs"
            disabled={rotate.isPending}
            onClick={async () => {
              if (!confirm("Create a new verify token? You must paste the new one in Meta and verify again.")) return;
              try {
                await rotate.mutateAsync();
                toast.success("New verify token created");
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            <RefreshCw className="size-3.5" /> New verify token
          </button>
        </div>
        <p className="flex gap-2 text-xs text-stone-500">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          {a.has_app_secret ? "App secret saved: every webhook's signature is checked." : "Add your App secret in Connection so the CRM can reject fake webhook calls."}
        </p>
      </div>
      <div className="card min-w-0 p-5">
        <h3 className="mb-4 text-sm font-bold text-stone-900">Steps in Meta</h3>
        <Steps
          items={[
            <>
              Open your app at <Ext href="https://developers.facebook.com/apps">developers.facebook.com/apps</Ext> → <b>WhatsApp → Configuration</b>.
            </>,
            <>
              Under <b>Webhook</b> click <b>Edit</b>, paste the <b>Callback URL</b> and <b>Verify token</b> from this page.
            </>,
            <>
              Click <b>Verify and save</b>. Meta calls the CRM once to check the token.
            </>,
            <>
              In <b>Webhook fields</b> click <b>Manage</b> and <b>Subscribe</b> to <code className="rounded bg-stone-100 px-1">messages</code> (brings customer messages and sent/delivered/read
              ticks).
            </>,
            <>
              Send a WhatsApp message to your business number. "Last event received" here should update within seconds.
            </>,
          ]}
        />
        <p className="mt-5 text-xs text-stone-500">
          Reference: <Ext href="https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks">Set up webhooks</Ext>
        </p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ API & docs
function Endpoint({ method, path, desc, body, response, curl, note }: { method: string; path: string; desc: string; body: string; response: string; curl: string; note?: ReactNode }) {
  return (
    <div className="card min-w-0 space-y-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-brand-500 px-2 py-0.5 text-[11px] font-extrabold text-white">{method}</span>
        <code className="break-all text-sm font-bold text-stone-900">{path}</code>
      </div>
      <p className="text-sm text-stone-600">{desc}</p>
      {note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{note}</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="label">Body</p>
          <CodeBlock code={body} />
        </div>
        <div className="min-w-0">
          <p className="label">Response</p>
          <CodeBlock code={response} />
        </div>
      </div>
      <div>
        <p className="label">curl</p>
        <CodeBlock code={curl} />
      </div>
    </div>
  );
}

function ApiTab({ a }: { a: WaAccount }) {
  const keys = useWaApiKey();
  const [fresh, setFresh] = useState<string | null>(null);
  const base = (() => {
    try {
      return new URL(a.webhook_url).origin;
    } catch {
      return window.location.origin;
    }
  })();
  const key = fresh ?? "YOUR_API_KEY";

  async function generate() {
    if (a.api_key_hint && !confirm("Create a new key? The old key stops working immediately.")) return;
    try {
      const r = await keys.create.mutateAsync();
      setFresh(r.api_key);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  async function revoke() {
    if (!confirm("Revoke the API key? Apps using it will stop working.")) return;
    try {
      await keys.revoke.mutateAsync();
      setFresh(null);
      toast.success("API key revoked");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const curl = (path: string, body: string) => `curl -X POST ${base}${path} \\\n  -H "X-API-Key: ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '${body.replace(/\n\s*/g, " ")}'`;
  const msgBody = `{\n  "to": "+919840012345",\n  "text": "Hi Ravi, your site visit is confirmed for Sat 11 AM."\n}`;
  const tplBody = `{\n  "to": "+919840012345",\n  "template": "site_visit_invite",\n  "language": "en",\n  "params": ["Ravi", "OMR"]\n}`;
  const leadBody = `{\n  "name": "Ravi Kumar",\n  "phone": "9840012345",\n  "email": "ravi@example.com",\n  "city": "Chennai",\n  "source": "Website form",\n  "requirement": "2 BHK"\n}`;

  return (
    <div className="space-y-6">
      <div className="card p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <KeyRound className="size-4 text-brand-600" /> API key
        </h3>
        <p className="mt-1 text-sm text-stone-500">Lets your website, forms or other software send WhatsApp messages and add leads. Keep it secret, like a password.</p>
        {fresh ? (
          <div className="mt-4 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="flex items-center gap-1.5 text-sm font-bold text-amber-900">
              <AlertTriangle className="size-4" /> Copy this key now. It won't be shown again.
            </p>
            <CopyField label="Your API key" value={fresh} />
          </div>
        ) : (
          <p className="mt-4 text-sm text-stone-700">
            {a.api_key_hint ? (
              <>
                Active key: <code className="break-all rounded bg-stone-100 px-1.5 py-0.5">{a.api_key_hint}</code>
              </>
            ) : (
              "No API key yet."
            )}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn-primary" onClick={generate} disabled={keys.create.isPending}>
            {keys.create.isPending ? <Spinner className="size-4 text-white" /> : <KeyRound className="size-4" />} {a.api_key_hint ? "Regenerate key" : "Generate key"}
          </button>
          {a.api_key_hint && (
            <button className="btn-outline text-rose-600 hover:bg-rose-50" onClick={revoke} disabled={keys.revoke.isPending}>
              <Trash2 className="size-4" /> Revoke
            </button>
          )}
        </div>
      </div>

      <div className="card space-y-3 p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <Code2 className="size-4 text-brand-600" /> Qorvex WhatsApp API
        </h3>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-stone-500">Base URL</dt>
            <dd className="break-all font-mono text-stone-800">{base}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-stone-500">Authentication</dt>
            <dd className="font-mono text-stone-800">X-API-Key: &lt;your key&gt;</dd>
          </div>
        </dl>
        <p className="text-xs text-stone-500">Send JSON with <code>Content-Type: application/json</code>. Numbers can be in any format; Indian numbers without +91 are fine.</p>
      </div>

      <Endpoint
        method="POST"
        path="/api/whatsapp/v1/messages"
        desc="Send a free-text WhatsApp message. Shows in the Inbox like any other message."
        note={
          <>
            <b>24-hour rule:</b> free text only works within 24 hours of the customer's last message. Otherwise you get 409; send an approved template instead.
          </>
        }
        body={msgBody}
        response={`{\n  "id": "wamid.HBgM…",\n  "status": "sent",\n  "conversation_id": 42\n}`}
        curl={curl("/api/whatsapp/v1/messages", msgBody)}
      />
      <Endpoint
        method="POST"
        path="/api/whatsapp/v1/templates/send"
        desc="Send an approved template (works any time, e.g. order updates, reminders, first contact). params fill {{1}}, {{2}}… in order."
        body={tplBody}
        response={`{\n  "id": "wamid.HBgM…",\n  "status": "sent",\n  "conversation_id": 42\n}`}
        curl={curl("/api/whatsapp/v1/templates/send", tplBody)}
      />
      <Endpoint
        method="POST"
        path="/api/whatsapp/v1/leads"
        desc="Add a lead from your website or form tool. If the phone already exists, the existing lead is returned and nothing is duplicated."
        body={leadBody}
        response={`{\n  "id": 128,\n  "created": true\n}`}
        curl={curl("/api/whatsapp/v1/leads", leadBody)}
      />

      <div className="card min-w-0 p-5">
        <h3 className="mb-3 text-sm font-bold text-stone-900">Errors</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="text-xs text-stone-500">
              <tr>
                <th className="py-2 pr-4 font-semibold">Status</th>
                <th className="py-2 font-semibold">Meaning</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 text-stone-700">
              {[
                ["401", "Missing or invalid X-API-Key (or the key was revoked)."],
                ["404", "Template name + language not found in your account."],
                ["409", "24-hour window closed (send a template), or the customer opted out with STOP."],
                ["422", "Invalid phone number or missing template values."],
                ["502", "Meta refused the message. The detail field explains why (token expired, number not on WhatsApp, template paused…)."],
              ].map(([s, m]) => (
                <tr key={s}>
                  <td className="py-2 pr-4 font-mono font-bold">{s}</td>
                  <td className="py-2">{m}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-stone-500">
          Error body: <code>{`{"detail": "message"}`}</code>
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card min-w-0 p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-stone-900">
            <MessageSquare className="size-4 text-brand-600" /> WhatsApp rules to know
          </h3>
          <ul className="space-y-2.5 text-sm text-stone-600">
            <li>
              <b>24-hour window:</b> after a customer messages you, you can reply freely for 24 hours. After that only approved templates can be sent.
            </li>
            <li>
              <b>Conversation categories:</b> Marketing (offers, campaigns), Utility (order/booking updates), Authentication (OTPs) and Service (replies within 24 h). Meta prices each
              category differently per country; service replies are free.
            </li>
            <li>
              <b>Templates</b> must be approved by Meta before use. Marketing templates should offer an opt-out like "Reply STOP to unsubscribe".
            </li>
            <li>
              <b>Opt-out:</b> customers who send STOP are excluded from campaigns and the assistant automatically. START opts them back in.
            </li>
            <li>
              <b>Limits:</b> new numbers can message a limited number of new customers per day; it grows with good quality and business verification.
            </li>
          </ul>
        </div>
        <div className="card min-w-0 p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-stone-900">
            <BookOpen className="size-4 text-brand-600" /> Meta Cloud API reference
          </h3>
          <ul className="space-y-2.5 text-sm">
            {[
              ["Send messages", "https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages"],
              ["Message templates", "https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates"],
              ["Webhooks", "https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components"],
              ["Error codes", "https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes"],
              ["Pricing", "https://developers.facebook.com/docs/whatsapp/pricing"],
              ["Messaging limits", "https://developers.facebook.com/docs/whatsapp/messaging-limits"],
            ].map(([t, h]) => (
              <li key={h}>
                <Ext href={h}>{t}</Ext>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ simulator
const PRESETS = ["Hi, price details venum", "2BHK flat iruka? Budget 60 L", "Can I talk to manager?", "Site visit Saturday possible ah?", "STOP"];

function SimulatorTab({ a }: { a: WaAccount }) {
  const sim = useWaSimulate();
  const [phone, setPhone] = useState("98400 11111");
  const [name, setName] = useState("Test Customer");
  const [text, setText] = useState("");
  const [last, setLast] = useState<WaConversation | null>(null);
  const live = a.mode === "live";

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const c = await sim.mutateAsync({ phone, name: name || undefined, text });
      setLast(c);
      setText("");
      toast.success("Message received in the Inbox");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <form onSubmit={submit} className="card min-w-0 space-y-4 p-5">
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <FlaskConical className="size-4 text-brand-600" /> Pretend a customer messaged you
        </h3>
        {live && <p className="rounded-xl bg-stone-100 px-3 py-2 text-sm text-stone-600">The simulator works in test mode only. In live mode, message your business number from a phone.</p>}
        <fieldset disabled={live} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="sp">Customer mobile</label>
              <input id="sp" className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required />
            </div>
            <div>
              <label className="label" htmlFor="sn">Name (WhatsApp profile)</label>
              <input id="sn" className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="st">Message</label>
            <textarea id="st" rows={3} className="input resize-none" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} required placeholder="Type what the customer says…" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p} type="button" className="chip border-stone-200 bg-white text-stone-600 hover:border-brand-300 hover:text-brand-700" onClick={() => setText(p)}>
                {p}
              </button>
            ))}
          </div>
          <button className="btn-jade" disabled={sim.isPending || !text.trim()}>
            {sim.isPending ? <Spinner className="size-4 text-white" /> : <Send className="size-4" />} Receive message
          </button>
        </fieldset>
        {last && (
          <p className="flex flex-wrap items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            <CheckCircle2 className="size-4" /> Received from {last.name ?? `+${last.wa_id}`}.
            <Link to={`/whatsapp?c=${last.id}`} className="ml-auto font-semibold underline underline-offset-2">
              Open chat
            </Link>
          </p>
        )}
      </form>
      <div className="card h-fit p-5 text-sm text-stone-600">
        <h3 className="mb-2 font-bold text-stone-900">What happens</h3>
        <ul className="list-disc space-y-1.5 pl-4">
          <li>The message lands in the Inbox as if it came from WhatsApp.</li>
          <li>A new number becomes a lead (if auto-create is on in AI Assistant).</li>
          <li>If the AI Assistant is on, it replies in a few seconds.</li>
          <li>Hand-off words like "manager" flag the chat for a person.</li>
          <li>"STOP" opts the number out of campaigns.</li>
        </ul>
      </div>
    </div>
  );
}

export default function WaSettingsPage() {
  const { isManager } = useAuth();
  const acc = useWaAccount();
  const [tab, setTab] = useState<Tab>(() => {
    const h = window.location.hash.slice(1) as Tab;
    return TABS.some((t) => t.id === h) ? h : "connection";
  });
  useEffect(() => {
    window.history.replaceState(null, "", `#${tab}`);
  }, [tab]);

  if (!isManager)
    return (
      <div className="card mx-auto max-w-md p-10 text-center">
        <Lock className="mx-auto size-8 text-stone-400" />
        <p className="mt-3 font-semibold text-stone-800">Admins and managers only</p>
        <p className="mt-1 text-sm text-stone-500">Ask your admin to connect WhatsApp or share an API key.</p>
      </div>
    );
  if (!acc.data) return <PageLoader />;
  const a = acc.data;

  return (
    <div className="animate-fade-in">
      <PageHeader title="WhatsApp settings & API" subtitle="Connect your WhatsApp Business number from Meta, set up the webhook and use the API." />
      <div className="mb-6 flex gap-1 overflow-x-auto rounded-xl bg-stone-100 p-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition",
              tab === t.id ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800",
            )}
          >
            <t.icon className="size-4" /> {t.label}
          </button>
        ))}
      </div>
      {tab === "connection" && <ConnectionTab key={`${a.phone_number_id}-${a.waba_id}`} a={a} />}
      {tab === "webhook" && <WebhookTab a={a} />}
      {tab === "api" && <ApiTab a={a} />}
      {tab === "simulator" && <SimulatorTab a={a} />}
    </div>
  );
}
