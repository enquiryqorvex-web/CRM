"""Predictable Revenue Calculator: weighted pipeline, close dates, month/quarter buckets, expected vs actual, settings.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_forecast
"""

import os
import sys
import tempfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app.api.planning import period_key, shift  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, ForecastSnapshot, Lead, Task, User  # noqa: E402
from app.services import org_tz  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


ok(shift("2026-12", "month", 1) == "2027-01" and shift("2026-01", "month", -1) == "2025-12", "month arithmetic")
ok(shift("2026-Q4", "quarter", 1) == "2027-Q1" and shift("2026-Q1", "quarter", -2) == "2025-Q3", "quarter arithmetic")

with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, M = jwt("priya@qorvex.demo"), jwt("manager@qorvex.demo")
    now = utcnow()
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id
        tz = org_tz(db.get(User, ids["priya"]).org.timezone)
        db.query(Activity).filter_by(org_id=org_id).delete()
        db.query(Task).filter_by(org_id=org_id).delete()
        for lead in db.query(Lead).filter_by(org_id=org_id).all():
            db.delete(lead)
        db.flush()
        today = now.astimezone(tz).date()
        nxt = (today.replace(day=1) + timedelta(days=40)).replace(day=10)

        def mk(owner, stage, value, close=None, created_days=1, name=None):
            lead = Lead(org_id=org_id, owner_id=owner, name=name or f"{stage}-{value}", stage=stage, deal_value=value,
                        expected_close_on=close, created_at=now - timedelta(days=created_days), updated_at=now)
            db.add(lead)
            db.flush()
            return lead

        mk(ids["priya"], "negotiation", 1_000_000, close=today, name="Big deal")       # 80% -> 8L this month
        mk(ids["priya"], "demo", 500_000, close=nxt)                                    # 60% -> 3L next month
        mk(ids["karthik"], "interested", 200_000, close=today - timedelta(days=20))     # overdue date -> this month, 40% -> 80K
        mk(ids["karthik"], "new", 100_000)                                              # no date: created+30d, 10% -> 10K
        w = mk(ids["priya"], "won", 300_000, created_days=10)
        db.add(Activity(org_id=org_id, lead_id=w.id, user_id=ids["priya"], type="stage_change", content="Stage: Negotiation → Won", created_at=now))
        mk(ids["priya"], "lost", 900_000)
        db.commit()

    r = c.get("/api/planning/forecast", headers=M).json()
    ok(r["pipeline"]["count"] == 4 and r["pipeline"]["value"] == 1_800_000, "open pipeline (won/lost left out)")
    ok(r["pipeline"]["weighted"] == 800_000 + 300_000 + 80_000 + 10_000, f"weighted = value x stage chance ({r['pipeline']['weighted']})")
    cur, nx = r["ahead"][0], r["ahead"][1]
    ok(cur["expected"] == 880_000 and cur["count"] == 2, f"this month: big deal + overdue one ({cur['expected']})")
    ok(cur["won"] == 300_000, "won so far this month")
    ok(nx["expected"] == 300_000 + (10_000 if period_key(today + timedelta(days=29), "month") == nx["key"] else 0), "next month has the demo")
    ok(sum(a["expected"] for a in r["ahead"]) + r["later"]["expected"] == r["pipeline"]["weighted"], "every rupee lands in some period")
    ok(r["dated_share"] == round(100 * 1_700_000 / 1_800_000), "share of pipeline with a real close date")
    top = r["top"][0]
    ok(top["name"] == "Big deal" and top["prob"] == 80 and not top["estimated"], "biggest expected deal first")
    est = next(t for t in r["top"] if t["stage"] == "new")
    ok(est["estimated"], "no close date -> estimated")
    ok(any(t["overdue"] for t in r["top"]), "past close date flagged overdue")
    ok({s["stage"]: s["weighted"] for s in r["by_stage"]}["negotiation"] == 800_000, "by stage")
    owners = {o["owner_name"]: o for o in r["by_owner"]}
    ok(owners["Priya Raman"]["weighted"] == 1_100_000 and owners["Priya Raman"]["won_now"] == 300_000, "salesperson-wise")
    ok(owners["Karthik S"]["expected_now"] == 80_000, "salesperson expected this month")

    # expected vs actual: the first look this month froze a snapshot
    ok(r["past"][-1]["current"] and r["past"][-1]["forecast"] == 880_000 and r["past"][-1]["actual"] == 300_000, "this month: forecast snapshot vs won")
    with SessionLocal() as db:
        ok(db.query(ForecastSnapshot).count() == 1, "one snapshot per period")
        db.add(ForecastSnapshot(org_id=org_id, kind="month", period=shift(cur["key"], "month", -1), team=500_000, owners={str(ids["priya"]): 400_000}))
        db.commit()
    c.get("/api/planning/forecast", headers=M)
    with SessionLocal() as db:
        ok(db.query(ForecastSnapshot).count() == 2, "looking again doesn't add another")
    r2 = c.get("/api/planning/forecast", headers=M).json()
    ok(r2["past"][-2]["forecast"] == 500_000, "last month's forecast shown")
    rp = c.get("/api/planning/forecast", headers=P).json()
    ok(rp["pipeline"]["count"] == 2 and rp["by_owner"] == [] and rp["past"][-2]["forecast"] == 400_000, "rep sees own numbers and own snapshot share")

    # quarter view
    q = c.get("/api/planning/forecast?period=quarter&periods=2", headers=M).json()
    ok(q["ahead"][0]["key"].count("-Q") == 1 and len(q["ahead"]) == 2, "quarter buckets")
    ok(sum(a["expected"] for a in q["ahead"]) + q["later"]["expected"] == q["pipeline"]["weighted"], "quarters add up too")

    # settings
    ok(c.put("/api/planning/forecast/settings", json={"probs": {"negotiation": 90}}, headers=P).status_code == 403, "rep can't change chances")
    s = c.put("/api/planning/forecast/settings", json={"probs": {"negotiation": 90, "bogus": 50, "demo": 150}}, headers=M).json()
    ok(s["probs"]["negotiation"] == 90 and s["probs"]["demo"] == 100 and "bogus" not in s["probs"], "chances saved, clamped, unknown ignored")
    r3 = c.get("/api/planning/forecast", headers=M).json()
    ok(r3["pipeline"]["weighted"] == 900_000 + 500_000 + 80_000 + 10_000, "new chances used")
    ok("history" in s and s["history"]["negotiation"]["sample"] >= 1, "history-based suggestion included")

    # close date editable on the lead
    lid = r["top"][-1]["lead_id"]
    d = (today + timedelta(days=100)).isoformat()
    ok(c.patch(f"/api/leads/{lid}", json={"expected_close_on": d}, headers=M).json()["expected_close_on"] == d, "expected close date saved on lead")

print("\nAll forecast checks passed.")
