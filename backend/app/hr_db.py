"""Database helpers shared by the HR APIs and the background jobs (auto check-out, monitoring verifier)."""

from __future__ import annotations

from datetime import date, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.hr import comp_off_for, compliance, hours_between, is_working_day, holiday_map, merge_minutes, settings_for, worked_status
from app.models import Attendance, LeaveRequest, LeaveStatus, Organization, User, UserStatusLog
from app.services import org_tz

WORK_STATES = ("online", "break", "offline")  # mutually exclusive presence states
OVERLAY_STATES = ("idle", "screen_off")  # recorded on top of "online"


def org_of(db: Session, user: User) -> Organization:
    return db.get(Organization, user.org_id)


def today_for(org: Organization) -> date:
    return utcnow().astimezone(org_tz(org.timezone)).date()


def user_in_org(db: Session, me: User, user_id: int) -> User:
    u = db.get(User, user_id)
    if not u or u.org_id != me.org_id or u.deleted_at:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Employee not found")
    return u


def approved_leaves_on(db: Session, org_id: int, d: date) -> dict[int, list[LeaveRequest]]:
    rows = db.scalars(
        select(LeaveRequest).where(
            LeaveRequest.org_id == org_id, LeaveRequest.status == LeaveStatus.approved, LeaveRequest.start_date <= d, LeaveRequest.end_date >= d
        )
    ).all()
    out: dict[int, list[LeaveRequest]] = {}
    for r in rows:
        out.setdefault(r.user_id, []).append(r)
    return out


def day_leave(leaves: list[LeaveRequest] | None) -> LeaveRequest | None:
    """The leave that decides the day's status (a permission alone doesn't)."""
    for r in leaves or []:
        if r.leave_type != "permission":
            return r
    return None


def day_permission(leaves: list[LeaveRequest] | None) -> LeaveRequest | None:
    return next((r for r in leaves or [] if r.leave_type == "permission"), None)


# ---------------------------------------------------------------- status timeline
def open_logs(db: Session, user_id: int, states: tuple[str, ...]) -> list[UserStatusLog]:
    return list(db.scalars(select(UserStatusLog).where(UserStatusLog.user_id == user_id, UserStatusLog.ended_at.is_(None), UserStatusLog.status.in_(states))))


def close_logs(db: Session, user_id: int, states: tuple[str, ...], at: datetime) -> None:
    for log in open_logs(db, user_id, states):
        log.ended_at = max(at, log.started_at)


def start_log(db: Session, user: User, day: date, state: str, at: datetime, note: str | None = None) -> UserStatusLog:
    log = UserStatusLog(org_id=user.org_id, user_id=user.id, day=day, status=state, started_at=at, note=note)
    db.add(log)
    return log


def logs_for(db: Session, user_id: int, day: date) -> list[UserStatusLog]:
    return list(db.scalars(select(UserStatusLog).where(UserStatusLog.user_id == user_id, UserStatusLog.day == day).order_by(UserStatusLog.started_at, UserStatusLog.id)))


def minutes_in(logs: list[UserStatusLog], state: str, now: datetime) -> float:
    return merge_minutes([(l.started_at, l.ended_at or now) for l in logs if l.status == state])


def recompute_day(db: Session, a: Attendance, s: dict, now: datetime | None = None) -> None:
    """Refresh break minutes, idle minutes, status and comp-off for one attendance row."""
    now = now or utcnow()
    db.flush()
    logs = logs_for(db, a.user_id, a.day)
    end = a.check_out_at or now
    a.break_min = round(minutes_in(logs, "break", end))
    away = merge_minutes([(l.started_at, l.ended_at or end) for l in logs if l.status == "idle"])
    mon = s["monitoring"]
    if mon.get("unmonitored_counts_as_idle"):
        away += a.unmonitored_sec / 60
    a.idle_min = max(0, round(away - float(mon["idle_grace_min"])))
    if a.check_out_at and not a.status_locked:
        hours = hours_between(a.check_in_at, a.check_out_at)
        if a.status != "wfh":
            a.status = worked_status(hours, s)
        user = db.get(User, a.user_id)
        working = is_working_day(a.day, s, holiday_map(s, user))
        a.comp_off_earned = 0.0 if working else comp_off_for(hours, s)


def check_out_record(db: Session, a: Attendance, at: datetime, s: dict, auto: bool = False) -> None:
    user = db.get(User, a.user_id)
    a.check_out_at = max(at, a.check_in_at)
    a.auto_checkout = auto
    close_logs(db, user.id, WORK_STATES + OVERLAY_STATES, a.check_out_at)
    user.presence = "offline"
    recompute_day(db, a, s, a.check_out_at)


def compliance_of(a: Attendance, s: dict) -> tuple[float | None, str | None]:
    return compliance(a.monitored_sec or 0, a.unmonitored_sec or 0, s)


def org_settings(db: Session, org_id: int) -> dict:
    return settings_for(db.get(Organization, org_id))


def last_seen(user: User, a: Attendance) -> datetime:
    """Best guess at when someone stopped working: their last heartbeat that day, else check-in."""
    hb = user.last_heartbeat_at
    if hb and hb >= a.check_in_at:
        return hb
    return a.check_in_at + timedelta(0)


# ---------------------------------------------------------------- late check-in approval
def team_lead_of(db: Session, emp: User) -> User | None:
    """The employee's TL: who they report to, else their department head. Must be an active colleague."""
    from app.models import Department

    dep = db.get(Department, emp.department_id) if emp.department_id else None
    for uid in (emp.reports_to_id, dep.head_id if dep else None):
        if uid and uid != emp.id:
            tl = db.get(User, uid)
            if tl and tl.org_id == emp.org_id and tl.is_active:
                return tl
    return None


def can_decide_late(db: Session, viewer: User, emp: User) -> bool:
    """Admins (super admin) and the employee's own TL. Nobody decides their own."""
    from app.models import Role

    if viewer.id == emp.id or viewer.org_id != emp.org_id:
        return False
    if viewer.role == Role.admin:
        return True
    tl = team_lead_of(db, emp)
    return bool(tl and tl.id == viewer.id)


def pending_late_for(db: Session, viewer: User) -> list[Attendance]:
    rows = db.scalars(
        select(Attendance).where(Attendance.org_id == viewer.org_id, Attendance.approval_status == "pending").order_by(Attendance.check_in_at)
    ).all()
    return [a for a in rows if can_decide_late(db, viewer, db.get(User, a.user_id))]
