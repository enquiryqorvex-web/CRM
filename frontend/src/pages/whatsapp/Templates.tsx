import { useMemo, useState } from "react";
import { BadgePercent, Bell, FileText, KeyRound, Lightbulb, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { TemplateBubble, TemplateStatus, WA_WALL, WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import {
  LANGUAGES,
  useCreateWaTemplate,
  useDeleteWaTemplate,
  useSetWaTemplateActions,
  useSyncWaTemplates,
  useWaAccount,
  useWaFlows,
  useWaTemplates,
  type WaButton,
  type WaButtonAction,
  type WaCategory,
  type WaTemplate,
  type WaTemplateIn,
} from "@/lib/whatsapp";

/* Message templates: Meta must approve a template before it can open a chat (after the 24-hour
   window) or go out in a bulk campaign. Test mode approves instantly. */

const toName = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120);
const varNums = (body: string) => [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
const varCount = (body: string) => Math.max(0, ...varNums(body));

/* A quick reply button can also do something in the CRM when the customer taps it: start a chatbot flow
   (Flow Templates) or let the AI assistant answer. Meta only sees a plain quick reply. */
type BtnKind = "QUICK_REPLY" | "QR_FLOW" | "QR_AI" | "URL" | "PHONE_NUMBER";
const btnKind = (b: WaButton): BtnKind =>
  b.type === "QUICK_REPLY" ? (b.action === "flow" ? "QR_FLOW" : b.action === "ai" ? "QR_AI" : "QUICK_REPLY") : (b.type as BtnKind);
function fromKind(k: BtnKind): Partial<WaButton> {
  if (k === "QR_FLOW") return { type: "QUICK_REPLY", action: "flow" };
  if (k === "QR_AI") return { type: "QUICK_REPLY", action: "ai", start_flow: null };
  return { type: k, action: null, start_flow: null };
}

function FlowPicker({ value, onChange, disabled }: { value: number | null | undefined; onChange: (id: number | null) => void; disabled?: boolean }) {
  const flows = useWaFlows();
  return (
    <select className="input py-2" value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} aria-label="Flow to start">
      <option value="">{flows.isLoading ? "Loading flows…" : flows.data?.length ? "Choose a flow…" : "No flows yet: make one in Flow Templates"}</option>
      {flows.data?.map((fl) => (
        <option key={fl.id} value={fl.id}>
          {fl.name}{fl.status === "standby" ? " (standby)" : ""}
        </option>
      ))}
    </select>
  );
}

/** On a saved template: what each quick reply button does when tapped. Saves on change; no new Meta review. */
function ButtonActions({ t, canEdit }: { t: WaTemplate; canEdit: boolean }) {
  const save = useSetWaTemplateActions();
  const flows = useWaFlows();
  const [draft, setDraft] = useState<number | null>(null); // button waiting for its flow to be chosen
  const quick = t.buttons.map((b, i) => ({ b, i })).filter(({ b }) => b.type === "QUICK_REPLY");
  if (!quick.length) return null;

  async function change(i: number, action: WaButtonAction | null, start_flow: number | null) {
    if (action === "flow" && !start_flow) {
      setDraft(i);
      return;
    }
    setDraft(null);
    try {
      await save.mutateAsync({
        id: t.id,
        buttons: t.buttons.map((b, j) => (j === i ? { action, start_flow } : { action: b.action ?? null, start_flow: b.start_flow ?? null })),
      });
      toast.success("Button action saved");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="mt-3 space-y-1.5">
      <p className="text-xs font-semibold text-stone-600">When the customer taps</p>
      {quick.map(({ b, i }) => {
        const kind = draft === i ? "flow" : (b.action ?? "");
        const flowName = flows.data?.find((f) => f.id === b.start_flow)?.name;
        return (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs">
            <span className="truncate text-stone-700" title={b.text}>“{b.text}”</span>
            {canEdit ? (
              <select
                className="input py-1 text-xs"
                value={kind}
                disabled={save.isPending}
                onChange={(e) => change(i, (e.target.value || null) as WaButtonAction | null, null)}
                aria-label={`Action for ${b.text}`}
              >
                <option value="">Normal reply</option>
                <option value="flow">Start a flow</option>
                <option value="ai">AI reply</option>
              </select>
            ) : (
              <span className="text-stone-500">{b.action === "flow" ? `Flow: ${flowName ?? "?"}` : b.action === "ai" ? "AI reply" : "Normal reply"}</span>
            )}
            {canEdit && kind === "flow" && (
              <div className="col-span-2">
                <FlowPicker value={draft === i ? null : b.start_flow} disabled={save.isPending} onChange={(id) => id && change(i, "flow", id)} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

type Form = WaTemplateIn & { header: string; footer: string };
const EMPTY: Form = {
  name: "",
  language: "en",
  category: "MARKETING",
  header: "",
  body: "",
  footer: "",
  buttons: [],
  examples: [],
  otp_button_text: "Copy code",
  security_recommendation: true,
  code_expiration_minutes: 10,
};

/** What kind of template: Meta's three categories. */
type Kind = WaCategory;
const KINDS: { key: Kind; label: string; hint: string; icon: typeof Bell }[] = [
  { key: "MARKETING", label: "Marketing", hint: "Offers, follow-ups, announcements", icon: BadgePercent },
  { key: "UTILITY", label: "Utility", hint: "Reminders, updates on a booking or order", icon: Bell },
  { key: "AUTHENTICATION", label: "Authentication", hint: "One-time password (OTP) codes", icon: KeyRound },
];
const kindOf = (t: { category: WaCategory }): Kind => t.category;
const KIND_LABEL: Record<Kind, string> = { MARKETING: "Marketing", UTILITY: "Utility", AUTHENTICATION: "Authentication" };

function otpBody(f: Form) {
  return "{{1}} is your verification code." + (f.security_recommendation ? " For your security, do not share this code." : "");
}

const STARTERS: { title: string; hint: string; form: Form }[] = [
  {
    title: "Enquiry follow-up",
    hint: "Reply to a new enquiry",
    form: {
      ...EMPTY,
      name: "enquiry_followup",
      category: "MARKETING",
      body: "Hi {{1}}, thank you for your enquiry about {{2}}. Would you like a quick call to understand your needs? Reply YES and our team will call you.",
      examples: ["Ravi", "our 2 BHK flats"],
      footer: "Reply STOP to opt out",
      buttons: [{ type: "QUICK_REPLY", text: "YES, call me" }, { type: "QUICK_REPLY", text: "Not now" }],
    },
  },
  {
    title: "Visit / demo reminder",
    hint: "Confirm a booked meeting",
    form: {
      ...EMPTY,
      name: "visit_reminder",
      category: "UTILITY",
      body: "Hi {{1}}, this is a reminder of your {{2}} on {{3}}. Reply 1 to confirm or 2 to reschedule.",
      examples: ["Ravi", "site visit", "Saturday, 11 AM"],
      buttons: [{ type: "QUICK_REPLY", text: "1 - Confirm" }, { type: "QUICK_REPLY", text: "2 - Reschedule" }],
    },
  },
  {
    title: "Offer announcement",
    hint: "Share a real, current offer",
    form: {
      ...EMPTY,
      name: "offer_update",
      category: "MARKETING",
      header: "New update for you",
      body: "Hi {{1}}, we have a new offer on {{2}}: {{3}}. Reply to this message if you would like the details.",
      examples: ["Ravi", "home loans", "processing fee waived this month"],
      footer: "Reply STOP to opt out",
    },
  },
  {
    title: "Payment / document reminder",
    hint: "For existing customers",
    form: {
      ...EMPTY,
      name: "document_reminder",
      category: "UTILITY",
      body: "Hi {{1}}, a friendly reminder that {{2}} is pending for your {{3}}. Reply here if you need any help.",
      examples: ["Ravi", "the KYC document", "booking"],
    },
  },
];

function validate(f: Form, kind: Kind): string | null {
  if (!toName(f.name)) return "Give the template a name";
  if (kind === "AUTHENTICATION") return f.otp_button_text?.trim() ? null : "Give the copy button a label";
  if (!f.body.trim()) return "Write the message body";
  const nums = [...new Set(varNums(f.body))].sort((a, b) => a - b);
  const n = varCount(f.body);
  if (nums.length && nums.join(",") !== Array.from({ length: n }, (_, i) => i + 1).join(",")) return "Variables must be numbered in order: {{1}}, {{2}}, {{3}}…";
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(f.body)) return "Meta rejects templates that start or end with a variable. Add some words around it.";
  if (f.examples.slice(0, n).filter((e) => e.trim()).length < n) return `Add a sample value for each of the ${n} variable(s)`;
  for (const b of f.buttons) {
    if (!b.text.trim()) return "Every button needs text";
    if (b.type === "URL" && !/^https?:\/\//.test(b.url ?? "")) return "URL buttons need a link starting with https://";
    if (b.type === "PHONE_NUMBER" && !/^\+?\d{8,15}$/.test((b.phone ?? "").replace(/\s/g, ""))) return "Phone buttons need a number with country code";
    if (b.action === "flow" && !b.start_flow) return `Choose which flow the “${b.text.trim()}” button starts`;
  }
  return null;
}

function CreateTemplate({ open, onClose }: { open: boolean; onClose: () => void }) {
  const acc = useWaAccount();
  const create = useCreateWaTemplate();
  const [f, setF] = useState<Form>(EMPTY);
  const [kind, setKind] = useState<Kind>("MARKETING");
  const n = varCount(f.body);
  const auth = kind === "AUTHENTICATION";

  function pickKind(k: Kind) {
    setKind(k);
    set({ category: k });
  }
  const set = (p: Partial<Form>) => setF((s) => ({ ...s, ...p }));
  const quick = f.buttons.filter((b) => b.type === "QUICK_REPLY").length;
  const cta = f.buttons.length - quick;

  function addVar() {
    set({ body: `${f.body}${f.body && !f.body.endsWith(" ") ? " " : ""}{{${n + 1}}}` });
  }
  function setBtn(i: number, p: Partial<WaButton>) {
    set({ buttons: f.buttons.map((b, j) => (j === i ? { ...b, ...p } : b)) });
  }

  async function submit() {
    const err = validate(f, kind);
    if (err) return toast.error(err);
    try {
      const t = await create.mutateAsync({
        ...f,
        body: auth ? "" : f.body,
        category: auth ? "AUTHENTICATION" : f.category,
        name: toName(f.name),
        header: f.header.trim() || null,
        footer: f.footer.trim() || null,
        examples: f.examples.slice(0, n).map((e) => e.trim()),
        buttons: f.buttons.map((b) => ({ ...b, text: b.text.trim() })),
      });
      toast.success(t.status === "APPROVED" ? "Approved instantly (test mode)" : "Submitted to Meta for review", {
        description: t.status === "APPROVED" ? t.name : "Approval usually takes a few minutes to a day. Use Sync to refresh the status.",
      });
      setF(EMPTY);
      setKind("MARKETING");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New message template" width="max-w-5xl">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          <div>
            <p className="label flex items-center gap-1.5"><Lightbulb className="size-3.5 text-brand-600" /> Start from an idea</p>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {STARTERS.map((s) => (
                <button
                  key={s.title}
                  type="button"
                  onClick={() => {
                    setF({ ...s.form, buttons: s.form.buttons.map((b) => ({ ...b })), examples: [...s.form.examples] });
                    setKind(s.form.category);
                  }}
                  className="rounded-xl border border-stone-200 bg-white p-2.5 text-left transition hover:border-brand-300 hover:bg-brand-50/40"
                >
                  <span className="block text-xs font-semibold text-stone-800">{s.title}</span>
                  <span className="block text-[11px] text-stone-500">{s.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Template type</p>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4" role="radiogroup" aria-label="Template type">
              {KINDS.map((k) => (
                <button
                  key={k.key}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.key}
                  onClick={() => pickKind(k.key)}
                  className={cn(
                    "min-w-0 rounded-xl border p-2.5 text-left transition",
                    kind === k.key ? "border-brand-500 bg-brand-50/60 ring-2 ring-brand-100" : "border-stone-200 bg-white hover:border-stone-300",
                  )}
                >
                  <k.icon className={cn("size-4", kind === k.key ? "text-brand-600" : "text-stone-400")} />
                  <span className="mt-1 block text-xs font-semibold text-stone-800">{k.label}</span>
                  <span className="block text-[11px] leading-tight text-stone-500">{k.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="t-name">Template name</label>
              <input id="t-name" className="input" value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Enquiry follow-up" />
              {f.name && <p className="mt-1 text-xs text-stone-500">Saved as <code className="rounded bg-stone-100 px-1">{toName(f.name) || "—"}</code></p>}
            </div>
              <div className="flex items-end">
                <p className="text-xs text-stone-500">
                  {kind === "MARKETING"
                    ? "Offers, follow-ups, announcements. Needs the customer's opt-in."
                    : kind === "UTILITY"
                      ? "Reminders and updates about something the customer already asked for. No promotions."
                      : "Meta writes the OTP message itself. You choose the button and expiry; the code is sent from your app through the API."}
                </p>
              </div>
            <div>
              <label className="label" htmlFor="t-lang">Language</label>
              <select id="t-lang" className="input" value={f.language} onChange={(e) => set({ language: e.target.value })}>
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>{l.label}</option>
                ))}
              </select>
            </div>
          </div>

          {auth ? (
            <div className="space-y-4 rounded-xl border border-stone-200 bg-stone-50/60 p-4">
              <div>
                <label className="label" htmlFor="t-otp-btn">Copy-code button text</label>
                <input id="t-otp-btn" className="input bg-white" maxLength={25} value={f.otp_button_text ?? ""} onChange={(e) => set({ otp_button_text: e.target.value })} />
              </div>
              <label className="flex items-center gap-2 text-sm text-stone-700">
                <input type="checkbox" className="size-4 accent-brand-600" checked={!!f.security_recommendation} onChange={(e) => set({ security_recommendation: e.target.checked })} />
                Add "For your security, do not share this code."
              </label>
              <div>
                <label className="label" htmlFor="t-exp">Code expires after (minutes)</label>
                <input
                  id="t-exp"
                  type="number"
                  min={1}
                  max={90}
                  className="input w-32 bg-white"
                  value={f.code_expiration_minutes ?? ""}
                  onChange={(e) => set({ code_expiration_minutes: e.target.value ? Math.min(90, Math.max(1, Number(e.target.value))) : null })}
                />
                <p className="mt-1 text-xs text-stone-500">Leave empty for no expiry line.</p>
              </div>
            </div>
          ) : (
            <>
          <div>
            <label className="label" htmlFor="t-head">Header <span className="font-normal text-stone-400">(optional)</span></label>
            <input id="t-head" className="input" value={f.header} maxLength={60} onChange={(e) => set({ header: e.target.value })} placeholder="Bold first line" />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="label mb-0" htmlFor="t-body">Message</label>
              <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={addVar}>
                + Add variable {`{{${n + 1}}}`}
              </button>
            </div>
            <textarea
              id="t-body"
              rows={5}
              className="input resize-y"
              maxLength={1024}
              value={f.body}
              onChange={(e) => set({ body: e.target.value })}
              placeholder="Hi {{1}}, thank you for your enquiry about {{2}}…"
            />
            <p className="mt-1 text-right text-[11px] text-stone-400">{f.body.length}/1024</p>
          </div>

          {n > 0 && (
            <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-3">
              <p className="label">Sample values (Meta reviews these)</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {Array.from({ length: n }, (_, i) => (
                  <div key={i} className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 rounded bg-brand-100 px-1.5 py-0.5 text-xs font-semibold text-brand-800">{`{{${i + 1}}}`}</span>
                    <input
                      className="input bg-white py-2"
                      value={f.examples[i] ?? ""}
                      onChange={(e) => {
                        const ex = [...f.examples];
                        ex[i] = e.target.value;
                        set({ examples: ex });
                      }}
                      placeholder={i === 0 ? "Ravi" : "sample"}
                      aria-label={`Sample for variable ${i + 1}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="label mb-0" htmlFor="t-foot">Footer <span className="font-normal text-stone-400">(optional)</span></label>
              {f.category === "MARKETING" && !f.footer && (
                <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => set({ footer: "Reply STOP to opt out" })}>
                  Use "Reply STOP to opt out"
                </button>
              )}
            </div>
            <input id="t-foot" className="input" value={f.footer} maxLength={60} onChange={(e) => set({ footer: e.target.value })} />
          </div>

          <div>
            <p className="label">Buttons <span className="font-normal text-stone-400">(up to 3 quick replies, or 2 link/call buttons)</span></p>
            <p className="-mt-1 mb-2 text-xs text-stone-500">
              “Start a flow” and “AI reply” are quick replies too: when the customer taps one, the chosen chatbot flow starts or the AI assistant answers.
            </p>
            <div className="space-y-2">
              {f.buttons.map((b, i) => (
                <div key={i} className="grid gap-2 rounded-xl border border-stone-200 p-2.5 sm:grid-cols-[130px_1fr_1fr_auto] sm:items-center">
                  <select className="input py-2" value={btnKind(b)} onChange={(e) => setBtn(i, fromKind(e.target.value as BtnKind))} aria-label="Button type">
                    <option value="QUICK_REPLY">Quick reply</option>
                    <option value="QR_FLOW">Start a flow</option>
                    <option value="QR_AI">AI reply</option>
                    <option value="URL">Open link</option>
                    <option value="PHONE_NUMBER">Call number</option>
                  </select>
                  <input className="input py-2" maxLength={25} value={b.text} onChange={(e) => setBtn(i, { text: e.target.value })} placeholder="Button text" aria-label="Button text" />
                  {b.type === "URL" ? (
                    <input className="input py-2" value={b.url ?? ""} onChange={(e) => setBtn(i, { url: e.target.value })} placeholder="https://…" aria-label="Link" />
                  ) : b.type === "PHONE_NUMBER" ? (
                    <input className="input py-2" value={b.phone ?? ""} onChange={(e) => setBtn(i, { phone: e.target.value })} placeholder="+919840012345" aria-label="Phone" />
                  ) : b.action === "flow" ? (
                    <FlowPicker value={b.start_flow} onChange={(id) => setBtn(i, { start_flow: id })} />
                  ) : b.action === "ai" ? (
                    <span className="text-xs text-stone-500">AI assistant answers the tap</span>
                  ) : (
                    <span className="hidden sm:block" />
                  )}
                  <button type="button" className="btn-ghost justify-self-end px-2 text-rose-600" onClick={() => set({ buttons: f.buttons.filter((_, j) => j !== i) })} title="Remove button">
                    <X className="size-4" />
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-outline py-2 text-xs" disabled={quick >= 3 || cta > 0} onClick={() => set({ buttons: [...f.buttons, { type: "QUICK_REPLY", text: "" }] })}>
                  <Plus className="size-3.5" /> Quick reply
                </button>
                <button type="button" className="btn-outline py-2 text-xs" disabled={cta >= 2 || quick > 0} onClick={() => set({ buttons: [...f.buttons, { type: "URL", text: "", url: "" }] })}>
                  <Plus className="size-3.5" /> Link / call button
                </button>
              </div>
            </div>
          </div>
            </>
          )}
        </div>

        <div className="min-w-0">
          <p className="label">Preview on the customer's phone</p>
          <div className={cn("rounded-2xl p-4 lg:sticky lg:top-0", WA_WALL)}>
            {auth ? (
              <TemplateBubble
                body={otpBody(f)}
                footer={f.code_expiration_minutes ? `This code expires in ${f.code_expiration_minutes} minutes.` : null}
                buttons={[{ type: "OTP", text: f.otp_button_text || "Copy code" }]}
                params={["123456"]}
              />
            ) : (
              <TemplateBubble header={f.header} body={f.body} footer={f.footer} buttons={f.buttons} params={f.examples} />
            )}
          </div>
          <p className="mt-3 text-xs text-stone-500">
            {acc.data?.mode === "live"
              ? "Meta reviews every template. Clear, honest wording without pressure gets approved faster."
              : "Test mode: the template is approved instantly so you can try it. Real templates need Meta's approval."}
          </p>
        </div>
      </div>

      <div className="mt-6 flex justify-end gap-2 border-t border-stone-100 pt-4">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" onClick={submit} disabled={create.isPending}>
          {create.isPending && <Spinner className="size-4 text-white" />}
          {acc.data?.mode === "live" ? "Submit for approval" : "Create template"}
        </button>
      </div>
    </Modal>
  );
}

function TemplateCard({ t, canDelete }: { t: WaTemplate; canDelete: boolean }) {
  const del = useDeleteWaTemplate();
  const lang = LANGUAGES.find((l) => l.code === t.language)?.label ?? t.language;
  async function remove() {
    if (!confirm(`Delete template ${t.name}? It is also deleted from Meta.`)) return;
    try {
      await del.mutateAsync(t.id);
      toast.success("Template deleted");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <div className="card flex min-w-0 flex-col p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-stone-900" title={t.name}>{t.name}</p>
          <p className="text-xs text-stone-500">
            {lang} · {KIND_LABEL[kindOf(t)] ?? t.category} · {t.variables} variable{t.variables === 1 ? "" : "s"}
          </p>
        </div>
        <TemplateStatus status={t.status} />
      </div>
      {t.reason && <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700">Rejected: {t.reason}</p>}
      <div className={cn("mt-3 flex-1 rounded-xl p-3", WA_WALL)}>
        <TemplateBubble header={t.header} body={t.body} footer={t.footer} buttons={t.buttons} params={t.examples} />
      </div>
      <ButtonActions t={t} canEdit={canDelete} />
      <div className="mt-3 flex items-center justify-between text-xs text-stone-400">
        <span>Updated {relTime(t.updated_at)}</span>
        {canDelete && (
          <button className="btn-ghost px-2 py-1 text-rose-600 hover:bg-rose-50" onClick={remove} disabled={del.isPending} title="Delete template">
            <Trash2 className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}

export default function WaTemplatesPage() {
  const { isManager } = useAuth();
  const acc = useWaAccount();
  const q = useWaTemplates();
  const sync = useSyncWaTemplates();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "APPROVED" | "PENDING" | "REJECTED">("all");
  const [type, setType] = useState<"all" | Kind>("all");
  const live = acc.data?.mode === "live";
  const byType = useMemo(() => (q.data ?? []).filter((t) => type === "all" || kindOf(t) === type), [q.data, type]);
  const rows = useMemo(() => byType.filter((t) => filter === "all" || t.status === filter), [byType, filter]);

  async function doSync() {
    try {
      const d = await sync.mutateAsync();
      toast.success(`${d.length} templates synced from Meta`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Message Templates"
        subtitle="Meta must approve a template before you can use it to start a chat (after 24 hours of silence) or in a bulk campaign."
        actions={
          <>
            {isManager && (
              <button className="btn-outline" onClick={doSync} disabled={!live || sync.isPending} title={live ? "Pull templates and approval status from Meta" : "Available once WhatsApp is live"}>
                {sync.isPending ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />} Sync from Meta
              </button>
            )}
            {isManager && (
              <button className="btn-primary" onClick={() => setOpen(true)}>
                <Plus className="size-4" /> New template
              </button>
            )}
          </>
        }
      />
      <WaModeBanner />

      <div className="mb-3 flex gap-1 overflow-x-auto rounded-xl bg-stone-100 p-1 [scrollbar-width:none] sm:w-fit" role="tablist" aria-label="Template type">
        {(["all", ...KINDS.map((k) => k.key)] as const).map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={type === k}
            onClick={() => setType(k)}
            className={cn("shrink-0 rounded-lg px-3 py-1.5 text-sm font-semibold transition", type === k ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
          >
            {k === "all" ? "All types" : KIND_LABEL[k]}
            <span className="ml-1 text-xs opacity-60">{(q.data ?? []).filter((t) => k === "all" || kindOf(t) === k).length}</span>
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {(["all", "APPROVED", "PENDING", "REJECTED"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setFilter(k)}
            className={cn("chip", filter === k ? "border-transparent bg-qorvex text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-300")}
          >
            {k === "all" ? "All" : k === "PENDING" ? "In review" : k.charAt(0) + k.slice(1).toLowerCase()}
            <span className="opacity-60">{byType.filter((t) => k === "all" || t.status === k).length}</span>
          </button>
        ))}
      </div>

      {q.isLoading ? (
        <PageLoader />
      ) : rows.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<FileText className="size-6" />}
            title={q.data?.length ? "No templates in this view" : "No templates yet"}
            hint={isManager ? "Create your first template: an enquiry follow-up or a visit reminder is a good start." : "Ask your manager to create templates."}
            action={isManager && !q.data?.length ? <button className="btn-primary" onClick={() => setOpen(true)}><Plus className="size-4" /> New template</button> : undefined}
          />
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((t) => (
            <TemplateCard key={t.id} t={t} canDelete={isManager} />
          ))}
        </div>
      )}

      {isManager && <CreateTemplate open={open} onClose={() => setOpen(false)} />}
    </div>
  );
}
