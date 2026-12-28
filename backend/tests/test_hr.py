"""HRMS API tests: departments, employees, attendance, leave. Safe: temporary database.

    cd backend
    python -m tests.test_hr
"""

import os
import sys
import tempfile
from datetime import date, timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"
os.environ["LIVEKIT_URL"] = ""

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    def tok(e):
        return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"}).json()["access_token"]}

    P, K, M, A = tok("priya@qorvex.demo"), tok("karthik@qorvex.demo"), tok("manager@qorvex.demo"), tok("admin@qorvex.demo")
    me = {u["email"]: u for u in c.get("/api/users", headers=M).json()}
    priya, karthik, manager = me["priya@qorvex.demo"]["id"], me["karthik@qorvex.demo"]["id"], me["manager@qorvex.demo"]["id"]

    # ---- settings
    s = c.get("/api/hr/settings", headers=P).json()
    today = date.fromisoformat(s["today"])
    ok(s["work_start"] == "09:30" and s["office"]["radius_m"] == 300 and "casual" in s["leave_types"], "settings readable by reps")
    bad = {**s, "work_end": "08:00"}
    ok(c.put("/api/hr/settings", headers=M, json=bad).status_code == 422, "work end before start -> 422")
    ok(c.put("/api/hr/settings", headers=P, json=s).status_code == 403, "rep can't change settings")
    s2 = {k: v for k, v in s.items() if k not in ("leave_types", "timezone", "today", "livekit_configured", "can_edit")}
    s2["grace_min"] = 10
    s2["checkin_window"] = False  # tests run at any time of day; the window is tested on its own below
    s2["late_checkin_approval"] = False  # tested on its own in test_late_checkin.py
    ok(c.put("/api/hr/settings", headers=M, json=s2).status_code == 403, "manager can't change HR rules (admin only)")
    ok(c.put("/api/hr/settings", headers=A, json=s2).json()["grace_min"] == 10, "admin updates settings")
    ok(len(c.get("/api/hr/settings", headers=P).json()["holidays"]) == 4, "holidays kept when settings saved")

    # ---- departments
    deps = c.get("/api/hr/departments", headers=P).json()
    ok({d["name"] for d in deps} == {"Management", "Sales", "Telecalling"}, "seeded departments")
    ok(c.post("/api/hr/departments", headers=P, json={"name": "Ops"}).status_code == 403, "rep can't add department")
    ok(c.post("/api/hr/departments", headers=M, json={"name": "sales"}).status_code == 409, "duplicate name -> 409")
    ops = c.post("/api/hr/departments", headers=M, json={"name": "Operations", "head_id": karthik}).json()
    ok(ops["head_name"] == "Karthik S" and ops["member_count"] == 1, "create department, head joins it")
    ok(c.delete(f"/api/hr/departments/{ops['id']}", headers=M).status_code == 409, "can't delete a department with members")
    det = c.get(f"/api/hr/departments/{ops['id']}", headers=M).json()
    ok([m["id"] for m in det["members"]] == [karthik], "department detail lists members")
    c.patch(f"/api/hr/employees/{karthik}", headers=M, json={"department_id": None})
    ok(c.delete(f"/api/hr/departments/{ops['id']}", headers=M).status_code == 204, "delete empty department")
    emps = {e["id"]: e for e in c.get("/api/hr/employees", headers=P).json()}
    ok(emps[karthik]["department"] is None and emps[priya]["designation"] == "Senior Telecaller", "members unassigned on delete; profiles visible")

    # ---- employees
    ok(c.patch(f"/api/hr/employees/{priya}", headers=P, json={"designation": "Boss"}).status_code == 403, "rep can't edit employees")
    ok(c.patch(f"/api/hr/employees/{priya}", headers=M, json={"reports_to_id": priya}).status_code == 422, "can't report to self")
    ok(c.patch(f"/api/hr/employees/{manager}", headers=M, json={"is_active": False}).status_code == 422, "can't deactivate yourself")
    ok(c.patch(f"/api/hr/employees/{me['admin@qorvex.demo']['id']}", headers=M, json={"designation": "x"}).status_code == 403, "manager can't edit admin")
    sales = next(d for d in deps if d["name"] == "Sales")
    e = c.patch(f"/api/hr/employees/{karthik}", headers=M, json={"department_id": sales["id"], "employee_code": " SR099 ", "joining_date": "2023-01-09"}).json()
    ok(e["department"] == "Sales" and e["employee_code"] == "SR099", "manager edits profile (trimmed)")

    # ---- attendance
    t = c.get("/api/hr/attendance/me", headers=P).json()
    ok(t["record"] is None and t["require_location"], "priya not checked in yet")
    ok(c.post("/api/hr/attendance/check-in", headers=P, json={}).status_code == 422, "location required")
    ok(c.post("/api/hr/attendance/check-out", headers=P, json={"lat": 12.9, "lng": 80.2}).status_code == 409, "check-out before check-in -> 409")
    r = c.post("/api/hr/attendance/check-in", headers=P, json={"lat": 12.9011, "lng": 80.2280, "accuracy": 15})
    rec = r.json()["record"]
    ok(r.status_code == 201 and rec["in_location"]["in_office"] is True and rec["in_location"]["distance_m"] < 50, "check-in inside office radius")
    ok(c.post("/api/hr/attendance/check-in", headers=P, json={"lat": 12.9, "lng": 80.2}).status_code == 409, "double check-in -> 409")
    rec = c.post("/api/hr/attendance/check-out", headers=P, json={"lat": 13.0827, "lng": 80.2707, "note": "Site visit"}).json()["record"]
    ok(rec["check_out_at"] and rec["out_location"]["in_office"] is False and rec["out_location"]["distance_m"] > 10000, "check-out far away is flagged")
    ok(rec["half_day"] is True and rec["status"] == "half_day" and rec["note"] == "Site visit", "very short day = half day")
    ok(c.post("/api/hr/attendance/check-out", headers=P, json={"lat": 1, "lng": 1}).status_code == 409, "double check-out -> 409")

    ok(c.get("/api/hr/attendance/board", headers=P).status_code == 403, "rep can't see board")
    b = c.get("/api/hr/attendance/board", headers=M).json()
    rows = {x["user_id"]: x for x in b["rows"]}
    ok(len(b["rows"]) == 6 and rows[priya]["status"] == "half_day" and sum(b["counts"].values()) == 6, f"board for today: {b['counts']}")
    # a past working day: not Sunday (weekly off) and not a sample holiday (e.g. Christmas, 3 days before 28 Dec)
    holidays = {h["date"] for h in c.get("/api/hr/settings", headers=M).json().get("holidays", [])}
    past = today - timedelta(days=3)
    while past.weekday() == 6 or past.isoformat() in holidays:
        past -= timedelta(days=1)
    ok(all(r_["status"] in ("present", "late", "half_day", "leave", "absent") for r_ in c.get(f"/api/hr/attendance/board?day={past}", headers=M).json()["rows"]), "past day has final statuses")

    rep = c.get(f"/api/hr/attendance/report?start={today - timedelta(days=20)}&end={today}&user_id={karthik}", headers=P).json()
    ok(len(rep["employees"]) == 1 and rep["employees"][0]["user_id"] == priya, "rep's report is always their own")
    rep = c.get(f"/api/hr/attendance/report?start={today - timedelta(days=20)}&end={today}", headers=M).json()
    kr = next(x for x in rep["employees"] if x["user_id"] == karthik)
    ok(kr["summary"]["leave"] == 2 and kr["summary"]["attended"] > 8 and kr["summary"]["hours"] > 50, f"karthik report: {kr['summary']}")
    ok(c.get(f"/api/hr/attendance/report?start={today - timedelta(days=400)}&end={today}", headers=M).status_code == 422, "range limit")

    # ---- leave
    bal = c.get("/api/hr/leaves/balance", headers=P).json()
    ok(bal["casual"]["quota"] == 12 and bal["unpaid"]["quota"] is None, "balance shape")
    mon = today + timedelta(days=7 - today.weekday())  # next Monday (moved on below if needed)
    hol = {h["date"] for h in c.get("/api/hr/settings", headers=M).json().get("holidays", [])}
    # a week with no holiday that doesn't cross into a new year (balance is per year)
    while any(str(mon + timedelta(days=i)) in hol for i in range(7)) or (mon + timedelta(days=6)).year != mon.year:
        mon += timedelta(days=7)
    sun = mon + timedelta(days=6)
    ok(c.post("/api/hr/leaves", headers=P, json={"leave_type": "casual", "start_date": str(sun), "end_date": str(sun)}).status_code == 422, "Sunday-only leave -> 422")
    ok(c.post("/api/hr/leaves", headers=P, json={"leave_type": "casual", "start_date": str(mon), "end_date": str(mon + timedelta(days=1)), "half_day": True}).status_code == 422, "multi-day half day -> 422")
    ok(c.post("/api/hr/leaves", headers=P, json={"leave_type": "sick", "start_date": str(mon), "end_date": str(mon + timedelta(days=30))}).status_code == 422, "more than balance -> 422")
    lv = c.post("/api/hr/leaves", headers=P, json={"leave_type": "casual", "start_date": str(mon), "end_date": str(sun), "reason": "Wedding"}).json()
    ok(lv["days"] == 6 and lv["status"] == "pending", "Mon-Sun = 6 working days, pending")
    ok(c.post("/api/hr/leaves", headers=P, json={"leave_type": "unpaid", "start_date": str(mon + timedelta(days=2)), "end_date": str(mon + timedelta(days=2))}).status_code == 409, "overlap -> 409")
    half = c.post("/api/hr/leaves", headers=P, json={"leave_type": "unpaid", "start_date": str(mon + timedelta(days=8)), "end_date": str(mon + timedelta(days=8)), "half_day": True}).json()
    ok(half["days"] == 0.5, "half day = 0.5")
    bal = c.get(f"/api/hr/leaves/balance?year={mon.year}", headers=P).json()
    ok(bal["casual"]["pending"] == 6 and bal["casual"]["available"] == 6, f"pending counts against balance {bal['casual']}")
    ok(c.get(f"/api/hr/leaves/balance?user_id={karthik}", headers=P).status_code == 403, "rep can't see others' balance")

    ok(c.get("/api/hr/summary", headers=M).json()["pending_approvals"] == 3, "manager sees 3 pending (divya + priya x2)")
    ok(c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=P, json={"approve": True}).status_code == 403, "rep can't approve")
    ok(c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=M, json={"approve": False}).status_code == 422, "reject needs a reason")
    d = c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=M, json={"approve": True, "note": "Enjoy"}).json()
    ok(d["status"] == "approved" and d["decided_by"] == "Sathya Narayanan", "manager approves")
    ok(c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=M, json={"approve": False, "note": "x"}).status_code == 409, "decide twice -> 409")
    ok(c.get(f"/api/hr/leaves/balance?year={mon.year}", headers=P).json()["casual"]["used"] == 6, "approved leave is used")
    ok(c.post(f"/api/hr/leaves/{half['id']}/cancel", headers=K).status_code == 404, "other rep can't cancel")
    ok(c.post(f"/api/hr/leaves/{half['id']}/cancel", headers=P).json()["status"] == "cancelled", "cancel own pending leave")
    ok(len(c.get("/api/hr/leaves?scope=team", headers=P).json()) == len(c.get("/api/hr/leaves", headers=P).json()), "rep 'team' scope is still only their own")
    ok(len(c.get("/api/hr/leaves?scope=team&status=approved", headers=M).json()) >= 3, "manager lists team leave")

    mine = c.post("/api/hr/leaves", headers=M, json={"leave_type": "casual", "start_date": str(mon), "end_date": str(mon)}).json()
    ok(c.post(f"/api/hr/leaves/{mine['id']}/decision", headers=M, json={"approve": True}).status_code == 403, "manager can't approve own leave")
    ok(c.post(f"/api/hr/leaves/{mine['id']}/decision", headers=A, json={"approve": True}).json()["status"] == "approved", "admin approves manager's leave")

    sm = c.get("/api/hr/summary", headers=P).json()
    ok(sm["pending_approvals"] == 0 and any(x["user_name"] == "Arun Kumar" for x in sm["upcoming_leave"]), "summary: upcoming leave for everyone")

print("ALL HR TESTS PASSED")
