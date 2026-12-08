"""Live monitoring API: policy + LiveKit tokens for the browser agent, heartbeats and presence events,
the manager's live roster, exemptions with an audit trail, and each person's monitoring record."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.hr import compliance, holiday_map, is_working_day, settings_for
from app.hr_db import approved_leaves_on, close_logs, day_leave, open_logs, org_of, recompute_day, start_log, today_for, user_in_org
from app.models import Attendance, Department, MonitoringAudit, MonitoringExemption, MonitoringSample, Role, User, UserStatusLog
from app.monitoring import identity, livekit_ready, make_token, policy_for, room_name
from app.services import org_tz

router = APIRouter(prefix="/api/hr/monitoring", tags=["monitoring"])

LIVE_WINDOW = timedelta(minutes=3)  # a VERIFIED sample this recent = live
HEARTBEAT_STALE = timedelta(minutes=3)


def _audit(db, actor: User, user_id: int | None, action: str, detail: str | None = None) -> None:
    db.add(MonitoringAudit(org_id=actor.org_id, actor_id=actor.id, user_id=user_id, action=action, detail=(detail or "")[:400] or None))


def _today_record(db, user: User, today: date) -> Attendance | None:
    return db.scalar(select(Attendance).where(Attendance.user_id == user.id, Attendance.day == today))


@router.get("/config")
def my_config(db: DB, user: CurrentUser):
    """What the browser agent needs: whether to stream, which streams, and the alert timings."""
    org = org_of(db, user)
    s = settings_for(org)
    a = _today_record(db, user, today_for(org))
    working = bool(a and not a.check_out_at)
    pol = policy_for(db, user, s)
    mon = s["monitoring"]
    return {
        "livekit_configured": livekit_ready(),
        "livekit_url": get_settings().livekit_url if livekit_ready() else None,
        "enabled": mon["enabled"],
        "policy": pol,
        "checked_in": working,
        "presence": user.presence if working else "offline",
        "should_stream": working and user.presence == "online" and pol["monitored"],
        "screen_alert_sec": mon["screen_alert_sec"],
        "idle_notice_min": mon["idle_notice_min"],
        "grace_sec": mon["grace_sec"],
    }


class TokenIn(BaseModel):
    mode: Literal["publish", "view"]


@router.post("/token")
def token(body: TokenIn, db: DB, user: CurrentUser):
    if not livekit_ready():
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Live monitoring isn't set up on the server yet (LiveKit keys missing)")
    org = org_of(db, user)
    s = settings_for(org)
    if body.mode == "view":
        if user.role not in (Role.admin, Role.manager):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Manager access required")
    else:
        a = _today_record(db, user, today_for(org))
        if not a or a.check_out_at:
            raise HTTPException(status.HTTP_409_CONFLICT, "Check in first")
        if not policy_for(db, user, s)["monitored"]:
            raise HTTPException(status.HTTP_409_CONFLICT, "You're not being monitored")
    return {"token": make_token(user, body.mode), "url": get_settings().livekit_url, "room": room_name(user.org_id), "identity": identity(user.id)}


class HeartbeatIn(BaseModel):
    camera: bool = False
    screen: bool = False
    visible: bool = True


@router.post("/heartbeat")
def heartbeat(body: HeartbeatIn, db: DB, user: CurrentUser):
    user.last_heartbeat_at = utcnow()
    db.commit()
    return my_config(db, user)


class PresenceEventIn(BaseModel):
    away_from: datetime
    away_to: datetime

    @model_validator(mode="after")
    def _order(self):
        if self.away_to <= self.away_from:
            raise ValueError("away_to must be after away_from")
        return self


@router.post("/presence-event", status_code=204)
def presence_event(body: PresenceEventIn, db: DB, user: CurrentUser):
    """The agent saw nobody at the screen (no face, no input) for a while: record an idle window."""
    org = org_of(db, user)
    s, today = settings_for(org), today_for(org)
    a = _today_record(db, user, today)
    if not a:
        return
    now = utcnow()
    start = max(body.away_from, a.check_in_at)
    end = min(body.away_to, a.check_out_at or now)
    if end <= start:
        return
    db.add(UserStatusLog(org_id=user.org_id, user_id=user.id, day=today, status="idle", started_at=start, ended_at=end, note="No one at the screen"))
    recompute_day(db, a, s, now)
    db.commit()


class ScreenEventIn(BaseModel):
    kind: Literal["stopped", "resumed"]
    what: Literal["screen", "camera", "both"] = "screen"


@router.post("/screen-event", status_code=204)
def screen_event(body: ScreenEventIn, db: DB, user: CurrentUser):
    org = org_of(db, user)
    today = today_for(org)
    a = _today_record(db, user, today)
    if not a or a.check_out_at:
        return
    now = utcnow()
    if body.kind == "resumed":
        close_logs(db, user.id, ("screen_off",), now)
    elif not open_logs(db, user.id, ("screen_off",)):
        start_log(db, user, today, "screen_off", now, note=f"{body.what} sharing stopped")
    db.commit()


@router.get("/live")
def live_roster(db: DB, user: Manager, day: date | None = None):
    """KPIs and one row per active employee for the manager's live view."""
    org = org_of(db, user)
    s, tz, today = settings_for(org), org_tz(org.timezone), today_for(org)
    day = day or today
    now = utcnow()
    users = db.scalars(select(User).where(User.org_id == user.org_id, User.is_active.is_(True)).order_by(User.name)).all()
    deps = {d.id: d.name for d in db.scalars(select(Department).where(Department.org_id == user.org_id))}
    att = {a.user_id: a for a in db.scalars(select(Attendance).where(Attendance.org_id == user.org_id, Attendance.day == day))}
    leaves = approved_leaves_on(db, user.org_id, day)
    last = {}
    for smp in db.scalars(select(MonitoringSample).where(MonitoringSample.org_id == user.org_id, MonitoringSample.day == day).order_by(MonitoringSample.at)):
        last[smp.user_id] = smp
    idle_open = {l.user_id for l in db.scalars(select(UserStatusLog).where(UserStatusLog.org_id == user.org_id, UserStatusLog.day == day,
                                                                          UserStatusLog.status == "idle", UserStatusLog.ended_at.is_(None)))}
    rows = []
    kpi = {"total": len(users), "present": 0, "logged_in": 0, "absent": 0, "on_leave": 0, "break_offline": 0, "not_monitored": 0, "live": 0}
    hol_org = holiday_map(s)
    for u in users:
        a = att.get(u.id)
        lv = day_leave(leaves.get(u.id))
        pol = policy_for(db, u, s, now)
        smp = last.get(u.id)
        working = is_working_day(day, s, holiday_map(s, u))
        open_rec = bool(a and not a.check_out_at and day == today)
        presence = u.presence if open_rec else "offline"
        verified = bool(smp and smp.verdict == "VERIFIED" and now - smp.at < LIVE_WINDOW)
        stale = bool(open_rec and (not u.last_heartbeat_at or now - u.last_heartbeat_at > HEARTBEAT_STALE))
        if lv and lv.leave_type != "wfh" and not a:
            st = "leave"
        elif not a:
            st = "absent" if working else "off"
        elif a.check_out_at:
            st = "checked_out"
        elif presence in ("break", "offline"):
            st = presence
        elif u.id in idle_open:
            st = "away"
        elif not pol["monitored"]:
            st = "exempt"
        elif verified:
            st = "live"
        else:
            st = "awaiting"
        if a:
            kpi["present"] += 1
        if open_rec and presence == "online":
            kpi["logged_in"] += 1
        kpi["absent"] += st == "absent"
        kpi["on_leave"] += st == "leave"
        kpi["break_offline"] += st in ("break", "offline")
        kpi["not_monitored"] += st == "awaiting"
        kpi["live"] += st == "live"
        pct, label = compliance(a.monitored_sec or 0, a.unmonitored_sec or 0, s) if a else (None, None)
        rows.append({
            "user_id": u.id,
            "identity": identity(u.id),
            "name": u.name,
            "role": u.role,
            "department": deps.get(u.department_id) if u.department_id else None,
            "designation": u.designation,
            "status": st,
            "presence": presence,
            "policy": {k: pol[k] for k in ("monitored", "camera", "screen", "source")},
            "check_in_at": a.check_in_at if a else None,
            "check_out_at": a.check_out_at if a else None,
            "last_heartbeat_at": u.last_heartbeat_at,
            "heartbeat_stale": stale,
            "last_sample": {"verdict": smp.verdict, "at": smp.at, "camera": smp.camera, "screen": smp.screen} if smp else None,
            "monitored_sec": a.monitored_sec if a else 0,
            "unmonitored_sec": a.unmonitored_sec if a else 0,
            "idle_min": a.idle_min if a else 0,
            "compliance_pct": pct,
            "compliance": label,
            "leave_type": lv.leave_type if lv else None,
        })
    return {
        "day": day,
        "holiday": hol_org.get(day),
        "working_day": is_working_day(day, s, hol_org),
        "enabled": s["monitoring"]["enabled"],
        "livekit_configured": livekit_ready(),
        "kpis": kpi,
        "rows": rows,
    }


@router.get("/me")
def my_record(db: DB, user: CurrentUser, start: date | None = None, end: date | None = None, user_id: int | None = None):
    """Per-day monitoring record: monitored vs unmonitored time, idle minutes, compliance."""
    org = org_of(db, user)
    s, today = settings_for(org), today_for(org)
    uid = user.id
    if user_id and user_id != user.id:
        if user.role not in (Role.admin, Role.manager):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only see your own record")
        uid = user_in_org(db, user, user_id).id
    start = start or today.replace(day=1)
    end = end or today
    if end < start or (end - start).days > 366:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick a range of at most one year")
    rows = db.scalars(select(Attendance).where(Attendance.user_id == uid, Attendance.day >= start, Attendance.day <= end).order_by(Attendance.day.desc())).all()
    out = []
    for a in rows:
        pct, label = compliance(a.monitored_sec or 0, a.unmonitored_sec or 0, s)
        out.append({"day": a.day, "check_in_at": a.check_in_at, "check_out_at": a.check_out_at, "monitored_sec": a.monitored_sec,
                    "unmonitored_sec": a.unmonitored_sec, "idle_min": a.idle_min, "break_min": a.break_min, "compliance_pct": pct, "compliance": label})
    tm, tu = sum(r["monitored_sec"] for r in out), sum(r["unmonitored_sec"] for r in out)
    pct, label = compliance(tm, tu, s)
    me = db.get(User, uid)
    return {"policy": policy_for(db, me, s), "min_monitored_pct": s["monitoring"]["min_monitored_pct"], "days": out,
            "total": {"monitored_sec": tm, "unmonitored_sec": tu, "idle_min": sum(r["idle_min"] for r in out), "compliance_pct": pct, "compliance": label}}


# ---------------------------------------------------------------- policy: per-user overrides and exemptions
@router.get("/policies")
def policies(db: DB, user: Manager):
    org = org_of(db, user)
    s = settings_for(org)
    users = db.scalars(select(User).where(User.org_id == user.org_id, User.is_active.is_(True)).order_by(User.name)).all()
    return [{"user_id": u.id, "name": u.name, "role": u.role, "mode": u.monitoring_mode or "default", "policy": policy_for(db, u, s)} for u in users]


class ModeIn(BaseModel):
    mode: Literal["default", "monitored", "exempt"]


@router.put("/users/{user_id}/mode")
def set_mode(user_id: int, body: ModeIn, db: DB, user: Manager):
    u = user_in_org(db, user, user_id)
    if u.id == user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't change your own monitoring")
    if u.role == Role.admin and user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only admins can change admins")
    old = u.monitoring_mode or "default"
    u.monitoring_mode = None if body.mode == "default" else body.mode
    _audit(db, user, u.id, "mode_changed", f"{old} → {body.mode}")
    db.commit()
    return {"user_id": u.id, "mode": body.mode, "policy": policy_for(db, u, settings_for(org_of(db, user)))}


class ExemptionIn(BaseModel):
    user_id: int
    scope: Literal["all", "camera", "screen"] = "all"
    reason: str = Field(min_length=3, max_length=300)
    expires_at: datetime | None = None


def _exemption_out(e: MonitoringExemption, names: dict[int, str], now: datetime) -> dict:
    active = e.revoked_at is None and (e.expires_at is None or e.expires_at > now)
    return {"id": e.id, "user_id": e.user_id, "user_name": names.get(e.user_id), "scope": e.scope, "reason": e.reason, "expires_at": e.expires_at,
            "created_by": names.get(e.created_by_id), "created_at": e.created_at, "revoked_at": e.revoked_at,
            "revoked_by": names.get(e.revoked_by_id) if e.revoked_by_id else None, "active": active}


def _names(db, org_id: int) -> dict[int, str]:
    return {u.id: u.name for u in db.scalars(select(User).where(User.org_id == org_id))}


@router.get("/exemptions")
def list_exemptions(db: DB, user: Manager, include_inactive: bool = False):
    now = utcnow()
    rows = db.scalars(select(MonitoringExemption).where(MonitoringExemption.org_id == user.org_id).order_by(MonitoringExemption.created_at.desc())).all()
    names = _names(db, user.org_id)
    out = [_exemption_out(e, names, now) for e in rows]
    return out if include_inactive else [e for e in out if e["active"]]


@router.post("/exemptions", status_code=201)
def add_exemption(body: ExemptionIn, db: DB, user: Manager):
    u = user_in_org(db, user, body.user_id)
    if u.id == user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't exempt yourself")
    now = utcnow()
    if body.expires_at and body.expires_at <= now:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Expiry must be in the future")
    e = MonitoringExemption(org_id=user.org_id, user_id=u.id, scope=body.scope, reason=body.reason.strip(), expires_at=body.expires_at, created_by_id=user.id)
    db.add(e)
    _audit(db, user, u.id, "exemption_added", f"{body.scope}: {body.reason.strip()}" + (f" (until {body.expires_at:%d %b %H:%M})" if body.expires_at else ""))
    db.commit()
    return _exemption_out(e, _names(db, user.org_id), now)


@router.post("/exemptions/{eid}/revoke")
def revoke_exemption(eid: int, db: DB, user: Manager):
    e = db.get(MonitoringExemption, eid)
    if not e or e.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Exemption not found")
    if e.revoked_at:
        raise HTTPException(status.HTTP_409_CONFLICT, "Already revoked")
    e.revoked_at, e.revoked_by_id = utcnow(), user.id
    _audit(db, user, e.user_id, "exemption_revoked", f"{e.scope}: {e.reason}")
    db.commit()
    return _exemption_out(e, _names(db, user.org_id), utcnow())


@router.get("/audit")
def audit(db: DB, user: Manager, limit: int = Query(100, le=500)):
    names = _names(db, user.org_id)
    rows = db.scalars(select(MonitoringAudit).where(MonitoringAudit.org_id == user.org_id).order_by(MonitoringAudit.created_at.desc()).limit(limit)).all()
    return [{"id": r.id, "actor": names.get(r.actor_id), "user": names.get(r.user_id) if r.user_id else None, "action": r.action,
             "detail": r.detail, "created_at": r.created_at} for r in rows]
