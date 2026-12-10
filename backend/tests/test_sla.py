"""Response-time SLA: working-hours clock, first response, follow-up overdue, stuck-in-stage, resolve, scope, summary.

Safe: temporary database. The sweep is called with a pretend "now" so nothing waits.

    cd backend
    python -m tests.test_sla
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

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, Organization  # noqa: E402
from app.sla import response as R  # noqa: E402
from app.sla_models import SlaBreach  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def sweep(now):
    with SessionLocal() as db:
        org = db.query(Organization).first()
        opened = R.sweep_org(db, org, now)
        db.commit()
        return [(b.lead_id, b.kind) for b in opened]


def open_for(lead_id):
    with SessionLocal() as db:
        return {b.kind: b for b in db.query(SlaBreach).filter_by(lead_id=lead_id, resolved_at=None)}


# ---- working-hours clock (IST, 09:30-18:30, Sunday off)
with SessionLocal() as db:
    org = db.query(Organization).first()
    org.timezone = "Asia/Kolkata"
    db.commit()
    sat_6pm = datetime(2026, 12, 12, 12, 30, tzinfo=UTC)  # Sat 18:00 IST
    due = R.add_minutes(sat_6pm, 60, org, True)
    ok(due == datetime(2026, 12, 14, 4, 30, tzinfo=UTC), "Sat 6 pm + 60 working min = Mon 10:00 IST (Sunday skipped)")
    ok(R.add_minutes(sat_6pm, 60, org, False) == sat_6pm + timedelta(minutes=60), "clock-time mode adds plainly")
    ok(R.minutes_between(sat_6pm, due, org, True) == 60, "working minutes between = 60")
    night = datetime(2026, 12, 9, 17, 30, tzinfo=UTC)  # Wed 23:00 IST
    ok(R.add_minutes(night, 30, org, True) == datetime(2026, 12, 10, 4, 30, tzinfo=UTC), "lead at 11 pm: clock starts 9:30 next day")

with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, P, K = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo")
    me_p = c.get("/api/auth/me", headers=P).json()

    # ---- settings
    ok(c.put("/api/sla/settings", headers=P, json={}).status_code == 403, "rep can't change SLA settings")
    cfg = {"enabled": True, "first_response_min": 30, "followup_grace_min": 60, "working_hours_only": False,
           "stage_hours": {"new": 0, "contacted": 0, "interested": 0, "demo": 0, "negotiation": 0}}
    s = c.put("/api/sla/settings", headers=M, json=cfg).json()
    ok(s["first_response_min"] == 30 and s["stages"][0] == "new", "manager saves settings")
    with SessionLocal() as db:
        ok(db.query(Organization).first().sla_settings["enabled_since"], "turning on records when the clock started")

    # The test jumps the clock ahead; seeded follow-ups later today would (rightly) go overdue, so clear them.
    with SessionLocal() as db:
        for lead in db.query(Lead).filter(Lead.next_followup_at.is_not(None), Lead.next_followup_at > utcnow()):
            lead.next_followup_at = None
        db.commit()
    # Old seeded leads must not suddenly be late.
    now0 = utcnow()
    ok(sweep(now0 + timedelta(minutes=5)) == [], "old leads aren't chased")

    # ---- first response
    lead = c.post("/api/leads", headers=P, json={"name": "Fresh Lead", "phone": "+919800000001", "owner_id": me_p["id"]}).json()
    lid = lead["id"]
    with SessionLocal() as db:
        t0 = db.get(Lead, lid).created_at
    ok(sweep(t0 + timedelta(minutes=20)) == [], "within 30 min: fine")
    ok(sweep(t0 + timedelta(minutes=40)) == [(lid, "first_response")], "no contact after 30 min -> breach")
    ok(sweep(t0 + timedelta(minutes=45)) == [], "breach isn't opened twice")
    ok(c.get("/api/sla/badge", headers=P).json()["open"] == 1, "owner sees 1 open")
    ok(c.get("/api/sla/badge", headers=K).json()["open"] == 0, "other rep sees none")
    ok(c.get("/api/sla/badge", headers=M).json()["open"] == 1, "manager sees it")
    lb = c.get(f"/api/sla/lead/{lid}", headers=P).json()
    ok(len(lb) == 1 and lb[0]["label"] == "First response" and lb[0]["owner_name"], "lead page shows the breach")
    # A note isn't a response; a call is.
    c.post(f"/api/leads/{lid}/activities", headers=P, json={"type": "note", "content": "looked them up"})
    sweep(t0 + timedelta(minutes=46))
    ok("first_response" in open_for(lid), "a note doesn't count as a response")
    act = c.post(f"/api/leads/{lid}/activities", headers=P, json={"type": "call", "outcome": "no_answer"}).json()
    with SessionLocal() as db:
        db.get(Activity, act["id"]).created_at = t0 + timedelta(minutes=50)
        db.commit()
    sweep(t0 + timedelta(minutes=51))
    with SessionLocal() as db:
        b = db.query(SlaBreach).filter_by(lead_id=lid, kind="first_response").one()
        ok(b.resolved_at is not None and b.late_min == 20, "call closes it; 20 min late")
        ok(db.get(Lead, lid).first_response_at is not None, "first response time saved on the lead")

    # ---- follow-up overdue
    fu = (t0 + timedelta(hours=2)).replace(microsecond=0)
    c.patch(f"/api/leads/{lid}", headers=P, json={"next_followup_at": fu.isoformat()})
    with SessionLocal() as db:
        fu_db = db.get(Lead, lid).next_followup_at
    ok(sweep(fu_db + timedelta(minutes=30)) == [], "follow-up 30 min late, inside grace")
    ok(sweep(fu_db + timedelta(minutes=61)) == [(lid, "followup")], "61 min past follow-up -> breach")
    later = fu_db + timedelta(days=1)
    c.patch(f"/api/leads/{lid}", headers=P, json={"next_followup_at": later.isoformat()})
    sweep(fu_db + timedelta(minutes=70))
    ok("followup" not in open_for(lid), "rescheduling closes it")
    sweep(later + timedelta(minutes=90))
    ok("followup" in open_for(lid), "missed again -> new breach")
    with SessionLocal() as db:
        db.get(Lead, lid).last_contacted_at = later + timedelta(minutes=95)
        db.commit()
    sweep(later + timedelta(minutes=96))
    ok("followup" not in open_for(lid), "contacting after the follow-up time closes it")

    # ---- stuck in stage
    cfg["stage_hours"]["new"] = 2
    c.put("/api/sla/settings", headers=M, json=cfg)
    l2 = c.post("/api/leads", headers=P, json={"name": "Stuck Lead", "phone": "+919800000002", "owner_id": me_p["id"]}).json()["id"]
    with SessionLocal() as db:
        t2 = db.get(Lead, l2).created_at
        a = Activity(org_id=db.get(Lead, l2).org_id, lead_id=l2, user_id=me_p["id"], type="call", created_at=t2 + timedelta(minutes=5))
        db.add(a)
        db.commit()
    opened = sweep(t2 + timedelta(hours=3))
    ok((l2, "stage") in opened and (l2, "first_response") not in opened, "3 h in 'new' (limit 2 h) -> stage breach")
    st = open_for(l2)["stage"]
    ok(st.stage == "new", "breach remembers the stage")
    c.patch(f"/api/leads/{l2}", headers=P, json={"stage": "contacted"})
    sweep(t2 + timedelta(hours=3, minutes=5))
    ok("stage" not in open_for(l2), "moving stage closes it")

    # ---- lists, summary
    res = c.get("/api/sla/breaches?state=resolved", headers=P).json()
    ok({b["kind"] for b in res} == {"first_response", "followup", "stage"}, "resolved list has all three kinds")
    ok(c.get("/api/sla/breaches?state=resolved", headers=K).json() == [], "other rep's list is empty")
    sm = c.get("/api/sla/summary", headers=M).json()
    me_row = next(r for r in sm["reps"] if r["owner_id"] == me_p["id"])
    ok(sm["leads"] == 2 and sm["responded"] == 2 and me_row["responded"] == 2, "summary counts new leads only")
    ok(sm["on_time_pct"] == 50 and sm["avg_first_response_min"] == 28, "on-time % and average (50 min and 5 min)")
    ok(c.get("/api/sla/summary", headers=P).json()["reps"][0]["owner_id"] == me_p["id"], "rep summary is their own")

    # ---- manual run + switching off closes everything
    l3 = c.post("/api/leads", headers=P, json={"name": "Third", "phone": "+919800000003", "owner_id": me_p["id"]}).json()["id"]
    with SessionLocal() as db:
        t3 = db.get(Lead, l3).created_at
    sweep(t3 + timedelta(hours=1))
    ok("first_response" in open_for(l3), "open before switching off")
    cfg["enabled"] = False
    c.put("/api/sla/settings", headers=M, json=cfg)
    sweep(t3 + timedelta(hours=1, minutes=1))
    ok(open_for(l3) == {} and c.get("/api/sla/badge", headers=M).json()["open"] == 0, "switched off -> nothing stays open")
    ok(c.post("/api/sla/run", headers=P).status_code == 403 and c.post("/api/sla/run", headers=M).json()["opened"] == 0, "run now is manager-only")

print("\nAll SLA checks passed.")
