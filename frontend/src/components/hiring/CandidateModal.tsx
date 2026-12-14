/* Add a candidate (optionally straight into a job) or edit one. Warns live if the email/phone is already on file. */
import { useEffect, useState } from "react";
import { AlertTriangle, FileText, Upload } from "lucide-react";
import { toast } from "sonner";
import { Modal } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { HSTAGE, SOURCE_LABEL, useHiringAction, useJobs, type CandidateT, type DupMatch } from "@/lib/hiring";
import { useUsers } from "@/lib/queries";
import { useQueryClient } from "@tanstack/react-query";

function num(v: string): number | null {
  const n = Number(v);
  return v.trim() === "" || Number.isNaN(n) ? null : n;
}

export function CandidateModal({ candidate, jobId, onClose, onOpen }: {
  candidate?: CandidateT; jobId?: number; onClose: () => void; onOpen?: (applicationId: number) => void;
}) {
  const jobs = useJobs();
  const users = useUsers();
  const act = useHiringAction();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: candidate?.name ?? "", email: candidate?.email ?? "", phone: candidate?.phone ?? "", location: candidate?.location ?? "",
    current_company: candidate?.current_company ?? "", current_title: candidate?.current_title ?? "",
    experience_years: candidate?.experience_years?.toString() ?? "", current_ctc: candidate?.current_ctc ? String(candidate.current_ctc / 100000) : "",
    expected_ctc: candidate?.expected_ctc ? String(candidate.expected_ctc / 100000) : "", notice_days: candidate?.notice_days?.toString() ?? "",
    skills: (candidate?.skills ?? []).join(", "), source: candidate?.source ?? "job_portal", source_detail: candidate?.source_detail ?? "",
    linkedin_url: candidate?.linkedin_url ?? "", notes: candidate?.notes ?? "",
  });
  const [job, setJob] = useState<number | "">(jobId ?? "");
  const [owner, setOwner] = useState<number | "">("");
  const [file, setFile] = useState<File | null>(null);
  const [dupes, setDupes] = useState<DupMatch[]>([]);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });

  // live duplicate warning
  useEffect(() => {
    const email = f.email.trim(), phone = f.phone.replace(/\D/g, "");
    if (!email.includes("@") && phone.length < 8) return setDupes([]);
    const t = setTimeout(async () => {
      try {
        const r = await api.post<{ matches: DupMatch[] }>("/api/hiring/candidates/check", { email: email || null, phone: phone || null, exclude_id: candidate?.id });
        setDupes(r.data.matches);
      } catch { /* the save will tell */ }
    }, 400);
    return () => clearTimeout(t);
  }, [f.email, f.phone, candidate?.id]);

  async function submit(e: React.FormEvent, force = false) {
    e.preventDefault();
    if (!f.email.trim() && !f.phone.trim()) return toast.error("Add an email or a phone number");
    const body = {
      ...f, email: f.email.trim() || null, phone: f.phone.trim() || null, location: f.location.trim() || null,
      current_company: f.current_company.trim() || null, current_title: f.current_title.trim() || null,
      experience_years: num(f.experience_years), notice_days: num(f.notice_days),
      current_ctc: num(f.current_ctc) != null ? num(f.current_ctc)! * 100000 : null, expected_ctc: num(f.expected_ctc) != null ? num(f.expected_ctc)! * 100000 : null,
      skills: f.skills.split(",").map((s) => s.trim()).filter(Boolean), source_detail: f.source_detail.trim() || null,
      linkedin_url: f.linkedin_url.trim() || null, notes: f.notes.trim() || null,
    };
    try {
      const r = candidate
        ? await act.mutateAsync({ method: "put", url: `/api/hiring/candidates/${candidate.id}`, body })
        : await act.mutateAsync({ method: "post", url: "/api/hiring/candidates", body: { ...body, job_id: job || null, owner_id: owner || null, force } });
      if (file) {
        const fd = new FormData();
        fd.append("file", file);
        try {
          await api.post(`/api/hiring/candidates/${r.id}/resume`, fd);
        } catch (err) {
          toast.error(errorMessage(err, "Saved, but the resume didn't upload"));
        }
        qc.invalidateQueries({ queryKey: ["hiring"] });
      }
      toast.success(candidate ? "Candidate saved" : job ? `${f.name} added to the pipeline` : `${f.name} added`);
      onClose();
      if (!candidate && r.application_id && onOpen) onOpen(r.application_id);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't save"));
    }
  }

  const openJobs = (jobs.data ?? []).filter((j) => j.status !== "closed");
  return (
    <Modal open onClose={onClose} title={candidate ? `Edit ${candidate.name}` : "Add candidate"} width="max-w-3xl">
      <form onSubmit={(e) => submit(e)} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="c-name">Full name</label>
            <input id="c-name" className="input" required minLength={2} maxLength={150} value={f.name} onChange={(e) => set("name", e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="c-phone">Phone</label>
            <input id="c-phone" className="input" inputMode="tel" maxLength={30} value={f.phone} onChange={(e) => set("phone", e.target.value)} placeholder="98400 12345" />
          </div>
          <div>
            <label className="label" htmlFor="c-email">Email</label>
            <input id="c-email" type="email" className="input" maxLength={255} value={f.email} onChange={(e) => set("email", e.target.value)} />
          </div>
          {dupes.length > 0 && (
            <div className="rounded-xl bg-amber-50 p-3 text-sm ring-1 ring-amber-200 sm:col-span-2">
              <p className="flex items-center gap-1.5 font-bold text-amber-900"><AlertTriangle className="size-4" /> Already in your candidates</p>
              {dupes.map((d) => (
                <p key={d.id} className="mt-1 text-xs text-amber-900">
                  <b>{d.name}</b> (same {d.matched_on}){d.applications.length ? ": " + d.applications.map((a) => `${a.job} · ${HSTAGE[a.stage].label}`).join(", ") : ""}
                </p>
              ))}
              {!candidate && <p className="mt-1 text-xs text-amber-800">Find them under Candidates and add them to this job instead, or save anyway if it's really someone else.</p>}
            </div>
          )}
          <div>
            <label className="label" htmlFor="c-title">Current role</label>
            <input id="c-title" className="input" maxLength={150} value={f.current_title} onChange={(e) => set("current_title", e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="c-co">Current company</label>
            <input id="c-co" className="input" maxLength={150} value={f.current_company} onChange={(e) => set("current_company", e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="c-exp">Experience (yrs)</label>
              <input id="c-exp" className="input" inputMode="decimal" value={f.experience_years} onChange={(e) => set("experience_years", e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="c-notice">Notice (days)</label>
              <input id="c-notice" className="input" inputMode="numeric" value={f.notice_days} onChange={(e) => set("notice_days", e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="c-cur">Current CTC (L)</label>
              <input id="c-cur" className="input" inputMode="decimal" value={f.current_ctc} onChange={(e) => set("current_ctc", e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="c-exp-ctc">Expected CTC (L)</label>
              <input id="c-exp-ctc" className="input" inputMode="decimal" value={f.expected_ctc} onChange={(e) => set("expected_ctc", e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="c-loc">Lives in</label>
            <input id="c-loc" className="input" maxLength={120} value={f.location} onChange={(e) => set("location", e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="c-src">Came from</label>
              <select id="c-src" className="input" value={f.source} onChange={(e) => set("source", e.target.value)}>
                {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="c-srcd">{f.source === "referral" ? "Referred by" : "Which one"}</label>
              <input id="c-srcd" className="input" maxLength={150} value={f.source_detail} onChange={(e) => set("source_detail", e.target.value)}
                placeholder={f.source === "job_portal" ? "Naukri" : ""} />
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="c-skills">Skills (comma separated)</label>
            <input id="c-skills" className="input" value={f.skills} onChange={(e) => set("skills", e.target.value)} />
          </div>
          {!candidate && (
            <>
              <div>
                <label className="label" htmlFor="c-job">Add to job</label>
                <select id="c-job" className="input" value={job} onChange={(e) => setJob(e.target.value ? Number(e.target.value) : "")}>
                  <option value="">Just save the profile</option>
                  {openJobs.map((j) => <option key={j.id} value={j.id}>{j.title} ({j.code})</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="c-owner">Who calls them</label>
                <select id="c-owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : "")} disabled={!job}>
                  <option value="">Nobody yet</option>
                  {users.data?.filter((u) => u.is_active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            </>
          )}
          <div className="sm:col-span-2">
            <span className="label">Resume</span>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-stone-300 px-4 py-3 text-sm text-stone-600 hover:border-brand-400 hover:bg-brand-50/40">
              {file ? <FileText className="size-5 text-brand-600" /> : <Upload className="size-5 text-stone-400" />}
              <span className="min-w-0 flex-1 truncate">{file ? file.name : candidate?.resume_name ? `${candidate.resume_name} (choose a file to replace)` : "PDF or Word, up to 5 MB"}</span>
              <input type="file" className="sr-only" accept=".pdf,.doc,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="c-notes">Notes</label>
            <textarea id="c-notes" className="input min-h-16" maxLength={5000} value={f.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
          {!candidate && dupes.length > 0 ? (
            <button type="button" className="btn-primary" disabled={act.isPending} onClick={(e) => submit(e as unknown as React.FormEvent, true)}>Save anyway</button>
          ) : (
            <button className="btn-primary" disabled={act.isPending}>Save</button>
          )}
        </div>
      </form>
    </Modal>
  );
}
