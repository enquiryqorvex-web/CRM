import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router";
import { AlertTriangle, CheckCircle2, ChevronRight, Copy, FlaskConical, Plug, RefreshCw, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Seg, Toggle } from "@/components/hrui";
import { ProviderLogo } from "@/components/IntegrationLogos";
import { FLOAT_GLASS, FLOAT_HOVER, PeopleStage } from "@/components/PeopleVisuals";
import { EmptyState, PageHeader, Spinner } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cn, dateTime, relTime } from "@/lib/format";
import {
  appsScript,
  captureUrl,
  EVENT_STATUS,
  useCatalog,
  useIntegration,
  useIntegrationEvents,
  useIntegrationMutation,
  useIntegrations,
  type AssignMode,
  type CatalogItem,
  type EventStatus,
  type Integration,
  type IntegrationInput,
  type SyncResult,
} from "@/lib/integrations";
import { useUsers } from "@/lib/queries";

export default function Integrations() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<"all" | "connected" | "available">("all");
  const [q, setQ] = useState("");
  const openId = Number(params.get("id")) || null;
  const catalog = useCatalog();
  const list = useIntegrations();
  const create = useIntegrationMutation((provider: string) => api.post<Integration>("/api/integrations", { provider }).then((r) => r.data));

  const groups = useMemo(() => {
    const connectedProviders = new Set((list.data ?? []).map((i) => i.provider));
    const needle = q.trim().toLowerCase();
    const m = new Map<string, CatalogItem[]>();
    for (const c of catalog.data ?? []) {
      const has = connectedProviders.has(c.provider);
      if (filter === "connected" && !has) continue;
      if (filter === "available" && has) continue;
      if (needle && !`${c.label} ${c.blurb} ${c.group}`.toLowerCase().includes(needle)) continue;
      m.set(c.group, [...(m.get(c.group) ?? []), c]);
    }
    return [...m.entries()];
  }, [catalog.data, list.data, filter, q]);

  const connect = (c: CatalogItem) =>
    create.mutate(c.provider, {
      onSuccess: (i) => {
        toast.success(`${c.label} connected. ${{ indiamart: "Paste your CRM key next.", google_sheets: "Set up your sheet next.", meta: "Connect your Facebook Page next.", shopify: "Add the webhooks in Shopify next." }[c.provider as string] ?? "Copy the capture URL next."}`);
        setParams({ id: String(i.id) }, { replace: true });
      },
      onError: (e) => toast.error(errorMessage(e)),
    });

  if (catalog.isLoading || list.isLoading) return <div className="grid place-items-center py-24"><Spinner /></div>;
  if (catalog.isError || list.isError) return <EmptyState icon={<Plug className="size-6" />} title="Couldn't load integrations" hint={errorMessage(catalog.error ?? list.error)} />;

  const allInt = list.data ?? [];
  const activeCount = allInt.filter((i) => i.enabled).length;
  const leadsToday = allInt.reduce((s, i) => s + i.leads_24h, 0);
  const leadsTotal = allInt.reduce((s, i) => s + i.leads_created, 0);

  return (
    <PeopleStage className="space-y-7">
      <PageHeader title="Integrations" subtitle="Connect Meta, Google Sheets, JustDial, IndiaMART & Shopify so enquiries flow straight into Leads." />

      {/* Visual Lead Flow Canvas */}
      <div className={cn(FLOAT_GLASS, "overflow-hidden p-5 sm:p-6")}>
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-brand-700">Live Capture Flow</p>
            <h2 className="text-base font-bold text-stone-900">How enquiries enter Qorvex</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-brand-50 px-3 py-1 font-semibold text-brand-800 ring-1 ring-brand-200/70">
              <b>{activeCount}</b> active
            </span>
            <span className="rounded-full bg-white/80 px-3 py-1 font-semibold text-stone-700 ring-1 ring-stone-200/70">
              <b>{leadsToday}</b> today · <b>{leadsTotal}</b> total
            </span>
          </div>
        </div>

        <div className="grid items-center gap-4 lg:grid-cols-[1fr_auto_220px_auto_200px]">
          {/* Source Nodes */}
          <div className="flex flex-wrap items-center gap-2.5">
            {(catalog.data ?? []).map((c) => {
              const mine = allInt.filter((i) => i.provider === c.provider);
              const live = mine.some((i) => i.enabled);
              return (
                <button
                  key={c.provider}
                  type="button"
                  onClick={() => (mine.length ? setParams({ id: String(mine[0].id) }, { replace: true }) : c.ready && connect(c))}
                  className={cn(
                    "group flex items-center gap-2 rounded-2xl border px-3 py-2 text-left transition hover:-translate-y-0.5",
                    live
                      ? "border-brand-300 bg-white/95 shadow-sm ring-1 ring-brand-300/40"
                      : "border-white/80 bg-white/60 opacity-80 hover:opacity-100",
                  )}
                >
                  <ProviderLogo provider={c.provider} className="size-8 rounded-xl" />
                  <span>
                    <span className="block text-xs font-bold text-stone-900">{c.label}</span>
                    <span className="block text-[10px] text-stone-500">
                      {!c.ready ? "Soon" : live ? `${mine.reduce((s, x) => s + x.leads_24h, 0)} today` : "Click to connect"}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="hidden items-center gap-1 lg:flex">
            <span className="h-0.5 w-8 bg-linear-to-r from-brand-300 to-brand-500" />
            <span className="size-2 animate-pulse rounded-full bg-brand-500" />
          </div>

          {/* Center Qorvex Hub */}
          <div className="rounded-2xl bg-qorvex p-4 text-center text-white shadow-[0_14px_35px_-12px_rgb(0_180_132/0.45)]">
            <p className="text-[10px] font-bold uppercase tracking-widest text-brand-300">Qorvex Engine</p>
            <p className="mt-1 text-sm font-bold">Dedupe · Assign · Score</p>
            <p className="mt-0.5 text-[11px] text-stone-300">Instant lead routing</p>
          </div>

          <div className="hidden items-center gap-1 lg:flex">
            <span className="size-2 animate-pulse rounded-full bg-brand-500" />
            <span className="h-0.5 w-8 bg-linear-to-r from-brand-500 to-brand-300" />
          </div>

          {/* Destinations */}
          <div className="flex flex-wrap gap-2 lg:flex-col">
            <Link to="/leads" className="rounded-xl border border-white/80 bg-white/80 px-3 py-1.5 text-xs font-bold text-stone-800 shadow-xs transition hover:border-brand-300 hover:text-brand-700">
              → Leads Pipeline
            </Link>
            <Link to="/queue" className="rounded-xl border border-white/80 bg-white/80 px-3 py-1.5 text-xs font-bold text-stone-800 shadow-xs transition hover:border-brand-300 hover:text-brand-700">
              → Call Queue
            </Link>
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-stone-400" />
          <input
            className="w-full rounded-full border border-white/85 bg-white/75 py-2 pl-9 pr-4 text-xs text-stone-800 placeholder:text-stone-400 backdrop-blur-md transition focus:border-brand-400 focus:bg-white focus:outline-none"
            placeholder="Search integrations…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-1 rounded-full border border-white/85 bg-white/70 p-1 text-xs backdrop-blur-md">
          {(["all", "connected", "available"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={cn(
                "rounded-full px-3 py-1 font-semibold capitalize transition",
                filter === k ? "bg-qorvex text-white shadow-xs" : "text-stone-600 hover:text-stone-900",
              )}
            >
              {k}
            </button>
          ))}
        </div>
      </div>

      {groups.map(([group, items]) => (
        <section key={group} className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-stone-500">{group}</h2>
          <div className="grid gap-5 pt-1 md:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => {
              const mine = allInt.filter((i) => i.provider === c.provider);
              const isConnected = mine.length > 0;
              const featured = c.provider === "meta" || c.provider === "indiamart";
              return (
                <div
                  key={c.provider}
                  className={cn(
                    FLOAT_GLASS,
                    FLOAT_HOVER,
                    "flex flex-col p-5",
                    featured && "md:col-span-2 xl:col-span-1 bg-linear-to-br from-white/85 via-white/70 to-brand-50/50",
                  )}
                >
                  {/* Floating top-right status badge */}
                  <span
                    className={cn(
                      "absolute -top-2.5 right-4 rounded-full border border-white/90 px-2.5 py-0.5 text-[10px] font-bold shadow-sm backdrop-blur-md",
                      !c.ready
                        ? "bg-stone-100/95 text-stone-500"
                        : isConnected
                          ? "bg-emerald-50/95 text-emerald-700"
                          : "bg-white/95 text-stone-500",
                    )}
                  >
                    {!c.ready ? "Coming soon" : isConnected ? `${mine.length} connected` : "Ready"}
                  </span>

                  <div className="flex items-start gap-3.5">
                    <ProviderLogo provider={c.provider} />
                    <div className="min-w-0 flex-1">
                      <p className="text-base font-bold text-stone-900">{c.label}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-stone-500">{c.blurb}</p>
                    </div>
                  </div>
                  {mine.length > 0 && (
                    <ul className="mt-4 space-y-1.5">
                      {mine.map((i) => (
                        <li key={i.id}>
                          <button
                            onClick={() => setParams({ id: String(i.id) }, { replace: true })}
                            className="flex w-full items-center gap-2 rounded-2xl border border-white/80 bg-white/65 px-3 py-2 text-left text-sm backdrop-blur-sm transition hover:border-brand-300 hover:bg-white"
                          >
                            <span className={cn("size-2 shrink-0 rounded-full", !i.enabled ? "bg-stone-300" : i.failed_24h || i.last_error ? "bg-amber-500" : "bg-emerald-500")} />
                            <span className="min-w-0 flex-1 truncate font-semibold text-stone-800">{i.name}</span>
                            <span className="text-xs text-stone-500">
                              {!i.enabled ? "Paused" : `${i.leads_24h} today`}
                              {i.last_event_at && ` · last ${relTime(i.last_event_at)}`}
                            </span>
                            <ChevronRight className="size-4 text-stone-400" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-auto pt-4">
                    {!c.ready ? (
                      <span className="inline-block rounded-full bg-stone-100/80 px-3 py-1 text-xs font-semibold text-stone-500">Coming soon</span>
                    ) : mine.length === 0 ? (
                      <button className="btn-primary py-2" disabled={create.isPending} onClick={() => connect(c)}>
                        <Plug className="size-4" /> Connect {c.label}
                      </button>
                    ) : (
                      <button className="text-xs font-semibold text-brand-700 hover:underline" disabled={create.isPending} onClick={() => connect(c)}>
                        + Add another {c.label} account
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {openId && <IntegrationDrawer id={openId} onClose={() => setParams({}, { replace: true })} />}
    </PeopleStage>
  );
}

// ---------------------------------------------------------------- drawer
function IntegrationDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useIntegration(id);
  const i = q.data;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-stone-900/30 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-3xl animate-fade-in flex-col border-l border-white/80 bg-paper/92 shadow-pop backdrop-blur-2xl" role="dialog" aria-label="Integration">
        {!i ? (
          <div className="grid flex-1 place-items-center">{q.isError ? <p className="text-sm text-stone-500">{errorMessage(q.error)}</p> : <Spinner />}</div>
        ) : (
          <DrawerBody key={i.id} i={i} onClose={onClose} />
        )}
      </aside>
    </div>,
    document.body,
  );
}

function DrawerBody({ i, onClose }: { i: Integration; onClose: () => void }) {
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));
  const del = useIntegrationMutation(() => api.delete(`/api/integrations/${i.id}`));

  const toggle = (enabled: boolean) =>
    save.mutate({ enabled }, { onSuccess: () => toast.success(enabled ? "Switched on" : "Paused. Enquiries are logged but no leads are made."), onError: (e) => toast.error(errorMessage(e)) });

  return (
    <>
      <header className="flex items-start gap-3 border-b border-white/70 bg-white/70 px-6 py-4 backdrop-blur-md">
        <ProviderLogo provider={i.provider} />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold text-stone-900">{i.name}</h2>
          <p className="text-xs text-stone-500">
            {i.leads_created} leads so far · {i.leads_24h} in the last 24 h
            {i.last_event_at && <> · last enquiry {relTime(i.last_event_at)}</>}
          </p>
        </div>
        <Toggle checked={i.enabled} onChange={toggle} label={i.enabled ? "On" : "Paused"} disabled={save.isPending} />
        <button onClick={onClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100" aria-label="Close"><X className="size-5" /></button>
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
        {i.failed_24h > 0 && (
          <p className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            <AlertTriangle className="size-4 shrink-0" /> {i.failed_24h} enquir{i.failed_24h === 1 ? "y" : "ies"} in the last 24 h couldn't become a lead. See "Failed" below.
          </p>
        )}

        {i.provider === "shopify" ? (
          <ShopifySetup i={i} />
        ) : i.provider === "meta" ? (
          <MetaSetup i={i} />
        ) : i.provider === "google_sheets" ? (
          <SheetsSetup i={i} />
        ) : i.provider === "indiamart" ? (
          <>
            <IndiaMartKey i={i} />
            <details className="group rounded-xl border border-stone-200 px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold text-stone-700">Optional: instant push instead of every 10 minutes</summary>
              <div className="mt-3">
                <CaptureUrl i={i} steps={[
                  <>If your IndiaMART plan includes the <b>Push API</b>, give this URL to IndiaMART support (or paste it in Lead Manager → Push API) so each enquiry arrives at once.</>,
                  <>Keep the CRM key above too: the 10-minute pull catches anything a push missed, without duplicates.</>,
                ]} />
              </div>
            </details>
          </>
        ) : (
          <section className="space-y-3">
            <h3 className="text-sm font-bold text-stone-900">1. Give {i.label} this URL</h3>
            <CaptureUrl i={i} steps={[
              <>Send this URL to your JustDial account manager (or paste it under <b>Lead API / Push URL</b> in your JustDial panel) and ask them to switch on lead push.</>,
              <>JustDial sends each enquiry here as it happens. GET or POST, form or JSON: all work.</>,
            ]} />
          </section>
        )}

        <AssignSection i={i} />
        <EventsSection i={i} />
      </div>

      <footer className="flex items-center border-t border-stone-100 px-6 py-3">
        <p className="flex-1 text-xs text-stone-400">Connected {dateTime(i.created_at)}</p>
        <button
          className="btn-ghost py-1.5 text-sm text-rose-600"
          onClick={() =>
            confirm(`Disconnect ${i.name}? The capture URL stops working. Leads already captured stay.`) &&
            del.mutate(undefined, { onSuccess: () => { toast.success("Disconnected"); onClose(); }, onError: (e) => toast.error(errorMessage(e)) })
          }
        >
          <Trash2 className="size-4" /> Disconnect
        </button>
      </footer>
    </>
  );
}

function CaptureUrl({ i, steps }: { i: Integration; steps: ReactNode[] }) {
  const regen = useIntegrationMutation(() => api.post<Integration>(`/api/integrations/${i.id}/regenerate`).then((r) => r.data));
  const url = captureUrl(i);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 font-mono text-xs text-stone-700" title={url}>{url}</code>
        <button className="btn-outline py-2" onClick={() => navigator.clipboard?.writeText(url).then(() => toast.success("Capture URL copied"))}>
          <Copy className="size-4" /> Copy
        </button>
      </div>
      {steps.length > 0 ? (
        <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
          {steps.map((st, n) => <li key={n}>{st}</li>)}
          <li>Anyone with this URL can add leads. If it leaks, make a new one; the old one stops at once.</li>
        </ol>
      ) : (
        <p className="text-xs text-stone-500">Keep this URL private. If it leaks, make a new one; the old one stops at once.</p>
      )}
      {!i.capture_url && /^(localhost|127\.|192\.168\.)/.test(window.location.hostname) && (
        <p className="rounded-xl bg-sky-50 px-4 py-2.5 text-xs text-sky-800">
          This is a local address, which {i.label} can't reach. Once Qorvex is on your domain (or <code>PUBLIC_API_URL</code> is set), the public URL shows here.
        </p>
      )}
      <button
        className="btn-ghost py-1.5 text-sm"
        disabled={regen.isPending}
        onClick={() =>
          confirm(`Make a new URL? The current one stops working right away, so you'll need to give ${i.label} the new one.`) &&
          regen.mutate(undefined, { onSuccess: () => toast.success(`New URL ready. Copy it to ${i.label}.`), onError: (e) => toast.error(errorMessage(e)) })
        }
      >
        <RefreshCw className="size-4" /> New URL
      </button>
    </div>
  );
}

function useSync(i: Integration) {
  const sync = useIntegrationMutation(() => api.post<{ result: SyncResult }>(`/api/integrations/${i.id}/sync`).then((r) => r.data.result));
  const run = () =>
    sync.mutate(undefined, {
      onSuccess: (r) => {
        const parts = [`${r.created} new lead${r.created === 1 ? "" : "s"}`];
        if (r.matched) parts.push(`${r.matched} existing`);
        if (r.failed) parts.push(`${r.failed} failed`);
        if (r.baseline) parts.push(`${r.baseline} rows already in the sheet left out`);
        if (r.left) parts.push(`${r.left} more next time`);
        toast.success(r.created || r.matched || r.failed || r.baseline ? `Synced: ${parts.join(", ")}` : `Synced. Nothing new in ${i.label}.`);
      },
      onError: (e) => toast.error(errorMessage(e)),
    });
  return { run, pending: sync.isPending };
}

function SyncCard({ i, okLabel, change, sync }: { i: Integration; okLabel: ReactNode; change: ReactNode; sync: ReturnType<typeof useSync> }) {
  return (
    <div className="rounded-xl border border-stone-200 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("flex items-center gap-1.5 text-sm font-semibold", i.last_error ? "text-amber-700" : "text-emerald-700")}>
          {i.last_error ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4" />}
          {i.last_error ? "Needs attention" : okLabel}
        </span>
        <span className="flex-1 text-xs text-stone-500">
          {i.last_sync_at ? <>Last synced {relTime(i.last_sync_at)}</> : "Not synced yet"}
          {i.enabled && i.next_sync_at && <> · next {new Date(i.next_sync_at) <= new Date() ? "in a minute" : relTime(i.next_sync_at)}</>}
          {!i.enabled && " · paused"}
        </span>
        <button className="btn-outline py-1.5 text-sm" disabled={sync.pending || !i.enabled} onClick={sync.run}>
          <RefreshCw className={cn("size-4", sync.pending && "animate-spin")} /> Sync now
        </button>
        {change}
      </div>
      {i.last_error && <p className="mt-2 text-xs text-amber-800">{i.last_error}</p>}
    </div>
  );
}

function IndiaMartKey({ i }: { i: Integration }) {
  const hasKey = !!i.has_secret.crm_key;
  const [editing, setEditing] = useState(!hasKey);
  const [key, setKey] = useState("");
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));
  const sync = useSync(i);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return toast.error("Paste the CRM key");
    save.mutate({ config: { crm_key: key.trim() } }, {
      onSuccess: () => { setKey(""); setEditing(false); toast.success("Key saved. Fetching the last 7 days of enquiries…"); sync.run(); },
      onError: (err) => toast.error(errorMessage(err)),
    });
  };

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-bold text-stone-900">1. Connect your IndiaMART CRM key</h3>
      {editing ? (
        <form onSubmit={submit} className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
            <li>Open <a className="font-semibold text-brand-700 hover:underline" href="https://seller.indiamart.com/leadmanager/crmapi" target="_blank" rel="noreferrer">IndiaMART Lead Manager → Import/Export → IM Leads API</a>.</li>
            <li>Click <b>Generate key</b> (or copy the one shown) and paste it here.</li>
            <li>We fetch the last 7 days at once, then new enquiries every 10 minutes: direct enquiries, buy leads and PNS calls.</li>
          </ol>
          <div className="flex gap-2">
            <input className="input font-mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="CRM key" aria-label="IndiaMART CRM key" />
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? <Spinner /> : "Save key"}</button>
            {hasKey && <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button>}
          </div>
        </form>
      ) : (
        <SyncCard i={i} sync={sync} okLabel="Key saved" change={<button className="btn-ghost py-1.5 text-sm" onClick={() => setEditing(true)}>Change key</button>} />
      )}
    </section>
  );
}

const SHOP_KINDS: [string, string, string][] = [
  ["customer", "New customers", "Customer creation"],
  ["order", "Orders", "Order creation"],
  ["checkout", "Abandoned checkouts", "Checkout creation + Checkout update"],
];

function ShopifySetup({ i }: { i: Integration }) {
  const cfg = i.config as { kinds?: string[]; shop_domain?: string };
  const kinds = cfg.kinds ?? [];
  const [secret, setSecret] = useState("");
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));
  const hasKey = !!i.has_secret.webhook_secret;
  const toggleKind = (k: string) => {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    if (!next.length) return toast.error("Keep at least one");
    save.mutate({ config: { kinds: next } }, { onError: (e) => toast.error(errorMessage(e)) });
  };

  return (
    <>
      <section className="space-y-3">
        <h3 className="text-sm font-bold text-stone-900">1. Add webhooks in Shopify</h3>
        <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
          <li>Shopify admin → <b>Settings → Notifications → Webhooks</b> (at the bottom) → <b>Create webhook</b>.</li>
          <li>One webhook per event you want below ({SHOP_KINDS.filter(([k]) => kinds.includes(k)).map(([, , ev]) => ev).join(", ")}). Format <b>JSON</b>, the latest API version, and this URL:</li>
        </ol>
        <CaptureUrl i={i} steps={[]} />
        <ol start={3} className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
          <li>On the same Shopify page, copy the key under <b>"Your webhooks will be signed with…"</b> and save it here. We refuse any call not signed with it.</li>
        </ol>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!secret.trim()) return toast.error("Paste the signing key");
            save.mutate({ config: { webhook_secret: secret.trim() } }, { onSuccess: () => { setSecret(""); toast.success("Signing key saved"); }, onError: (err) => toast.error(errorMessage(err)) });
          }}
        >
          <input className="input max-w-md font-mono" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)}
                 placeholder={hasKey ? "Key saved. Paste to replace" : "Webhook signing key"} aria-label="Shopify signing key" />
          <button className="btn-primary" disabled={save.isPending}>Save key</button>
        </form>
        <p className={cn("flex items-center gap-1.5 text-sm font-semibold", cfg.shop_domain ? "text-emerald-700" : hasKey ? "text-stone-600" : "text-amber-700")}>
          {cfg.shop_domain ? <CheckCircle2 className="size-4" /> : <AlertTriangle className="size-4" />}
          {cfg.shop_domain ? <>Connected to {cfg.shop_domain}</> : hasKey ? "Key saved. Waiting for the first webhook (in Shopify: Send test notification)." : "Save the signing key to start."}
        </p>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-bold text-stone-900">Which events make leads</h3>
        <div className="flex flex-wrap gap-2">
          {SHOP_KINDS.map(([k, label]) => {
            const on = kinds.includes(k);
            return (
              <button key={k} type="button" onClick={() => toggleKind(k)} disabled={save.isPending}
                      className={cn("chip", on ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 text-stone-600 hover:bg-stone-50")}>
                {on && <CheckCircle2 className="size-3.5" />} {label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-stone-500">Leads are tagged shopify-customer, shopify-order or abandoned-cart. A cart waits until the shopper gives a phone or email; if they later order, it lands on the same lead.</p>
      </section>
    </>
  );
}

function MetaSetup({ i }: { i: Integration }) {
  const cfg = i.config as { page_id?: string; page_name?: string; verify_token?: string };
  const [editing, setEditing] = useState(!cfg.page_id);
  const [token, setToken] = useState("");
  const [pageId, setPageId] = useState("");
  const [secret, setSecret] = useState("");
  const sync = useSync(i);
  const connect = useIntegrationMutation((b: { token: string; page_id?: string }) => api.post<Integration>(`/api/integrations/${i.id}/meta/page`, b).then((r) => r.data));
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));
  const subscribe = useIntegrationMutation(() => api.post(`/api/integrations/${i.id}/meta/subscribe`));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (token.trim().length < 20) return toast.error("Paste the access token");
    connect.mutate({ token: token.trim(), page_id: pageId.trim() || undefined }, {
      onSuccess: (r) => { setToken(""); setEditing(false); toast.success(`${r.config.page_name as string} connected. Fetching the last 3 days of leads…`); sync.run(); },
      onError: (err) => toast.error(errorMessage(err)),
    });
  };
  const copy = (text: string, what: string) => navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`));

  return (
    <>
      <section className="space-y-3">
        <h3 className="text-sm font-bold text-stone-900">1. Connect your Facebook Page</h3>
        {editing ? (
          <form onSubmit={submit} className="space-y-3">
            <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
              <li>
                Best (never expires): <b>Meta Business Settings → Users → System users</b> → add an Admin system user → <b>Assign assets</b>: your Page →{" "}
                <b>Generate token</b> with <code>leads_retrieval</code>, <code>pages_show_list</code>, <code>pages_read_engagement</code>, <code>pages_manage_ads</code>, <code>pages_manage_metadata</code>.
              </li>
              <li>Quick try: <a className="font-semibold text-brand-700 hover:underline" href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noreferrer">Graph API Explorer</a> → Get Page Access Token with the same permissions (expires in about an hour).</li>
              <li>Paste it here. A Page token or a Page admin's token both work. We fetch the last 3 days, then every 5 minutes, from every lead form on the Page.</li>
            </ol>
            <input className="input font-mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Access token (EAA…)" aria-label="Meta access token" />
            <div className="flex flex-wrap gap-2">
              <input className="input max-w-60" value={pageId} onChange={(e) => setPageId(e.target.value)} placeholder="Page ID (only if you have several)" aria-label="Page ID" />
              <button className="btn-primary" disabled={connect.isPending}>{connect.isPending ? <Spinner /> : "Connect Page"}</button>
              {cfg.page_id && <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button>}
            </div>
          </form>
        ) : (
          <SyncCard i={i} sync={sync} okLabel={<>Page: {cfg.page_name}</>} change={<button className="btn-ghost py-1.5 text-sm" onClick={() => setEditing(true)}>Change token</button>} />
        )}
      </section>

      {cfg.page_id && (
        <details className="rounded-xl border border-stone-200 px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-stone-700">Optional: instant delivery instead of every 5 minutes</summary>
          <div className="mt-3 space-y-3 text-xs text-stone-600">
            <p>Needs your own Meta app (the one your token came from). In the app: <b>Webhooks → Page → Subscribe to this object</b>, with:</p>
            <CaptureUrl i={i} steps={[<>Paste this as the <b>Callback URL</b>.</>, <>Paste the verify token below as the <b>Verify token</b>, then subscribe to the <b>leadgen</b> field.</>]} />
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 font-mono text-xs text-stone-700">{cfg.verify_token}</code>
              <button className="btn-outline py-2" onClick={() => copy(cfg.verify_token ?? "", "Verify token")}><Copy className="size-4" /> Copy</button>
            </div>
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!secret.trim()) return toast.error("Paste the app secret");
                save.mutate({ config: { app_secret: secret.trim() } }, { onSuccess: () => { setSecret(""); toast.success("App secret saved"); }, onError: (err) => toast.error(errorMessage(err)) });
              }}
            >
              <input className="input max-w-sm font-mono" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)}
                     placeholder={i.has_secret.app_secret ? "App secret saved. Paste to replace" : "App secret (App settings → Basic)"} aria-label="Meta app secret" />
              <button className="btn-outline" disabled={save.isPending}>Save secret</button>
              {i.has_secret.app_secret && <span className="flex items-center gap-1 font-semibold text-emerald-700"><CheckCircle2 className="size-3.5" /> Saved</span>}
            </form>
            <p>We only accept deliveries signed with this secret, so nobody else can post fake leads.</p>
            <button
              className="btn-outline py-1.5 text-sm"
              disabled={subscribe.isPending || !i.has_secret.app_secret}
              onClick={() => subscribe.mutate(undefined, { onSuccess: () => toast.success("Page subscribed. New leads now arrive at once."), onError: (e) => toast.error(errorMessage(e)) })}
            >
              Subscribe {cfg.page_name} to lead delivery
            </button>
            <p>The 5-minute pull keeps running too, so a missed delivery still arrives, without duplicates.</p>
          </div>
        </details>
      )}
    </>
  );
}

type SheetMode = "script" | "link";

function SheetsSetup({ i }: { i: Integration }) {
  const cfg = i.config as { mode?: SheetMode; sheet_url?: string | null; import_existing?: boolean; tab?: string | null };
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));
  const sync = useSync(i);
  const mode: SheetMode = cfg.mode === "link" ? "link" : "script";
  const [tab, setTab] = useState(cfg.tab ?? "");
  const [sendExisting, setSendExisting] = useState(false);
  const [link, setLink] = useState(cfg.sheet_url ?? "");
  const [importExisting, setImportExisting] = useState(!!cfg.import_existing);
  const [editing, setEditing] = useState(!cfg.sheet_url);
  const script = appsScript(captureUrl(i), tab, sendExisting);

  const setMode = (m: SheetMode) => save.mutate({ config: { mode: m } }, { onError: (e) => toast.error(errorMessage(e)) });
  const saveLink = (e: FormEvent) => {
    e.preventDefault();
    if (!link.trim()) return toast.error("Paste the sheet link");
    save.mutate({ config: { mode: "link", sheet_url: link.trim(), import_existing: importExisting } }, {
      onSuccess: () => { setEditing(false); toast.success("Sheet linked. Reading it now…"); sync.run(); },
      onError: (err) => toast.error(errorMessage(err)),
    });
  };

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-bold text-stone-900">1. Connect your sheet</h3>
      <Seg<SheetMode> value={mode} onChange={setMode} options={[["script", "Apps Script (keeps the sheet private)"], ["link", "Sheet link"]]} />
      {mode === "script" ? (
        <div className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
            <li>Open your Google Sheet (for a Google Form: its <b>responses</b> sheet) → <b>Extensions → Apps Script</b>.</li>
            <li>Delete what's there, paste the script below, click <b>Save</b>.</li>
            <li>Pick <b>setup</b> in the toolbar and click <b>Run</b>. Google asks for access once; it's your own script, so choose your account → Advanced → Allow.</li>
            <li>New rows arrive every minute; Google Form answers at once. Row 1 must hold column names like Name, Phone, Email.</li>
          </ol>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="gs-tab">Tab name (optional)</label>
              <input id="gs-tab" className="input" value={tab} maxLength={100} placeholder="First tab" onChange={(e) => setTab(e.target.value)}
                     onBlur={() => tab !== (cfg.tab ?? "") && save.mutate({ config: { tab } })} />
            </div>
            <label className="flex items-end gap-2 pb-2.5 text-sm text-stone-700">
              <input type="checkbox" className="size-4 accent-brand-600" checked={sendExisting} onChange={(e) => setSendExisting(e.target.checked)} />
              Also send rows already in the sheet
            </label>
          </div>
          <div className="relative">
            <pre className="max-h-56 overflow-auto rounded-xl border border-stone-200 bg-stone-50 p-3 font-mono text-[11px] leading-relaxed text-stone-700">{script}</pre>
            <button className="btn-primary absolute right-3 top-3 py-1.5 text-xs" onClick={() => navigator.clipboard?.writeText(script).then(() => toast.success("Script copied. Paste it in Apps Script."))}>
              <Copy className="size-3.5" /> Copy script
            </button>
          </div>
          {!i.capture_url && /^(localhost|127\.|192\.168\.)/.test(window.location.hostname) && (
            <p className="rounded-xl bg-sky-50 px-4 py-2.5 text-xs text-sky-800">
              The script points at a local address, which Google can't reach. Once Qorvex is on your domain (or <code>PUBLIC_API_URL</code> is set), copy the script again.
            </p>
          )}
          <p className="text-xs text-stone-500">Made a new URL below? Copy the script again and paste it over the old one. Duplicates are caught either way.</p>
        </div>
      ) : editing ? (
        <form onSubmit={saveLink} className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600">
            <li>In the sheet: <b>Share → General access → Anyone with the link</b> (Viewer). Anyone who has the link can then see the sheet; use Apps Script if that's not OK.</li>
            <li>Open the tab with the leads and copy the address from the browser bar.</li>
            <li>We read it every 5 minutes. Row 1 must hold column names like Name, Phone, Email.</li>
          </ol>
          <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" aria-label="Google Sheet link" />
          <label className="flex items-center gap-2 text-sm text-stone-700">
            <input type="checkbox" className="size-4 accent-brand-600" checked={importExisting} onChange={(e) => setImportExisting(e.target.checked)} />
            Also import rows already in the sheet (otherwise only rows added from now)
          </label>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? <Spinner /> : "Save & read sheet"}</button>
            {cfg.sheet_url && <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button>}
          </div>
        </form>
      ) : (
        <>
          <SyncCard i={i} sync={sync} okLabel="Sheet linked" change={<button className="btn-ghost py-1.5 text-sm" onClick={() => setEditing(true)}>Change sheet</button>} />
          <a href={cfg.sheet_url ?? "#"} target="_blank" rel="noreferrer" className="block truncate text-xs text-brand-700 hover:underline">{cfg.sheet_url}</a>
        </>
      )}
    </section>
  );
}

function AssignSection({ i }: { i: Integration }) {
  const users = useUsers();
  const team = (users.data ?? []).filter((u) => u.is_active);
  const [name, setName] = useState(i.name);
  const [mode, setMode] = useState<AssignMode>(i.assign_mode);
  const [picked, setPicked] = useState<number[]>(i.assign_user_ids);
  const [owner, setOwner] = useState<number | null>(i.owner_id);
  const [tags, setTags] = useState(i.tags.join(", "));
  const save = useIntegrationMutation((body: IntegrationInput) => api.put<Integration>(`/api/integrations/${i.id}`, body).then((r) => r.data));

  const dirty =
    name.trim() !== i.name ||
    mode !== i.assign_mode ||
    owner !== i.owner_id ||
    tags.split(",").map((t) => t.trim()).filter(Boolean).join(",") !== i.tags.join(",") ||
    [...picked].sort().join() !== [...i.assign_user_ids].sort().join();

  const submit = () => {
    if (mode === "owner" && !owner) return toast.error("Pick who gets these leads");
    save.mutate(
      { name: name.trim() || i.label, assign_mode: mode, assign_user_ids: picked, owner_id: owner, tags: tags.split(",").map((t) => t.trim()).filter(Boolean) },
      { onSuccess: () => toast.success("Saved"), onError: (e) => toast.error(errorMessage(e)) },
    );
  };

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-bold text-stone-900">2. Who gets the leads</h3>
      <Seg<AssignMode>
        value={mode}
        onChange={setMode}
        options={[["round_robin", "Take turns"], ["owner", "One person"], ["unassigned", "Leave unassigned"]]}
      />
      {mode === "round_robin" && (
        <div>
          <p className="mb-2 text-xs text-stone-500">{picked.length ? "New leads go to these people in turn." : "Nobody picked: new leads go to every sales rep in turn."}</p>
          <div className="flex flex-wrap gap-2">
            {team.map((u) => {
              const on = picked.includes(u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => setPicked(on ? picked.filter((x) => x !== u.id) : [...picked, u.id])}
                  className={cn("chip", on ? "border-brand-300 bg-brand-50 text-brand-800" : "border-stone-200 text-stone-600 hover:bg-stone-50")}
                >
                  {on && <CheckCircle2 className="size-3.5" />} {u.name} <span className="font-normal capitalize text-stone-400">{u.role}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {mode === "owner" && (
        <select className="input max-w-xs" value={owner ?? ""} onChange={(e) => setOwner(Number(e.target.value) || null)}>
          <option value="">Pick a person…</option>
          {team.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
        </select>
      )}
      {mode === "unassigned" && <p className="text-xs text-stone-500">Leads arrive with no owner; a manager assigns them from Leads.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="integ-name">Name</label>
          <input id="integ-name" className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="integ-tags">Tags on new leads</label>
          <input id="integ-tags" className="input" value={tags} placeholder="e.g. justdial, chennai" onChange={(e) => setTags(e.target.value)} />
        </div>
      </div>
      <button className="btn-primary py-2" disabled={!dirty || save.isPending} onClick={submit}>Save</button>
    </section>
  );
}

const EV_FILTERS: [EventStatus | "all", string][] = [["all", "All"], ["created", "New"], ["matched", "Existing"], ["failed", "Failed"], ["skipped", "Paused"]];

function EventsSection({ i }: { i: Integration }) {
  const [filter, setFilter] = useState<EventStatus | "all">("all");
  const [open, setOpen] = useState<number | null>(null);
  const q = useIntegrationEvents(i.id, filter === "all" ? undefined : filter);
  const test = useIntegrationMutation(() => api.post<{ status: string; lead_id: number | null; error: string | null }>(`/api/integrations/${i.id}/test`).then((r) => r.data));
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex-1 text-sm font-bold text-stone-900">3. What arrived</h3>
        <button
          className="btn-outline py-1.5 text-xs"
          disabled={test.isPending}
          onClick={() =>
            test.mutate(undefined, {
              onSuccess: (r) => (r.status === "created" || r.status === "matched" ? toast.success('Test lead arrived. It\'s tagged "test".') : toast.error(r.error ?? `Test ${r.status}`)),
              onError: (e) => toast.error(errorMessage(e)),
            })
          }
        >
          <FlaskConical className="size-3.5" /> Send a test lead
        </button>
        <Seg value={filter} onChange={setFilter} options={EV_FILTERS} />
      </div>
      {q.isLoading ? (
        <div className="grid place-items-center py-8"><Spinner /></div>
      ) : !q.data?.length ? (
        <p className="rounded-xl border border-dashed border-stone-200 px-4 py-8 text-center text-sm text-stone-500">
          {filter === "all" ? `Nothing yet. Send a test lead, or wait for ${i.label}'s first enquiry.` : "Nothing here."}
        </p>
      ) : (
        <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
          {q.data.map((e) => (
            <li key={e.id} className="px-4 py-2.5 text-sm">
              <div className="flex items-center gap-3">
                <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1", EVENT_STATUS[e.status].cls)}>{EVENT_STATUS[e.status].label}</span>
                {e.test && <span className="rounded bg-violet-50 px-1.5 py-px text-[10px] font-bold text-violet-700">TEST</span>}
                <span className="min-w-0 flex-1 truncate text-stone-700">{e.summary || e.external_id}</span>
                {e.lead_id && <Link to={`/leads/${e.lead_id}`} className="shrink-0 text-xs font-semibold text-brand-700 hover:underline">Open lead</Link>}
                <button className="shrink-0 text-xs text-stone-400 hover:text-stone-700" onClick={() => setOpen(open === e.id ? null : e.id)} title={dateTime(e.created_at)}>
                  {relTime(e.created_at)}
                </button>
              </div>
              {e.error && <p className="mt-1 text-xs text-rose-600">{e.error}</p>}
              {open === e.id && e.payload && (
                <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-stone-50 p-3 text-[11px] text-stone-600">{JSON.stringify(e.payload, null, 2)}</pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
