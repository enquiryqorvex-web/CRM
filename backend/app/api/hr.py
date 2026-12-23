"""HRMS: settings, holidays, departments, employee profiles and leave management.

Attendance lives in app/api/attendance.py and live monitoring in app/api/monitoring.py.
Reps see their own data; managers/admins manage the company. Only admins change HR rules.
Dates are the company's local dates (Organization.timezone).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import utcnow
from app.core.security import hash_password
from app.deps import DB, CurrentUser, Manager, is_manager
from app.hr import LEAVE_TYPES, QUOTA_TYPES, hours_between, leave_days, normalize_holiday, parse_hhmm, settings_for
from app.hr_db import approved_leaves_on, day_leave, org_of, today_for, user_in_org
from app.models import Activity, ActivityType, Attendance, CallOutcome, Department, Lead, LeaveApproval, LeaveRequest, LeaveStatus, Organization, Role, Stage, Task, User

router = APIRouter(prefix="/api/hr", tags=["hr"])

LeaveType = Literal["casual", "sick", "earned", "comp_off", "unpaid", "wfh", "permission"]
HHMM = r"^([01]\d|2[0-3]):[0-5]\d$"


def require_admin(user: User) -> None:
    if user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an admin can change this")


# ================================================================ settings
class HolidayIn(BaseModel):
    id: str | None = Field(None, max_length=40)
    date: date
    name: str = Field(min_length=1, max_length=80)
    scope: Literal["org", "department", "users"] = "org"
    department_ids: list[int] = Field(default_factory=list, max_length=50)
    user_ids: list[int] = Field(default_factory=list, max_length=500)

    @model_validator(mode="after")
    def _scope(self):
        if self.scope == "department" and not self.department_ids:
            raise ValueError("Pick at least one department")
        if self.scope == "users" and not self.user_ids:
            raise ValueError("Pick at least one employee")
        return self


class Office(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    radius_m: int = Field(200, ge=25, le=20000)
    label: str | None = Field(None, max_length=80)


class MonitoringRoles(BaseModel):
    rep: bool = True
    manager: bool = False
    admin: bool = False


class MonitoringSettings(BaseModel):
    enabled: bool = False
    roles: MonitoringRoles = Field(default_factory=MonitoringRoles)
    camera: bool = True
    screen: bool = True
    screen_alert_sec: int = Field(20, ge=5, le=600)
    idle_notice_min: int = Field(5, ge=1, le=120)
    idle_grace_min: int = Field(15, ge=0, le=480)
    min_monitored_pct: float = Field(90, ge=0, le=100)
    grace_sec: int = Field(120, ge=0, le=1800)
    unmonitored_counts_as_idle: bool = False


class HRSettings(BaseModel):
    work_start: str = Field(pattern=HHMM)
    work_end: str = Field(pattern=HHMM)
    grace_min: int = Field(ge=0, le=180)
    half_day_hours: float = Field(ge=0, le=12)
    required_hours: float = Field(8, ge=0, le=16)
    weekly_off: list[int] = Field(max_length=6)
    holidays: list[HolidayIn] | None = Field(None, max_length=100)  # None = keep the current list
    checkin_window: bool = True
    checkin_open_before_min: int = Field(120, ge=0, le=720)
    checkin_close_after_min: int = Field(80, ge=0, le=720)
    offday_close_after_min: int = Field(150, ge=0, le=720)
    max_break_min: int = Field(60, ge=0, le=480)
    late_checkin_approval: bool = True
    auto_checkout: bool = True
    auto_checkout_buffer_min: int = Field(30, ge=0, le=480)
    hard_checkout: str = Field("23:30", pattern=HHMM)
    comp_off_enabled: bool = True
    leave_balance_enabled: bool = True
    leave_quota: dict[Literal["casual", "sick", "earned"], float]
    require_location: bool = True
    office: Office | None = None
    monitoring: MonitoringSettings = Field(default_factory=MonitoringSettings)

    @field_validator("weekly_off")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 0 or d > 6 for d in v):
            raise ValueError("weekly_off uses 0 (Mon) to 6 (Sun)")
        return sorted(set(v))

    @field_validator("leave_quota")
    @classmethod
    def _quota(cls, v: dict) -> dict:
        if any(q < 0 or q > 365 for q in v.values()):
            raise ValueError("Leave quota must be 0-365 days")
        return v

    @model_validator(mode="after")
    def _hours(self):
        if parse_hhmm(self.work_end) <= parse_hhmm(self.work_start):
            raise ValueError("Work end must be after work start")
        if parse_hhmm(self.hard_checkout) <= parse_hhmm(self.work_end):
            raise ValueError("Hard check-out time must be after work end")
        if self.half_day_hours > self.required_hours:
            raise ValueError("Half-day hours can't be more than the required hours")
        return self


def livekit_ready() -> bool:
    s = get_settings()
    return bool(s.livekit_url and s.livekit_api_key and s.livekit_api_secret)


@router.get("/settings")
def get_settings_(db: DB, user: CurrentUser):
    org = org_of(db, user)
    return {**settings_for(org), "leave_types": LEAVE_TYPES, "timezone": org.timezone, "today": today_for(org),
            "livekit_configured": livekit_ready(), "can_edit": user.role == Role.admin}


def _save_holidays(items: list[dict]) -> list[dict]:
    out = []
    for h in items:
        h = {**h, "id": h.get("id") or uuid.uuid4().hex[:10]}
        out.append(normalize_holiday(h))
    return sorted(out, key=lambda h: h["date"])


@router.put("/settings")
def put_settings(body: HRSettings, db: DB, user: CurrentUser):
    require_admin(user)
    org = org_of(db, user)
    data = body.model_dump(mode="json")
    data["holidays"] = settings_for(org)["holidays"] if body.holidays is None else _save_holidays(data["holidays"])
    org.hr_settings = data
    db.commit()
    return get_settings_(db, user)


# ================================================================ holidays
@router.get("/holidays")
def list_holidays(db: DB, user: CurrentUser, year: int | None = None):
    org = org_of(db, user)
    hols = settings_for(org)["holidays"]
    if year:
        hols = [h for h in hols if str(h["date"]).startswith(f"{year}-")]
    if not is_manager(user):  # reps only see the ones that apply to them
        from app.hr import holiday_applies

        hols = [h for h in hols if holiday_applies(h, user)]
    return hols


def _set_holidays(db: Session, org: Organization, items: list[dict]) -> None:
    org.hr_settings = {**(org.hr_settings or {}), "holidays": _save_holidays(items)}
    db.commit()


def _check_holiday_refs(db: Session, user: User, body: HolidayIn) -> None:
    for d in body.department_ids if body.scope == "department" else []:
        dep = db.get(Department, d)
        if not dep or dep.org_id != user.org_id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Unknown department")
    for u in body.user_ids if body.scope == "users" else []:
        user_in_org(db, user, u)


@router.post("/holidays", status_code=201)
def add_holiday(body: HolidayIn, db: DB, user: CurrentUser):
    require_admin(user)
    _check_holiday_refs(db, user, body)
    org = org_of(db, user)
    hols = settings_for(org)["holidays"]
    item = {**body.model_dump(mode="json"), "id": uuid.uuid4().hex[:10]}
    if body.scope != "department":
        item["department_ids"] = []
    if body.scope != "users":
        item["user_ids"] = []
    _set_holidays(db, org, [*hols, item])
    return normalize_holiday(item)


@router.put("/holidays/{hid}")
def update_holiday(hid: str, body: HolidayIn, db: DB, user: CurrentUser):
    require_admin(user)
    _check_holiday_refs(db, user, body)
    org = org_of(db, user)
    hols = settings_for(org)["holidays"]
    if not any(h["id"] == hid for h in hols):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Holiday not found")
    item = {**body.model_dump(mode="json"), "id": hid}
    _set_holidays(db, org, [item if h["id"] == hid else h for h in hols])
    return normalize_holiday(item)


@router.delete("/holidays/{hid}", status_code=204)
def delete_holiday(hid: str, db: DB, user: CurrentUser):
    require_admin(user)
    org = org_of(db, user)
    hols = settings_for(org)["holidays"]
    if not any(h["id"] == hid for h in hols):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Holiday not found")
    _set_holidays(db, org, [h for h in hols if h["id"] != hid])


# ================================================================ departments
class DepartmentIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    head_id: int | None = None


def _department_out(d: Department, members: list[User]) -> dict:
    head = next((m for m in members if m.id == d.head_id), None)
    return {
        "id": d.id,
        "name": d.name,
        "head_id": d.head_id,
        "head_name": head.name if head else None,
        "member_count": sum(1 for m in members if m.department_id == d.id and m.is_active),
        "total_count": sum(1 for m in members if m.department_id == d.id),
        "created_at": d.created_at,
    }


def _org_users(db: Session, org_id: int) -> list[User]:
    return list(db.scalars(select(User).where(User.org_id == org_id)))


@router.get("/departments")
def list_departments(db: DB, user: CurrentUser):
    deps = db.scalars(select(Department).where(Department.org_id == user.org_id).order_by(Department.name)).all()
    members = _org_users(db, user.org_id)
    return [_department_out(d, members) for d in deps]


def _check_department(db: Session, user: User, body: DepartmentIn, exclude: int | None = None) -> None:
    clash = db.scalar(select(Department.id).where(Department.org_id == user.org_id, Department.name.ilike(body.name.strip()), Department.id != (exclude or 0)))
    if clash:
        raise HTTPException(status.HTTP_409_CONFLICT, "A department with this name already exists")
    if body.head_id is not None:
        user_in_org(db, user, body.head_id)


@router.post("/departments", status_code=201)
def create_department(body: DepartmentIn, db: DB, user: Manager):
    _check_department(db, user, body)
    d = Department(org_id=user.org_id, name=body.name.strip(), head_id=body.head_id)
    db.add(d)
    db.flush()
    if body.head_id:  # the head belongs to the department they lead
        db.get(User, body.head_id).department_id = d.id
    db.commit()
    return _department_out(d, _org_users(db, user.org_id))


def _get_department(db: Session, user: User, dep_id: int) -> Department:
    d = db.get(Department, dep_id)
    if not d or d.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Department not found")
    return d


@router.get("/departments/{dep_id}")
def department_detail(dep_id: int, db: DB, user: Manager):
    d = _get_department(db, user, dep_id)
    members = _org_users(db, user.org_id)
    emps = {e["id"]: e for e in list_employees(db, user)}
    return {**_department_out(d, members), "members": [emps[m.id] for m in sorted(members, key=lambda m: (not m.is_active, m.name)) if m.department_id == d.id]}


@router.patch("/departments/{dep_id}")
def update_department(dep_id: int, body: DepartmentIn, db: DB, user: Manager):
    d = _get_department(db, user, dep_id)
    _check_department(db, user, body, exclude=d.id)
    d.name, d.head_id = body.name.strip(), body.head_id
    if body.head_id:
        db.get(User, body.head_id).department_id = d.id
    db.commit()
    return _department_out(d, _org_users(db, user.org_id))


@router.delete("/departments/{dep_id}", status_code=204)
def delete_department(dep_id: int, db: DB, user: Manager):
    d = _get_department(db, user, dep_id)
    n = db.scalar(select(func.count(User.id)).where(User.department_id == d.id)) or 0
    if n:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Move the {n} member(s) out of {d.name} before deleting it")
    db.delete(d)
    db.commit()


# ================================================================ employees
class EmployeeUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    phone: str | None = Field(None, max_length=20)
    role: Role | None = None
    is_active: bool | None = None
    department_id: int | None = None
    designation: str | None = Field(None, max_length=100)
    employee_code: str | None = Field(None, max_length=30)
    joining_date: date | None = None
    reports_to_id: int | None = None


class PasswordIn(BaseModel):
    password: str = Field(min_length=8, max_length=128)


def _employee_out(u: User, deps: dict[int, str], names: dict[int, str], att: Attendance | None, leave: LeaveRequest | None) -> dict:
    return {
        "id": u.id,
        "name": u.name,
        "email": u.email,
        "phone": u.phone,
        "role": u.role,
        "is_active": u.is_active,
        "department_id": u.department_id,
        "department": deps.get(u.department_id) if u.department_id else None,
        "designation": u.designation,
        "employee_code": u.employee_code,
        "joining_date": u.joining_date,
        "created_at": u.created_at,
        "reports_to_id": u.reports_to_id,
        "reports_to": names.get(u.reports_to_id) if u.reports_to_id else None,
        "today": "leave" if leave and leave.leave_type != "wfh" else ("out" if att and att.check_out_at else "in" if att else None),
        "today_check_in": att.check_in_at if att else None,
        "presence": u.presence if att and not att.check_out_at else "offline",
        "monitoring_mode": u.monitoring_mode,
    }


@router.get("/employees")
def list_employees(db: DB, user: CurrentUser):
    org = org_of(db, user)
    today = today_for(org)
    users = db.scalars(select(User).where(User.org_id == user.org_id, User.deleted_at.is_(None)).order_by(User.is_active.desc(), User.name)).all()
    deps = {d.id: d.name for d in db.scalars(select(Department).where(Department.org_id == user.org_id))}
    names = {u.id: u.name for u in users}
    att = {a.user_id: a for a in db.scalars(select(Attendance).where(Attendance.org_id == user.org_id, Attendance.day == today))}
    leaves = approved_leaves_on(db, user.org_id, today)
    return [_employee_out(u, deps, names, att.get(u.id), day_leave(leaves.get(u.id))) for u in users]


@router.patch("/employees/{user_id}")
def update_employee(user_id: int, body: EmployeeUpdate, db: DB, user: Manager):
    u = user_in_org(db, user, user_id)
    data = body.model_dump(exclude_unset=True)
    if (u.role == Role.admin or data.get("role") == Role.admin) and user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only admins can change admins")
    if u.id == user.id and (data.get("is_active") is False or ("role" in data and data["role"] != u.role)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't deactivate yourself or change your own role")
    if data.get("department_id") is not None:
        _get_department(db, user, data["department_id"])
    if data.get("reports_to_id") is not None:
        if data["reports_to_id"] == u.id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "An employee can't report to themselves")
        user_in_org(db, user, data["reports_to_id"])
    for k, v in data.items():
        if isinstance(v, str):
            v = v.strip() or None
        if k == "name" and not v:
            continue
        setattr(u, k, v)
    db.commit()
    return next(e for e in list_employees(db, user) if e["id"] == u.id)


def _workload(db: Session, u: User) -> dict[str, int]:
    """What a person still owns, which has to go to someone else before they are removed."""
    from app.integration_models import Integration
    from app.ticket_models import Ticket, TicketStatus
    from app.wa_models import WaConversation

    n = lambda q: db.scalar(select(func.count()).select_from(q.subquery())) or 0  # noqa: E731
    return {
        "leads": n(select(Lead.id).where(Lead.org_id == u.org_id, Lead.owner_id == u.id)),
        "open_tasks": n(select(Task.id).where(Task.org_id == u.org_id, Task.assignee_id == u.id, Task.done.is_(False))),
        "chats": n(select(WaConversation.id).where(WaConversation.org_id == u.org_id, WaConversation.assigned_to == u.id)),
        "open_tickets": n(select(Ticket.id).where(Ticket.org_id == u.org_id, Ticket.assignee_id == u.id,
                                                   Ticket.status.in_([TicketStatus.open, TicketStatus.in_progress]))),
        "integrations": n(select(Integration.id).where(Integration.org_id == u.org_id, Integration.owner_id == u.id)),
    }


@router.get("/employees/{user_id}/workload")
def employee_workload(user_id: int, db: DB, user: CurrentUser):
    require_admin(user)
    return _workload(db, user_in_org(db, user, user_id))


@router.delete("/employees/{user_id}")
def delete_employee(user_id: int, db: DB, user: CurrentUser, transfer_to: int | None = None):
    """Remove a person (admin only). Their leads, open tasks, WhatsApp chats and open tickets go to `transfer_to`; their
    login is closed for good and they leave every list. Calls, notes and attendance keep their name, so reports stay true."""
    from app.integration_models import Integration
    from app.ticket_models import Ticket, TicketStatus
    from app.wa_models import WaConversation

    require_admin(user)
    u = user_in_org(db, user, user_id)
    if u.id == user.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't delete your own account")
    work = _workload(db, u)
    target = None
    if transfer_to is not None:
        target = user_in_org(db, user, transfer_to)
        if target.id == u.id or not target.is_active:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick an active person to take over")
    elif any(work.values()):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Pick who takes over {u.name}'s leads and tasks")

    if target:
        tid, org = target.id, u.org_id
        for q in (
            select(Lead).where(Lead.org_id == org, Lead.owner_id == u.id),
            select(Task).where(Task.org_id == org, Task.assignee_id == u.id, Task.done.is_(False)),
        ):
            for row in db.scalars(q):
                if isinstance(row, Lead):
                    row.owner_id = tid
                else:
                    row.assignee_id = tid
        for conv in db.scalars(select(WaConversation).where(WaConversation.org_id == org, WaConversation.assigned_to == u.id)):
            conv.assigned_to = tid
        for t in db.scalars(select(Ticket).where(Ticket.org_id == org, Ticket.assignee_id == u.id,
                                                 Ticket.status.in_([TicketStatus.open, TicketStatus.in_progress]))):
            t.assignee_id = tid
        for i in db.scalars(select(Integration).where(Integration.org_id == org)):
            if i.owner_id == u.id:
                i.owner_id = tid
            if u.id in (i.assign_user_ids or []):  # the new person takes their place in the round robin
                rest = [x for x in i.assign_user_ids if x != u.id]
                i.assign_user_ids = rest if tid in rest else [*rest, tid]
    for other in db.scalars(select(User).where(User.org_id == u.org_id, User.reports_to_id == u.id)):
        other.reports_to_id = target.id if target else None

    u.is_active = False
    u.deleted_at = utcnow()
    u.presence = "offline"
    u.email = f"removed-{u.id}-{uuid.uuid4().hex[:8]}@deleted.invalid"  # frees the email so it can be used again
    u.password_hash = hash_password(uuid.uuid4().hex)
    db.commit()
    return {"ok": True, "moved_to": target.name if target else None, "moved": work}


@router.post("/employees/{user_id}/password", status_code=204)
def reset_password(user_id: int, body: PasswordIn, db: DB, user: CurrentUser):
    require_admin(user)
    u = user_in_org(db, user, user_id)
    u.password_hash = hash_password(body.password)
    db.commit()


@router.get("/employees/{user_id}/report")
def employee_report(user_id: int, db: DB, user: CurrentUser, start: date | None = None, end: date | None = None):
    """One person's CRM work, attendance and leave for a date range. Reps can only open their own."""
    if user_id != user.id and not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only see your own report")
    u = user_in_org(db, user, user_id)
    org = org_of(db, user)
    today = today_for(org)
    start = start or today.replace(day=1)
    end = end or today
    if end < start or (end - start).days > 366:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick a range of at most one year")
    from app.services import org_tz

    tz = org_tz(org.timezone)
    t0 = datetime.combine(start, datetime.min.time(), tz)
    t1 = datetime.combine(end + timedelta(days=1), datetime.min.time(), tz)

    leads = db.scalars(select(Lead).where(Lead.org_id == user.org_id, Lead.owner_id == u.id)).all()
    by_stage = {st.value: 0 for st in Stage}
    temp = {"hot": 0, "warm": 0, "cold": 0, "none": 0}
    bands = {"high": 0, "medium": 0, "low": 0}
    for l in leads:
        by_stage[l.stage] = by_stage.get(l.stage, 0) + 1
        temp[l.temperature if l.temperature in temp else "none"] += 1
        bands["high" if l.score >= 70 else "medium" if l.score >= 40 else "low"] += 1
    new_in_range = sum(1 for l in leads if t0 <= l.created_at < t1)
    won = [l for l in leads if l.stage == Stage.won and l.updated_at and t0 <= l.updated_at < t1]

    calls = db.scalars(select(Activity).where(Activity.user_id == u.id, Activity.type == ActivityType.call, Activity.created_at >= t0, Activity.created_at < t1)).all()
    outcomes = {o.value: 0 for o in CallOutcome}
    per_day: dict[str, dict] = {}
    for c in calls:
        if c.outcome in outcomes:
            outcomes[c.outcome] += 1
        k = c.created_at.astimezone(tz).date().isoformat()
        row = per_day.setdefault(k, {"date": k, "calls": 0, "connected": 0, "talk_min": 0.0})
        row["calls"] += 1
        row["connected"] += c.outcome == CallOutcome.connected
        row["talk_min"] = round(row["talk_min"] + (c.duration_sec or 0) / 60, 1)

    att = db.scalars(select(Attendance).where(Attendance.user_id == u.id, Attendance.day >= start, Attendance.day <= end).order_by(Attendance.day)).all()
    hours = [{"date": a.day, "hours": hours_between(a.check_in_at, a.check_out_at), "break_min": a.break_min, "idle_min": a.idle_min, "status": a.status} for a in att]

    lvs = db.scalars(select(LeaveRequest).where(LeaveRequest.user_id == u.id, LeaveRequest.start_date <= end, LeaveRequest.end_date >= start)).all()
    leave_summary: dict[str, float] = {}
    for r in lvs:
        if r.status == LeaveStatus.approved:
            leave_summary[r.leave_type] = leave_summary.get(r.leave_type, 0) + r.days

    connected = outcomes.get("connected", 0)
    emp = next(e for e in list_employees(db, user) if e["id"] == u.id) if is_manager(user) or user.id == u.id else None
    return {
        "employee": emp,
        "start": start,
        "end": end,
        "kpis": {
            "leads_owned": len(leads),
            "open_leads": sum(by_stage.get(s.value, 0) for s in Stage if s not in (Stage.won, Stage.lost)),
            "new_leads": new_in_range,
            "won": len(won),
            "won_value": sum(l.deal_value or 0 for l in won),
            "calls": len(calls),
            "connected": connected,
            "connect_rate": round(100 * connected / len(calls)) if calls else 0,
            "talk_min": round(sum((c.duration_sec or 0) for c in calls) / 60),
            "days_present": sum(1 for a in att if a.status in ("present", "half_day", "wfh")),
            "work_hours": round(sum(h["hours"] for h in hours), 1),
            "idle_min": sum(a.idle_min for a in att),
        },
        "pipeline": by_stage,
        "temperature": temp,
        "score_bands": bands,
        "call_outcomes": outcomes,
        "calls_per_day": sorted(per_day.values(), key=lambda r: r["date"]),
        "work_hours": hours,
        "leave_taken": leave_summary,
        "leaves": [_leave_out(r, _names(db, user.org_id)) for r in sorted(lvs, key=lambda r: r.start_date, reverse=True)],
    }


# ================================================================ leave
class LeaveIn(BaseModel):
    leave_type: LeaveType
    start_date: date
    end_date: date
    half_day: bool = False
    from_time: str | None = Field(None, pattern=HHMM)
    to_time: str | None = Field(None, pattern=HHMM)
    reason: str | None = Field(None, max_length=1000)
    approver_ids: list[int] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def _dates(self):
        if self.end_date < self.start_date:
            raise ValueError("End date is before start date")
        if self.half_day and self.end_date != self.start_date:
            raise ValueError("Half day leave is for a single date")
        if (self.end_date - self.start_date).days > 90:
            raise ValueError("A single leave request can cover at most 90 days")
        if self.leave_type == "permission":
            if self.end_date != self.start_date:
                raise ValueError("Permission is for a single date")
            if not self.from_time or not self.to_time:
                raise ValueError("Pick the from and to time for the permission")
            if parse_hhmm(self.to_time) <= parse_hhmm(self.from_time):
                raise ValueError("Permission end time must be after the start time")
            self.half_day = False
        else:
            self.from_time = self.to_time = None
        self.approver_ids = list(dict.fromkeys(self.approver_ids))
        return self


class DecisionIn(BaseModel):
    approve: bool
    note: str | None = Field(None, max_length=300)


def _names(db: Session, org_id: int) -> dict[int, str]:
    return {u.id: u.name for u in db.scalars(select(User).where(User.org_id == org_id))}


def _leave_out(r: LeaveRequest, names: dict[int, str], viewer: User | None = None) -> dict:
    mine = next((a for a in r.approvals if viewer and a.approver_id == viewer.id), None)
    can_decide = False
    if viewer and r.status == LeaveStatus.pending:
        if r.approvals:
            can_decide = (mine is not None and mine.status == "pending") or viewer.role == Role.admin
        else:
            can_decide = is_manager(viewer) and (r.user_id != viewer.id or viewer.role == Role.admin)
    return {
        "id": r.id,
        "user_id": r.user_id,
        "user_name": names.get(r.user_id),
        "leave_type": r.leave_type,
        "start_date": r.start_date,
        "end_date": r.end_date,
        "half_day": r.half_day,
        "from_time": r.from_time,
        "to_time": r.to_time,
        "days": r.days,
        "reason": r.reason,
        "status": r.status,
        "decided_by": names.get(r.decided_by_id) if r.decided_by_id else None,
        "decided_at": r.decided_at,
        "decision_note": r.decision_note,
        "created_at": r.created_at,
        "approvals": [{"approver_id": a.approver_id, "name": names.get(a.approver_id), "status": a.status, "comment": a.comment, "decided_at": a.decided_at} for a in r.approvals],
        "can_decide": can_decide,
        "can_edit": bool(viewer and viewer.id == r.user_id and r.status == LeaveStatus.pending),
    }


def comp_off_earned(db: Session, user_id: int, year: int) -> float:
    return float(db.scalar(select(func.coalesce(func.sum(Attendance.comp_off_earned), 0)).where(
        Attendance.user_id == user_id, Attendance.day >= date(year, 1, 1), Attendance.day <= date(year, 12, 31))) or 0)


def _balance(db: Session, org: Organization, user_id: int, year: int, exclude_id: int | None = None) -> dict:
    s = settings_for(org)
    rows = db.scalars(
        select(LeaveRequest).where(
            LeaveRequest.user_id == user_id,
            LeaveRequest.status.in_([LeaveStatus.approved, LeaveStatus.pending]),
            LeaveRequest.start_date >= date(year, 1, 1),
            LeaveRequest.start_date <= date(year, 12, 31),
            LeaveRequest.id != (exclude_id or 0),
        )
    ).all()
    enabled = bool(s["leave_balance_enabled"])
    earned = comp_off_earned(db, user_id, year)
    out = {}
    for t in LEAVE_TYPES:
        used = sum(r.days for r in rows if r.leave_type == t and r.status == LeaveStatus.approved)
        pending = sum(r.days for r in rows if r.leave_type == t and r.status == LeaveStatus.pending)
        if t in QUOTA_TYPES:
            quota = float(s["leave_quota"].get(t, 0)) if enabled else None
        elif t == "comp_off":
            quota = earned if s["comp_off_enabled"] else 0.0
        else:
            quota = None
        out[t] = {"label": LEAVE_TYPES[t], "quota": quota, "used": used, "pending": pending, "available": None if quota is None else max(0.0, quota - used - pending)}
    out["_meta"] = {"balance_enabled": enabled, "comp_off_enabled": bool(s["comp_off_enabled"]), "comp_off_earned": earned}
    return out


@router.get("/leaves/balance")
def leave_balance(db: DB, user: CurrentUser, user_id: int | None = None, year: int | None = None):
    org = org_of(db, user)
    if user_id and user_id != user.id:
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only see your own balance")
        user_in_org(db, user, user_id)
    return _balance(db, org, user_id or user.id, year or today_for(org).year)


@router.get("/leaves/approvers")
def leave_approvers(db: DB, user: CurrentUser):
    """People who can approve this user's leave: active managers and admins, reporting manager first."""
    rows = db.scalars(select(User).where(User.org_id == user.org_id, User.is_active.is_(True), User.role.in_([Role.admin, Role.manager]), User.id != user.id).order_by(User.name)).all()
    out = [{"id": u.id, "name": u.name, "role": u.role, "designation": u.designation, "reports_to": u.id == user.reports_to_id} for u in rows]
    return sorted(out, key=lambda x: not x["reports_to"])


def _pending_for(user: User):
    """Leaves waiting for this user's decision."""
    mine = select(LeaveApproval.leave_id).where(LeaveApproval.approver_id == user.id, LeaveApproval.status == "pending")
    cond = LeaveRequest.id.in_(mine)
    if is_manager(user):
        no_approvers = ~LeaveRequest.id.in_(select(LeaveApproval.leave_id))
        base = and_(no_approvers, LeaveRequest.user_id != user.id) if user.role != Role.admin else no_approvers
        cond = or_(cond, base)
    return and_(LeaveRequest.org_id == user.org_id, LeaveRequest.status == LeaveStatus.pending, cond)


@router.get("/leaves")
def list_leaves(
    db: DB,
    user: CurrentUser,
    scope: Literal["mine", "team", "approvals"] = "mine",
    status_: LeaveStatus | None = Query(None, alias="status"),
    user_id: int | None = None,
    leave_type: LeaveType | None = None,
    start: date | None = None,
    end: date | None = None,
    limit: int = Query(300, le=1000),
):
    q = select(LeaveRequest).where(LeaveRequest.org_id == user.org_id)
    if scope == "approvals":
        q = select(LeaveRequest).where(_pending_for(user))
    elif scope == "mine" or not is_manager(user):
        q = q.where(LeaveRequest.user_id == user.id)
    elif user_id:
        q = q.where(LeaveRequest.user_id == user_id)
    if status_:
        q = q.where(LeaveRequest.status == status_)
    if leave_type:
        q = q.where(LeaveRequest.leave_type == leave_type)
    if start:
        q = q.where(LeaveRequest.end_date >= start)
    if end:
        q = q.where(LeaveRequest.start_date <= end)
    rows = db.scalars(q.order_by(LeaveRequest.start_date.desc(), LeaveRequest.id.desc()).limit(limit)).all()
    names = _names(db, user.org_id)
    return [_leave_out(r, names, user) for r in rows]


def _validate_leave(db: Session, user: User, body: LeaveIn, exclude_id: int | None = None) -> float:
    org = org_of(db, user)
    s = settings_for(org)
    if body.leave_type == "comp_off" and not s["comp_off_enabled"]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Comp off is turned off for your company")
    if body.leave_type == "permission":
        days = 0.0
        if not leave_days(body.start_date, body.end_date, False, s, user):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That date is a weekly off or holiday")
    else:
        days = leave_days(body.start_date, body.end_date, body.half_day, s, user)
        if days == 0:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Those dates are all weekly offs or holidays")
    overlap = db.scalar(
        select(LeaveRequest.id).where(
            LeaveRequest.user_id == user.id,
            LeaveRequest.id != (exclude_id or 0),
            LeaveRequest.status.in_([LeaveStatus.pending, LeaveStatus.approved]),
            and_(LeaveRequest.start_date <= body.end_date, LeaveRequest.end_date >= body.start_date),
        )
    )
    if overlap:
        raise HTTPException(status.HTTP_409_CONFLICT, "You already have a leave request for some of these dates")
    counted = body.leave_type == "comp_off" or (body.leave_type in QUOTA_TYPES and s["leave_balance_enabled"])
    if counted:
        if body.start_date.year != body.end_date.year:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Split leave that crosses into a new year into two requests")
        bal = _balance(db, org, user.id, body.start_date.year, exclude_id)[body.leave_type]
        if bal["available"] is not None and days > bal["available"]:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Not enough {LEAVE_TYPES[body.leave_type].lower()}: {bal['available']:g} day(s) left, this request needs {days:g}",
            )
    for aid in body.approver_ids:
        a = db.get(User, aid)
        if not a or a.org_id != user.org_id or not a.is_active or a.role not in (Role.admin, Role.manager):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Approvers must be active managers or admins")
        if aid == user.id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "You can't approve your own leave")
    return days


@router.post("/leaves", status_code=201)
def apply_leave(body: LeaveIn, db: DB, user: CurrentUser):
    days = _validate_leave(db, user, body)
    r = LeaveRequest(org_id=user.org_id, user_id=user.id, leave_type=body.leave_type, start_date=body.start_date, end_date=body.end_date,
                     half_day=body.half_day, from_time=body.from_time, to_time=body.to_time, days=days, reason=(body.reason or "").strip() or None)
    r.approvals = [LeaveApproval(approver_id=a) for a in body.approver_ids]
    db.add(r)
    db.commit()
    return _leave_out(r, _names(db, user.org_id), user)


def _get_leave(db: Session, user: User, leave_id: int) -> LeaveRequest:
    r = db.get(LeaveRequest, leave_id)
    visible = r and r.org_id == user.org_id and (r.user_id == user.id or is_manager(user) or any(a.approver_id == user.id for a in r.approvals))
    if not visible:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Leave request not found")
    return r


@router.put("/leaves/{leave_id}")
def edit_leave(leave_id: int, body: LeaveIn, db: DB, user: CurrentUser):
    """Change a pending request. Every approval starts again."""
    r = _get_leave(db, user, leave_id)
    if r.user_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only edit your own leave")
    if r.status != LeaveStatus.pending:
        raise HTTPException(status.HTTP_409_CONFLICT, f"This request is already {r.status}")
    days = _validate_leave(db, user, body, exclude_id=r.id)
    r.leave_type, r.start_date, r.end_date, r.half_day = body.leave_type, body.start_date, body.end_date, body.half_day
    r.from_time, r.to_time, r.days, r.reason = body.from_time, body.to_time, days, (body.reason or "").strip() or None
    r.approvals = [LeaveApproval(approver_id=a) for a in body.approver_ids]
    db.commit()
    return _leave_out(r, _names(db, user.org_id), user)


def _finish(r: LeaveRequest, user: User, approve: bool, note: str | None) -> None:
    r.status = LeaveStatus.approved if approve else LeaveStatus.rejected
    r.decided_by_id, r.decided_at, r.decision_note = user.id, utcnow(), note


@router.post("/leaves/{leave_id}/decision")
def decide_leave(leave_id: int, body: DecisionIn, db: DB, user: CurrentUser):
    r = _get_leave(db, user, leave_id)
    if r.status != LeaveStatus.pending:
        raise HTTPException(status.HTTP_409_CONFLICT, f"This request is already {r.status}")
    note = (body.note or "").strip() or None
    if not body.approve and not note:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Add a reason when rejecting")
    if r.approvals:
        mine = next((a for a in r.approvals if a.approver_id == user.id), None)
        if mine and mine.status == "pending":
            mine.status, mine.comment, mine.decided_at = ("approved" if body.approve else "rejected"), note, utcnow()
            if not body.approve:
                _finish(r, user, False, note)
            elif all(a.status == "approved" for a in r.approvals):
                _finish(r, user, True, note)
        elif user.role == Role.admin:  # admins can settle any request
            _finish(r, user, body.approve, note)
        else:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You're not an approver on this request")
    else:
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager access required")
        if r.user_id == user.id and user.role != Role.admin:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your own leave must be approved by an admin")
        _finish(r, user, body.approve, note)
    db.commit()
    return _leave_out(r, _names(db, user.org_id), user)


@router.post("/leaves/{leave_id}/cancel")
def cancel_leave(leave_id: int, db: DB, user: CurrentUser):
    r = _get_leave(db, user, leave_id)
    if r.user_id != user.id and not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only cancel your own leave")
    if r.status not in (LeaveStatus.pending, LeaveStatus.approved):
        raise HTTPException(status.HTTP_409_CONFLICT, f"This request is already {r.status}")
    if r.status == LeaveStatus.approved and r.start_date <= today_for(org_of(db, user)) and not is_manager(user):
        raise HTTPException(status.HTTP_409_CONFLICT, "Leave that has started can only be cancelled by a manager")
    r.status = LeaveStatus.cancelled
    db.commit()
    return _leave_out(r, _names(db, user.org_id), user)


@router.get("/summary")
def hr_summary(db: DB, user: CurrentUser):
    """Small numbers for badges: leave waiting for my decision and who's away today."""
    org = org_of(db, user)
    today = today_for(org)
    pending = len(db.scalars(select(LeaveRequest.id).where(_pending_for(user))).all())
    names = _names(db, user.org_id)
    away = {uid: lv for uid, lvs in approved_leaves_on(db, user.org_id, today).items() if (lv := day_leave(lvs)) and lv.leave_type != "wfh"}
    upcoming = db.scalars(
        select(LeaveRequest).where(
            LeaveRequest.org_id == user.org_id,
            LeaveRequest.status == LeaveStatus.approved,
            LeaveRequest.leave_type.notin_(["wfh", "permission"]),
            or_(and_(LeaveRequest.start_date <= today, LeaveRequest.end_date >= today), and_(LeaveRequest.start_date > today, LeaveRequest.start_date <= today + timedelta(days=14))),
        ).order_by(LeaveRequest.start_date)
    ).all()
    from app.hr_db import pending_late_for

    return {
        "pending_approvals": pending,
        "pending_late_checkins": len(pending_late_for(db, user)),
        "on_leave_today": [{"user_id": uid, "name": names.get(uid), "leave_type": r.leave_type, "half_day": r.half_day, "end_date": r.end_date} for uid, r in away.items()],
        "upcoming_leave": [_leave_out(r, names, user) for r in upcoming],
    }
