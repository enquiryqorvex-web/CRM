"""AI Calls → "Don't lose" list (GET /api/queue/at-risk): which open leads are slipping, and why. Safe: temp DB.

    cd backend
    python -m tests.test_at_risk
"""

import os
import sys
import tempfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import CallAnalysis, Lead  # noqa: E402


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:300]}"))
    if not cond:
        sys.exit(1)


def edit(lead_id, **cols):
    with SessionLocal() as db:
        lead = db.get(Lead, lead_id)
        for k, v in cols.items():
            setattr(lead, k, v)
        db.commit()


with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    A = {"Authorization": "Bearer " + r.json()["access_token"]}
    org_id = r.json()["user"]["org"]["id"]

    def add(name, email):
        u = c.post("/api/users", headers=A, json={"name": name, "email": email, "password": "Pass@1234", "role": "rep"}).json()
        t = c.post("/api/auth/login", json={"email": email, "password": "Pass@1234"}).json()["access_token"]
        return u["id"], {"Authorization": "Bearer " + t}

    R1, P1 = add("Ravi", "ravi@sky.in")
    R2, P2 = add("Kavi", "kavi@sky.in")
    now = utcnow()

    def lead(name, h=P1, **cols):
        l = c.post("/api/leads", headers=h, json={"name": name, "phone": f"98400{abs(hash(name)) % 100000:05d}"}).json()
        if cols:
            edit(l["id"], **cols)
        return l["id"]

    fresh = lead("Fresh new lead")  # new, never called: belongs in Next Calls, not here
    missed = lead("Missed", stage="contacted", last_contacted_at=now - timedelta(days=4), next_followup_at=now - timedelta(days=3))
    due_today = lead("Due soon", stage="contacted", last_contacted_at=now - timedelta(days=1), next_followup_at=now + timedelta(hours=3))
    quiet = lead("Quiet", stage="interested", last_contacted_at=now - timedelta(days=8), next_followup_at=now + timedelta(days=2))
    healthy = lead("Healthy", stage="interested", last_contacted_at=now - timedelta(days=1), next_followup_at=now + timedelta(days=2))
    no_next = lead("No next", stage="contacted", last_contacted_at=now - timedelta(days=1))
    won = lead("Won one", stage="won", last_contacted_at=now - timedelta(days=30))
    lost = lead("Lost one", stage="lost", last_contacted_at=now - timedelta(days=30))
    other = lead("Kavi's missed", h=P2, stage="contacted", last_contacted_at=now - timedelta(days=4), next_followup_at=now - timedelta(days=3))

    unreachable = lead("Unreachable")
    for o in ("no_answer", "busy", "no_answer"):
        c.post(f"/api/leads/{unreachable}/activities", headers=P1, json={"type": "call", "outcome": o})
    edit(unreachable, next_followup_at=now + timedelta(days=1))

    bad = lead("Bad call", stage="contacted", last_contacted_at=now - timedelta(days=1), next_followup_at=now + timedelta(days=1))
    with SessionLocal() as db:
        db.add(CallAnalysis(org_id=org_id, lead_id=bad, user_id=R1, status="ready", source="transcript",
                            insights={"interest_level": "cold", "sentiment": "negative", "summary": "x"}))
        db.commit()

    r = c.get("/api/queue/at-risk", headers=P1)
    ok(r.status_code == 200, "rep can open the Don't Lose list", r.text)
    got = {i["lead"]["id"]: i for i in r.json()}
    ok(got.get(missed, {}).get("kind") == "missed", "follow-up date passed 3 days ago → 'missed'", got.get(missed))
    ok(got.get(quiet, {}).get("kind") == "quiet", "interested but 8 days without contact → 'quiet'", got.get(quiet))
    ok(got.get(no_next, {}).get("kind") == "no_next_step", "contacted but no follow-up date → 'no_next_step'", got.get(no_next))
    ok(got.get(unreachable, {}).get("kind") == "not_reachable", "3 unanswered calls in a row → 'not_reachable'", got.get(unreachable))
    ok(got.get(bad, {}).get("kind") == "bad_call", "last AI-reviewed call was cold/negative → 'bad_call'", got.get(bad))
    for lid, why in ((fresh, "a fresh never-called lead"), (due_today, "a follow-up due later today"), (healthy, "a lead with recent contact and a date"),
                     (won, "a won lead"), (lost, "a lost lead")):
        ok(lid not in got, f"not listed: {why}")
    ok(other not in got, "a rep doesn't see another rep's leads")
    sev = [i["severity"] for i in r.json()]
    ok(sev == sorted(sev, reverse=True), "worst first (sorted by severity)", sev)
    ok(got[missed]["reason"].startswith("Follow-up missed by 3d"), "reason says how late", got[missed]["reason"])

    m = {i["lead"]["id"] for i in c.get("/api/queue/at-risk", headers=A).json()}
    ok(other in m and missed in m, "admin sees the whole team's slipping leads")

    # Logging a call with a new follow-up date takes the lead off the list
    c.post(f"/api/leads/{missed}/activities", headers=P1,
           json={"type": "call", "outcome": "connected", "next_followup_at": (now + timedelta(days=2)).isoformat()})
    ok(missed not in {i["lead"]["id"] for i in c.get("/api/queue/at-risk", headers=P1).json()}, "after a call with a new date, the lead leaves the list")

    # Module switched off → blocked
    with SessionLocal() as db:
        from app.models import Organization
        db.get(Organization, org_id).modules = ["leads"]
        db.commit()
    ok(c.get("/api/queue/at-risk", headers=P1).status_code == 403, "blocked when AI Calling is not in the company's plan")

print("\nAll Don't Lose checks passed.")
