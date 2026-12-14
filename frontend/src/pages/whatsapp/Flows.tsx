import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Braces, Copy, FileJson, LayoutTemplate, Pencil, Plus, Search, Trash2, Upload, Workflow } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, Modal, PageHeader, PageLoader, Spinner } from "@/components/ui";
import { WaModeBanner } from "@/components/whatsapp/WaBits";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { cn, relTime } from "@/lib/format";
import { FLOW_JSON_SAMPLE, flowToJson, useWaFlowAction, useWaFlowFromJson, useWaFlowMasters, useWaFlows, type WaFlow, type WaFlowMaster } from "@/lib/whatsapp";

/* Flow Templates: reusable chatbot conversations (trigger keyword → messages with options → questions →
   hand-off). Live flows answer WhatsApp messages that match their keywords. */

function StatusPill({ live }: { live: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", live ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-amber-50 text-amber-700 ring-amber-200")}>
      <span className={cn("size-1.5 rounded-full", live ? "bg-emerald-500" : "bg-amber-500")} />
      {live ? "Live" : "Standby"}
    </span>
  );
}

function Keywords({ list }: { list: string[] }) {
  if (!list.length) return <p className="text-xs text-stone-400">No trigger keywords</p>;
  return (
    <div className="flex flex-wrap gap-1">
      {list.slice(0, 6).map((k) => (
        <span key={k} className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600">{k}</span>
      ))}
      {list.length > 6 && <span className="text-[11px] text-stone-400">+{list.length - 6}</span>}
    </div>
  );
}

function FlowCard({ f, canEdit }: { f: WaFlow; canEdit: boolean }) {
  const act = useWaFlowAction();
  const nav = useNavigate();
  const live = f.status === "live";
  async function run(action: "status" | "duplicate" | "delete") {
    if (action === "delete" && !confirm(`Delete flow "${f.name}"? Chats inside it stop getting its messages.`)) return;
    try {
      await act.mutateAsync({ id: f.id, action, status: live ? "standby" : "live" });
      toast.success(action === "delete" ? "Flow deleted" : action === "duplicate" ? "Copy created (on standby)" : live ? "Flow is on standby" : "Flow is live");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <div className="card flex min-w-0 flex-col p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-stone-900" title={f.name}>{f.name}</p>
          <p className="text-xs text-stone-500">{f.category} · {f.nodes.length} nodes · updated {relTime(f.updated_at)}</p>
        </div>
        <StatusPill live={live} />
      </div>
      {f.description && <p className="mt-2 line-clamp-2 text-sm text-stone-600">{f.description}</p>}
      <div className="mt-3">
        <Keywords list={f.keywords} />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-stone-50 p-2 text-center">
        {[
          ["Started", f.runs],
          ["Completed", f.completed],
          ["In flow now", f.active],
        ].map(([l, v]) => (
          <div key={l} className="min-w-0">
            <p className="text-base font-bold tabular-nums text-stone-900">{Number(v).toLocaleString("en-IN")}</p>
            <p className="truncate text-[11px] text-stone-500">{l}</p>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-1 flex-wrap items-end gap-2">
        {canEdit ? (
          <>
            <button
              type="button"
              role="switch"
              aria-checked={live}
              onClick={() => run("status")}
              disabled={act.isPending}
              className="mr-auto flex items-center gap-2 text-xs font-semibold text-stone-600"
              title={live ? "Put on standby" : "Make live"}
            >
              <span className={cn("relative inline-flex h-5 w-9 items-center rounded-full transition", live ? "bg-brand-500" : "bg-stone-300")}>
                <span className={cn("inline-block size-4 rounded-full bg-white shadow transition", live ? "translate-x-4.5" : "translate-x-0.5")} />
              </span>
              {live ? "Live" : "Standby"}
            </button>
            <button
              className="btn-ghost px-2 py-1.5"
              onClick={() => navigator.clipboard.writeText(flowToJson(f)).then(() => toast.success("Flow JSON copied"), () => toast.error("Couldn't copy"))}
              title="Copy as JSON"
              aria-label="Copy as JSON"
            >
              <Braces className="size-4" />
            </button>
            <button className="btn-ghost px-2 py-1.5" onClick={() => run("duplicate")} disabled={act.isPending} title="Duplicate" aria-label="Duplicate">
              <Copy className="size-4" />
            </button>
            <button className="btn-ghost px-2 py-1.5 text-rose-600 hover:bg-rose-50" onClick={() => run("delete")} disabled={act.isPending} title="Delete" aria-label="Delete">
              <Trash2 className="size-4" />
            </button>
            <button className="btn-outline py-1.5" onClick={() => nav(`/whatsapp/flows/${f.id}`)}>
              <Pencil className="size-3.5" /> Edit
            </button>
          </>
        ) : (
          <Link to={`/whatsapp/flows/${f.id}`} className="btn-outline ml-auto py-1.5">View</Link>
        )}
      </div>
    </div>
  );
}

function MasterCard({ m, canEdit }: { m: WaFlowMaster; canEdit: boolean }) {
  const nav = useNavigate();
  return (
    <div className="card flex min-w-0 flex-col p-4">
      <div className="flex items-start gap-2">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
          <LayoutTemplate className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-stone-900">{m.name}</p>
          <p className="text-xs text-stone-500">{m.category} · {m.nodes.length} nodes</p>
        </div>
        <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700 ring-1 ring-inset ring-brand-200">Template</span>
      </div>
      {m.description && <p className="mt-2 text-sm text-stone-600">{m.description}</p>}
      <div className="mt-3 flex-1">
        <Keywords list={m.keywords} />
      </div>
      {canEdit && (
        <button className="btn-primary mt-4" onClick={() => nav("/whatsapp/flows/new", { state: { master: m } })}>
          <Plus className="size-4" /> Use template
        </button>
      )}
    </div>
  );
}

function ImportJson({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const parse = useWaFlowFromJson();
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function submit() {
    setErr(null);
    try {
      const f = await parse.mutateAsync(text);
      onClose();
      nav("/whatsapp/flows/new", { state: { master: { ...f, key: "json" } } });
      toast.success("Flow loaded from JSON", { description: `${f.nodes.length} nodes. Check it, then save.` });
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  return (
    <Modal open onClose={onClose} title="Create flow from JSON" width="max-w-3xl">
      <p className="mb-3 text-sm text-stone-600">
        Paste a flow JSON (or upload a <code className="rounded bg-stone-100 px-1">.json</code> file). It opens in the editor so you can check it before saving.
      </p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-outline py-1.5 text-xs" onClick={() => file.current?.click()}>
          <Upload className="size-3.5" /> Upload .json
        </button>
        <button type="button" className="btn-ghost py-1.5 text-xs" onClick={() => { setText(FLOW_JSON_SAMPLE); setErr(null); }}>
          <FileJson className="size-3.5" /> Insert sample
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json,.txt"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) {
              if (f.size > 500_000) return setErr("File too large (max 500 KB)");
              setText(await f.text());
              setErr(null);
            }
          }}
        />
      </div>
      <textarea
        className="input min-h-[320px] resize-y font-mono text-[12.5px] leading-relaxed"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={FLOW_JSON_SAMPLE}
        spellCheck={false}
        aria-label="Flow JSON"
      />
      {err && <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
      <details className="mt-3 text-xs text-stone-500">
        <summary className="cursor-pointer font-semibold text-stone-600">JSON format</summary>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          <li><b>nodes</b>: list of steps. The first one (or <code>"type": "start"</code>) is sent when a trigger keyword arrives.</li>
          <li><b>type</b>: start, message, question, handoff, end. <b>text</b>: the WhatsApp message.</li>
          <li><b>options</b>: buttons, each <code>{"{ \"label\": \"Yes\", \"next\": \"node_id\" }"}</code> (max 10, label up to 24 letters).</li>
          <li><b>question</b> nodes: <code>save_to</code> = lead field (name, email, city, company, requirement, budget or your own field key) and <code>next</code>.</li>
          <li>Optional: name, category, keywords, fallback (message when a reply matches no option).</li>
        </ul>
      </details>
      <div className="mt-4 flex justify-end gap-2 border-t border-stone-100 pt-4">
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" onClick={submit} disabled={!text.trim() || parse.isPending}>
          {parse.isPending ? <Spinner className="size-4 text-white" /> : <Braces className="size-4" />} Open in editor
        </button>
      </div>
    </Modal>
  );
}

export default function WaFlowsPage() {
  const { isManager } = useAuth();
  const nav = useNavigate();
  const flows = useWaFlows();
  const masters = useWaFlowMasters();
  const [q, setQ] = useState("");
  const [importing, setImporting] = useState(false);

  const list = flows.data ?? [];
  const match = (x: { name: string; category: string; description: string | null; keywords: string[] }) => {
    const s = q.trim().toLowerCase();
    return !s || [x.name, x.category, x.description ?? "", ...x.keywords].some((v) => v.toLowerCase().includes(s));
  };
  const rows = useMemo(() => list.filter(match), [list, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const masterRows = useMemo(() => (masters.data ?? []).filter(match), [masters.data, q]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Chat Flows"
        subtitle="Ready-made WhatsApp conversations: a keyword starts the flow, customers tap options, answers are saved into the lead."
        actions={
          isManager && (
            <>
              <button className="btn-outline" onClick={() => setImporting(true)}>
                <Braces className="size-4" /> Import JSON
              </button>
              <button className="btn-primary" onClick={() => nav("/whatsapp/flows/new")}>
                <Plus className="size-4" /> New flow
              </button>
            </>
          )
        }
      />
      <WaModeBanner />

      <label className="relative mb-4 block sm:w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
        <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search flows…" aria-label="Search flows" />
      </label>

      <h2 className="mb-3 text-sm font-bold text-stone-800">
        Your flows <span className="font-semibold text-stone-400">{rows.length}</span>
      </h2>
      {flows.isLoading ? (
        <PageLoader />
      ) : rows.length === 0 ? (
        <div className="card mb-8">
          <EmptyState
            icon={<Workflow className="size-6" />}
            title={list.length ? "No flows match your search" : "No flows yet"}
            hint={list.length ? "Try another word." : "Create one, paste a flow JSON, or start from a ready-made template below."}
            action={
              isManager && !list.length ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <button className="btn-primary" onClick={() => nav("/whatsapp/flows/new")}>
                    <Plus className="size-4" /> Create first flow
                  </button>
                  <button className="btn-outline" onClick={() => setImporting(true)}>
                    <Braces className="size-4" /> Import JSON
                  </button>
                </div>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((f) => (
            <FlowCard key={f.id} f={f} canEdit={isManager} />
          ))}
        </div>
      )}

      {masterRows.length > 0 && (
        <>
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-stone-800">
            <LayoutTemplate className="size-4 text-brand-600" /> Ready-made templates
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {masterRows.map((m) => (
              <MasterCard key={m.key} m={m} canEdit={isManager} />
            ))}
          </div>
        </>
      )}

      {importing && <ImportJson onClose={() => setImporting(false)} />}
    </div>
  );
}
