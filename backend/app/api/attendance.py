"""Attendance: GPS check-in/out inside a check-in window, breaks and a work-status timeline,
forgotten check-outs, team reports with a record editor, and Excel/CSV export."""

from __future__ import annotations

import csv
import io
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, is_manager
from app.hr import (
    checkin_window,
    compliance,
    holiday_map,
    hours_between,
    is_late,
    is_working_day,
    local_at,
    office_distance,
    parse_hhmm,
    settings_for,
)
from app.hr_db import (
    OVERLAY_STATES,
    WORK_STATES,
    approved_leaves_on,
    can_decide_late,
    check_out_record,
    close_logs,
    day_leave,
    day_permission,
    last_seen,
    logs_for,
    minutes_in,
    org_of,
    pending_late_for,
    recompute_day,
    start_log,
    team_lead_of,
    today_for,
    user_in_org,
)
from app.models import Attendance, Department, LeaveRequest, LeaveStatus, Role, User
from app.services import org_tz

router = APIRouter(prefix="/api/hr/attendance", tags=["attendance"])

MAX_REPORT_DAYS = 366
HHMM = r"^([01]\d|2[0-3]):[0-5]\d$"
STATUS_LABEL = {
    "present": "Present", "late": "Late", "half_day": "Half day", "wfh": "Work from home", "leave": "Leave", "absent": "Absent",
    "holiday": "Holiday", "weekly_off": "Weekly off", "not_in": "Not checked in", "none": "",
    "pending": "Late - awaiting approval",
}
PENDING_MSG = "Your late check-in is waiting for approval"


class Location(BaseModel):
    lat: float | None = Field(None, ge=-90, le=90)
    lng: float | None = Field(None, ge=-180, le=180)
    accuracy: float | None = Field(None, ge=0, le=100000)
    note: str | None = Field(None, max_length=300)


class CheckInIn(Location):
    late_reason: str | None = Field(None, max_length=500)


def _name(db: Session, user_id: int | None) -> str | None:
    u = db.get(User, user_id) if user_id else None
    return u.name if u else None


def _hhmm(dt: datetime | None, tz) -> str | None:
    return dt.astimezone(tz).strftime("%H:%M") if dt else None


def attendance_out(a: Attendance | None, s: dict, tz, hol: dict | None = None) -> dict | None:
    if not a:
        return None
    hol = holiday_map(s) if hol is None else hol
    d_in, in_office = office_distance(a.in_lat, a.in_lng, s)
    d_out, out_office = office_distance(a.out_lat, a.out_lng, s)
    hours = hours_between(a.check_in_at, a.check_out_at or (utcnow() if a.day == utcnow().astimezone(tz).date() else None))
    working = is_working_day(a.day, s, hol)
    pct, label = compliance(a.monitored_sec or 0, a.unmonitored_sec or 0, s)
    return {
        "id": a.id,
        "user_id": a.user_id,
        "day": a.day,
        "check_in_at": a.check_in_at,
        "check_out_at": a.check_out_at,
        "hours": hours,
        "status": a.status,
        "late": working and is_late(a.check_in_at.astimezone(tz), s),  # no "late" on offs/holidays
        "half_day": a.status == "half_day",
        "short_day": bool(a.check_out_at) and a.status in ("present", "wfh") and hours < float(s["required_hours"]),
        "auto_checkout": a.auto_checkout,
        "edited": a.status_locked,
        "break_min": a.break_min,
        "idle_min": a.idle_min,
        "monitored_sec": a.monitored_sec,
        "unmonitored_sec": a.unmonitored_sec,
        "compliance_pct": pct,
        "compliance": label,
        "comp_off_earned": a.comp_off_earned,
        "in_location": {"lat": a.in_lat, "lng": a.in_lng, "accuracy": a.in_accuracy, "distance_m": d_in, "in_office": in_office} if a.in_lat is not None else None,
        "out_location": {"lat": a.out_lat, "lng": a.out_lng, "accuracy": a.out_accuracy, "distance_m": d_out, "in_office": out_office} if a.out_lat is not None else None,
        "note": a.note,
        "late_min": max(0, round((a.check_in_at - local_at(a.day, s["work_start"], tz)).total_seconds() / 60)) if working else 0,
        "late_reason": a.late_reason,
        "approval_status": a.approval_status,
        "approval_at": a.approval_at,
        "approval_note": a.approval_note,
        "approval_by_id": a.approval_by_id,
    }


def _need_location(body: Location, s: dict) -> None:
    if s.get("require_location") and (body.lat is None or body.lng is None):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Location is required. Allow location access in your browser and try again.")


def _today_record(db: Session, user: User, today: date) -> Attendance | None:
    return db.scalar(select(Attendance).where(Attendance.user_id == user.id, Attendance.day == today))


def _close_stale(db: Session, user: User, today: date, s: dict, tz) -> None:
    """A check-in left open from an earlier day is closed at the person's last heartbeat (capped at the hard check-out)."""
    for a in db.scalars(select(Attendance).where(Attendance.user_id == user.id, Attendance.day < today, Attendance.check_out_at.is_(None))):
        if a.approval_status == "pending":
            continue  # waits for its approver; settled in decide_late
        cap = local_at(a.day, s["hard_checkout"], tz)
        check_out_record(db, a, min(last_seen(user, a), cap), s, auto=True)


def _timeline(logs, now: datetime) -> list[dict]:
    return [{"id": l.id, "status": l.status, "started_at": l.started_at, "ended_at": l.ended_at,
             "minutes": round(((l.ended_at or now) - l.started_at).total_seconds() / 60), "note": l.note} for l in logs]


@router.get("/me")
def my_today(db: DB, user: CurrentUser):
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    now = utcnow()
    hol = holiday_map(s, user)
    working = is_working_day(today, s, hol)
    leaves = approved_leaves_on(db, user.org_id, today).get(user.id)
    lv, perm = day_leave(leaves), day_permission(leaves)
    a = _today_record(db, user, today)
    opens, closes = checkin_window(today, s, working, tz)
    logs = logs_for(db, user.id, today)
    prev = db.scalar(select(Attendance).where(Attendance.user_id == user.id, Attendance.day < today).order_by(Attendance.day.desc()).limit(1))
    flag_prev = prev if prev and (prev.check_out_at is None or prev.auto_checkout) and prev.day >= today - timedelta(days=3) and not prev.status_locked and prev.approval_status != "pending" else None
    late_now = a is None and _late_needs_ok(user, s, now, working, lv, perm, tz)
    block = None if a else _checkin_block(s, now, opens, closes, lv, perm, tz, late_ok=late_now)
    pending = bool(a and a.approval_status == "pending")
    tl = team_lead_of(db, user) if (late_now or (a and a.approval_status)) else None
    work_end = local_at(today, s["work_end"], tz)
    return {
        "today": today,
        "now": now,
        "working_day": working,
        "holiday": hol.get(today),
        "on_leave": bool(lv and lv.leave_type != "wfh" and not lv.half_day),
        "wfh": bool(lv and lv.leave_type == "wfh"),
        "permission": {"from_time": perm.from_time, "to_time": perm.to_time} if perm else None,
        "work_start": s["work_start"],
        "work_end": s["work_end"],
        "required_hours": s["required_hours"],
        "require_location": s["require_location"],
        "window": {"enabled": s["checkin_window"], "opens_at": opens, "closes_at": closes},
        "can_check_in": a is None and block is None,
        "check_in_block": block,
        "needs_late_reason": late_now and block is None,
        "late_by_min": max(0, round((now - local_at(today, s["work_start"], tz)).total_seconds() / 60)) if late_now else 0,
        "approver": tl.name if tl else "an admin",
        "approval_pending": pending,
        "approval_by": _name(db, a.approval_by_id) if a and a.approval_by_id else None,
        "past_work_end": now > work_end,
        "presence": user.presence if a and not a.check_out_at and not pending else "offline",
        "break_used_min": round(minutes_in(logs, "break", (a.check_out_at if a and a.check_out_at else now))) if a else 0,
        "max_break_min": s["max_break_min"],
        "record": attendance_out(a, s, tz, hol),
        "timeline": _timeline(logs, now),
        "previous": attendance_out(flag_prev, s, tz) if flag_prev else None,
    }


def _late_needs_ok(user: User, s: dict, now: datetime, working: bool, lv: LeaveRequest | None, perm: LeaveRequest | None, tz) -> bool:
    """Checking in now is late and must be approved: after work_start + grace on a working day, not covered by a
    permission or half-day leave. Admins have nobody above them, so theirs never waits."""
    if not s.get("late_checkin_approval") or not working or user.role == Role.admin or perm or (lv and lv.half_day):
        return False
    return is_late(now.astimezone(tz), s)


def _checkin_block(s: dict, now: datetime, opens: datetime, closes: datetime, lv: LeaveRequest | None, perm: LeaveRequest | None, tz, late_ok: bool = False) -> str | None:
    if lv and lv.leave_type != "wfh" and not lv.half_day:
        return "You're on approved leave today"
    if not s["checkin_window"]:
        return None
    if now < opens:
        return f"Check-in opens at {_hhmm(opens, tz)}"
    if now > closes and not perm and not (lv and lv.half_day) and not late_ok:
        return f"Check-in closed at {_hhmm(closes, tz)}. Apply for a permission to check in late."
    return None


@router.post("/check-in", status_code=201)
def check_in(body: CheckInIn, db: DB, user: CurrentUser):
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    now = utcnow()
    _need_location(body, s)
    if _today_record(db, user, today):
        raise HTTPException(status.HTTP_409_CONFLICT, "You have already checked in today")
    working = is_working_day(today, s, holiday_map(s, user))
    leaves = approved_leaves_on(db, user.org_id, today).get(user.id)
    lv, perm = day_leave(leaves), day_permission(leaves)
    opens, closes = checkin_window(today, s, working, tz)
    late = _late_needs_ok(user, s, now, working, lv, perm, tz)
    if block := _checkin_block(s, now, opens, closes, lv, perm, tz, late_ok=late):
        raise HTTPException(status.HTTP_409_CONFLICT, block)
    reason = (body.late_reason or "").strip()
    if late and len(reason) < 5:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You're late today. Tell your team lead why (at least a few words).")
    _close_stale(db, user, today, s, tz)
    a = Attendance(org_id=user.org_id, user_id=user.id, day=today, check_in_at=now, in_lat=body.lat, in_lng=body.lng, in_accuracy=body.accuracy,
                   note=body.note, status="wfh" if lv and lv.leave_type == "wfh" else "present")
    db.add(a)
    close_logs(db, user.id, WORK_STATES + OVERLAY_STATES, now)
    if late:
        # Not checked in yet: work starts when the TL / an admin approves.
        a.late_reason, a.approval_status = reason, "pending"
        user.presence = "offline"
    else:
        start_log(db, user, today, "online", now)
        user.presence, user.last_heartbeat_at = "online", now
    db.commit()
    return my_today(db, user)


@router.post("/check-out")
def check_out(body: Location, db: DB, user: CurrentUser):
    org = org_of(db, user)
    s, today = settings_for(org), today_for(org)
    _need_location(body, s)
    a = _today_record(db, user, today)
    if not a:
        raise HTTPException(status.HTTP_409_CONFLICT, "Check in first")
    if a.check_out_at:
        raise HTTPException(status.HTTP_409_CONFLICT, "You have already checked out today")
    if a.approval_status == "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, PENDING_MSG)
    a.out_lat, a.out_lng, a.out_accuracy = body.lat, body.lng, body.accuracy
    if body.note:
        a.note = ((a.note + " · ") if a.note else "") + body.note
    check_out_record(db, a, utcnow(), s)
    db.commit()
    return my_today(db, user)


class PresenceIn(BaseModel):
    status: Literal["online", "break", "offline"]


@router.post("/presence")
def set_presence(body: PresenceIn, db: DB, user: CurrentUser):
    """Switch between working, on a break and offline (stepped away) while checked in."""
    org = org_of(db, user)
    s, today = settings_for(org), today_for(org)
    a = _today_record(db, user, today)
    if not a or a.check_out_at:
        raise HTTPException(status.HTTP_409_CONFLICT, "Check in first")
    if a.approval_status == "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, PENDING_MSG)
    if user.presence == body.status and open_state(db, user):
        return my_today(db, user)
    now = utcnow()
    if body.status == "break" and int(s["max_break_min"]) > 0:
        used = minutes_in(logs_for(db, user.id, today), "break", now)
        if used >= int(s["max_break_min"]):
            raise HTTPException(status.HTTP_409_CONFLICT, f"You've used your {s['max_break_min']}-minute break for today")
    close_logs(db, user.id, WORK_STATES, now)
    if body.status != "online":
        close_logs(db, user.id, OVERLAY_STATES, now)
    start_log(db, user, today, body.status, now)
    user.presence = body.status
    if body.status == "online":
        user.last_heartbeat_at = now
    recompute_day(db, a, s, now)
    db.commit()
    return my_today(db, user)


def open_state(db: Session, user: User) -> bool:
    from app.hr_db import open_logs

    return bool(open_logs(db, user.id, WORK_STATES))


class FixCheckoutIn(BaseModel):
    record_id: int
    time: str = Field(pattern=HHMM)


@router.post("/fix-checkout")
def fix_checkout(body: FixCheckoutIn, db: DB, user: CurrentUser):
    """Set the real check-out time for a day the system had to close for you."""
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    a = db.get(Attendance, body.record_id)
    if not a or a.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Attendance record not found")
    if a.day >= today or a.day < today - timedelta(days=7) or a.status_locked or (a.check_out_at and not a.auto_checkout):
        raise HTTPException(status.HTTP_409_CONFLICT, "This day can't be changed any more. Ask your manager.")
    at = local_at(a.day, body.time, tz)
    if at <= a.check_in_at or at > local_at(a.day, s["hard_checkout"], tz):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Pick a time between your check-in ({_hhmm(a.check_in_at, tz)}) and {s['hard_checkout']}")
    check_out_record(db, a, at, s)
    a.note = ((a.note + " · ") if a.note else "") + "Check-out time set by employee"
    db.commit()
    return my_today(db, user)


@router.get("/timeline")
def timeline(db: DB, user: CurrentUser, day: date | None = None, user_id: int | None = None):
    org = org_of(db, user)
    s, tz = settings_for(org), org_tz(org.timezone)
    day = day or today_for(org)
    uid = user.id
    if user_id and user_id != user.id:
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only see your own timeline")
        uid = user_in_org(db, user, user_id).id
    a = db.scalar(select(Attendance).where(Attendance.user_id == uid, Attendance.day == day))
    return {"day": day, "record": attendance_out(a, s, tz), "timeline": _timeline(logs_for(db, uid, day), a.check_out_at if a and a.check_out_at else utcnow())}


# ---------------------------------------------------------------- reports
def day_status(d: date, a: Attendance | None, leaves: list[LeaveRequest] | None, s: dict, hol: dict, today: date, tz, joined: date | None) -> str:
    lv = day_leave(leaves)
    if a and a.status_locked:
        return a.status
    if a and a.approval_status == "pending":
        return "pending"
    if lv and lv.leave_type == "wfh":
        return "wfh"
    if lv and not (lv.half_day and a):
        return "leave"
    if a:
        if a.status in ("wfh", "absent", "half_day"):
            return a.status
        return "late" if is_working_day(d, s, hol) and is_late(a.check_in_at.astimezone(tz), s) else "present"
    if d in hol:
        return "holiday"
    if d.weekday() in (s.get("weekly_off") or []):
        return "weekly_off"
    if d > today or (joined and d < joined):
        return "none"
    return "not_in" if d == today else "absent"


def _range(start: date | None, end: date | None, today: date) -> tuple[date, date]:
    start = start or today.replace(day=1)
    end = end or today
    if end < start:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "End date is before start date")
    if (end - start).days >= MAX_REPORT_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Pick at most {MAX_REPORT_DAYS} days")
    return start, end


@router.get("/board")
def attendance_board(db: DB, user: Manager, day: date | None = None):
    """Everyone's status for one day: who's in, on a break, late, out, on leave, absent."""
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    day = day or today
    users = db.scalars(select(User).where(User.org_id == user.org_id, User.is_active.is_(True)).order_by(User.name)).all()
    deps = {d.id: d.name for d in db.scalars(select(Department).where(Department.org_id == user.org_id))}
    att = {a.user_id: a for a in db.scalars(select(Attendance).where(Attendance.org_id == user.org_id, Attendance.day == day))}
    leaves = approved_leaves_on(db, user.org_id, day)
    rows = []
    for u in users:
        a, lvs = att.get(u.id), leaves.get(u.id)
        hol = holiday_map(s, u)
        lv = day_leave(lvs)
        rows.append({
            "user_id": u.id,
            "name": u.name,
            "department": deps.get(u.department_id) if u.department_id else None,
            "designation": u.designation,
            "status": day_status(day, a, lvs, s, hol, today, tz, u.joining_date),
            "presence": u.presence if a and not a.check_out_at and day == today else None,
            "leave_type": lv.leave_type if lv else None,
            "record": attendance_out(a, s, tz, hol),
        })
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    hol = holiday_map(s)
    return {"day": day, "working_day": is_working_day(day, s, hol), "holiday": hol.get(day), "counts": counts, "rows": rows}


def build_report(db: Session, user: User, start: date | None, end: date | None, user_ids: list[int] | None) -> dict:
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    start, end = _range(start, end, today)
    if not is_manager(user):
        user_ids = [user.id]
    q = select(User).where(User.org_id == user.org_id)
    q = q.where(User.id.in_(user_ids)) if user_ids else q.where(User.is_active.is_(True))
    users = db.scalars(q.order_by(User.name)).all()
    if user_ids and not users:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Employee not found")
    ids = [u.id for u in users]
    deps = {d.id: d.name for d in db.scalars(select(Department).where(Department.org_id == user.org_id))}
    att = {(a.user_id, a.day): a for a in db.scalars(select(Attendance).where(Attendance.user_id.in_(ids), Attendance.day >= start, Attendance.day <= end))}
    leaves = db.scalars(
        select(LeaveRequest).where(
            LeaveRequest.user_id.in_(ids), LeaveRequest.status == LeaveStatus.approved, LeaveRequest.start_date <= end, LeaveRequest.end_date >= start
        )
    ).all()
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    out = []
    for u in users:
        hol = holiday_map(s, u)
        mine = [x for x in leaves if x.user_id == u.id]
        sm = {"present": 0, "late": 0, "pending": 0, "wfh": 0, "half_day": 0, "leave": 0, "holiday": 0, "absent": 0, "short_days": 0, "hours": 0.0,
              "break_min": 0, "idle_min": 0, "monitored_sec": 0, "unmonitored_sec": 0, "comp_off": 0.0, "auto_checkouts": 0, "working_days": 0, "attended": 0}
        rows = []
        for d in days:
            a = att.get((u.id, d))
            lvs = [x for x in mine if x.start_date <= d <= x.end_date]
            st = day_status(d, a, lvs, s, hol, today, tz, u.joining_date)
            if st in ("present", "late"):
                sm["present"] += 1
                sm["late"] += st == "late"
            elif st in sm:
                sm[st] += 1
            if is_working_day(d, s, hol) and d <= today and not (u.joining_date and d < u.joining_date):
                sm["working_days"] += 1
                sm["attended"] += st in ("present", "late", "half_day", "wfh")  # extra days worked on offs don't inflate the %
            rec = attendance_out(a, s, tz, hol)
            if rec:
                sm["hours"] = round(sm["hours"] + rec["hours"], 2)
                sm["short_days"] += rec["short_day"]
                sm["break_min"] += rec["break_min"]
                sm["idle_min"] += rec["idle_min"]
                sm["monitored_sec"] += rec["monitored_sec"]
                sm["unmonitored_sec"] += rec["unmonitored_sec"]
                sm["comp_off"] += rec["comp_off_earned"]
                sm["auto_checkouts"] += rec["auto_checkout"]
            lv = day_leave(lvs)
            perm = day_permission(lvs)
            rows.append({"date": d, "status": st, "check_in_at": a.check_in_at if a else None, "check_out_at": a.check_out_at if a else None,
                         "hours": rec["hours"] if rec else 0, "in_office": rec["in_location"]["in_office"] if rec and rec["in_location"] else None,
                         "record": rec, "leave_type": lv.leave_type if lv else None,
                         "permission": f"{perm.from_time}-{perm.to_time}" if perm else None, "holiday": hol.get(d)})
        sm["compliance_pct"], sm["compliance"] = compliance(sm["monitored_sec"], sm["unmonitored_sec"], s)
        out.append({"user_id": u.id, "name": u.name, "department": deps.get(u.department_id) if u.department_id else None,
                    "designation": u.designation, "summary": sm, "days": rows})
    return {"start": start, "end": end, "employees": out}


def _ids(raw: str | None, user_id: int | None) -> list[int] | None:
    ids = [int(x) for x in (raw or "").split(",") if x.strip().isdigit()]
    if user_id:
        ids.append(user_id)
    return ids or None


@router.get("/report")
def attendance_report(db: DB, user: CurrentUser, start: date | None = None, end: date | None = None, user_id: int | None = None, user_ids: str | None = None):
    """Per-employee day-by-day status and totals. Reps only get their own."""
    return build_report(db, user, start, end, _ids(user_ids, user_id))


class RecordIn(BaseModel):
    user_id: int
    day: date
    status: Literal["present", "half_day", "wfh", "absent", "auto"]
    check_in: str | None = Field(None, pattern=HHMM)
    check_out: str | None = Field(None, pattern=HHMM)
    note: str | None = Field(None, max_length=300)

    @model_validator(mode="after")
    def _times(self):
        if self.check_in and self.check_out and parse_hhmm(self.check_out) <= parse_hhmm(self.check_in):
            raise ValueError("Check-out must be after check-in")
        return self


@router.put("/records")
def edit_record(body: RecordIn, db: DB, user: Manager):
    """Manager correction for one person's day. "auto" removes the override and recalculates."""
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    emp = user_in_org(db, user, body.user_id)
    if body.day > today:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't edit a future date")
    a = db.scalar(select(Attendance).where(Attendance.user_id == emp.id, Attendance.day == body.day))
    if not a:
        if body.status in ("absent", "auto"):
            return build_report(db, user, body.day, body.day, [emp.id])["employees"][0]["days"][0]
        if not body.check_in:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Add the check-in time")
        a = Attendance(org_id=emp.org_id, user_id=emp.id, day=body.day, check_in_at=local_at(body.day, body.check_in, tz))
        db.add(a)
    if body.check_in:
        a.check_in_at = local_at(body.day, body.check_in, tz)
    if body.check_out:
        a.check_out_at, a.auto_checkout = local_at(body.day, body.check_out, tz), False
    if a.check_out_at and a.check_out_at <= a.check_in_at:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Check-out must be after check-in")
    if body.check_out and emp.presence != "offline" and body.day == today:
        close_logs(db, emp.id, WORK_STATES + OVERLAY_STATES, a.check_out_at)
        emp.presence = "offline"
    if body.status == "auto":
        a.status_locked = False
        a.status = "present"
    else:
        a.status, a.status_locked = body.status, True
    a.edited_by_id = user.id
    if a.approval_status == "pending":  # a manager's correction settles a waiting late check-in
        a.approval_status = "rejected" if body.status == "absent" else "approved"
        a.approval_by_id, a.approval_at = user.id, utcnow()
    if body.note:
        a.note = ((a.note + " · ") if a.note else "") + body.note.strip()
    recompute_day(db, a, s)
    db.commit()
    return build_report(db, user, body.day, body.day, [emp.id])["employees"][0]["days"][0]


@router.get("/export")
def export_report(
    db: DB,
    user: CurrentUser,
    start: date | None = None,
    end: date | None = None,
    user_ids: str | None = None,
    mode: Literal["summary", "detail"] = "summary",
    fmt: Literal["xlsx", "csv"] = Query("xlsx", alias="format"),
):
    org = org_of(db, user)
    tz = org_tz(org.timezone)
    rep = build_report(db, user, start, end, _ids(user_ids, None))
    if mode == "summary":
        head = ["Employee", "Department", "Working days", "Present", "Late", "WFH", "Half day", "Leave", "Holidays", "Absent", "Short days",
                "Hours", "Break (min)", "Idle (min)", "Monitored (h)", "Unmonitored (h)", "Compliance %", "Comp off", "Auto check-outs"]
        rows = [[e["name"], e["department"] or "", e["summary"]["working_days"], e["summary"]["present"], e["summary"]["late"], e["summary"]["wfh"],
                 e["summary"]["half_day"], e["summary"]["leave"], e["summary"]["holiday"], e["summary"]["absent"], e["summary"]["short_days"],
                 e["summary"]["hours"], e["summary"]["break_min"], e["summary"]["idle_min"], round(e["summary"]["monitored_sec"] / 3600, 2),
                 round(e["summary"]["unmonitored_sec"] / 3600, 2), e["summary"]["compliance_pct"] if e["summary"]["compliance_pct"] is not None else "",
                 e["summary"]["comp_off"], e["summary"]["auto_checkouts"]] for e in rep["employees"]]
    else:
        head = ["Employee", "Department", "Date", "Day", "Status", "Check in", "Check out", "Hours", "Break (min)", "Idle (min)", "In office", "Leave", "Holiday", "Note"]
        rows = []
        for e in rep["employees"]:
            for d in e["days"]:
                r = d["record"] or {}
                rows.append([e["name"], e["department"] or "", d["date"].isoformat(), d["date"].strftime("%a"), STATUS_LABEL.get(d["status"], d["status"]),
                             _hhmm(d["check_in_at"], tz) or "", _hhmm(d["check_out_at"], tz) or "", d["hours"] or "", r.get("break_min", ""), r.get("idle_min", ""),
                             {True: "Yes", False: "No"}.get(d["in_office"], ""), d["leave_type"] or "", d["holiday"] or "", r.get("note") or ""])
    name = f"attendance-{mode}-{rep['start']}-to-{rep['end']}"
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(head)
        w.writerows(rows)
        return Response(buf.getvalue().encode("utf-8-sig"), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{name}.csv"'})
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Summary" if mode == "summary" else "Daily"
    ws.append(head)
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="4F46E5")
    for r in rows:
        ws.append(r)
    for i, col in enumerate(ws.columns, 1):
        width = max(len(str(c.value or "")) for c in col)
        ws.column_dimensions[col[0].column_letter].width = min(40, max(10, width + 2))
    ws.freeze_panes = "B2"
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}.xlsx"'})


# ---------------------------------------------------------------- late check-in approvals
class LateDecisionIn(BaseModel):
    approve: bool
    note: str | None = Field(None, max_length=300)


def _late_out(db: Session, a: Attendance, viewer: User, s: dict, tz) -> dict:
    emp = db.get(User, a.user_id)
    tl = team_lead_of(db, emp)
    start = local_at(a.day, s["work_start"], tz)
    return {
        "id": a.id,
        "user_id": emp.id,
        "name": emp.name,
        "designation": emp.designation,
        "day": a.day,
        "check_in_at": a.check_in_at,
        "late_min": max(0, round((a.check_in_at - start).total_seconds() / 60)),
        "reason": a.late_reason,
        "status": a.approval_status,
        "decided_by": _name(db, a.approval_by_id),
        "decided_at": a.approval_at,
        "note": a.approval_note,
        "team_lead": tl.name if tl else None,
        "can_decide": a.approval_status == "pending" and can_decide_late(db, viewer, emp),
    }


@router.get("/late-requests")
def late_requests(db: DB, user: CurrentUser, scope: Literal["approvals", "mine", "all"] = "approvals", status_: Literal["pending", "decided", "any"] = "pending"):
    """approvals = waiting for me; mine = my own late check-ins; all = everyone's (admins and managers)."""
    org = org_of(db, user)
    s, tz = settings_for(org), org_tz(org.timezone)
    if scope == "approvals" and status_ == "pending":
        rows = pending_late_for(db, user)
    else:
        q = select(Attendance).where(Attendance.org_id == user.org_id, Attendance.approval_status.is_not(None))
        if scope == "mine":
            q = q.where(Attendance.user_id == user.id)
        elif scope == "all" and not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager access required")
        if status_ == "pending":
            q = q.where(Attendance.approval_status == "pending")
        elif status_ == "decided":
            q = q.where(Attendance.approval_status != "pending")
        rows = db.scalars(q.order_by(Attendance.check_in_at.desc()).limit(300)).all()
        if scope == "approvals":  # decided ones I could have decided
            rows = [a for a in rows if can_decide_late(db, user, db.get(User, a.user_id))]
    return [_late_out(db, a, user, s, tz) for a in rows]


@router.post("/late-requests/{attendance_id}/decision")
def decide_late(attendance_id: int, body: LateDecisionIn, db: DB, user: CurrentUser):
    """Approve: the check-in starts counting now (presence goes online). Reject: the day is marked absent."""
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    a = db.get(Attendance, attendance_id)
    if not a or a.org_id != user.org_id or a.approval_status is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Late check-in not found")
    emp = db.get(User, a.user_id)
    if not can_decide_late(db, user, emp):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only their team lead or an admin can decide this")
    if a.approval_status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "Already decided")
    note = (body.note or "").strip() or None
    if not body.approve and not note:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Add a note saying why it's rejected")
    now = utcnow()
    a.approval_status = "approved" if body.approve else "rejected"
    a.approval_by_id, a.approval_at, a.approval_note = user.id, now, note
    if body.approve:
        if a.day == today and not a.check_out_at:
            close_logs(db, emp.id, WORK_STATES + OVERLAY_STATES, now)
            start_log(db, emp, today, "online", now, note="Late check-in approved")
            emp.presence, emp.last_heartbeat_at = "online", now
        elif not a.check_out_at:
            # Decided after the day ended: we don't know when they left, so close at work end. Edit it if needed.
            check_out_record(db, a, max(local_at(a.day, s["work_end"], tz), a.check_in_at), s, auto=True)
            a.note = ((a.note + " · ") if a.note else "") + "Approved after the day ended; check-out set to work end"
    else:
        a.status, a.status_locked = "absent", True
        if not a.check_out_at:
            a.check_out_at = a.check_in_at
            if a.day == today:
                close_logs(db, emp.id, WORK_STATES + OVERLAY_STATES, now)
                emp.presence = "offline"
    db.commit()
    return _late_out(db, a, user, s, tz)
