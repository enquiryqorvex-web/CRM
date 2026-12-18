"""AI Recruitment: resume scores (basic + AI with the fairness filter), bulk resume import, screening links,
interview reminders, missed-interview follow-up, the AI dashboard, agency clients and talent search.

Safe: temporary database, a fake AI model, fake email. No network.

    cd backend
    python -m tests.test_recruit_ai
"""

import io
import os
import sys
import tempfile
import zipfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"
os.environ["PUBLIC_APP_URL"] = "https://hire.example.test"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app import recruit_ai as AI  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AiUsage, User  # noqa: E402
from app.recruit_models import Candidate, Interview, InterviewPanel, JobApplication, RecruitActivity  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def docx(text_lines: list[str]) -> bytes:
    body = "".join(f"<w:p><w:r><w:t>{t}</w:t></w:r></w:p>" for t in text_lines)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", f'<w:document xmlns:w="w"><w:body>{body}</w:body></w:document>')
    return buf.getvalue()


def pdf(lines: list[str]) -> bytes:
    from fpdf import FPDF

    p = FPDF()
    p.add_page()
    p.set_font("Helvetica", size=12)
    for ln in lines:
        p.cell(0, 8, ln, new_x="LMARGIN", new_y="NEXT")
    return bytes(p.output())


class FakeLLM:
    name, model = "gemini", "fake"
    calls = 0

    def generate_structured(self, *, system, prompt, schema):
        FakeLLM.calls += 1
        assert "Never consider or mention age" in system and "<data>" in prompt
        if schema is AI.ParsedResume:
            return schema(name="Meena Raman", email="meena.r@example.com", phone="98765 43210", current_title="Inside Sales Executive",
                          experience_years=4, skills=["Sales", "Tamil", "CRM"], score=91, verdict="weak", reason="Four years of B2B inside sales.",
                          strengths=["Strong B2B sales", "Young and energetic"], gaps=["No field sales"], matched_skills=["Sales", "Tamil"])
        if schema is AI.ScreenReview:
            return schema(score=72, summary="Fits the budget; 30 days notice.", flags=["Married, may relocate"])
        return schema(score=85, verdict="maybe", reason="Has sales and Tamil, 3 years experience.",
                      strengths=["3 years selling to SMEs", "Female candidate"], gaps=["No CRM tool mentioned"],
                      matched_skills=["Sales"], missing_skills=["CRM"])


sent: list[dict] = []
AI.smtp_config = lambda org: object()
AI.send_email = lambda db, org, **kw: sent.append(kw)

with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, P, K = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id

    meta = c.get("/api/hiring/meta", headers=M).json()
    ok(meta["ai_ready"] is False and meta["agency_mode"] is False, "meta says AI is off (no key) and agency mode is off")

    job = {"title": "Sales Executive", "location": "Chennai", "skills": ["Sales", "Tamil", "CRM"], "exp_min": 2, "exp_max": 6,
           "salary_min": 300000, "salary_max": 500000, "screening_questions": ["  Have you sold software before?  ", ""],
           "rounds": [{"name": "HR round", "mode": "phone", "duration_min": 30}]}
    j1 = c.post("/api/hiring/jobs", json=job, headers=M).json()
    ok(j1["ai_auto"] is True and j1["screening_questions"] == ["Have you sold software before?"], "job saves AI auto-score + its screening questions")

    # ---------------------------------------------------------------- basic score (no AI key)
    cand = {"name": "Arjun Mehta", "email": "arjun@example.com", "phone": "9840011111", "experience_years": 3, "skills": ["Sales", "Tamil"],
            "job_id": j1["id"], "owner_id": ids["priya"]}
    a1 = c.post("/api/hiring/candidates", json=cand, headers=M).json()["application_id"]
    with SessionLocal() as db:
        ok(db.get(JobApplication, a1).ai_status == "pending", "new applicant is queued for the AI score")
    ok(AI.process_pending() == 1, "background pass scores it")
    d = c.get(f"/api/hiring/applications/{a1}", headers=M).json()
    ok(d["ai"]["status"] == "done" and d["ai"]["engine"] == "basic", "without an AI key a basic keyword match is used")
    ok(d["ai"]["matched_skills"] == ["Sales", "Tamil"] and d["ai"]["missing_skills"] == ["CRM"], "basic match lists found / missing skills")
    ok(d["ai"]["score"] == round(100 * (0.7 * 2 / 3 + 0.3)), f"basic score = skills 70% + experience 30% ({d['ai']['score']})")
    ok(d["stage"] == "new", "AI never moves the candidate by itself")
    card = next(x for x in c.get("/api/hiring/applications", headers=M).json() if x["id"] == a1)
    ok(card["ai_score"] == d["ai"]["score"] and card["ai_verdict"] == d["ai"]["verdict"], "board card shows the AI score")

    # ---------------------------------------------------------------- AI score with the fairness filter
    AI.get_llm = lambda: FakeLLM()
    import app.api.recruit_ai as api_ai  # noqa: E402

    api_ai.get_llm = lambda: FakeLLM()
    ok(c.post(f"/api/hiring/applications/{a1}/ai-score", headers=K).status_code == 404, "someone else's caller can't score it")
    r = c.post(f"/api/hiring/applications/{a1}/ai-score", headers=P)
    ok(r.status_code == 200, f"assigned caller can re-score ({r.status_code})")
    s = r.json()
    ok(s["score"] == 85 and s["verdict"] == "strong" and s["engine"] == "ai", "verdict follows the score (85 → strong), not the model's label")
    ok(s["strengths"] == ["3 years selling to SMEs"], "a strength that mentions gender is dropped")
    with SessionLocal() as db:
        ok(db.query(AiUsage).filter(AiUsage.org_id == org_id, AiUsage.action == "resume_score").count() == 1, "AI score is metered for billing")
        ok(db.query(RecruitActivity).filter(RecruitActivity.application_id == a1, RecruitActivity.outcome == "ai_score").count() == 2,
           "each score is written on the timeline")

    # ---------------------------------------------------------------- resume upload → text → re-score
    cid = d["candidate"]["id"]
    r = c.post(f"/api/hiring/candidates/{cid}/resume", headers=M,
               files={"file": ("arjun.pdf", pdf(["Arjun Mehta", "3 years in SME sales", "Salesforce CRM daily"]), "application/pdf")})
    ok(r.status_code == 200, "resume uploads")
    with SessionLocal() as db:
        cd = db.get(Candidate, cid)
        ok("Salesforce CRM daily" in (cd.resume_text or ""), "PDF text is pulled out for the AI")
        ok(db.get(JobApplication, a1).ai_status == "pending", "new resume queues a fresh score")
    found = c.get("/api/hiring/candidates", params={"q": "salesforce"}, headers=M).json()
    ok([x["id"] for x in found] == [cid], "talent search looks inside resume text")
    ok(c.get("/api/hiring/candidates", params={"min_exp": 5}, headers=M).json() == [] or all((x["experience_years"] or 0) >= 5 for x in
       c.get("/api/hiring/candidates", params={"min_exp": 5}, headers=M).json()), "experience filter works")

    # ---------------------------------------------------------------- bulk import
    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w") as z:
        z.writestr("folder/meena_resume.docx", docx(["MEENA RAMAN", "meena.r@example.com", "Inside sales, 4 years"]))
        z.writestr("notes.txt", "not a resume")
        z.writestr("__MACOSX/._meena_resume.docx", "junk")
    files = [
        ("files", ("batch.zip", zbuf.getvalue(), "application/zip")),
        ("files", ("arjun_cv.docx", docx(["Arjun Mehta", "arjun@example.com"]), "application/octet-stream")),
        ("files", ("fake.pdf", b"hello not a pdf", "application/pdf")),
    ]
    AI.get_llm = lambda: None  # first without AI: basic parse
    ok(c.post(f"/api/hiring/jobs/{j1['id']}/import", files=files, headers=P).status_code == 403, "reps can't bulk import")
    r = c.post(f"/api/hiring/jobs/{j1['id']}/import", files=files, data={"owner_id": str(ids["karthik"])}, headers=M)
    ok(r.status_code == 200, f"bulk import runs ({r.status_code} {r.text[:200]})")
    res = r.json()
    by = {x["file"]: x for x in res["results"]}
    ok(by["meena_resume.docx"]["status"] == "created" and by["meena_resume.docx"]["name"] == "Meena Raman", "resume inside a ZIP becomes a candidate (name read)")
    ok(by["arjun_cv.docx"]["status"] == "already", "same email already in this job is not added twice")
    ok(by["notes.txt"]["status"] == "failed" and by["fake.pdf"]["status"] == "failed", "non-resumes and fake PDFs are refused")
    ok("._meena_resume.docx" not in by, "Mac junk inside the ZIP is skipped")
    with SessionLocal() as db:
        meena = db.query(Candidate).filter(Candidate.email == "meena.r@example.com").one()
        ma = db.query(JobApplication).filter(JobApplication.candidate_id == meena.id).one()
        ok(meena.resume_path and "Inside sales" in (meena.resume_text or ""), "imported resume file + text are kept")
        ok(ma.owner_id == ids["karthik"] and ma.ai_status == "done", "assigned to the chosen caller and scored (background pass)")
        ok(db.query(RecruitActivity).filter(RecruitActivity.application_id == ma.id, RecruitActivity.outcome == "import").count() == 1, "import is logged")

    j2 = c.post("/api/hiring/jobs", json={**job, "title": "Telecaller"}, headers=M).json()
    AI.get_llm = lambda: FakeLLM()
    r = c.post(f"/api/hiring/jobs/{j2['id']}/import", headers=M,
               files=[("files", ("m.pdf", pdf(["Meena R", "Phone 98765 43210"]), "application/pdf")),
                      ("files", ("blank.docx", docx(["Just some text"]), "application/octet-stream"))])
    res = r.json()
    by = {x["file"]: x for x in res["results"]}
    ok(by["m.pdf"]["status"] == "existing", "AI-read phone matches the existing candidate (no duplicate person)")
    ok(by["m.pdf"]["score"] == 91 and by["m.pdf"]["verdict"] == "strong", "AI import scores in the same call")
    ok(by["blank.docx"]["status"] == "already", "second file read as the same person is not added twice")
    with SessionLocal() as db:
        ok(db.query(Candidate).filter(Candidate.email == "meena.r@example.com").count() == 1, "still one Meena")
        ok(db.query(AiUsage).filter(AiUsage.action == "resume_import").count() >= 1, "AI import is metered")

    # ---------------------------------------------------------------- score all
    r = c.post(f"/api/hiring/jobs/{j1['id']}/ai-score", json={"rescore": True}, headers=M)
    ok(r.status_code == 200 and r.json()["queued"] >= 1, "score all queues the job's applicants")

    # ---------------------------------------------------------------- screening link
    r = c.post(f"/api/hiring/applications/{a1}/screening-link", json={"email": True}, headers=P)
    ok(r.status_code == 200, "caller sends the screening link")
    link = r.json()
    ok(link["url"].startswith("https://hire.example.test/screen/") and link["email"]["ok"], "link uses the public app URL and is emailed")
    ok(link["whatsapp"].startswith("https://wa.me/919840011111?text="), "WhatsApp click-to-chat link is ready")
    key = link["url"].rsplit("/", 1)[1]
    ok(c.get("/api/public/screen/short").status_code == 404, "bad key → 404")
    pg = c.get(f"/api/public/screen/{key}").json()
    qids = [q["id"] for q in pg["questions"]]
    ok(pg["job"] == "Sales Executive" and "relocate" in qids and "q1" in qids, "page shows built-in, location and the job's own questions")
    ok(c.post(f"/api/public/screen/{key}", json={"answers": {"location": "Madurai"}}).status_code == 422, "salary / notice / experience are required")
    ans = {"experience": "3", "expected_ctc": "4,80,000", "current_ctc": "350000", "notice_days": "30", "location": "Madurai", "relocate": "yes",
           "q1": "Yes, sold a billing app"}
    r = c.post(f"/api/public/screen/{key}", json={"answers": ans})
    ok(r.status_code == 200, f"candidate submits answers ({r.status_code} {r.text[:120]})")
    ok(c.post(f"/api/public/screen/{key}", json={"answers": ans}).status_code == 409, "can't answer twice")
    d = c.get(f"/api/hiring/applications/{a1}", headers=M).json()
    ok(d["candidate"]["expected_ctc"] == 480000 and d["candidate"]["notice_days"] == 30 and d["candidate"]["location"] == "Madurai",
       "answers fill the candidate record")
    ok(d["stage"] == "screening", "answering moves New → Screening")
    ok(d["screening"]["score"] == 72 and d["screening"]["flags"] == [], "AI review saved; a flag about marital status is dropped")
    ok(any(x["question"].startswith("Have you sold") and x["answer"].startswith("Yes") for x in d["screening"]["answers"]), "answers kept with questions")

    # ---------------------------------------------------------------- reminders and missed interview
    sent.clear()
    now = utcnow()
    with SessionLocal() as db:
        a = db.get(JobApplication, a1)
        a.job.booking_panel_ids = [ids["priya"]]
        tomorrow = Interview(org_id=org_id, application_id=a1, name="HR round", mode="phone", starts_at=now + timedelta(hours=20), duration_min=30,
                             created_at=now - timedelta(days=2))
        soon = Interview(org_id=org_id, application_id=ma.id, name="HR round", mode="video", starts_at=now + timedelta(minutes=90), duration_min=30,
                         created_at=now - timedelta(days=1))
        fresh = Interview(org_id=org_id, application_id=ma.id, name="Manager round", mode="video", starts_at=now + timedelta(hours=10),
                          duration_min=30, created_at=now)
        missed = Interview(org_id=org_id, application_id=a1, name="Phone screen", mode="phone", starts_at=now - timedelta(hours=3), duration_min=30,
                           status="no_show")
        for iv in (tomorrow, soon, fresh, missed):
            iv.panel = [InterviewPanel(user_id=ids["priya"])]
            db.add(iv)
        db.commit()
        t_id, s_id, f_id = tomorrow.id, soon.id, fresh.id
    out = AI.run_reminders()
    ok(out == {"reminders": 2, "noshow": 1}, f"24 h + 2 h reminders and one missed-interview email ({out})")
    keys = sorted(x["template_key"] for x in sent)
    ok(keys == ["interview_missed", "interview_reminder", "interview_reminder"], f"right templates ({keys})")
    miss = next(x for x in sent if x["template_key"] == "interview_missed")
    ok("https://hire.example.test/book/" in miss["ctx"]["booking"]["url"], "missed-interview email carries a pick-a-new-time link")
    ok(AI.run_reminders() == {"reminders": 0, "noshow": 0}, "nothing is sent twice")
    with SessionLocal() as db:
        ok(db.get(Interview, f_id).reminded_24h and not db.get(Interview, f_id).reminded_2h, "interview booked today skips the day-before reminder")
        ok(db.get(Interview, s_id).reminded_24h and db.get(Interview, s_id).reminded_2h, "2 h reminder also closes the 24 h one")

    # ---------------------------------------------------------------- AI questions + dashboard
    AI.get_llm = lambda: None
    api_ai.get_llm = lambda: None
    q = c.post(f"/api/hiring/jobs/{j1['id']}/ai-questions", headers=M).json()
    ok(q["engine"] == "basic" and len(q["questions"]) == 4, "question ideas work without AI too")
    dash = c.get("/api/hiring/ai/dashboard", headers=M).json()
    ok(dash["resumes_scored"] >= 3 and dash["screenings_done"] == 1 and dash["reminders_sent"] == 2 and dash["noshow_followups"] == 1,
       f"dashboard counts the AI's work ({dash['resumes_scored']}, {dash['screenings_done']}, {dash['reminders_sent']})")
    ok(dash["hours_saved"] > 0 and dash["top"] and dash["top"][0]["score"] >= dash["top"][-1]["score"], "hours saved + top candidates by score")
    ok(c.get("/api/hiring/ai/dashboard", headers=P).status_code == 403, "dashboard is for recruiters")

    # ---------------------------------------------------------------- agency mode: clients
    r = c.put("/api/hiring/settings", json={**c.get("/api/hiring/settings", headers=M).json(), "agency_mode": True}, headers=M)
    ok(r.status_code == 200 and c.get("/api/hiring/meta", headers=M).json()["agency_mode"], "agency mode switches on")
    ok(c.post("/api/hiring/clients", json={"name": "Acme Foods", "fee_percent": 8.33}, headers=P).status_code == 403, "reps can't add clients")
    cl = c.post("/api/hiring/clients", json={"name": "Acme Foods", "contact_name": "Ravi", "email": "Ravi@Acme.in", "fee_percent": 8.33}, headers=M).json()
    ok(c.post("/api/hiring/jobs", json={**job, "client_id": 99999}, headers=M).status_code == 422, "unknown client refused")
    jc = c.post("/api/hiring/jobs", json={**job, "title": "Store Manager", "client_id": cl["id"]}, headers=M).json()
    ok(jc["client"] == "Acme Foods", "job shows its client")
    ok([x["id"] for x in c.get("/api/hiring/jobs", params={"client_id": cl["id"]}, headers=M).json()] == [jc["id"]], "jobs filter by client")
    row = c.get("/api/hiring/clients", headers=M).json()[0]
    ok(row["jobs"] == 1 and row["open_jobs"] == 1 and row["email"] == "ravi@acme.in", "client list shows job counts")
    ok(c.delete(f"/api/hiring/clients/{cl['id']}", headers=M).status_code == 409, "client with jobs can't be deleted")

print("\nAll AI Recruitment checks passed.")
