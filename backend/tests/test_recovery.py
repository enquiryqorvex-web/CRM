"""Undo & Recovery Center: soft delete hides leads everywhere, change log, bulk undo, restore, purge, permissions.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_recovery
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
from sqlalchemy import func, select  # noqa: E402

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AuditLog, Lead, Task, User  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, M, A = jwt("priya@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("admin@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id
        total0 = db.scalar(select(func.count()).select_from(Lead).where(Lead.org_id == org_id))
        sample = db.scalars(select(Lead).where(Lead.org_id == org_id, Lead.stage.not_in(["won", "lost", "contacted"])).order_by(Lead.id).limit(60)).all()
        L = [x.id for x in sample]
        stage0 = {x.id: x.stage for x in sample}
        owner0 = {x.id: x.owner_id for x in sample}
        assert len(L) == 60

    # ---- create + edit are logged with who / old / new
    r = c.post("/api/leads", json={"name": "Audit Test", "phone": "9876500001", "deal_value": 1000}, headers=P)
    ok(r.status_code == 201, "create lead")
    new_id = r.json()["id"]
    c.patch(f"/api/leads/{new_id}", json={"deal_value": 5000, "city": "Chennai"}, headers=P)
    h = c.get(f"/api/recovery/history?lead_id={new_id}", headers=M).json()
    acts = [b["entries"][0]["action"] for b in h["batches"]]
    ok(acts == ["update", "create"], f"create + update logged: {acts}")
    upd = h["batches"][0]
    ok(upd["user_name"] == "Priya Raman" and upd["entries"][0]["changes"]["deal_value"] == [1000, 5000]
       and upd["entries"][0]["changes"]["city"] == [None, "Chennai"], "who + old/new values")
    ok(c.get("/api/recovery/history", headers=P).status_code == 403, "reps can't open the Recovery Center")

    # ---- undo a single change (restore previous version)
    r = c.post("/api/recovery/undo", json={"entry_id": upd["entries"][0]["id"]}, headers=M).json()
    lead = c.get(f"/api/leads/{new_id}", headers=M).json()
    ok(r["undone"] == 1 and lead["deal_value"] == 1000 and lead["city"] is None, "undo puts the old values back")
    ok(c.post("/api/recovery/undo", json={"entry_id": upd["entries"][0]["id"]}, headers=M).status_code == 404, "can't undo twice")

    # ---- undo skips a field that was changed again later
    c.patch(f"/api/leads/{new_id}", json={"deal_value": 7000, "company": "Acme"}, headers=P)
    e1 = c.get(f"/api/recovery/history?lead_id={new_id}", headers=M).json()["batches"][0]["entries"][0]["id"]
    c.patch(f"/api/leads/{new_id}", json={"deal_value": 9000}, headers=M)
    r = c.post("/api/recovery/undo", json={"entry_id": e1}, headers=M).json()
    lead = c.get(f"/api/leads/{new_id}", headers=M).json()
    ok(lead["deal_value"] == 9000 and lead["company"] is None and len(r["problems"]) == 1, "newer edit kept, rest undone, conflict reported")

    # ---- bulk delete 50 leads -> one batch, hidden everywhere
    with SessionLocal() as db:
        db.add(Task(org_id=org_id, lead_id=L[0], assignee_id=ids["priya"], title="Follow-up call", due_at=utcnow() + timedelta(days=1)))
        db.commit()
    ok(c.post("/api/leads/bulk", json={"ids": L[:50], "action": "delete"}, headers=P).status_code == 403, "rep can't bulk delete")
    r = c.post("/api/leads/bulk", json={"ids": L[:50], "action": "delete"}, headers=M).json()
    ok(r["count"] == 50 and r["batch"], "bulk delete 50")
    ok(c.get(f"/api/leads/{L[0]}", headers=M).status_code == 404, "deleted lead hidden from detail")
    page = c.get("/api/leads?page_size=500", headers=M).json()
    ok(page["total"] == total0 + 1 - 50 and not {x["id"] for x in page["items"]} & set(L[:50]), "hidden from the lead list and total")
    ok(all(t["lead_id"] not in L[:50] for t in c.get("/api/tasks?scope=open", headers=M).json()), "their open tasks are closed")
    with SessionLocal() as db:
        ok(db.scalar(select(func.count()).select_from(Lead).where(Lead.org_id == org_id)) == total0 + 1 - 50, "plain count queries skip deleted leads")
        ok(db.get(Lead, L[0]) is None, "session.get skips deleted leads")
    b = c.get("/api/recovery/bin", headers=M).json()
    ok(len(b["items"]) == 50 and b["items"][0]["deleted_by_name"] == "Sathya Narayanan", "bin lists them with who deleted")
    ok(len(b["groups"]) == 1 and b["groups"][0]["count"] == 50, "grouped as one bulk delete")
    hist = c.get(f"/api/recovery/history?user_id={ids['manager']}&action=delete", headers=M).json()["batches"][0]
    ok(hist["count"] == 50 and "deleted 50 leads" in hist["summary"], f"history summary: {hist['summary']}")

    # ---- undo the whole bulk delete
    r = c.post("/api/recovery/undo", json={"batch": r["batch"]}, headers=M).json()
    ok(r["undone"] == 50 and not r["problems"], "undo bulk delete restores all 50")
    ok(c.get(f"/api/leads/{L[0]}", headers=M).status_code == 200, "lead is back")
    ok(any(t["lead_id"] == L[0] for t in c.get("/api/tasks?scope=open", headers=M).json()), "its follow-up task is reopened")
    ok(c.get("/api/recovery/bin", headers=M).json()["items"] == [], "bin empty again")

    # ---- bulk reassign + bulk stage, undone in one go
    r = c.post("/api/leads/bulk", json={"ids": L[:10], "action": "assign", "owner_id": ids["karthik"]}, headers=M).json()
    with SessionLocal() as db:
        ok(all(db.get(Lead, i).owner_id == ids["karthik"] for i in L[:10]), "bulk reassign")
    r2 = c.post("/api/leads/bulk", json={"ids": L[10:20], "action": "stage", "stage": "lost"}, headers=M)
    ok(r2.status_code == 422, "bulk lost needs a reason")
    r2 = c.post("/api/leads/bulk", json={"ids": L[10:20], "action": "stage", "stage": "contacted"}, headers=M).json()
    c.post("/api/recovery/undo", json={"batch": r["batch"]}, headers=M)
    c.post("/api/recovery/undo", json={"batch": r2["batch"]}, headers=M)
    with SessionLocal() as db:
        ok(all(db.get(Lead, i).owner_id == owner0[i] for i in L[:10]), "bulk reassign undone")
        ok(all(db.get(Lead, i).stage == stage0[i] for i in L[10:20]), "bulk stage change undone")
    r3 = c.post("/api/leads/bulk", json={"ids": [L[20]], "action": "tag", "tag": "vip"}, headers=P)
    ok(r3.status_code in (200, 404), "rep bulk tag only touches own leads")

    # ---- restore conflict + purge
    c.delete(f"/api/leads/{new_id}", headers=M)
    ok(c.post("/api/leads", json={"name": "Same Phone", "phone": "9876500001"}, headers=M).status_code == 201, "phone free while in bin")
    r = c.post("/api/recovery/restore", json={"ids": [new_id]}, headers=M).json()
    ok(r["restored"] == 0 and "phone" in r["skipped"][0]["reason"], "restore refused when the phone is taken again")
    c.delete(f"/api/leads/{L[40]}", headers=M)
    ok(c.post("/api/recovery/restore", json={"ids": [L[40]]}, headers=M).json()["restored"] == 1, "restore from bin")
    dh = c.get(f"/api/recovery/history?lead_id={L[40]}&action=delete", headers=M).json()["batches"][0]
    ok(dh["undone"], "the delete shows as undone after a restore")
    ok(c.post("/api/recovery/purge", json={"ids": [new_id]}, headers=M).status_code == 403, "only admin deletes forever")
    ok(c.post("/api/recovery/purge", json={"ids": [L[30]]}, headers=A).json()["purged"] == 0, "can't purge a live lead")
    ok(c.post("/api/recovery/purge", json={"ids": [new_id]}, headers=A).json()["purged"] == 1, "admin purges from bin")
    with SessionLocal() as db:
        ok(db.scalar(select(Lead).where(Lead.id == new_id).execution_options(include_deleted=True)) is None, "row really gone")
        ok(db.scalar(select(AuditLog.id).where(AuditLog.entity_id == new_id, AuditLog.action == "purge")) is not None, "purge logged")

    # ---- other company sees nothing
    with SessionLocal() as db:
        ok(db.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.org_id != org_id)) == 0, "logs are per company")

print("\nAll recovery checks passed.")
