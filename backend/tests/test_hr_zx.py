"""HRMS v2 tests: check-in window, breaks/timeline, record editor, export, permission/WFH/comp-off leave,
multi-approver leave, scoped holidays, monitoring policy/exemptions/verifier, auto check-out.
Safe: temporary database, fake LiveKit keys (no network).

    cd backend
    python -m tests.test_hr_zx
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
os.environ["LIVEKIT_URL"] = "wss://example.livekit.cloud"
os.environ["LIVEKIT_API_KEY"] = "APItest"
os.environ["LIVEKIT_API_SECRET"] = "secret-for-tests-only-0123456789abcdef"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal  # noqa: E402
from app.hr import checkin_window, settings_for  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Attendance, Organization, User  # noqa: E402
from app.monitoring import auto_checkout_org, verify_org  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    def tok(e):
        return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"}).json()["access_token"]}

    P, K, M, A = tok("priya@qorvex.demo"), tok("karthik@qorvex.demo"), tok("manager@qorvex.demo"), tok("admin@qorvex.demo")
    me = {u["email"]: u for u in c.get("/api/users", headers=M).json()}
    priya, karthik, manager, admin = (me[f"{n}@qorvex.demo"]["id"] for n in ("priya", "karthik", "manager", "admin"))
    s = c.get("/api/hr/settings", headers=A).json()
    today = date.fromisoformat(s["today"])
    base = {k: v for k, v in s.items() if k not in ("leave_types", "timezone", "today", "livekit_configured", "can_edit")}

    def save(**kw):
        body = {**base, **kw}
        r = c.put("/api/hr/settings", headers=A, json=body)
        assert r.status_code == 200, r.text
        base.update({k: v for k, v in r.json().items() if k in base})
        return r.json()

    # ---- check-in window (pure function + the API's block message)
    st = settings_for(type("O", (), {"hr_settings": {"work_start": "09:30"}})())
    o, cl = checkin_window(today, st, True, IST)
    ok((o.hour, o.minute, cl.hour, cl.minute) == (7, 30, 10, 50), "window 07:30-10:50 on working days")
    o, cl = checkin_window(today, st, False, IST)
    ok((cl.hour, cl.minute) == (12, 0), "longer window on off days")
    save(late_checkin_approval=False, weekly_off=[], checkin_window=True, work_start="00:00", work_end="00:30", hard_checkout="23:59", checkin_open_before_min=0, checkin_close_after_min=0, offday_close_after_min=0)
    t = c.get("/api/hr/attendance/me", headers=P).json()
    ok(not t["can_check_in"] and "closed" in t["check_in_block"], f"late check-in blocked: {t['check_in_block']}")
    ok(c.post("/api/hr/attendance/check-in", headers=P, json={"lat": 12.9, "lng": 80.2}).status_code == 409, "API refuses late check-in")
    # an approved permission today lets her in
    perm = c.post("/api/hr/leaves", headers=P, json={"leave_type": "permission", "start_date": str(today), "end_date": str(today), "from_time": "00:00", "to_time": "02:00", "reason": "Bank"})
    if perm.status_code == 422 and "weekly off" in perm.text:
        print("SKIP permission check-in (today is an off day)")
        save(checkin_window=False)
    else:
        perm = perm.json()
        ok(perm["days"] == 0 and perm["from_time"] == "00:00", "permission costs no leave days")
        c.post(f"/api/hr/leaves/{perm['id']}/decision", headers=M, json={"approve": True})
        ok(c.get("/api/hr/attendance/me", headers=P).json()["can_check_in"], "permission opens late check-in")
    save(weekly_off=[6], checkin_window=False, work_start="09:30", work_end="18:30", hard_checkout="23:30", checkin_open_before_min=120, checkin_close_after_min=80, offday_close_after_min=150)

    # ---- check-in, breaks, timeline
    t = c.post("/api/hr/attendance/check-in", headers=P, json={"lat": 12.9011, "lng": 80.2280}).json()
    ok(t["presence"] == "online" and t["timeline"][-1]["status"] == "online", "check-in starts an online timeline")
    t = c.post("/api/hr/attendance/presence", headers=P, json={"status": "break"}).json()
    ok(t["presence"] == "break" and [x["status"] for x in t["timeline"][-2:]] == ["online", "break"], "break on timeline")
    t = c.post("/api/hr/attendance/presence", headers=P, json={"status": "online"}).json()
    ok(t["timeline"][-2]["ended_at"] is not None and t["presence"] == "online", "back online closes the break")
    save(max_break_min=1)
    with SessionLocal() as db:  # pretend she already took a long break
        from app.models import UserStatusLog
        db.add(UserStatusLog(org_id=1, user_id=priya, day=today, status="break", started_at=datetime.now(UTC) - timedelta(minutes=5), ended_at=datetime.now(UTC) - timedelta(minutes=3)))
        db.commit()
    ok(c.post("/api/hr/attendance/presence", headers=P, json={"status": "break"}).status_code == 409, "break limit enforced")
    save(max_break_min=60)
    c.post("/api/hr/attendance/presence", headers=P, json={"status": "offline"})
    c.post("/api/hr/attendance/presence", headers=P, json={"status": "online"})
    tl = c.get(f"/api/hr/attendance/timeline?user_id={priya}", headers=M).json()
    ok(len(tl["timeline"]) >= 3 and tl["record"]["break_min"] >= 2, "manager sees timeline and break minutes")
    ok(c.get(f"/api/hr/attendance/timeline?user_id={karthik}", headers=P).status_code == 403, "rep can't see others' timeline")

    # ---- record editor
    yday = today - timedelta(days=1)
    r = c.put("/api/hr/attendance/records", headers=M, json={"user_id": karthik, "day": str(yday), "status": "half_day", "check_in": "10:00", "check_out": "14:00", "note": "Left early"})
    ok(r.status_code == 200 and r.json()["status"] == "half_day" and r.json()["record"]["edited"], "manager marks half day")
    r = c.put("/api/hr/attendance/records", headers=M, json={"user_id": karthik, "day": str(yday), "status": "auto"}).json()
    ok(not r["record"]["edited"] and r["status"] in ("present", "late", "half_day"), "auto removes the override")
    ok(c.put("/api/hr/attendance/records", headers=P, json={"user_id": priya, "day": str(yday), "status": "present"}).status_code == 403, "rep can't edit records")
    ok(c.put("/api/hr/attendance/records", headers=M, json={"user_id": karthik, "day": str(today + timedelta(days=2)), "status": "present", "check_in": "09:00"}).status_code == 422, "no future edits")

    # ---- report + export
    rep = c.get(f"/api/hr/attendance/report?start={today.replace(month=1, day=1)}&end={today}&user_ids={karthik},{priya}", headers=M).json()
    ok(len(rep["employees"]) == 2 and "wfh" in rep["employees"][0]["summary"] and "short_days" in rep["employees"][0]["summary"], "year report, picked employees, new columns")
    x = c.get(f"/api/hr/attendance/export?start={today - timedelta(days=7)}&end={today}&mode=summary&format=xlsx", headers=M)
    ok(x.status_code == 200 and x.content[:2] == b"PK" and "attachment" in x.headers["content-disposition"], "xlsx export")
    x = c.get(f"/api/hr/attendance/export?start={today - timedelta(days=7)}&end={today}&mode=detail&format=csv", headers=P)
    ok(x.status_code == 200 and "Priya" in x.text and "Karthik" not in x.text, "rep exports only their own CSV")

    # ---- leave: approvers, edit, WFH, comp off, balance toggle
    appr = c.get("/api/hr/leaves/approvers", headers=P).json()
    ok({a["id"] for a in appr} == {manager, admin}, "approvers = managers and admins")
    mon = today + timedelta(days=21 - today.weekday())
    lv = c.post("/api/hr/leaves", headers=P, json={"leave_type": "casual", "start_date": str(mon), "end_date": str(mon), "approver_ids": [manager, admin]}).json()
    ok(len(lv["approvals"]) == 2 and lv["can_edit"], "leave with two approvers")
    ok(c.post("/api/hr/leaves", headers=P, json={"leave_type": "casual", "start_date": str(mon + timedelta(days=1)), "end_date": str(mon + timedelta(days=1)), "approver_ids": [karthik]}).status_code == 422, "reps can't be approvers")
    ok(any(x["id"] == lv["id"] for x in c.get("/api/hr/leaves?scope=approvals", headers=M).json()), "shows in manager's approvals")
    lv = c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=M, json={"approve": True}).json()
    ok(lv["status"] == "pending" and lv["approvals"][0]["status"] == "approved", "one of two approvals keeps it pending")
    lv = c.put(f"/api/hr/leaves/{lv['id']}", headers=P, json={"leave_type": "casual", "start_date": str(mon), "end_date": str(mon + timedelta(days=1)), "approver_ids": [manager, admin]}).json()
    ok(lv["days"] == 2 and all(a["status"] == "pending" for a in lv["approvals"]), "edit resets approvals")
    c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=M, json={"approve": True})
    lv = c.post(f"/api/hr/leaves/{lv['id']}/decision", headers=A, json={"approve": True}).json()
    ok(lv["status"] == "approved", "all approvers approve -> approved")
    lv2 = c.post("/api/hr/leaves", headers=K, json={"leave_type": "sick", "start_date": str(mon), "end_date": str(mon), "approver_ids": [manager]}).json()
    ok(c.post(f"/api/hr/leaves/{lv2['id']}/decision", headers=M, json={"approve": False}).status_code == 422, "reject needs a reason")
    ok(c.post(f"/api/hr/leaves/{lv2['id']}/decision", headers=M, json={"approve": False, "note": "Busy week"}).json()["status"] == "rejected", "one rejection rejects")

    wfh = c.post("/api/hr/leaves", headers=K, json={"leave_type": "wfh", "start_date": str(mon + timedelta(days=2)), "end_date": str(mon + timedelta(days=2))}).json()
    c.post(f"/api/hr/leaves/{wfh['id']}/decision", headers=M, json={"approve": True})
    b = c.get(f"/api/hr/attendance/board?day={mon + timedelta(days=2)}", headers=M).json()
    ok(next(r["status"] for r in b["rows"] if r["user_id"] == karthik) == "wfh", "approved WFH shows as wfh")

    ok(c.post("/api/hr/leaves", headers=K, json={"leave_type": "comp_off", "start_date": str(mon + timedelta(days=3)), "end_date": str(mon + timedelta(days=3))}).status_code == 422, "no comp off without earning it")
    with SessionLocal() as db:  # worked a full Sunday
        sun = today - timedelta(days=today.weekday() + 1)
        db.query(Attendance).filter_by(user_id=karthik, day=sun).delete()  # seed data may already have that day
        a = Attendance(org_id=1, user_id=karthik, day=sun, check_in_at=datetime.combine(sun, datetime.min.time(), IST) + timedelta(hours=10))
        db.add(a)
        db.commit()
    c.put("/api/hr/attendance/records", headers=M, json={"user_id": karthik, "day": str(sun), "status": "auto", "check_in": "10:00", "check_out": "19:00"})
    bal = c.get("/api/hr/leaves/balance", headers=K).json()
    ok(bal["comp_off"]["quota"] == 1 and bal["_meta"]["comp_off_earned"] == 1, f"full Sunday earns 1 comp off: {bal['comp_off']}")
    # comp off is counted per year, so use it in the year it was earned (late December runs would otherwise cross into January)
    hols = {h["date"] for h in c.get("/api/hr/settings", headers=M).json().get("holidays", [])}
    cday = next((d for d in (today + timedelta(days=i) for i in range(1, 12)) if d.year == sun.year and d.weekday() != 6 and str(d) not in hols),
                mon + timedelta(days=3))
    r = c.post("/api/hr/leaves", headers=K, json={"leave_type": "comp_off", "start_date": str(cday), "end_date": str(cday)})
    ok(r.status_code == 201, f"comp off can be used {r.text}")

    save(leave_balance_enabled=False)
    bal = c.get("/api/hr/leaves/balance", headers=P).json()
    ok(bal["casual"]["quota"] is None and not bal["_meta"]["balance_enabled"], "balance off -> no quota")
    r = c.post("/api/hr/leaves", headers=P, json={"leave_type": "sick", "start_date": str(mon + timedelta(days=7)), "end_date": str(mon + timedelta(days=37))})
    ok(r.status_code == 201, f"balance off -> long leave allowed {r.text}")
    save(leave_balance_enabled=True)

    # ---- holidays (admin, scoped)
    deps = {d["name"]: d["id"] for d in c.get("/api/hr/departments", headers=M).json()}
    hday = mon + timedelta(days=50)
    while hday.weekday() == 6:
        hday += timedelta(days=1)
    ok(c.post("/api/hr/holidays", headers=M, json={"date": str(hday), "name": "Team day"}).status_code == 403, "manager can't add holidays")
    h = c.post("/api/hr/holidays", headers=A, json={"date": str(hday), "name": "Sales offsite", "scope": "department", "department_ids": [deps["Sales"]]}).json()
    ok(h["scope"] == "department" and h["id"], "department holiday added")
    ok(not any(x["id"] == h["id"] for x in c.get("/api/hr/holidays", headers=P).json()), "telecaller doesn't see the Sales holiday")
    ok(any(x["id"] == h["id"] for x in c.get("/api/hr/holidays", headers=K).json()), "sales rep sees it")
    one = c.post("/api/hr/leaves", headers=K, json={"leave_type": "unpaid", "start_date": str(hday), "end_date": str(hday)})
    ok(one.status_code == 422, "leave on your own holiday -> 422")
    ok(c.put(f"/api/hr/holidays/{h['id']}", headers=A, json={**h, "name": "Sales day"}).json()["name"] == "Sales day", "edit holiday")
    ok(c.delete(f"/api/hr/holidays/{h['id']}", headers=A).status_code == 204, "delete holiday")

    # ---- team: password reset, member report
    ok(c.post(f"/api/hr/employees/{karthik}/password", headers=M, json={"password": "NewPass@123"}).status_code == 403, "only admin resets passwords")
    ok(c.post(f"/api/hr/employees/{karthik}/password", headers=A, json={"password": "NewPass@123"}).status_code == 204, "admin resets password")
    ok(c.post("/api/auth/login", json={"email": "karthik@qorvex.demo", "password": "NewPass@123"}).status_code == 200, "new password works")
    rp = c.get(f"/api/hr/employees/{karthik}/report", headers=M).json()
    ok(rp["kpis"]["leads_owned"] > 0 and "pipeline" in rp and rp["kpis"]["days_present"] > 0, f"member report: {rp['kpis']}")
    ok(c.get(f"/api/hr/employees/{karthik}/report", headers=P).status_code == 403, "rep can't open others' report")

    # ---- monitoring
    cfg = c.get("/api/hr/monitoring/config", headers=P).json()
    ok(cfg["livekit_configured"] and not cfg["policy"]["monitored"], "monitoring off by default")
    save(monitoring={**base["monitoring"], "enabled": True, "grace_sec": 0})
    cfg = c.get("/api/hr/monitoring/config", headers=P).json()
    ok(cfg["policy"]["monitored"] and cfg["policy"]["source"] == "role" and cfg["should_stream"], "reps monitored once enabled")
    ok(not c.get("/api/hr/monitoring/config", headers=A).json()["policy"]["monitored"], "admins never monitored")
    tk = c.post("/api/hr/monitoring/token", headers=P, json={"mode": "publish"}).json()
    ok(tk["token"].count(".") == 2 and tk["identity"] == f"emp-{priya}", "publish token for the agent")
    ok(c.post("/api/hr/monitoring/token", headers=P, json={"mode": "view"}).status_code == 403, "reps can't view")
    ok(c.post("/api/hr/monitoring/token", headers=M, json={"mode": "view"}).status_code == 200, "manager view token")
    ok(c.post("/api/hr/monitoring/exemptions", headers=M, json={"user_id": priya, "reason": "x"}).status_code == 422, "reason needs 3+ chars")
    ex = c.post("/api/hr/monitoring/exemptions", headers=M, json={"user_id": priya, "scope": "camera", "reason": "Broken webcam"}).json()
    pol = c.get("/api/hr/monitoring/config", headers=P).json()["policy"]
    ok(pol["monitored"] and not pol["camera"] and pol["screen"], "camera exemption keeps screen")

    with SessionLocal() as db:
        org = db.get(Organization, 1)
        now = datetime.now(UTC)
        verify_org(db, org, {f"emp-{priya}": {"camera": False, "screen": True}}, now)
        db.commit()
        a = db.query(Attendance).filter_by(user_id=priya, day=today).one()
        ok(a.monitored_sec == 60, "screen shared -> verified minute")
        verify_org(db, org, {}, now + timedelta(minutes=1))
        db.commit()
        db.refresh(a)
        ok(a.unmonitored_sec == 60, "nothing shared -> unverified minute")
    tl = c.get("/api/hr/attendance/timeline", headers=P).json()["timeline"]
    ok(any(x["status"] == "screen_off" and x["ended_at"] is None for x in tl), "screen_off opened on the timeline")
    c.post(f"/api/hr/monitoring/exemptions/{ex['id']}/revoke", headers=M)
    ok(c.get("/api/hr/monitoring/config", headers=P).json()["policy"]["camera"], "revoked exemption")
    live = c.get("/api/hr/monitoring/live", headers=M).json()
    pr = next(r for r in live["rows"] if r["user_id"] == priya)
    ok(live["kpis"]["total"] == 6 and pr["status"] == "awaiting" and pr["compliance_pct"] == 50.0, f"live roster: {live['kpis']} / {pr['status']}")
    ok(c.put(f"/api/hr/monitoring/users/{priya}/mode", headers=M, json={"mode": "exempt"}).json()["policy"]["source"] == "override", "per-user exempt override")
    ok(len(c.get("/api/hr/monitoring/audit", headers=M).json()) >= 3, "audit trail")
    with SessionLocal() as db:  # she checked in an hour ago
        a = db.query(Attendance).filter_by(user_id=priya, day=today).one()
        a.check_in_at -= timedelta(hours=1)
        db.commit()
    c.post("/api/hr/monitoring/presence-event", headers=P, json={"away_from": (datetime.now(UTC) - timedelta(minutes=30)).isoformat(), "away_to": datetime.now(UTC).isoformat()})
    my = c.get("/api/hr/monitoring/me", headers=P).json()
    ok(my["days"][0]["idle_min"] >= 14 and my["total"]["compliance_pct"] == 50.0, f"idle after 15 min grace: {my['days'][0]}")

    # ---- auto check-out
    with SessionLocal() as db:
        org = db.get(Organization, 1)
        u = db.get(User, priya)
        u.last_heartbeat_at = datetime.now(UTC) - timedelta(minutes=10)
        db.commit()
        late_night = datetime.combine(today, datetime.min.time(), IST) + timedelta(hours=23, minutes=45)
        n = auto_checkout_org(db, org, late_night.astimezone(UTC))
        db.commit()
        a = db.query(Attendance).filter_by(user_id=priya, day=today).one()
        ok(n >= 1 and a.auto_checkout and abs((a.check_out_at - u.last_heartbeat_at).total_seconds()) < 2, "auto check-out at the last heartbeat")
        ok(db.get(User, priya).presence == "offline", "presence offline after auto check-out")

print("ALL HR v2 TESTS PASSED")
