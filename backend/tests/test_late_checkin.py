"""Late check-in: reason required, waits for the TL or an admin, approve/reject effects.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_late_checkin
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
from app.models import Attendance, Organization, User  # noqa: E402
from app.monitoring import auto_checkout_org  # noqa: E402

HERE = {"lat": 12.9011, "lng": 80.2280, "accuracy": 15}


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    A, M = jwt("admin@qorvex.demo"), jwt("manager@qorvex.demo")
    P, K, D, R = jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("divya@qorvex.demo"), jwt("arun@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        for u in db.query(User).all():  # clean slate: nobody reports to anyone, no departments
            u.reports_to_id, u.department_id, u.presence = None, None, "offline"
        from app.hr_db import today_for

        today_ = today_for(db.query(Organization).first())
        db.query(Attendance).filter(Attendance.day >= today_).delete()  # the seed checks some people in today
        db.commit()

    s = c.get("/api/hr/settings", headers=A).json()
    ok(s["late_checkin_approval"] is True, "late check-in approval is on by default")
    base = {k: v for k, v in s.items() if k not in ("leave_types", "timezone", "today", "livekit_configured", "can_edit")}

    def save(**kw):
        r = c.put("/api/hr/settings", headers=A, json={**base, **kw})
        assert r.status_code == 200, r.text
        base.update({k: v for k, v in r.json().items() if k in base})

    # Make "now" late on a working day whatever time the test runs; no window, no office radius checks.
    save(weekly_off=[], work_start="00:00", work_end="23:58", hard_checkout="23:59", grace_min=0, checkin_window=False, holidays=[])
    ok(c.patch(f"/api/hr/employees/{ids['priya']}", headers=M, json={"reports_to_id": ids["karthik"]}).status_code == 200, "Priya reports to Karthik (TL)")

    # ---- Priya is late
    me = c.get("/api/hr/attendance/me", headers=P).json()
    ok(me["can_check_in"] and me["needs_late_reason"] and me["approver"] == "Karthik S" and me["late_by_min"] >= 0, "/me asks for a reason, names the TL")
    ok(c.post("/api/hr/attendance/check-in", headers=P, json=HERE).status_code == 422, "no reason -> 422")
    ok(c.post("/api/hr/attendance/check-in", headers=P, json={**HERE, "late_reason": "  ok "}).status_code == 422, "too-short reason -> 422")
    r = c.post("/api/hr/attendance/check-in", headers=P, json={**HERE, "late_reason": "Bus breakdown near Guindy"})
    ok(r.status_code == 201, "check-in with reason accepted")
    me = r.json()
    ok(me["approval_pending"] and me["presence"] == "offline" and me["record"]["approval_status"] == "pending"
       and me["record"]["late_reason"] == "Bus breakdown near Guindy", "waits for approval; not working yet")
    ok(not me["can_check_in"], "can't check in twice while pending")
    ok(c.post("/api/hr/attendance/presence", headers=P, json={"status": "break"}).status_code == 409, "no break while pending")
    ok(c.post("/api/hr/attendance/check-out", headers=P, json=HERE).status_code == 409, "no check-out while pending")
    day = c.get(f"/api/hr/attendance/report?user_id={ids['priya']}", headers=M).json()["employees"][0]
    ok(day["days"][-1]["status"] == "pending" and day["summary"]["pending"] == 1, "report: day shows as pending")

    attended_before = day["summary"]["attended"]

    # ---- who sees it / who decides
    ok(c.get("/api/hr/summary", headers=K).json()["pending_late_checkins"] == 1, "TL badge = 1")
    ok(c.get("/api/hr/summary", headers=A).json()["pending_late_checkins"] == 1, "admin badge = 1")
    ok(c.get("/api/hr/summary", headers=M).json()["pending_late_checkins"] == 0, "other manager isn't an approver")
    rows = c.get("/api/hr/attendance/late-requests", headers=K).json()
    ok(len(rows) == 1 and rows[0]["can_decide"] and rows[0]["reason"] == "Bus breakdown near Guindy" and rows[0]["team_lead"] == "Karthik S", "TL's approval list")
    rid = rows[0]["id"]
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=M, json={"approve": True}).status_code == 403, "manager (not TL) -> 403")
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=P, json={"approve": True}).status_code == 403, "can't approve your own")
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=K, json={"approve": False}).status_code == 422, "reject needs a note")
    ok(c.get("/api/hr/attendance/late-requests?scope=all", headers=P).status_code == 403, "rep can't list everyone's")

    # another company's admin can't touch it
    r = c.post("/api/auth/signup", json={"org_name": "Other Co", "name": "Olu", "email": "olu@other.in", "password": "Other@12345"})
    O = {"Authorization": "Bearer " + r.json()["access_token"]}
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=O, json={"approve": True}).status_code == 404, "other company's admin -> 404")

    # ---- TL approves
    r = c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=K, json={"approve": True, "note": "Take care"})
    ok(r.status_code == 200 and r.json()["status"] == "approved" and r.json()["decided_by"] == "Karthik S", "TL approves")
    me = c.get("/api/hr/attendance/me", headers=P).json()
    ok(not me["approval_pending"] and me["presence"] == "online" and me["approval_by"] == "Karthik S", "approved: Priya is now working")
    day = c.get(f"/api/hr/attendance/report?user_id={ids['priya']}", headers=M).json()["employees"][0]
    ok(day["days"][-1]["status"] == "late" and day["summary"]["attended"] == attended_before + 1, "report: now counts as a late, attended day")
    ok(c.get("/api/hr/summary", headers=K).json()["pending_late_checkins"] == 0, "badge clears")
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=K, json={"approve": True}).status_code == 409, "second decision -> 409")
    ok(c.post("/api/hr/attendance/presence", headers=P, json={"status": "break"}).status_code == 200, "breaks work after approval")
    mine = c.get("/api/hr/attendance/late-requests?scope=mine&status_=any", headers=P).json()
    ok(len(mine) == 1 and mine[0]["status"] == "approved" and mine[0]["note"] == "Take care", "Priya sees her history")

    # ---- Divya has no TL: only an admin decides; rejection = absent
    me = c.get("/api/hr/attendance/me", headers=D).json()
    ok(me["approver"] == "an admin", "no TL -> admin approves")
    r = c.post("/api/hr/attendance/check-in", headers=D, json={**HERE, "late_reason": "Overslept, sorry"})
    rid = r.json()["record"]["id"]
    ok(c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=K, json={"approve": True}).status_code == 403, "a rep who isn't her TL -> 403")
    r = c.post(f"/api/hr/attendance/late-requests/{rid}/decision", headers=A, json={"approve": False, "note": "Third time this week"})
    ok(r.status_code == 200 and r.json()["status"] == "rejected", "admin rejects")
    me = c.get("/api/hr/attendance/me", headers=D).json()
    ok(me["record"]["status"] == "absent" and me["record"]["edited"] and me["presence"] == "offline" and me["record"]["approval_note"] == "Third time this week",
       "rejected: day marked absent, locked")
    ok(c.post("/api/hr/attendance/check-in", headers=D, json={**HERE, "late_reason": "Trying again"}).status_code == 409, "can't check in again")

    # ---- department head is the fallback TL
    dep = c.post("/api/hr/departments", headers=A, json={"name": "Field", "head_id": ids["karthik"]}).json()
    c.patch(f"/api/hr/employees/{ids['arun']}", headers=A, json={"department_id": dep["id"]})
    ok(c.get("/api/hr/attendance/me", headers=R).json()["approver"] == "Karthik S", "no reports-to: department head approves")

    # ---- admins don't wait
    me = c.get("/api/hr/attendance/me", headers=A).json()
    ok(not me["needs_late_reason"], "admin needs no reason")
    r = c.post("/api/hr/attendance/check-in", headers=A, json=HERE)
    ok(r.status_code == 201 and r.json()["record"]["approval_status"] is None and r.json()["presence"] == "online", "admin checks in straight away")

    # ---- a pending one survives the auto check-out; a manager's record edit settles it
    rid = c.post("/api/hr/attendance/check-in", headers=M, json={**HERE, "late_reason": "Client meeting ran over"}).json()["record"]["id"]
    with SessionLocal() as db:
        org = db.get(Organization, db.get(User, ids["manager"]).org_id)
        auto_checkout_org(db, org, utcnow() + timedelta(days=1))
        db.commit()
        ok(db.get(Attendance, rid).check_out_at is None, "auto check-out leaves pending rows alone")
    today = c.get("/api/hr/attendance/me", headers=M).json()["today"]
    r = c.put("/api/hr/attendance/records", headers=A, json={"user_id": ids["manager"], "day": today, "status": "present"})
    ok(r.status_code == 200 and r.json()["status"] == "present", "admin edits the record")
    with SessionLocal() as db:
        ok(db.get(Attendance, rid).approval_status == "approved", "record edit settles the pending approval")

    # ---- switched off: late check-in works like before
    save(late_checkin_approval=False)
    me = c.get("/api/hr/attendance/me", headers=R).json()
    ok(not me["needs_late_reason"], "setting off: no reason asked")
    r = c.post("/api/hr/attendance/check-in", headers=R, json=HERE)
    ok(r.status_code == 201 and r.json()["record"]["approval_status"] is None and r.json()["presence"] == "online", "setting off: checks in directly")

print("ALL LATE CHECK-IN TESTS PASSED")
