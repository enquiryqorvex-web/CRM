"""Silent Lead Leakage Detector: who shows up, who doesn't, follow-up / reassign actions, permissions.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_silent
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

    P, K, M = jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("manager@qorvex.demo")
    now = utcnow()
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id
        # wipe seed leads so counts are exact
        db.query(Activity).filter_by(org_id=org_id).delete()
        db.query(Task).filter_by(org_id=org_id).delete()
        for lead in db.query(Lead).filter_by(org_id=org_id).all():
            db.delete(lead)
        db.flush()

        def mk(name, owner, created_days, stage="contacted", **kw):
            lead = Lead(org_id=org_id, owner_id=owner, name=name, stage=stage, created_at=now - timedelta(days=created_days), deal_value=kw.pop("value", 0), **kw)
            db.add(lead)
            db.flush()
            return lead

        silent_old = mk("Silent Old", ids["priya"], 20, value=50000)
        db.add(Activity(org_id=org_id, lead_id=silent_old.id, user_id=ids["priya"], type="call", created_at=now - timedelta(days=9)))
        fresh_touch = mk("Recently Called", ids["priya"], 20)
        db.add(Activity(org_id=org_id, lead_id=fresh_touch.id, user_id=ids["priya"], type="whatsapp", created_at=now - timedelta(days=1)))
        system_only = mk("Only System Noise", ids["karthik"], 10)
        db.add(Activity(org_id=org_id, lead_id=system_only.id, user_id=None, type="system", created_at=now - timedelta(hours=2)))
        planned = mk("Has Plan", ids["priya"], 30, next_followup_at=now + timedelta(days=2))
        young = mk("Brand New", ids["priya"], 2, stage="new")
        won = mk("Closed Won", ids["priya"], 40, stage="won")
        task_done = mk("Task Done", ids["karthik"], 30)
        db.add(Task(org_id=org_id, lead_id=task_done.id, assignee_id=ids["karthik"], title="Follow-up call", due_at=now - timedelta(days=1), done=True, done_at=now - timedelta(days=1)))
        unassigned = mk("Nobody's", None, 8)
        db.commit()
        L = {x.name: x.id for x in (silent_old, fresh_touch, system_only, planned, young, won, task_done, unassigned)}

    r = c.get("/api/silent-leads", headers=M).json()
    names = [x["name"] for x in r["items"]]
    ok(r["days"] == 5, "default window is 5 days")
    ok(set(names) == {"Silent Old", "Only System Noise", "Nobody's"}, f"right leads flagged: {names}")
    ok(names[0] == "Only System Noise" and r["items"][0]["days_silent"] == 10, "most silent first; system activity doesn't count")
    so = next(x for x in r["items"] if x["name"] == "Silent Old")
    ok(so["last_activity"] == "Call" and so["days_silent"] == 9 and so["owner_name"] and so["status"] == "Follow-up Required", "row has owner, last activity, status")
    ok(r["summary"]["count"] == 3 and r["summary"]["value"] == 50000, "summary count + value")
    ok(any(o["owner_name"] == "Unassigned" for o in r["summary"]["by_owner"]), "unassigned grouped")

    ok([x["name"] for x in c.get("/api/silent-leads", headers=P).json()["items"]] == ["Silent Old"], "rep sees only own silent leads")
    ok(c.get("/api/silent-leads?days=15", headers=M).json()["summary"]["count"] == 0, "custom window: 15 days")
    ok(c.get(f"/api/silent-leads?owner_id={ids['karthik']}", headers=M).json()["summary"]["count"] == 1, "filter by owner")
    ok(c.get("/api/silent-leads?owner_id=0", headers=M).json()["items"][0]["name"] == "Nobody's", "filter unassigned")
    ok(c.get("/api/silent-leads/count", headers=M).json()["count"] == 3, "badge count")

    # settings
    ok(c.put("/api/silent-leads/settings", json={"days": 9}, headers=P).status_code == 403, "rep can't change window")
    ok(c.put("/api/silent-leads/settings", json={"days": 9}, headers=M).json()["days"] == 9, "manager sets window to 9")
    ok(c.get("/api/silent-leads", headers=M).json()["summary"]["count"] == 2, "9-day window drops the 8-day lead")
    sla = c.get("/api/sla/settings", headers=M).json()
    sla.pop("stages", None)
    sla.pop("silent_days", None)
    c.put("/api/sla/settings", json=sla, headers=M)
    ok(c.get("/api/silent-leads", headers=M).json()["days"] == 9, "saving SLA settings keeps the silent window")
    c.put("/api/silent-leads/settings", json={"days": 5}, headers=M)

    # follow-up
    due = (now + timedelta(days=1)).isoformat()
    ok(c.post(f"/api/silent-leads/{L['Only System Noise']}/followup", json={"due_at": due}, headers=P).status_code == 404, "rep can't touch others' leads")
    ok(c.post(f"/api/silent-leads/{L['Silent Old']}/followup", json={"due_at": (now - timedelta(days=1)).isoformat()}, headers=P).status_code == 400, "past time refused")
    ok(c.post(f"/api/silent-leads/{L['Silent Old']}/followup", json={"due_at": due, "assignee_id": ids["karthik"]}, headers=P).status_code == 403, "rep can't hand lead away")
    r = c.post(f"/api/silent-leads/{L['Silent Old']}/followup", json={"due_at": due, "note": "Call about pricing"}, headers=P)
    ok(r.status_code == 200, "rep schedules follow-up on own lead")
    ok(c.post(f"/api/silent-leads/{L['Nobody' + chr(39) + 's']}/followup", json={"due_at": due}, headers=M).status_code == 400, "unassigned lead needs an owner first")
    r = c.post(f"/api/silent-leads/{L['Nobody' + chr(39) + 's']}/followup", json={"due_at": due, "assignee_id": ids["karthik"]}, headers=M)
    ok(r.status_code == 200 and r.json()["owner_id"] == ids["karthik"], "manager assigns + schedules in one go")
    with SessionLocal() as db:
        t = db.query(Task).filter_by(lead_id=L["Silent Old"], done=False).one()
        ok(t.assignee_id == ids["priya"] and t.title.startswith("Follow-up"), "follow-up task created for owner")
        ok(db.query(Activity).filter(Activity.lead_id == L["Silent Old"], Activity.content.like("%Call about pricing%")).count() == 1, "note logged on lead")
    ok([x["name"] for x in c.get("/api/silent-leads", headers=M).json()["items"]] == ["Only System Noise"], "scheduled leads drop off the list")

    # reassign
    ok(c.post(f"/api/silent-leads/{L['Only System Noise']}/reassign", json={"owner_id": ids["priya"]}, headers=K).status_code == 403, "rep can't reassign")
    ok(c.post(f"/api/silent-leads/{L['Only System Noise']}/reassign", json={"owner_id": ids["karthik"]}, headers=M).status_code == 400, "same owner refused")
    ok(c.post(f"/api/silent-leads/{L['Only System Noise']}/reassign", json={"owner_id": 99999}, headers=M).status_code == 400, "unknown user refused")
    r = c.post(f"/api/silent-leads/{L['Only System Noise']}/reassign", json={"owner_id": ids["priya"], "note": "Karthik on leave"}, headers=M)
    ok(r.status_code == 200 and r.json()["owner_name"], "manager reassigns")
    ok([x["owner_id"] for x in c.get("/api/silent-leads", headers=M).json()["items"]] == [ids["priya"]], "lead now under new owner (still silent)")
    with SessionLocal() as db:
        ok(db.query(Activity).filter(Activity.lead_id == L["Only System Noise"], Activity.content.like("%moved from%")).count() == 1, "reassign logged")

    ok(c.get("/api/silent-leads", headers=jwt("karthik@qorvex.demo")).json()["summary"]["count"] == 0, "karthik no longer owns silent leads")

print("\nAll silent-lead checks passed.")
