/* Assistant page: when the bot hands a chat to the team, what the customer is told, and the WhatsApp alert the
   rep / owner gets (needs a Meta-approved template; set up here). */
import { Link } from "react-router";
import { AlertTriangle, BellRing, CheckCircle2, Clock, ExternalLink, MessageCircle, Phone, RefreshCw, Send, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/format";
import {
  useCreateWaHandoffTemplate,
  useSyncWaTemplates,
  useTestWaHandoff,
  useWaAccount,
  useWaHandoffSetup,
  type WaAssistantCfg,
} from "@/lib/whatsapp";

const DEFAULT_MESSAGE = "Thanks {name}! Our team will contact you shortly.";

type Props = {
  f: WaAssistantCfg;
  set: <K extends keyof WaAssistantCfg>(k: K, v: WaAssistantCfg[K]) => void;
  ro: boolean;
  Toggle: (p: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) => React.ReactNode;
};

export function HandoffSettings({ f, set, ro, Toggle }: Props) {
  return (
    <div className="card space-y-5 p-5">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
          <BellRing className="size-4 text-brand-600" /> Hand-off to your team
        </h3>
        <p className="mt-1 text-xs text-stone-500">
          The bot stops and a person takes over when the customer asks for one (keywords above), sends a photo or file, needs something the AI
          can't answer, turns hot, or has asked too many questions.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="ho-after">Hand over after this many bot replies</label>
          <input id="ho-after" type="number" min={0} max={50} className="input" disabled={ro} value={f.handoff_after}
            onChange={(e) => set("handoff_after", Math.max(0, Math.min(50, Number(e.target.value) || 0)))} />
          <p className="mt-1 text-xs text-stone-500">0 = no limit. Counts again after a team member replies.</p>
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-stone-200 p-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-stone-800">Hand over hot leads at once</p>
            <p className="text-xs text-stone-500">When the AI sees the customer is ready to buy or visit.</p>
          </div>
          <Toggle checked={f.handoff_on_hot} onChange={(v) => set("handoff_on_hot", v)} disabled={ro} label="Hand over hot leads" />
        </div>
      </div>

      <div>
        <label className="label" htmlFor="ho-msg">Message to the customer</label>
        <input id="ho-msg" className="input" maxLength={500} disabled={ro} value={f.handoff_message ?? ""} placeholder={DEFAULT_MESSAGE}
          onChange={(e) => set("handoff_message", e.target.value)} />
        <p className="mt-1 text-xs text-stone-500">{"{name}"} becomes the customer's first name. For a photo it starts with "Got your photo 👍".</p>
      </div>

      <div className="rounded-xl border border-stone-200">
        <div className="flex items-center gap-4 p-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-stone-800">WhatsApp alert to the rep</p>
            <p className="text-xs text-stone-500">Sent to the rep the lead is assigned to; if nobody is assigned, to the admin or a manager.</p>
          </div>
          <Toggle checked={f.handoff_alerts} onChange={(v) => set("handoff_alerts", v)} disabled={ro} label="WhatsApp alert to the rep" />
        </div>
        {f.handoff_alerts && <AlertSetup ro={ro} />}
      </div>
    </div>
  );
}

function AlertSetup({ ro }: { ro: boolean }) {
  const setup = useWaHandoffSetup();
  const acc = useWaAccount();
  const create = useCreateWaHandoffTemplate();
  const sync = useSyncWaTemplates();
  const test = useTestWaHandoff();
  const s = setup.data;
  const t = s?.template;
  const live = acc.data?.mode === "live";

  const run = async (p: Promise<unknown>, ok: string) => {
    try {
      await p;
      toast.success(ok);
      setup.refetch();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  if (!s) return <div className="grid place-items-center border-t border-stone-100 p-6"><Spinner className="size-5" /></div>;
  const missing = s.people.filter((p) => !p.has_whatsapp_number);

  return (
    <div className="grid gap-4 border-t border-stone-100 p-4 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0 space-y-3">
        <p className="text-xs text-stone-600">
          Meta only lets a business start a message with an approved template, so the alert uses one (utility, about ₹0.12 per alert in India).
        </p>
        {!t ? (
          <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-semibold">Alert template not created yet</p>
            <p className="mt-0.5">Create it once. {live ? "Meta usually approves it within minutes to a day." : "In test mode it's approved at once."}</p>
            {!ro && (
              <button className="btn-primary mt-2 py-1.5 text-xs" disabled={create.isPending} onClick={() => run(create.mutateAsync(), "Alert template sent to Meta")}>
                {create.isPending ? <Spinner className="size-3.5 text-white" /> : <Send className="size-3.5" />} Create alert template
              </button>
            )}
          </div>
        ) : t.status === "APPROVED" ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900">
            <CheckCircle2 className="size-4 text-emerald-600" />
            <span className="font-semibold">Alert template approved</span>
            <button className="btn-outline ml-auto py-1 text-xs" disabled={test.isPending} onClick={() => run(test.mutateAsync(), "Test alert sent to your WhatsApp")}>
              {test.isPending ? <Spinner className="size-3.5" /> : <Send className="size-3.5" />} Send a test alert to me
            </button>
          </div>
        ) : t.status === "PENDING" || t.status === "PAUSED" ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-sky-50 p-3 text-xs text-sky-900">
            <Clock className="size-4 text-sky-600" />
            <span className="font-semibold">{t.status === "PENDING" ? "Waiting for Meta to approve the alert template" : "Meta paused the alert template"}</span>
            {live && !ro && (
              <button className="btn-outline ml-auto py-1 text-xs" disabled={sync.isPending} onClick={() => run(sync.mutateAsync(), "Status updated from Meta")}>
                {sync.isPending ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" />} Check status
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-lg bg-rose-50 p-3 text-xs text-rose-900">
            <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="size-3.5" /> Meta {t.status.toLowerCase()} the alert template</p>
            {t.reason && <p className="mt-0.5">Reason: {t.reason}</p>}
            {!ro && (
              <button className="btn-primary mt-2 py-1.5 text-xs" disabled={create.isPending} onClick={() => run(create.mutateAsync(), "Alert template sent to Meta again")}>
                {create.isPending ? <Spinner className="size-3.5 text-white" /> : <RefreshCw className="size-3.5" />} Create again
              </button>
            )}
          </div>
        )}
        {!s.app_url_fixed && live && !s.app_url.startsWith("https://") && (
          <p className="flex gap-1.5 text-xs text-rose-700">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> The buttons need the CRM's public https address. Set PUBLIC_APP_URL on the server.
          </p>
        )}

        <div>
          <p className="mb-1 text-xs font-semibold text-stone-700">Who can receive alerts</p>
          <ul className="space-y-1">
            {s.people.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-xs">
                <UserRound className="size-3.5 shrink-0 text-stone-400" />
                <span className="min-w-0 flex-1 truncate text-stone-700">{p.name} <span className="text-stone-400">· {p.role}</span></span>
                {p.has_whatsapp_number ? (
                  <span className="tabular-nums text-stone-500">{p.phone}</span>
                ) : (
                  <span className="font-semibold text-rose-600">No mobile number</span>
                )}
              </li>
            ))}
          </ul>
          {missing.length > 0 && (
            <Link to="/team" className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
              Add mobile numbers in Team <ExternalLink className="size-3" />
            </Link>
          )}
        </div>
      </div>

      <AlertPreview />
    </div>
  );
}

function AlertPreview() {
  return (
    <div className="rounded-xl bg-[#efeae2] p-3" aria-label="What the rep receives">
      <p className="mb-1.5 text-center text-[10.5px] font-semibold uppercase tracking-wide text-stone-500">What the rep receives</p>
      <div className="overflow-hidden rounded-lg bg-white text-[12.5px] leading-snug text-stone-800 shadow-sm">
        <div className="space-y-1 p-2.5">
          <p>New lead needs your attention.</p>
          <p>Name: <b>Ravi Kumar</b><br />Phone: <b>+91 98400 11111</b><br />Purpose: <b>2BHK in Velachery, budget 60L, wants a site visit</b></p>
          <p>Tap a button below to call them or open the chat.</p>
          <p className="text-[11px] text-stone-400">Sent by your CRM</p>
        </div>
        {[
          [Phone, "Call & follow up"],
          [MessageCircle, "Open chat in CRM"],
        ].map(([Icon, label]) => {
          const I = Icon as typeof Phone;
          return (
            <p key={label as string} className={cn("flex items-center justify-center gap-1.5 border-t border-stone-100 py-2 text-[12.5px] font-semibold text-sky-600")}>
              <I className="size-3.5" /> {label as string}
            </p>
          );
        })}
      </div>
    </div>
  );
}
