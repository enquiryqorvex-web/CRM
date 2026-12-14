"""What-If Sales Simulator baseline: maths, windows, won dates, scope.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_planning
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

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, Task, User  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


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
        db.query(Activity).filter_by(org_id=org_id).delete()
        db.query(Task).filter_by(org_id=org_id).delete()
        for lead in db.query(Lead).filter_by(org_id=org_id).all():
            db.delete(lead)
        db.flush()

        def mk(owner, days_ago, stage="new", value=0, won_days_ago=None):
            lead = Lead(org_id=org_id, owner_id=owner, name=f"L{days_ago}-{stage}", stage=stage, deal_value=value,
                        created_at=now - timedelta(days=days_ago), updated_at=now - timedelta(days=days_ago))
            db.add(lead)
            db.flush()
            if won_days_ago is not None:
                db.add(Activity(org_id=org_id, lead_id=lead.id, user_id=owner, type="stage_change", content="Stage: Negotiation → Won",
                                created_at=now - timedelta(days=won_days_ago)))
            return lead

        # Last 90 days: 30 leads (priya 20, karthik 10); 6 wins worth 6 lakh total.
        for i in range(20):
            mk(ids["priya"], 5 + i * 4)
        for i in range(10):
            mk(ids["karthik"], 5 + i * 8)
        for v in (100000, 100000, 100000, 100000):
            mk(ids["priya"], 60, "won", v, won_days_ago=20)
        mk(ids["karthik"], 70, "won", 150000, won_days_ago=10)
        mk(ids["karthik"], 200, "won", 50000, won_days_ago=30)  # created long ago, won inside the window
        mk(ids["priya"], 200, "won", 900000, won_days_ago=150)  # won outside the 90-day window
        mk(ids["priya"], 300)  # old lead, outside
        db.commit()

    r = c.get("/api/planning/simulator/baseline", headers=M).json()
    # 30 open + 5 won created in window = 35 leads; 6 wins in window = 6 lakh
    ok(r["months"] == 3 and r["leads"] == 35, f"leads in window: {r['leads']}")
    ok(r["won"] == 6 and r["won_value"] == 600000, f"wins in window: {r['won']} / {r['won_value']}")
    ok(r["leads_per_month"] == round(35 / 3, 1), "leads per month")
    ok(r["conversion_rate"] == round(100 * 6 / 35, 2), "conversion rate")
    ok(r["avg_deal_value"] == 100000, "average deal")
    ok(r["revenue_per_month"] == 200000, "revenue per month = won value / months")
    ok(abs(r["leads_per_month"] * r["conversion_rate"] / 100 * r["avg_deal_value"] - r["revenue_per_month"]) < 600,
       "leads x conversion x avg deal = actual revenue")
    ok(len(r["history"]) == 6 and sum(h["won"] for h in r["history"]) == 7, "6-month history includes the older win")
    ok(r["open_pipeline"]["count"] == 31, "open pipeline count")
    owners = {o["owner_name"]: o for o in r["by_owner"]}
    ok(owners["Priya Raman"]["won"] == 4 and owners["Priya Raman"]["leads"] == 24, "priya's own numbers")
    ok(r["by_owner"][0]["revenue_per_month"] >= r["by_owner"][-1]["revenue_per_month"], "salespeople sorted by revenue")

    r6 = c.get("/api/planning/simulator/baseline?months=6", headers=M).json()
    ok(r6["won"] == 7 and r6["revenue_per_month"] == round(1500000 / 6), "6-month window picks up the older win")
    ok(c.get("/api/planning/simulator/baseline?months=13", headers=M).status_code == 422, "window capped at 12 months")

    rk = c.get(f"/api/planning/simulator/baseline?owner_id={ids['karthik']}", headers=M).json()
    ok(rk["won"] == 2 and rk["by_owner"] == [], "manager can look at one salesperson")
    rp = c.get(f"/api/planning/simulator/baseline?owner_id={ids['karthik']}", headers=P).json()
    ok(rp["won"] == 4 and rp["by_owner"] == [], "rep only ever sees own numbers")

    with SessionLocal() as db:
        db.query(Activity).filter_by(org_id=org_id).delete()
        for lead in db.query(Lead).filter_by(org_id=org_id).all():
            db.delete(lead)
        db.commit()
    e = c.get("/api/planning/simulator/baseline", headers=M).json()
    ok(e["leads"] == 0 and e["conversion_rate"] == 0 and e["avg_deal_value"] == 0, "empty company: zeros, no crash")

print("\nAll planning checks passed.")
