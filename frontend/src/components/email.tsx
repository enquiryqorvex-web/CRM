/* Shared email UI: live preview frame, variable chips, and the "email this lead" composer. */
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link } from "react-router";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { Modal, Spinner } from "@/components/ui";
import { api, errorMessage, type Lead } from "@/lib/api";
import { CATEGORY_LABEL, previewEmail, useEmailMutation, useEmailTemplates, type EmailLog } from "@/lib/email";

/** Rendered email in a sandboxed frame (no scripts), refreshed as you type. */
export function EmailPreview({ subject, body, leadId, className }: { subject: string; body: string; leadId?: number; className?: string }) {
  const [out, setOut] = useState<{ subject: string; html: string; sample: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      previewEmail({ subject, body, lead_id: leadId }).then((r) => live && setOut(r), () => {});
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [subject, body, leadId]);
  return (
    <div className={className}>
      <div className="rounded-t-xl border border-b-0 border-stone-200 bg-stone-50 px-4 py-2 text-xs text-stone-500">
        <span className="font-semibold text-stone-700">Subject:</span> {out?.subject ?? "…"}
        {out?.sample && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">sample data</span>}
      </div>
      <iframe title="Email preview" sandbox="" srcDoc={out?.html ?? ""} className="h-[420px] w-full rounded-b-xl border border-stone-200 bg-white" />
    </div>
  );
}

/** Click a chip to insert {{tag}} at the cursor of the given textarea / input. */
export function VariableChips({
  vars,
  target,
  onInsert,
}: {
  vars: { tag: string; label: string }[];
  target: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  onInsert: (next: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {vars.map((v) => (
        <button
          key={v.tag}
          type="button"
          title={`{{${v.tag}}}`}
          className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:border-brand-300 hover:text-brand-700"
          onClick={() => {
            const el = target.current;
            const tag = `{{${v.tag}}}`;
            if (!el) return;
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? start;
            onInsert(el.value.slice(0, start) + tag + el.value.slice(end));
            requestAnimationFrame(() => {
              el.focus();
              el.setSelectionRange(start + tag.length, start + tag.length);
            });
          }}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

export function ComposeEmail({ lead, open, onClose }: { lead: Lead; open: boolean; onClose: () => void }) {
  const templates = useEmailTemplates();
  const usable = (templates.data ?? []).filter((t) => t.enabled);
  const [key, setKey] = useState("");
  const [to, setTo] = useState(lead.email ?? "");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const send = useEmailMutation(
    async (b: object) => (await api.post<EmailLog>(`/api/leads/${lead.id}/email`, b)).data,
    [["activities", lead.id], ["lead", lead.id]],
  );

  useEffect(() => {
    if (open) {
      setTo(lead.email ?? "");
      setCc("");
    }
  }, [open, lead.email]);

  const pick = (k: string) => {
    setKey(k);
    const t = usable.find((x) => x.key === k);
    if (t) {
      setSubject(t.subject);
      setBody(t.body);
    }
  };
  const vars = usable.find((t) => t.key === key)?.variables ?? usable[0]?.variables ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate(
      { template_key: key || undefined, to, cc: cc || undefined, subject, body },
      {
        onSuccess: () => {
          toast.success(`Email sent to ${to}`);
          onClose();
          setKey("");
          setSubject("");
          setBody("");
        },
        onError: (err) => toast.error(errorMessage(err, "Could not send")),
      },
    );
  };

  const groups = Object.entries(CATEGORY_LABEL)
    .map(([c, label]) => [label, usable.filter((t) => t.category === c && c !== "invoice" && c !== "agreement")] as const)
    .filter(([, list]) => list.length);

  return (
    <Modal open={open} onClose={onClose} title={`Email ${lead.name}`} width="max-w-5xl">
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-3">
          <div>
            <label className="label" htmlFor="em-tpl">Template</label>
            <select id="em-tpl" className="input" value={key} onChange={(e) => pick(e.target.value)}>
              <option value="">Blank email</option>
              {groups.map(([label, list]) => (
                <optgroup key={label} label={label}>
                  {list.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="em-to">To</label>
              <input id="em-to" className="input" required value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="em-cc">Cc</label>
              <input id="em-cc" className="input" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="optional" />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="em-sub">Subject</label>
            <input id="em-sub" className="input" required maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="em-body">Message</label>
            <textarea id="em-body" ref={bodyRef} className="input min-h-56 font-[inherit]" required value={body} onChange={(e) => setBody(e.target.value)}
              placeholder={"Hi {{lead.first_name}},\n\nLeave a blank line between paragraphs."} />
          </div>
          <VariableChips vars={vars} target={bodyRef} onInsert={setBody} />
          <div className="flex items-center justify-between pt-1">
            <Link to="/email" className="text-xs font-semibold text-stone-500 hover:text-stone-800">Manage templates →</Link>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button className="btn-primary" disabled={send.isPending || !subject.trim() || !body.trim()}>
                {send.isPending ? <Spinner className="size-4" /> : <Send className="size-4" />} Send
              </button>
            </div>
          </div>
        </div>
        <EmailPreview subject={subject} body={body} leadId={lead.id} />
      </form>
    </Modal>
  );
}
