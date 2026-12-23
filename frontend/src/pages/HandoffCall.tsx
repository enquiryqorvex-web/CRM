/* Public page behind the "Call & follow up" button of the WhatsApp lead alert. No login: the private link is the key
   (valid 7 days). The rep calls the customer from here, then logs how the call went and the next follow-up. */
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { CalendarClock, CheckCircle2, Loader2, MessageCircle, Phone, XCircle } from "lucide-react";
import { cn } from "@/lib/format";

interface View {
  expired: boolean;
  company: string;
  name: string;
  phone: string;
  tel: string;
  purpose: string | null;
  reason_label: string;
  source: string | null;
  alerted: string | null;
  conversation_id: number;
  lead_id: number | null;
  outcome: string | null;
  done_at: string | null;
  created_at: string;
}

const BASE = import.meta.env.VITE_API_URL ?? "";
const OUTCOMES: [string, string][] = [
  ["connected", "Connected"],
  ["no_answer", "No answer"],
  ["busy", "Busy"],
  ["callback", "Call back later"],
  ["not_interested", "Not interested"],
  ["wrong_number", "Wrong number"],
];
const label = (o: string) => OUTCOMES.find(([k]) => k === o)?.[1] ?? o;

async function detail(r: Response) {
  try {
    const j = await r.json();
    if (typeof j.detail === "string") return j.detail;
  } catch {
    /* not JSON */
  }
  return `Something went wrong (${r.status})`;
}

function tomorrowAt10() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`;
}

export default function HandoffCallPage() {
  const { token = "" } = useParams();
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [outcome, setOutcome] = useState("connected");
  const [note, setNote] = useState("");
  const [follow, setFollow] = useState(tomorrowAt10());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch(`${BASE}/api/whatsapp/h/${encodeURIComponent(token)}`).then(
      async (r) => (r.ok ? setV(await r.json()) : setErr(await detail(r))),
      () => setErr("Couldn't reach the CRM. Check your internet connection."),
    );
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await fetch(`${BASE}/api/whatsapp/h/${encodeURIComponent(token)}/log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome, note: note.trim() || null, followup_at: follow ? new Date(follow).toISOString() : null }),
      });
      if (r.ok) setV(await r.json());
      else setErr(await detail(r));
    } catch {
      setErr("Couldn't save. Check your internet connection.");
    } finally {
      setSaving(false);
    }
  }

  if (err && !v)
    return (
      <Shell>
        <div className="text-center">
          <XCircle className="mx-auto size-10 text-rose-500" />
          <p className="mt-3 font-semibold text-stone-800">{err}</p>
          <Link to="/" className="btn-outline mt-4 inline-flex">Open the CRM</Link>
        </div>
      </Shell>
    );
  if (!v)
    return (
      <Shell>
        <Loader2 className="mx-auto size-8 animate-spin text-brand-500" />
      </Shell>
    );

  return (
    <Shell company={v.company}>
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-600">Lead needs you · {v.reason_label}</p>
      <h1 className="mt-1 text-2xl font-bold text-stone-900">{v.name}</h1>
      <p className="mt-0.5 tabular-nums text-stone-600">{v.phone}</p>
      {v.purpose && <p className="mt-3 rounded-xl bg-stone-50 p-3 text-sm text-stone-700"><span className="font-semibold">Purpose:</span> {v.purpose}</p>}
      <p className="mt-2 text-xs text-stone-500">Source: {v.source ?? "WhatsApp"}{v.alerted ? ` · Alert to ${v.alerted}` : ""}</p>

      <div className="mt-5 grid grid-cols-2 gap-2">
        <a href={`tel:${v.tel}`} className="btn-primary justify-center py-3 text-base">
          <Phone className="size-5" /> Call now
        </a>
        <Link to={`/whatsapp?c=${v.conversation_id}`} className="btn-outline justify-center py-3 text-base">
          <MessageCircle className="size-5" /> Open chat
        </Link>
      </div>

      <div className="mt-6 border-t border-stone-100 pt-5">
        {v.outcome ? (
          <div className="flex items-start gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
            <span>Call logged: <b>{label(v.outcome)}</b>. It's on the lead's timeline in the CRM.</span>
          </div>
        ) : v.expired ? (
          <p className="text-sm text-stone-500">This link has expired. Open the chat in the CRM to log the call.</p>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-sm font-semibold text-stone-800">After the call, how did it go?</p>
            <div className="grid grid-cols-2 gap-2">
              {OUTCOMES.map(([k, l]) => (
                <button key={k} type="button" onClick={() => setOutcome(k)}
                  className={cn("rounded-xl border px-3 py-2 text-sm font-semibold", outcome === k ? "border-brand-500 bg-brand-50 text-brand-800" : "border-stone-200 text-stone-600")}>
                  {l}
                </button>
              ))}
            </div>
            <textarea className="input resize-none" rows={2} maxLength={1000} placeholder="Note (optional): what they said, what you promised"
              value={note} onChange={(e) => setNote(e.target.value)} />
            <div>
              <label className="label flex items-center gap-1.5" htmlFor="follow"><CalendarClock className="size-4" /> Next follow-up</label>
              <input id="follow" type="datetime-local" className="input" value={follow} onChange={(e) => setFollow(e.target.value)} />
            </div>
            {err && <p className="text-sm text-rose-600">{err}</p>}
            <button className="btn-primary w-full justify-center py-2.5" disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />} Save call
            </button>
          </form>
        )}
      </div>
    </Shell>
  );
}

function Shell({ children, company }: { children: React.ReactNode; company?: string }) {
  return (
    <div className="min-h-dvh bg-stone-100 px-4 py-8">
      <div className="mx-auto max-w-md">
        {company && <p className="mb-3 text-center text-sm font-semibold text-stone-500">{company}</p>}
        <div className="rounded-2xl bg-white p-5 shadow-sm">{children}</div>
      </div>
    </div>
  );
}
