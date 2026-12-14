"""Hiring: jobs, candidates (duplicates, resumes), pipeline rules, calls, Smart Slot Finder, clashes, scorecards, permissions.

Safe: temporary database, no network, no email (SMTP isn't configured, so invites report "not set up").

    cd backend
    python -m tests.test_recruit
"""

import os
import sys
import tempfile
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app import recruit as R  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import LeaveRequest, Organization, User  # noqa: E402
from app.recruit_models import Interview  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def at(d: date, h: int, m: int = 0) -> str:
    return datetime(d.year, d.month, d.day, h, m, tzinfo=IST).astimezone(UTC).isoformat()


MON = date(2027, 1, 4)  # a Monday well in the future
TUE, WED = MON + timedelta(days=1), MON + timedelta(days=2)

with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, P, K, D = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("divya@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org = db.get(Organization, db.get(User, ids["priya"]).org_id)
        org_id = org.id
        hs = dict(org.hr_settings or {})
        hs["holidays"] = [{"date": TUE.isoformat(), "name": "Test holiday"}]
        org.hr_settings = hs
        db.query(LeaveRequest).filter(LeaveRequest.org_id == org_id).delete()
        db.add(LeaveRequest(org_id=org_id, user_id=ids["karthik"], leave_type="casual", start_date=WED, end_date=WED, days=1, status="approved"))
        db.commit()

    # ---------------------------------------------------------------- jobs
    job = {"title": "Sales Executive", "location": "Chennai", "openings": 1, "skills": ["Sales", "sales", "Tamil"],
           "rounds": [{"name": "HR round", "mode": "phone", "duration_min": 30}, {"name": "Manager round", "mode": "in_person", "duration_min": 45}]}
    ok(c.post("/api/hiring/jobs", json=job, headers=P).status_code == 403, "reps can't open jobs")
    ok(c.post("/api/hiring/jobs", json={**job, "salary_min": 5, "salary_max": 2}, headers=M).status_code == 422, "salary range checked")
    j1 = c.post("/api/hiring/jobs", json=job, headers=M).json()
    j2 = c.post("/api/hiring/jobs", json={**job, "title": "Telecaller"}, headers=M).json()
    ok(j1["code"] == "JOB-0001" and j2["code"] == "JOB-0002", "jobs numbered per company")
    ok(j1["skills"] == ["Sales", "Tamil"], "duplicate skills dropped")
    ok(len(j1["rounds"]) == 2 and j1["rounds"][0]["name"] == "HR round", "interview plan saved on the job")

    # ---------------------------------------------------------------- candidates & duplicates
    cand = {"name": "Arjun Mehta", "email": "Arjun@Example.com", "phone": "+91 98400 11111", "current_ctc": 400000, "expected_ctc": 550000,
            "experience_years": 3, "skills": ["Sales"], "source": "referral", "job_id": j1["id"], "owner_id": ids["priya"]}
    ok(c.post("/api/hiring/candidates", json={"name": "No Contact"}, headers=M).status_code == 422, "needs email or phone")
    r = c.post("/api/hiring/candidates", json=cand, headers=M)
    ok(r.status_code == 201 and r.json()["email"] == "arjun@example.com" and r.json()["phone"] == "9840011111", "candidate added, contact normalised")
    arjun, app1 = r.json()["id"], r.json()["application_id"]
    r = c.post("/api/hiring/candidates", json={**cand, "email": "other@x.com", "phone": "098400-11111", "job_id": None}, headers=M)
    ok(r.status_code == 409 and r.json()["detail"]["code"] == "duplicate" and r.json()["detail"]["matches"][0]["matched_on"] == "phone",
       "same phone in another format is caught")
    ok(r.json()["detail"]["matches"][0]["applications"][0]["job"] == "Sales Executive", "duplicate shows where they already are")
    chk = c.post("/api/hiring/candidates/check", json={"email": "ARJUN@example.com"}, headers=M).json()
    ok(len(chk["matches"]) == 1, "live duplicate check")
    r = c.post("/api/hiring/candidates", json={**cand, "job_id": None, "force": True}, headers=M)
    ok(r.status_code == 201, "recruiter can still add on purpose")
    c.delete(f"/api/hiring/candidates/{r.json()['id']}", headers=M)
    ok(c.post("/api/hiring/applications", json={"candidate_id": arjun, "job_id": j1["id"]}, headers=M).status_code == 409, "no double entry in a job")
    nila = c.post("/api/hiring/candidates", json={"name": "Nila V", "phone": "9840022222", "job_id": j1["id"]}, headers=M).json()
    app2 = nila["application_id"]

    # ---------------------------------------------------------------- resumes
    r = c.post(f"/api/hiring/candidates/{arjun}/resume", files={"file": ("cv.pdf", b"<html>not a pdf</html>", "application/pdf")}, headers=M)
    ok(r.status_code == 415, "fake PDF refused (content checked, not just the name)")
    r = c.post(f"/api/hiring/candidates/{arjun}/resume", files={"file": ("Arjun CV.pdf", b"%PDF-1.4\n%test\n", "application/pdf")}, headers=M)
    ok(r.status_code == 200 and r.json()["has_resume"], "resume uploaded")
    r = c.get(f"/api/hiring/candidates/{arjun}/resume", headers=M)
    ok(r.status_code == 200 and r.headers.get("x-content-type-options") == "nosniff", "resume served safely")
    ok(c.get(f"/api/hiring/candidates/{arjun}/resume", headers=K).status_code == 403, "unrelated staff can't open the resume")

    # ---------------------------------------------------------------- board & permissions
    b = c.get("/api/hiring/applications", headers=M).json()
    ok({x["id"] for x in b} == {app1, app2}, "board lists applications")
    ok([x["id"] for x in c.get("/api/hiring/applications", headers=P).json()] == [app1], "callers see only theirs")
    ok(c.get(f"/api/hiring/applications/{app1}", headers=K).status_code == 404, "others can't open it")
    ok(c.get("/api/hiring/candidates", headers=P).status_code == 403, "candidate database is recruiters only")

    # ---------------------------------------------------------------- calls
    r = c.post(f"/api/hiring/applications/{app1}/calls", json={"outcome": "no_answer"}, headers=P).json()
    ok(r["stage"] == "new" and r["next_call_at"], "no answer → try again in 2 hours")
    ok(c.post(f"/api/hiring/applications/{app1}/calls", json={"outcome": "call_back"}, headers=P).status_code == 422, "call back needs a time")
    r = c.post(f"/api/hiring/applications/{app1}/calls", json={"outcome": "interested", "note": "Keen, 30 days notice"}, headers=P).json()
    ok(r["stage"] == "screening" and r["next_call_at"] is None, "first real conversation → Screening")
    r = c.post(f"/api/hiring/applications/{app2}/calls", json={"outcome": "not_interested"}, headers=M).json()
    ok(r["stage"] == "rejected", "not interested → rejected")
    d = c.get(f"/api/hiring/applications/{app2}", headers=M).json()
    ok(d["reject_reason"] == "Candidate not interested", "reason recorded")

    # ---------------------------------------------------------------- stage rules
    ok(c.post(f"/api/hiring/applications/{app1}/stage", json={"stage": "rejected"}, headers=M).status_code == 422, "reject needs a reason")
    ok(c.post(f"/api/hiring/applications/{app1}/stage", json={"stage": "offered"}, headers=P).status_code == 403, "callers can't offer")
    ok(c.post(f"/api/hiring/applications/{app1}/stage", json={"stage": "shortlisted"}, headers=P).status_code == 200, "callers can shortlist")

    # ---------------------------------------------------------------- Smart Slot Finder
    with SessionLocal() as db:
        from app.recruit_models import InterviewPanel, JobApplication
        other = db.query(JobApplication).filter_by(id=app2).one()
        iv = Interview(org_id=org_id, application_id=other.id, name="Old", mode="video", starts_at=datetime(2027, 1, 4, 9, 30, tzinfo=IST), duration_min=45)
        iv.panel = [InterviewPanel(user_id=ids["priya"])]
        db.add(iv)
        db.commit()
    s = c.post("/api/hiring/slots", json={"interviewer_ids": [ids["priya"], ids["karthik"]], "duration_min": 45, "start_day": MON.isoformat(),
                                         "days": 3, "application_id": app1}, headers=M).json()
    days = {x["date"]: x for x in s["days"]}
    ok(TUE.isoformat() not in days, "company holiday skipped")
    ok(days[MON.isoformat()]["slots"][0]["label"] == "10:30 AM", f"busy interviewer + 15 min buffer respected ({days[MON.isoformat()]['slots'][0]['label']})")
    ok(days[WED.isoformat()]["slots"] == [] and any("Karthik S: On leave" in b for b in days[WED.isoformat()]["blocked"]), "leave blocks the day, with the reason")
    ok(s["work_start"] == "09:30", "working hours used")
    last = days[MON.isoformat()]
    ok(all(x["label"] != "06:00 PM" for x in last["slots"]), "no slot that runs past work end")

    # clash
    body = {"name": "HR round", "mode": "video", "starts_at": at(MON, 9, 45), "duration_min": 30, "interviewer_ids": [ids["priya"]],
            "location": "https://meet.example.com/x"}
    r = c.post(f"/api/hiring/applications/{app1}/interviews", json=body, headers=M)
    ok(r.status_code == 409 and r.json()["detail"]["clashes"][0]["name"] == "Priya Raman", "clash names who is busy")
    r = c.post(f"/api/hiring/applications/{app1}/interviews", json={**body, "starts_at": at(WED, 11), "interviewer_ids": [ids["karthik"]]}, headers=M)
    ok(r.status_code == 409 and "leave" in r.json()["detail"]["clashes"][0]["reason"].lower(), "leave is a clash too")
    r = c.post(f"/api/hiring/applications/{app1}/interviews", json={**body, "starts_at": at(MON, 20)}, headers=M)
    ok(r.status_code == 409 and "working hours" in r.json()["detail"]["clashes"][0]["reason"], "outside working hours warned")
    ok(c.post(f"/api/hiring/applications/{app1}/interviews", json={**body, "starts_at": "2020-01-01T10:00:00Z"}, headers=M).status_code == 422, "no past bookings")

    # book (in the past-ish window so scorecards can be filled): a real slot first
    r = c.post(f"/api/hiring/applications/{app1}/interviews", json={**body, "starts_at": at(MON, 11), "interviewer_ids": [ids["priya"], ids["divya"]]}, headers=M)
    ok(r.status_code == 201 and r.json()["stage"] == "interview", "booking moves Shortlisted → Interview")
    ok(r.json()["emails"] and "isn't set up" in r.json()["emails"][0]["error"], "no mailbox: booking still works, says nobody was emailed")
    iv1 = r.json()["id"]
    # the candidate can't be double-booked
    r = c.post(f"/api/hiring/applications/{app1}/interviews", json={**body, "starts_at": at(MON, 11, 15), "interviewer_ids": [ids["karthik"]]}, headers=M)
    ok(r.status_code == 409 and any(x["name"] == "Candidate" for x in r.json()["detail"]["clashes"]), "candidate's own clash caught")
    # reschedule bumps the invite sequence
    r = c.put(f"/api/hiring/interviews/{iv1}", json={**body, "starts_at": at(MON, 14), "interviewer_ids": [ids["priya"], ids["divya"]]}, headers=M)
    ok(r.status_code == 200, "rescheduled")
    with SessionLocal() as db:
        row = db.get(Interview, iv1)
        ok(row.sequence == 1, "invite revision bumped")
        ics = R.ics(row, db.get(Organization, org_id), "Interview", "x", organizer="hr@x.com", attendees=[("A", "a@x.com")]).decode()
        ok("METHOD:REQUEST" in ics and f"UID:interview-{iv1}-" in ics and "SEQUENCE:1" in ics and "DTSTART:20270104T083000Z" in ics,
           "calendar invite (same UID, new sequence, UTC time)")
        # move it into the past so the panel can fill scorecards
        row.starts_at = datetime.now(UTC) - timedelta(hours=1)
        db.commit()

    # ---------------------------------------------------------------- scorecards (blind) & next step
    sc = {"result": "pass", "rating": 4, "scores": {"Communication": 4}, "feedback": "Clear speaker, knows the market."}
    ok(c.post(f"/api/hiring/interviews/{iv1}/scorecard", json=sc, headers=K).status_code in (403, 404), "only panelists score")
    ok(c.post(f"/api/hiring/interviews/{iv1}/scorecard", json={**sc, "feedback": "ok"}, headers=P).status_code == 422, "feedback needs a few words")
    r = c.post(f"/api/hiring/interviews/{iv1}/scorecard", json=sc, headers=P).json()
    ok(r["status"] == "scheduled", "round waits for every scorecard")
    d = c.get(f"/api/hiring/applications/{app1}", headers=D).json()
    pv = {p["name"]: p for p in d["interviews"][0]["panel"]}
    ok(d["access"] == "panel" and pv["Priya Raman"]["submitted"] and pv["Priya Raman"]["result"] is None, "blind: Divya can't see Priya's scorecard yet")
    ok(d["candidate"]["expected_ctc"] is None and d["candidate"]["phone"] is None, "interviewers don't see salary or contact")
    m = c.get(f"/api/hiring/applications/{app1}", headers=M).json()
    ok({p["name"]: p for p in m["interviews"][0]["panel"]}["Priya Raman"]["result"] == "pass", "recruiter not on the panel sees scorecards as they come in")
    ok(m["next_step"]["kind"] == "feedback" and "Divya M" in m["next_step"]["text"], "next step: waiting for Divya's scorecard")
    r = c.post(f"/api/hiring/interviews/{iv1}/scorecard", json={**sc, "result": "pass", "rating": 5}, headers=D).json()
    ok(r["status"] == "completed" and r["result"] == "pass", "all in → round passes")
    m = c.get(f"/api/hiring/applications/{app1}", headers=M).json()
    ok(m["next_step"]["kind"] == "schedule" and m["next_step"]["round"]["name"] == "Manager round", "next step: book the next planned round")
    ok(c.post(f"/api/hiring/interviews/{iv1}/scorecard", json=sc, headers=P).status_code == 409, "closed round can't be re-scored")
    b = {x["id"]: x for x in c.get("/api/hiring/applications", headers=M).json()}
    ok(b[app1]["score"] == 4.5 and b[app1]["last_result"] == "pass", "board card shows average score and result")

    # second round fails → next step is reject
    with SessionLocal() as db:
        from app.recruit_models import InterviewPanel as IP
        iv2 = Interview(org_id=org_id, application_id=app1, name="Manager round", mode="in_person", starts_at=datetime.now(UTC) - timedelta(minutes=30), duration_min=45)
        iv2.panel = [IP(user_id=ids["manager"])]
        db.add(iv2)
        db.commit()
        iv2_id = iv2.id
    c.post(f"/api/hiring/interviews/{iv2_id}/scorecard", json={**sc, "result": "fail", "rating": 2}, headers=M)
    m = c.get(f"/api/hiring/applications/{app1}", headers=M).json()
    ok(m["next_step"]["kind"] == "reject", "failed round → suggest reject")

    # ---------------------------------------------------------------- hiring limit
    ok(c.post(f"/api/hiring/applications/{app1}/stage", json={"stage": "hired"}, headers=M).status_code == 200, "hired")
    third = c.post("/api/hiring/candidates", json={"name": "Third Person", "email": "third@x.com", "job_id": j1["id"]}, headers=M).json()
    r = c.post(f"/api/hiring/applications/{third['application_id']}/stage", json={"stage": "hired"}, headers=M)
    ok(r.status_code == 409 and "filled" in r.json()["detail"], "can't hire past the openings")
    ok(c.delete(f"/api/hiring/jobs/{j1['id']}", headers=M).status_code == 409, "job with applicants can't be deleted")
    ok(c.delete(f"/api/hiring/candidates/{arjun}", headers=M).status_code == 409, "hired person's record is kept")

    # ---------------------------------------------------------------- lists & summary
    lst = c.get("/api/hiring/interviews", params={"start": (date.today() - timedelta(days=3)).isoformat(), "mine": True}, headers=D).json()
    ok(any(x["id"] == iv1 for x in lst["items"]), "my interviews")
    s = c.get("/api/hiring/summary", headers=M).json()
    ok(s["is_recruiter"] and s["open_jobs"] == 2, f"summary ({s})")
    s = c.get("/api/hiring/summary", headers=P).json()
    ok(not s["is_recruiter"] and "open_jobs" not in s, "rep summary is personal")
    meta = c.get("/api/hiring/meta", headers=P).json()
    ok(not meta["is_recruiter"] and len(meta["criteria"]) == 4 and not meta["email_ready"], "meta")

    # ---------------------------------------------------------------- settings: extra recruiters
    ok(c.put("/api/hiring/settings", json={"recruiter_ids": [ids["karthik"]]}, headers=P).status_code == 403, "reps can't change settings")
    r = c.put("/api/hiring/settings", json={"recruiter_ids": [ids["karthik"], 99999], "criteria": ["Sales skill", " "]}, headers=M).json()
    ok(r["recruiter_ids"] == [ids["karthik"]] and r["criteria"] == ["Sales skill"], "settings cleaned")
    ok(c.get("/api/hiring/candidates", headers=K).status_code == 200, "a rep named as recruiter gets recruiter access")

print("\nAll hiring checks passed.")
