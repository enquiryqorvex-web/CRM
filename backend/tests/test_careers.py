"""Hiring from the company website: saved sites, public job list, apply form, applicant self-booking, booking links.

Safe: temporary database; email is a fake (nothing leaves the machine).

    cd backend
    python -m tests.test_careers
"""

import os
import sys
import tempfile
from datetime import UTC, datetime, timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"
os.environ["PUBLIC_APP_URL"] = "https://app.example.com"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.mail.service as mail  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import LeaveRequest, Organization, User  # noqa: E402
from app.recruit_models import Candidate, Interview, JobApplication  # noqa: E402

sent = []
mail.deliver = lambda cfg, msg: sent.append(msg)

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def body_of(msg):
    return msg.get_body(("plain",)).get_content()


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    A, M, P = jwt("admin@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org = db.query(Organization).first()
        db.query(LeaveRequest).filter(LeaveRequest.org_id == org.id).delete()
        hs = dict(org.hr_settings or {})
        hs["holidays"] = []
        org.hr_settings = hs
        db.commit()
    c.put("/api/email/settings", headers=A, json={"host": "smtp.test.in", "port": 587, "security": "starttls", "from_email": "jobs@sunrise.in", "password": "x"})

    # ---------------------------------------------------------------- saved websites
    ok(c.post("/api/hiring/sites", headers=P, json={"name": "Main"}).status_code == 403, "reps can't add websites")
    ok(c.post("/api/hiring/sites", headers=M, json={"name": "Main", "url": "not a url"}).status_code == 422, "bad website address -> 422")
    site = c.post("/api/hiring/sites", headers=M, json={"name": "Main website", "url": "sunrise.in/careers", "owner_id": ids["priya"]}).json()
    ok(site["url"] == "https://sunrise.in/careers" and len(site["key"]) >= 16 and site["owner_name"] == "Priya Raman", "website saved; https added; key made")
    site2 = c.post("/api/hiring/sites", headers=M, json={"name": "Chennai branch"}).json()
    key, key2 = site["key"], site2["key"]

    # ---------------------------------------------------------------- jobs on the site
    rounds = [{"name": "HR call", "mode": "phone", "duration_min": 30}, {"name": "Manager round", "mode": "in_person", "duration_min": 45}]
    base = {"title": "Sales Executive", "location": "Chennai", "openings": 2, "exp_min": 1, "exp_max": 3, "salary_min": 300000,
            "salary_max": 500000, "description": "Sell homes.", "rounds": rounds}
    ok(c.post("/api/hiring/jobs", headers=M, json={**base, "self_book": True}).status_code == 422, "self-booking needs interviewers")
    j_pub = c.post("/api/hiring/jobs", headers=M, json={**base, "is_public": True, "self_book": True,
                                                        "booking_panel_ids": [ids["karthik"], ids["divya"]]}).json()
    j_plain = c.post("/api/hiring/jobs", headers=M, json={**base, "title": "Telecaller", "is_public": True}).json()
    j_hidden = c.post("/api/hiring/jobs", headers=M, json={**base, "title": "Secret role"}).json()
    ok(j_pub["self_book"] and j_pub["booking_panel_ids"] == [ids["karthik"], ids["divya"]], "job keeps self-booking settings")

    r = c.get(f"/api/public/careers/{key}").json()
    titles = [j["title"] for j in r["jobs"]]
    ok(r["company"] == "Qorvex Solution" and "Sales Executive" in titles and "Telecaller" in titles and "Secret role" not in titles,
       "public list: only jobs marked public")
    ok("salary_min" not in str(r) and "description" not in r["jobs"][0], "public list hides salary and long text")
    ok(c.get("/api/public/careers/nope-not-a-key").status_code == 404, "unknown site key -> 404")
    d = c.get(f"/api/public/careers/{key}/jobs/{j_pub['id']}").json()
    ok(d["job"]["description"] == "Sell homes." and d["job"]["experience"] == "1–3 years" and d["job"]["self_book"], "job detail")
    ok(c.get(f"/api/public/careers/{key}/jobs/{j_hidden['id']}").status_code == 404, "hidden job not reachable by id")

    # ---------------------------------------------------------------- apply
    form = {"name": "Arun Kumar", "email": "Arun@Example.com", "phone": "+91 98400 12345", "experience_years": "2", "note": "Keen to join"}
    r = c.post(f"/api/public/careers/{key}/jobs/{j_pub['id']}/apply", data={**form, "email": "bad"})
    ok(r.status_code == 422, "bad email rejected")
    r = c.post(f"/api/public/careers/{key}/jobs/{j_pub['id']}/apply", data=form, files={"resume": ("cv.pdf", b"not a pdf", "application/pdf")})
    ok(r.status_code == 415, "fake PDF rejected")
    sent.clear()
    r = c.post(f"/api/public/careers/{key}/jobs/{j_pub['id']}/apply", data=form, files={"resume": ("Arun CV.pdf", PDF, "application/pdf")})
    ok(r.status_code == 201 and r.json()["status"] == "applied" and r.json()["booking_token"], "applied; got a booking link right away")
    token = r.json()["booking_token"]
    with SessionLocal() as db:
        cand = db.query(Candidate).filter_by(email="arun@example.com").one()
        app_ = db.query(JobApplication).filter_by(candidate_id=cand.id, job_id=j_pub["id"]).one()
        ok(cand.phone == "9840012345" and cand.source == "careers_page" and cand.source_detail == "Main website" and cand.resume_name == "Arun CV.pdf",
           "candidate created from the website with resume")
        ok(app_.stage == "new" and app_.site_id == site["id"] and app_.owner_id == ids["priya"], "lands in New, tagged with the site, owned by the site's caller")
        aid = app_.id
    ok(len(sent) == 1 and sent[0]["To"] == "arun@example.com" and f"https://app.example.com/book/{token}" in body_of(sent[0]),
       "applicant emailed their pick-your-time link")

    detail = c.get(f"/api/hiring/applications/{aid}", headers=M).json()
    ok(detail["site"] == "Main website" and detail["booking"]["active"], "recruiter sees which website + booking link")
    ok(any("Keen to join" in x["text"] for x in detail["activities"]), "applicant's message saved on the timeline")

    r = c.post(f"/api/public/careers/{key}/jobs/{j_pub['id']}/apply", data={**form, "phone": "98400 12345", "email": "arun@example.com"})
    ok(r.json()["status"] == "already" and r.json()["booking_token"] is None, "applying twice: told, no link handed out")
    r = c.post(f"/api/public/careers/{key2}/jobs/{j_plain['id']}/apply", data={**form, "email": "other@x.com"})
    ok(r.json()["status"] == "applied" and r.json()["booking_token"] is None, "same phone, other job via another site: reuses the person, no self-booking")
    with SessionLocal() as db:
        ok(db.query(Candidate).filter_by(phone="9840012345").count() == 1, "no duplicate candidate")
        ok(db.query(JobApplication).filter_by(job_id=j_plain["id"]).one().site_id == site2["id"], "second application tagged with the branch site")
    ok("application_received" in str([m["Subject"] for m in sent]) or any("We got your application" in m["Subject"] for m in sent),
       "plain job: 'application received' email")
    r = c.post(f"/api/public/careers/{key}/jobs/{j_plain['id']}/apply", data={**form, "name": "Bot", "email": "bot@x.com", "company_website": "spam"})
    with SessionLocal() as db:
        ok(not db.query(Candidate).filter_by(email="bot@x.com").count(), "honeypot: bot submissions dropped quietly")

    # ---------------------------------------------------------------- self-booking
    pg = c.get(f"/api/public/careers/book/{token}").json()
    ok(pg["first_name"] == "Arun" and pg["round"]["name"] == "HR call" and pg["round"]["duration_min"] == 30 and pg["booked"] is None,
       "booking page: first round, not booked yet")
    ok("blocked" not in str(pg) and "Karthik" not in str(pg), "booking page doesn't reveal interviewers or their leave")
    slots = [s for d in pg["days"] for s in d["slots"]]
    ok(len(slots) > 3, f"free slots offered ({len(slots)})")
    ok(c.get("/api/public/careers/book/short").status_code == 404, "bad token -> 404")

    first = datetime.fromisoformat(slots[0]["start"])
    # someone else grabs the same time for Karthik first -> taken
    c.post("/api/hiring/candidates", headers=M, json={"name": "Other Person", "phone": "9000000001", "job_id": j_plain["id"]})
    with SessionLocal() as db:
        other_app = db.query(JobApplication).join(Candidate).filter(Candidate.phone == "9000000001").one().id
    r = c.post(f"/api/hiring/applications/{other_app}/interviews", headers=M,
               json={"name": "HR", "mode": "phone", "starts_at": first.isoformat(), "duration_min": 30, "interviewer_ids": [ids["karthik"]],
                     "email_candidate": False, "email_panel": False})
    ok(r.status_code == 201, "recruiter books Karthik at that time for someone else")
    r = c.post(f"/api/public/careers/book/{token}", json={"starts_at": first.isoformat()})
    ok(r.status_code == 409 and r.json()["detail"]["code"] == "taken", "slot taken meanwhile -> clear message")
    pg = c.get(f"/api/public/careers/book/{token}").json()
    slots = [s for d in pg["days"] for s in d["slots"]]
    ok(slots[0]["start"] != first.isoformat(), "taken slot no longer offered")
    ok(c.post(f"/api/public/careers/book/{token}", json={"starts_at": (datetime.now(UTC) + timedelta(minutes=5)).isoformat()}).status_code == 422,
       "can't book a time not offered (too soon)")

    sent.clear()
    pick = slots[-1]["start"]
    r = c.post(f"/api/public/careers/book/{token}", json={"starts_at": pick})
    ok(r.status_code == 200 and "Phone call" == r.json()["mode"], "candidate books a slot")
    with SessionLocal() as db:
        iv = db.query(Interview).filter_by(application_id=aid).one()
        ok(iv.name == "HR call" and iv.created_by_id is None and {p.user_id for p in iv.panel} == {ids["karthik"], ids["divya"]},
           "interview created with the job's self-booking panel")
        ok(db.get(JobApplication, aid).stage == "interview", "application moved to Interview")
    to = sorted(m["To"] for m in sent)
    ok("arun@example.com" in to and "karthik@qorvex.demo" in to and "divya@qorvex.demo" in to, "invite emailed to candidate and both interviewers")
    ok(any(p.get_filename() == "interview.ics" for m in sent for p in m.iter_attachments()), "calendar invite attached")

    pg = c.get(f"/api/public/careers/book/{token}").json()
    ok(pg["booked"] and pg["booked"]["can_change"] and pg["days"], "booked: shown, can still change")
    sent.clear()
    newer = [s for d in pg["days"] for s in d["slots"]][0]["start"]
    r = c.post(f"/api/public/careers/book/{token}", json={"starts_at": newer})
    with SessionLocal() as db:
        ivs = db.query(Interview).filter_by(application_id=aid).all()
        ok(len(ivs) == 1 and ivs[0].sequence == 1 and ivs[0].starts_at.replace(tzinfo=UTC) == datetime.fromisoformat(newer), "change time: same interview moved")
    ok(any("New time" in m["Subject"] for m in sent), "candidate told about the new time")

    # recruiter-side booking link for an application that came another way
    with SessionLocal() as db:
        plain_app = db.query(JobApplication).filter_by(job_id=j_plain["id"], site_id=site2["id"]).one().id
    ok(c.post(f"/api/hiring/applications/{plain_app}/booking-link", headers=M, json={}).status_code == 409, "no self-booking panel -> explains")
    upd = {**base, "title": "Telecaller", "is_public": True, "booking_panel_ids": [ids["divya"]]}
    c.put(f"/api/hiring/jobs/{j_plain['id']}", headers=M, json=upd)
    sent.clear()
    r = c.post(f"/api/hiring/applications/{plain_app}/booking-link", headers=M, json={"email": True}).json()
    ok(r["url"].startswith("https://app.example.com/book/") and r["email"]["ok"] and "Pick a time" in sent[0]["Subject"], "booking link made and emailed")
    ok(c.post(f"/api/hiring/applications/{plain_app}/booking-link", headers=jwt("arun@qorvex.demo"), json={}).status_code in (403, 404),
       "unrelated rep can't make links")

    # closed application: link stops offering times
    c.post(f"/api/hiring/applications/{plain_app}/stage", headers=M, json={"stage": "rejected", "reason": "Position filled"})
    t2 = r["url"].rsplit("/", 1)[1]
    pg = c.get(f"/api/public/careers/book/{t2}").json()
    ok(pg["closed"] and not pg["days"], "rejected: booking page says closed")
    ok(c.post(f"/api/public/careers/book/{t2}", json={"starts_at": newer}).status_code == 409, "rejected: can't book")

    # ---------------------------------------------------------------- site management
    lst = c.get("/api/hiring/sites", headers=M).json()
    main = next(s for s in lst["sites"] if s["id"] == site["id"])
    ok(main["applications"] == 1 and main["last_30_days"] == 1 and lst["public_jobs"] == 2, "site list counts applications and public jobs")
    ok(c.delete(f"/api/hiring/sites/{site['id']}", headers=M).status_code == 409, "site with applications can't be deleted")
    nk = c.post(f"/api/hiring/sites/{site['id']}/new-key", headers=M).json()["key"]
    ok(nk != key and c.get(f"/api/public/careers/{key}").status_code == 404 and c.get(f"/api/public/careers/{nk}").status_code == 200,
       "new key: old link stops, new works")
    c.put(f"/api/hiring/sites/{site['id']}", headers=M, json={"name": "Main website", "enabled": False})
    ok(c.get(f"/api/public/careers/{nk}").status_code == 404, "switched-off site shows nothing")
    ok(c.delete(f"/api/hiring/sites/{c.post('/api/hiring/sites', headers=M, json={'name': 'Temp'}).json()['id']}", headers=M).status_code == 204,
       "unused site deleted")

    # rate limit
    codes = [c.post(f"/api/public/careers/{key2}/jobs/{j_plain['id']}/apply", data={**form, "email": f"r{i}@x.com", "phone": f"90000100{i:02d}"}).status_code
             for i in range(22)]
    ok(429 in codes, "too many applications from one place -> slowed down")

print("ALL CAREERS TESTS PASSED")
