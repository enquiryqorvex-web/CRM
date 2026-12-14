import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, CheckCircle2, ClipboardCopy, Download, FileText, Phone, ScanText, UploadCloud, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Spinner } from "@/components/ui";
import { WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/format";
import { downloadWaExport, useWaImportContacts, useWaParse, type WaParsedContact } from "@/lib/whatsapp";

/** Mirror of backend wa_digits for Indian numbers (+ international with a leading +). Returns +<digits> or null. */
function cleanNumber(raw: string): string | null {
  let s = raw.trim().replace(/[^\d+]/g, "");
  if (s.endsWith(".0")) s = s.slice(0, -2);
  const d = s.replace(/^\+/, "");
  if (d.length === 10 && /^[6-9]/.test(d)) return "+91" + d;
  if (d.length === 11 && d.startsWith("0") && /^[6-9]/.test(d[1])) return "+91" + d.slice(1);
  if (d.length === 12 && d.startsWith("91") && /^[6-9]/.test(d[2])) return "+" + d;
  if (s.startsWith("+") && d.length >= 8 && d.length <= 15) return "+" + d;
  return null;
}

const fmt = (p: string) => (p.startsWith("+91") && p.length === 13 ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p);

function copy(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(
    () => toast.success(what),
    () => toast.error("Couldn't copy"),
  );
}

function ImportBar({ count, onImport, busy }: { count: number; onImport: (source: string, me: boolean) => void; busy: boolean }) {
  const { isManager } = useAuth();
  const [source, setSource] = useState("WhatsApp");
  const [me, setMe] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-stone-50 p-3 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1">
        <label className="label">Lead source</label>
        <input className="input bg-white" value={source} maxLength={100} onChange={(e) => setSource(e.target.value)} />
      </div>
      {isManager && (
        <label className="flex shrink-0 items-center gap-2 pb-2.5 text-sm text-stone-700">
          <input type="checkbox" className="size-4 accent-brand-600" checked={me} onChange={(e) => setMe(e.target.checked)} /> Assign to me
        </label>
      )}
      <button className="btn-jade shrink-0" disabled={!count || busy} onClick={() => onImport(source, me)}>
        {busy ? <Spinner className="size-4 text-white" /> : <UserPlus className="size-4" />} Create {count} lead{count === 1 ? "" : "s"}
      </button>
    </div>
  );
}

function ResultNote({ r }: { r: { created: number; duplicates: number; invalid: number } | null }) {
  if (!r) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
      <CheckCircle2 className="size-4" /> <b>{r.created} created</b>
      <span>{r.duplicates} already leads</span>
      <span>{r.invalid} invalid</span>
      <Link to="/leads?source=WhatsApp" className="ml-auto font-semibold underline underline-offset-2">View leads</Link>
    </p>
  );
}

function ChatExportCard() {
  const parse = useWaParse();
  const imp = useWaImportContacts();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [paste, setPaste] = useState("");
  const [rows, setRows] = useState<WaParsedContact[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<{ created: number; duplicates: number; invalid: number } | null>(null);

  async function run(arg: { file?: File; text?: string }) {
    if (arg.file && !/\.(txt|csv)$/i.test(arg.file.name)) {
      toast.error("Upload the .txt file from WhatsApp's Export chat");
      return;
    }
    try {
      const r = await parse.mutateAsync(arg);
      setRows(r.contacts);
      setSel(new Set(r.contacts.filter((c) => !c.existing_lead_id).map((c) => c.phone)));
      setResult(null);
      if (!r.contacts.length) toast.info(`No phone numbers found in ${r.lines} lines`);
    } catch (e) {
      toast.error(errorMessage(e, "Couldn't read that"));
    }
  }

  async function doImport(source: string, me: boolean) {
    if (!rows) return;
    try {
      const r = await imp.mutateAsync({
        contacts: rows.filter((c) => sel.has(c.phone)).map((c) => ({ name: c.name, phone: c.phone, note: c.sample })),
        source,
        assign_to_me: me,
      });
      setResult(r);
      toast.success(`${r.created} leads created`);
    } catch (e) {
      toast.error(errorMessage(e, "Import failed"));
    }
  }

  const all = rows?.filter((c) => !c.existing_lead_id) ?? [];
  return (
    <div className="card p-5 md:col-span-2">
      <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
        <Users className="size-4 text-brand-600" /> Extract contacts from a WhatsApp chat export
      </h3>
      <p className="mt-1 text-sm text-stone-500">
        On your phone: open the chat or group → <b>⋮ More</b> → <b>Export chat</b> → <b>Without media</b>, and save the .txt file. Works for groups too: every member who wrote, and every number
        mentioned, is picked up.
      </p>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files[0];
            if (f) run({ file: f });
          }}
          onClick={() => input.current?.click()}
          className={cn(
            "flex min-h-40 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-6 text-center transition",
            drag ? "border-brand-400 bg-brand-50" : "border-stone-200 hover:border-brand-300 hover:bg-stone-50",
          )}
        >
          <input
            ref={input}
            type="file"
            accept=".txt,.csv,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) run({ file: f });
              e.target.value = "";
            }}
          />
          {parse.isPending ? <Spinner className="size-8" /> : <UploadCloud className="size-8 text-brand-500" />}
          <p className="mt-2 text-sm font-semibold text-stone-800">Drop the chat .txt here, or click</p>
          <p className="text-xs text-stone-500">Up to 5 MB</p>
        </div>
        <div className="flex flex-col">
          <label className="label" htmlFor="paste">…or paste any text with numbers</label>
          <textarea
            id="paste"
            rows={5}
            className="input flex-1 resize-none font-mono text-[13px]"
            placeholder={"Suresh - 98400 12345\nMeena: +91 98400-55555\nAnything else with numbers…"}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button className="btn-outline mt-2 self-end" disabled={!paste.trim() || parse.isPending} onClick={() => run({ text: paste })}>
            <FileText className="size-4" /> Find contacts
          </button>
        </div>
      </div>

      {rows && rows.length > 0 && (
        <div className="mt-5 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <b className="text-stone-800">{rows.length} contacts found</b>
            <span className="text-stone-500">· {rows.length - all.length} already leads</span>
            <button className="ml-auto text-xs font-semibold text-brand-700 hover:underline" onClick={() => setSel(new Set(all.map((c) => c.phone)))}>
              Select all new
            </button>
            <button className="text-xs font-semibold text-stone-500 hover:underline" onClick={() => setSel(new Set())}>
              Clear
            </button>
          </div>
          <div className="max-h-[420px] overflow-auto rounded-xl border border-stone-200">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="sticky top-0 bg-stone-50 text-xs text-stone-500">
                <tr>
                  <th className="w-10 px-3 py-2" />
                  <th className="px-3 py-2 font-semibold">Name</th>
                  <th className="px-3 py-2 font-semibold">Phone</th>
                  <th className="px-3 py-2 font-semibold">Msgs</th>
                  <th className="px-3 py-2 font-semibold">First / last seen</th>
                  <th className="px-3 py-2 font-semibold">Sample</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {rows.map((c, i) => (
                  <tr key={c.phone} className={cn(c.existing_lead_id && "bg-stone-50/60 text-stone-400")}>
                    <td className="px-3 py-1.5">
                      <input
                        type="checkbox"
                        className="size-4 accent-brand-600"
                        disabled={!!c.existing_lead_id}
                        checked={sel.has(c.phone)}
                        aria-label={`Select ${c.phone}`}
                        onChange={(e) => {
                          const n = new Set(sel);
                          if (e.target.checked) n.add(c.phone);
                          else n.delete(c.phone);
                          setSel(n);
                        }}
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      {c.existing_lead_id ? (
                        <Link to={`/leads/${c.existing_lead_id}`} className="font-semibold text-brand-700 hover:underline">
                          Already a lead
                        </Link>
                      ) : (
                        <input
                          className="w-full min-w-36 rounded-lg border border-transparent bg-transparent px-2 py-1 hover:border-stone-200 focus:border-brand-400 focus:bg-white focus:outline-none"
                          placeholder="Add name"
                          value={c.name ?? ""}
                          onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
                        />
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{fmt(c.phone)}</td>
                    <td className="px-3 py-1.5 tabular-nums">{c.messages || "—"}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-xs">{c.first_seen ? `${c.first_seen}${c.last_seen && c.last_seen !== c.first_seen ? ` → ${c.last_seen}` : ""}` : "—"}</td>
                    <td className="max-w-64 truncate px-3 py-1.5 text-xs text-stone-500" title={c.sample ?? ""}>{c.sample ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ImportBar count={sel.size} busy={imp.isPending} onImport={doImport} />
          <ResultNote r={result} />
        </div>
      )}
    </div>
  );
}

function CleanerCard() {
  const imp = useWaImportContacts();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ created: number; duplicates: number; invalid: number } | null>(null);
  const { good, bad, dups } = useMemo(() => {
    const tokens = text
      .split(/[\n,;]+/)
      .flatMap((l) => l.match(/\+?\d[\d\s().-]{6,}\d/g) ?? (l.trim() ? [l.trim()] : []))
      .map((t) => t.trim())
      .filter(Boolean);
    const seen = new Set<string>();
    const good: string[] = [];
    const bad: string[] = [];
    let dups = 0;
    for (const t of tokens) {
      const n = cleanNumber(t);
      if (!n) bad.push(t);
      else if (seen.has(n)) dups++;
      else {
        seen.add(n);
        good.push(n);
      }
    }
    return { good, bad, dups };
  }, [text]);

  async function doImport(source: string, me: boolean) {
    try {
      const r = await imp.mutateAsync({ contacts: good.map((p) => ({ phone: p })), source, assign_to_me: me });
      setResult(r);
      toast.success(`${r.created} leads created`);
    } catch (e) {
      toast.error(errorMessage(e, "Import failed"));
    }
  }

  return (
    <div className="card p-5 md:col-span-2">
      <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
        <Phone className="size-4 text-brand-600" /> Number cleaner
      </h3>
      <p className="mt-1 text-sm text-stone-500">Paste numbers in any format. We convert them to +91, remove duplicates and list the ones that look wrong.</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <textarea
          rows={8}
          className="input resize-y font-mono text-[13px]"
          placeholder={"98400 12345\n098400-12346\n+91 (984) 001 2347, 919840012348\n12345"}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
        />
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700">{good.length} valid</span>
            <span className="rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-700">{dups} duplicates removed</span>
            <span className="rounded-full bg-rose-50 px-2.5 py-1 font-bold text-rose-700">{bad.length} invalid</span>
            <button className="ml-auto inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline disabled:opacity-40" disabled={!good.length} onClick={() => copy(good.join("\n"), `${good.length} numbers copied`)}>
              <ClipboardCopy className="size-3.5" /> Copy clean list
            </button>
          </div>
          <div className="max-h-44 overflow-auto rounded-xl border border-stone-200 bg-stone-50 p-3 font-mono text-[12.5px] text-stone-700">
            {good.length ? good.map((g) => <div key={g}>{g}</div>) : <span className="text-stone-400">Clean numbers appear here</span>}
          </div>
          {bad.length > 0 && (
            <p className="break-all text-xs text-rose-600">
              <b>Invalid:</b> {bad.slice(0, 30).join(", ")}
              {bad.length > 30 && ` +${bad.length - 30} more`}
            </p>
          )}
        </div>
      </div>
      {good.length > 0 && (
        <div className="mt-4 space-y-3">
          <ImportBar count={good.length} busy={imp.isPending} onImport={doImport} />
          <ResultNote r={result} />
        </div>
      )}
    </div>
  );
}

export default function WaToolsPage() {
  const { isManager } = useAuth();
  const [busy, setBusy] = useState<"" | "contacts" | "messages">("");
  async function exp(kind: "contacts" | "messages") {
    setBusy(kind);
    try {
      await downloadWaExport(kind);
    } catch (e) {
      toast.error(errorMessage(e, "Download failed"));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="animate-fade-in">
      <PageHeader title="Contact Tools" subtitle="Turn WhatsApp chats and number lists into clean CRM leads, and export your WhatsApp data." />
      <WaModeBanner />
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <ChatExportCard />

        <div className="card flex flex-col p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
            <ScanText className="size-4 text-brand-600" /> AI extract from a chat
          </h3>
          <p className="mt-1 flex-1 text-sm text-stone-500">
            Open any chat in the Inbox and click <b>Extract with AI</b> in the right panel. AI reads the conversation and fills name, city, requirement, budget and your own lead fields,
            plus a short summary. You review before anything is saved.
          </p>
          <Link to="/whatsapp" className="btn-outline mt-4 self-start">
            Open Inbox <ArrowRight className="size-4" />
          </Link>
        </div>

        <div className="card flex flex-col p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-stone-900">
            <Download className="size-4 text-brand-600" /> Export
          </h3>
          {isManager ? (
            <>
              <p className="mt-1 flex-1 text-sm text-stone-500">Download as CSV (opens in Excel): every WhatsApp contact with its lead, or every message sent and received.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="btn-outline" onClick={() => exp("contacts")} disabled={!!busy}>
                  {busy === "contacts" ? <Spinner className="size-4" /> : <Download className="size-4" />} Contacts CSV
                </button>
                <button className="btn-outline" onClick={() => exp("messages")} disabled={!!busy}>
                  {busy === "messages" ? <Spinner className="size-4" /> : <Download className="size-4" />} All messages CSV
                </button>
              </div>
            </>
          ) : (
            <p className="mt-1 text-sm text-stone-500">Exports are available to admins and managers.</p>
          )}
        </div>

        <CleanerCard />
      </div>
    </div>
  );
}
