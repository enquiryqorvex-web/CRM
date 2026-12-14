import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, Coins, IndianRupee, Percent, Save, TrendingUp, Wallet } from "lucide-react";
import { toast } from "sonner";
import { PageLoader, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { cn, dateTime } from "@/lib/format";
import { ownerApi } from "@/lib/owner";

/* Owner portal → AI Spend: the AI price list companies pay per action, the switch that charges wallets,
   and what AI really cost us in Gemini vs what companies were charged (profit), per action / company / day. */

interface AiAction {
  key: string;
  label: string;
  unit: string;
  price: number;
  typical_cost: number;
}
interface AiSettings {
  charge_wallet: boolean;
  usd_inr: number;
  low_balance_alert: number;
  actions: AiAction[];
  model_prices: Record<string, [number, number]>;
}
interface Agg {
  qty: number;
  charged: number;
  cost: number;
  profit: number;
}
interface Spend {
  days: number;
  charge_wallet: boolean;
  totals: Agg & { companies: number; failed_cost: number };
  by_action: (Agg & { key: string; label: string; unit: string; avg_cost: number })[];
  by_company: (Agg & { org_id: number; name: string; wallet_balance: number; low_balance: boolean })[];
  daily: { date: string; charged: number; cost: number }[];
}
interface OrgAi {
  by_action: (Agg & { key: string; label: string; unit: string })[];
  recent: { id: number; label: string; units: number; charged: number; cost: number; tokens: number; model: string | null; status: string; created_at: string }[];
}

export const rupee = (n: number, d = 2) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: n && Math.abs(n) < 1 ? 2 : 0, maximumFractionDigits: d })}`;
const qtyOf = (q: number, unit: string) => `${q.toLocaleString("en-IN", { maximumFractionDigits: unit === "minute" ? 1 : 0 })} ${unit}${q === 1 ? "" : "s"}`;
const marginX = (price: number, cost: number) => (cost > 0 ? `${(price / cost).toFixed(1)}×` : "—");

function useSettings() {
  return useQuery({ queryKey: ["owner", "ai-settings"], queryFn: async () => (await ownerApi.get<AiSettings>("/api/owner/ai/settings")).data });
}

export default function OwnerAiSpend() {
  const [days, setDays] = useState(30);
  const spend = useQuery({ queryKey: ["owner", "ai-spend", days], queryFn: async () => (await ownerApi.get<Spend>(`/api/owner/ai/spend?days=${days}`)).data });
  const settings = useSettings();
  const s = spend.data;
  const t = s?.totals;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-extrabold text-stone-900">
            <Coins className="size-5 text-brand-600" /> AI Spend
          </h1>
          <p className="mt-0.5 text-sm text-stone-500">What companies pay you for AI, what Gemini costs you, and your profit.</p>
        </div>
        <div className="inline-flex rounded-xl bg-stone-100 p-1">
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold transition", days === d ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-700")}
            >
              {d} days
            </button>
          ))}
        </div>
      </div>

      {settings.data && !settings.data.charge_wallet && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <p>
            <b>Wallet charging is OFF.</b> AI usage and its Gemini cost are being tracked, but no company is charged yet. Turn on
            <b> Charge wallets</b> below once companies have credits.
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Big icon={Wallet} label="Charged to companies" value={t ? rupee(t.charged) : "…"} hint={t ? `${t.companies} compan${t.companies === 1 ? "y" : "ies"} used AI` : ""} />
        <Big icon={IndianRupee} label="Gemini cost (yours)" value={t ? rupee(t.cost) : "…"} hint={t && t.failed_cost ? `incl. ${rupee(t.failed_cost)} on failed calls` : "real tokens × model price"} />
        <Big
          icon={TrendingUp}
          label="Profit"
          value={t ? rupee(t.profit) : "…"}
          hint={t && t.cost > 0 ? `${marginX(t.charged, t.cost)} of cost` : ""}
          tone={t ? (t.profit >= 0 ? "good" : "bad") : undefined}
        />
        <Big icon={Percent} label="Margin" value={t && t.charged > 0 ? `${Math.round((t.profit / t.charged) * 100)}%` : "—"} hint="profit ÷ charged" />
      </div>

      {s && s.daily.length > 0 && <Daily rows={s.daily} />}

      {settings.isLoading ? <PageLoader /> : settings.data && <PriceList s={settings.data} spend={s} />}

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="card overflow-hidden">
          <h2 className="border-b border-stone-100 px-4 py-3 text-sm font-bold text-stone-800">Spend by AI feature</h2>
          {!s ? (
            <PageLoader />
          ) : !s.by_action.length ? (
            <p className="p-6 text-center text-sm text-stone-500">No AI used in this period.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                <tr>
                  <th className="px-4 py-2">Feature</th>
                  <th className="px-4 py-2 text-right">Charged</th>
                  <th className="px-4 py-2 text-right">Cost</th>
                  <th className="px-4 py-2 text-right">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {s.by_action.map((a) => (
                  <tr key={a.key}>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-stone-800">{a.label}</p>
                      <p className="text-xs text-stone-500">{qtyOf(a.qty, a.unit)} · avg cost {rupee(a.avg_cost, 3)}</p>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{rupee(a.charged)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">{rupee(a.cost)}</td>
                    <td className={cn("px-4 py-2.5 text-right font-semibold tabular-nums", a.profit >= 0 ? "text-emerald-700" : "text-rose-600")}>{rupee(a.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card overflow-hidden">
          <h2 className="border-b border-stone-100 px-4 py-3 text-sm font-bold text-stone-800">Spend by company</h2>
          {!s ? (
            <PageLoader />
          ) : !s.by_company.length ? (
            <p className="p-6 text-center text-sm text-stone-500">No company used AI in this period.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                <tr>
                  <th className="px-4 py-2">Company</th>
                  <th className="px-4 py-2 text-right">Charged</th>
                  <th className="px-4 py-2 text-right">Cost</th>
                  <th className="px-4 py-2 text-right">Wallet</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {s.by_company.map((c) => (
                  <tr key={c.org_id}>
                    <td className="px-4 py-2.5 font-semibold text-stone-800">{c.name}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{rupee(c.charged)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">{rupee(c.cost)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <span className={cn("font-semibold tabular-nums", c.low_balance ? "text-rose-600" : "text-stone-800")}>{rupee(c.wallet_balance)}</span>
                      {c.low_balance && <span className="ml-1.5 rounded-full bg-rose-50 px-1.5 py-px text-[10px] font-bold text-rose-700">Low</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}

function Big({ icon: Icon, label, value, hint, tone }: { icon: typeof Wallet; label: string; value: string; hint?: string; tone?: "good" | "bad" }) {
  return (
    <div className="card p-4">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-500">
        <Icon className="size-3.5" /> {label}
      </p>
      <p className={cn("mt-1.5 text-2xl font-extrabold tabular-nums", tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-rose-600" : "text-stone-900")}>{value}</p>
      {hint && <p className="text-[11px] text-stone-400">{hint}</p>}
    </div>
  );
}

function Daily({ rows }: { rows: Spend["daily"] }) {
  const max = Math.max(...rows.map((r) => Math.max(r.charged, r.cost)), 0.01);
  return (
    <section className="card p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-stone-800">Daily</h2>
        <p className="flex items-center gap-3 text-[11px] text-stone-500">
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-brand-500" /> Charged</span>
          <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-stone-300" /> Gemini cost</span>
        </p>
      </div>
      <div className="mt-3 flex h-28 items-end gap-1 overflow-x-auto">
        {rows.map((r) => (
          <div key={r.date} className="flex h-full min-w-4 flex-1 items-end justify-center gap-px" title={`${r.date}: charged ${rupee(r.charged)}, cost ${rupee(r.cost)}`}>
            <div className="w-1/2 rounded-t bg-brand-500" style={{ height: `${(r.charged / max) * 100}%` }} />
            <div className="w-1/2 rounded-t bg-stone-300" style={{ height: `${(r.cost / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-stone-400">
        <span>{rows[0].date}</span>
        <span>{rows[rows.length - 1].date}</span>
      </div>
    </section>
  );
}

function PriceList({ s, spend }: { s: AiSettings; spend?: Spend }) {
  const qc = useQueryClient();
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [charge, setCharge] = useState(s.charge_wallet);
  const [usd, setUsd] = useState(String(s.usd_inr));
  const [low, setLow] = useState(String(s.low_balance_alert));
  const [models, setModels] = useState<Record<string, [string, string]>>({});
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    setPrices(Object.fromEntries(s.actions.map((a) => [a.key, String(a.price)])));
    setCharge(s.charge_wallet);
    setUsd(String(s.usd_inr));
    setLow(String(s.low_balance_alert));
    setModels(Object.fromEntries(Object.entries(s.model_prices).map(([m, p]) => [m, [String(p[0]), String(p[1])]])));
  }, [s]);
  const realCost = useMemo(() => Object.fromEntries((spend?.by_action ?? []).filter((a) => a.qty > 0).map((a) => [a.key, a.avg_cost])), [spend]);

  const save = useMutation({
    mutationFn: async () =>
      (
        await ownerApi.put<AiSettings>("/api/owner/ai/settings", {
          charge_wallet: charge,
          usd_inr: Number(usd),
          low_balance_alert: Number(low),
          prices: Object.fromEntries(Object.entries(prices).map(([k, v]) => [k, Number(v)])),
          model_prices: Object.fromEntries(Object.entries(models).map(([m, p]) => [m, [Number(p[0]), Number(p[1])]])),
        })
      ).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["owner"] }),
  });
  const dirty =
    charge !== s.charge_wallet ||
    Number(usd) !== s.usd_inr ||
    Number(low) !== s.low_balance_alert ||
    s.actions.some((a) => Number(prices[a.key]) !== a.price) ||
    Object.entries(s.model_prices).some(([m, p]) => Number(models[m]?.[0]) !== p[0] || Number(models[m]?.[1]) !== p[1]);

  async function submit() {
    if (charge && !s.charge_wallet && !confirm("Turn on wallet charging? Every AI action will take credits from the company's wallet, and AI stops for companies with an empty wallet.")) return;
    try {
      await save.mutateAsync();
      toast.success("AI pricing saved");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-stone-800">AI price list</h2>
          <p className="text-xs text-stone-500">What each company pays from its wallet per AI action. Charged only when the AI succeeds.</p>
        </div>
        <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-stone-200 px-3 py-2">
          <span className="text-sm font-semibold text-stone-800">Charge wallets</span>
          <button
            type="button"
            role="switch"
            aria-checked={charge}
            onClick={() => setCharge(!charge)}
            className={cn("relative h-6 w-11 rounded-full transition", charge ? "bg-emerald-600" : "bg-stone-300")}
          >
            <span className={cn("absolute top-0.5 size-5 rounded-full bg-white shadow transition-all", charge ? "left-[22px]" : "left-0.5")} />
          </button>
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-4 py-2">AI action</th>
              <th className="px-4 py-2 text-right">Your cost (approx.)</th>
              <th className="px-4 py-2 text-right">Real avg cost</th>
              <th className="px-4 py-2">Customer price</th>
              <th className="px-4 py-2 text-right">Margin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {s.actions.map((a) => {
              const price = Number(prices[a.key] ?? a.price);
              const real = realCost[a.key];
              const basis = real ?? a.typical_cost;
              const thin = basis > 0 && price / basis < 2;
              return (
                <tr key={a.key}>
                  <td className="px-4 py-2.5 font-semibold text-stone-800">{a.label}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">
                    {rupee(a.typical_cost)} / {a.unit}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">{real !== undefined ? `${rupee(real, 3)} / ${a.unit}` : "—"}</td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-stone-400">₹</span>
                      <input
                        type="number"
                        min={0}
                        max={1000}
                        step="0.05"
                        className="input w-24 py-1.5 tabular-nums"
                        value={prices[a.key] ?? ""}
                        onChange={(e) => setPrices({ ...prices, [a.key]: e.target.value })}
                        aria-label={`${a.label} price`}
                      />
                      <span className="text-xs text-stone-500">/ {a.unit}</span>
                    </div>
                  </td>
                  <td className={cn("px-4 py-2.5 text-right font-bold tabular-nums", thin ? "text-rose-600" : "text-emerald-700")} title={real !== undefined ? "Based on real average cost" : "Based on approx. cost"}>
                    {marginX(price, basis)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-stone-100 px-4 py-3">
        <button type="button" className="flex items-center gap-1 text-xs font-semibold text-stone-500 hover:text-stone-800" onClick={() => setAdvanced(!advanced)}>
          <ChevronDown className={cn("size-3.5 transition", advanced && "rotate-180")} /> Cost settings (exchange rate, Gemini prices, low-balance alert)
        </button>
        {advanced && (
          <div className="mt-3 grid gap-4 lg:grid-cols-[200px_200px_1fr]">
            <label className="block">
              <span className="label">USD → INR</span>
              <input type="number" min={50} max={200} step="0.5" className="input" value={usd} onChange={(e) => setUsd(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Low-balance alert below (₹)</span>
              <input type="number" min={0} step="10" className="input" value={low} onChange={(e) => setLow(e.target.value)} />
            </label>
            <div>
              <span className="label">Gemini price, USD per 1M tokens (input / output)</span>
              <div className="space-y-1.5">
                {Object.entries(models).map(([m, p]) => (
                  <div key={m} className="flex items-center gap-2 text-xs">
                    <code className="w-44 truncate text-stone-700">{m}</code>
                    <input type="number" min={0} step="0.01" className="input w-20 py-1" value={p[0]} onChange={(e) => setModels({ ...models, [m]: [e.target.value, p[1]] })} aria-label={`${m} input price`} />
                    <input type="number" min={0} step="0.01" className="input w-20 py-1" value={p[1]} onChange={(e) => setModels({ ...models, [m]: [p[0], e.target.value] })} aria-label={`${m} output price`} />
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-stone-400">The Flash fallback models double in price on 1 Jan 2027 (to 1.50 / 7.50). Update them then.</p>
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center justify-end gap-3 border-t border-stone-100 bg-stone-50/60 px-4 py-3">
        {dirty && <span className="text-xs text-amber-700">Unsaved changes</span>}
        <button className="btn-primary" onClick={submit} disabled={!dirty || save.isPending}>
          {save.isPending ? <Spinner className="size-4" /> : <Save className="size-4" />} Save pricing
        </button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ company modal tab */

export function CompanyAiTab({ orgId }: { orgId: number }) {
  const q = useQuery({ queryKey: ["owner", "org-ai", orgId], queryFn: async () => (await ownerApi.get<OrgAi>(`/api/owner/orgs/${orgId}/ai?days=30`)).data });
  if (q.isLoading || !q.data) return <PageLoader />;
  const d = q.data;
  const tot = d.by_action.reduce((a, x) => ({ charged: a.charged + x.charged, cost: a.cost + x.cost }), { charged: 0, cost: 0 });
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-3 gap-4 rounded-xl bg-stone-50 p-4 text-sm">
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">Charged (30 days)</dt>
          <dd className="mt-0.5 text-lg font-bold tabular-nums">{rupee(tot.charged)}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">Gemini cost</dt>
          <dd className="mt-0.5 text-lg font-bold tabular-nums text-stone-600">{rupee(tot.cost)}</dd>
        </div>
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-stone-400">Profit</dt>
          <dd className={cn("mt-0.5 text-lg font-bold tabular-nums", tot.charged - tot.cost >= 0 ? "text-emerald-700" : "text-rose-600")}>{rupee(tot.charged - tot.cost)}</dd>
        </div>
      </dl>
      {!d.by_action.length ? (
        <p className="rounded-xl bg-stone-50 p-4 text-center text-sm text-stone-500">This company hasn't used AI yet.</p>
      ) : (
        <>
          <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
            {d.by_action.map((a) => (
              <li key={a.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div>
                  <p className="font-medium text-stone-800">{a.label}</p>
                  <p className="text-xs text-stone-500">{qtyOf(a.qty, a.unit)}</p>
                </div>
                <p className="text-right tabular-nums">
                  <span className="font-bold">{rupee(a.charged)}</span>
                  <span className="block text-[11px] text-stone-400">cost {rupee(a.cost)}</span>
                </p>
              </li>
            ))}
          </ul>
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-stone-400">Latest AI actions</p>
            <ul className="max-h-64 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200">
              {d.recent.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-stone-800">
                      {r.label} {r.status === "failed" && <span className="rounded bg-rose-50 px-1 font-semibold text-rose-700">failed, not charged</span>}
                    </p>
                    <p className="text-stone-400">
                      {dateTime(r.created_at)} · {r.tokens.toLocaleString("en-IN")} tokens{r.model ? ` · ${r.model}` : ""}
                    </p>
                  </div>
                  <p className="shrink-0 text-right tabular-nums">
                    <span className="font-semibold text-stone-800">{r.charged ? `−${rupee(r.charged)}` : "₹0"}</span>
                    <span className="block text-stone-400">cost {rupee(r.cost, 3)}</span>
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
