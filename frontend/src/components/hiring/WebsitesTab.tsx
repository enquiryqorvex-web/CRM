/* Hiring → Website: save the company's website(s), copy the careers link / embed code, see how many applied from each. */
import { useState } from "react";
import { Check, Code2, Copy, ExternalLink, Globe, Link2, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Toggle } from "@/components/hrui";
import { EmptyState, Modal, Spinner } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { cn, relTime } from "@/lib/format";
import { appOrigin, useCareerSites, useHiringAction, useJobs, type CareerSite } from "@/lib/hiring";
import { useUsers } from "@/lib/queries";

function useCopy() {
  const [done, setDone] = useState<string | null>(null);
  return {
    done,
    copy: async (id: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setDone(id);
        setTimeout(() => setDone((d) => (d === id ? null : d)), 1800);
      } catch {
        toast.error("Couldn't copy. Select the text and copy it.");
      }
    },
  };
}

export function embedCode(url: string) {
  return `<iframe src="${url}?embed=1" title="Careers" style="width:100%;min-height:720px;border:0" loading="lazy" id="qorvex-careers"></iframe>
<script>addEventListener("message",function(e){if(e.data&&e.data.type==="qorvex-careers-height"){document.getElementById("qorvex-careers").style.height=e.data.height+"px"}})</script>`;
}

export function WebsitesTab() {
  const q = useCareerSites();
  const jobs = useJobs();
  const act = useHiringAction();
  const [edit, setEdit] = useState<CareerSite | "new" | null>(null);
  const { done, copy } = useCopy();
  const origin = appOrigin(q.data?.app_url);
  const publicJobs = (jobs.data ?? []).filter((j) => j.status === "open" && j.is_public);

  if (q.isLoading) return <div className="grid place-items-center py-16"><Spinner /></div>;
  const sites = q.data?.sites ?? [];

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-4 p-4">
        <div className="min-w-[240px] flex-1">
          <p className="text-sm font-bold text-stone-900">Get applications from your website</p>
          <p className="mt-0.5 text-xs text-stone-500">
            Save your website here, put the link or the code on its Careers page, and every application lands in <b>New</b> with the website's name.
            {" "}{q.data?.public_jobs ?? 0} open job{q.data?.public_jobs === 1 ? " is" : "s are"} shown there.
          </p>
        </div>
        <button className="btn-primary" onClick={() => setEdit("new")}><Plus className="size-4" /> Add website</button>
      </div>

      {q.data && q.data.public_jobs === 0 && (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          No job is marked "Show on our careers website" yet, so the page will be empty. Edit a job to switch it on.
        </p>
      )}

      {!sites.length ? (
        <div className="card">
          <EmptyState icon={<Globe className="size-6" />} title="No website saved yet"
            hint="Add your company website (e.g. yourcompany.com/careers). You'll get a link and a ready-made code to paste there."
            action={<button className="btn-primary" onClick={() => setEdit("new")}><Plus className="size-4" /> Add website</button>} />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {sites.map((s) => {
            const url = `${origin}/careers/${s.key}`;
            return (
              <div key={s.id} className={cn("card space-y-4 p-5", !s.enabled && "opacity-70")}>
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"><Globe className="size-5" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-stone-900">
                      {s.name}
                      {!s.enabled && <span className="chip border-stone-200 bg-stone-50 text-stone-500">Off</span>}
                    </p>
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noreferrer" className="block truncate text-xs text-brand-700 hover:underline">{s.url}</a>
                    ) : (
                      <p className="text-xs text-stone-400">No website address saved</p>
                    )}
                  </div>
                  <button className="btn-ghost p-2" onClick={() => setEdit(s)} aria-label={`Edit ${s.name}`}><Pencil className="size-4" /></button>
                </div>

                <dl className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-stone-50 px-3 py-2"><dt className="text-[11px] text-stone-500">Applications</dt><dd className="text-lg font-bold tabular-nums">{s.applications}</dd></div>
                  <div className="rounded-xl bg-stone-50 px-3 py-2"><dt className="text-[11px] text-stone-500">Last 30 days</dt><dd className="text-lg font-bold tabular-nums">{s.last_30_days}</dd></div>
                  <div className="rounded-xl bg-stone-50 px-3 py-2"><dt className="text-[11px] text-stone-500">Latest</dt><dd className="truncate pt-1 text-xs font-semibold text-stone-700">{s.last_application_at ? relTime(s.last_application_at) : "—"}</dd></div>
                </dl>
                <p className="text-xs text-stone-500">New applicants go to <b>{s.owner_name ?? "nobody yet (recruiters pick them up)"}</b> to call.</p>

                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-stone-700"><Link2 className="size-3.5" /> 1. Link for a "Careers" button or menu</p>
                  <div className="flex gap-2">
                    <input readOnly className="input py-1.5 font-mono text-[12px]" value={url} aria-label={`${s.name} careers link`} onFocus={(e) => e.target.select()} />
                    <button className="btn-outline shrink-0 px-3" onClick={() => copy(`l${s.id}`, url)}>{done === `l${s.id}` ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}</button>
                    <a className="btn-ghost shrink-0 px-3" href={url} target="_blank" rel="noreferrer" aria-label="Open careers page"><ExternalLink className="size-4" /></a>
                  </div>
                  <p className="flex items-center gap-1.5 pt-1 text-xs font-semibold text-stone-700"><Code2 className="size-3.5" /> 2. Or show the jobs inside your website (paste in the page's HTML)</p>
                  <div className="relative">
                    <textarea readOnly className="input min-h-[78px] resize-none py-2 pr-11 font-mono text-[11px] leading-snug text-stone-600" value={embedCode(url)}
                      aria-label={`${s.name} embed code`} onFocus={(e) => e.target.select()} />
                    <button className="btn-outline absolute right-2 top-2 px-2 py-1" onClick={() => copy(`e${s.id}`, embedCode(url))} aria-label="Copy code">
                      {done === `e${s.id}` ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
                    </button>
                  </div>
                  {publicJobs.length > 0 && (
                    <details className="pt-1 text-xs">
                      <summary className="cursor-pointer font-semibold text-stone-700">3. Direct "Apply" links for each job</summary>
                      <ul className="mt-2 space-y-1.5">
                        {publicJobs.map((j) => {
                          const ju = `${url}?job=${j.id}`;
                          return (
                            <li key={j.id} className="flex items-center gap-2">
                              <span className="min-w-0 flex-1 truncate text-stone-600">{j.title} <span className="text-stone-400">({j.code})</span></span>
                              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => copy(`j${s.id}-${j.id}`, ju)}>
                                {done === `j${s.id}-${j.id}` ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />} Copy
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                  <button className="btn-ghost text-xs" disabled={act.isPending}
                    onClick={() => confirm("Make a new link? The old link and code stop working, so you must update your website.") &&
                      act.mutate({ method: "post", url: `/api/hiring/sites/${s.id}/new-key` }, { onSuccess: () => toast.success("New link made. Update your website."), onError: (e) => toast.error(errorMessage(e)) })}>
                    <RefreshCw className="size-3.5" /> New link
                  </button>
                  <div className="flex-1" />
                  <button className="btn-ghost text-xs text-rose-600 hover:bg-rose-50" disabled={act.isPending}
                    onClick={() => confirm(`Remove ${s.name}?`) &&
                      act.mutate({ method: "delete", url: `/api/hiring/sites/${s.id}` }, { onSuccess: () => toast.success("Removed"), onError: (e) => toast.error(errorMessage(e)) })}>
                    <Trash2 className="size-3.5" /> Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {edit && <SiteModal site={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function SiteModal({ site, onClose }: { site: CareerSite | null; onClose: () => void }) {
  const users = useUsers();
  const act = useHiringAction();
  const [f, setF] = useState({ name: site?.name ?? "", url: site?.url ?? "", enabled: site?.enabled ?? true, owner_id: site?.owner_id ?? null as number | null });
  return (
    <Modal open onClose={onClose} title={site ? `Edit ${site.name}` : "Add your website"} width="max-w-lg">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const body = { ...f, url: f.url.trim() || null };
            await act.mutateAsync(site ? { method: "put", url: `/api/hiring/sites/${site.id}`, body } : { method: "post", url: "/api/hiring/sites", body });
            toast.success(site ? "Saved" : "Website added. Copy the link or code below.");
            onClose();
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        <div><label className="label" htmlFor="s-name">Name</label><input id="s-name" className="input" required minLength={2} maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Main website" /></div>
        <div><label className="label" htmlFor="s-url">Website address</label><input id="s-url" className="input" maxLength={300} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="yourcompany.com/careers" /></div>
        <div>
          <label className="label" htmlFor="s-owner">Who calls the new applicants</label>
          <select id="s-owner" className="input" value={f.owner_id ?? ""} onChange={(e) => setF({ ...f, owner_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Nobody fixed (recruiters pick them up)</option>
            {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        {site && <Toggle checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Take applications from this website" />}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={act.isPending}>{act.isPending && <Spinner className="size-4" />} {site ? "Save" : "Add website"}</button>
        </div>
      </form>
    </Modal>
  );
}
