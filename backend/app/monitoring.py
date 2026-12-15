"""Live monitoring: who must stream camera/screen, LiveKit tokens, and the background jobs.

Policy precedence (first match wins): active exemption > admins are never monitored >
per-user override > role default from HR settings.

Every minute the verifier asks LiveKit which tracks each checked-in, online employee is
publishing and credits a minute of monitored or unmonitored time. The same loop closes
forgotten check-outs.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, utcnow
from app.hr import local_at, settings_for
from app.hr_db import check_out_record, close_logs, last_seen, open_logs, start_log
from app.models import Attendance, MonitoringExemption, MonitoringSample, Organization, Role, User, UserStatusLog
from app.services import org_tz

log = logging.getLogger("qorvex.monitoring")
TICK_SEC = 60


def livekit_ready() -> bool:
    s = get_settings()
    return bool(s.livekit_url and s.livekit_api_key and s.livekit_api_secret)


def room_name(org_id: int) -> str:
    return f"monitor-{org_id}"


def identity(user_id: int) -> str:
    return f"emp-{user_id}"


def active_exemptions(db: Session, user_id: int, now: datetime | None = None) -> list[MonitoringExemption]:
    now = now or utcnow()
    return list(db.scalars(select(MonitoringExemption).where(
        MonitoringExemption.user_id == user_id,
        MonitoringExemption.revoked_at.is_(None),
        or_(MonitoringExemption.expires_at.is_(None), MonitoringExemption.expires_at > now),
    )))


def policy_for(db: Session, user: User, s: dict, now: datetime | None = None) -> dict:
    mon = s["monitoring"]
    out = {"monitored": False, "camera": False, "screen": False, "source": "off", "exemptions": []}
    if not mon["enabled"] or not livekit_ready():
        return out
    exs = active_exemptions(db, user.id, now)
    out["exemptions"] = [{"id": e.id, "scope": e.scope, "reason": e.reason, "expires_at": e.expires_at} for e in exs]
    scopes = {e.scope for e in exs}
    if "all" in scopes:
        return {**out, "source": "exemption"}
    if user.role == Role.admin:
        return {**out, "source": "admin"}
    if user.monitoring_mode == "exempt":
        return {**out, "source": "override"}
    if user.monitoring_mode == "monitored":
        monitored, source = True, "override"
    else:
        monitored, source = bool(mon["roles"].get(user.role)), "role"
    camera = monitored and mon["camera"] and "camera" not in scopes
    screen = monitored and mon["screen"] and "screen" not in scopes
    return {**out, "monitored": camera or screen, "camera": camera, "screen": screen, "source": source if (camera or screen) else ("exemption" if scopes else source)}


def make_token(user: User, mode: str) -> str:
    from livekit import api

    cfg = get_settings()
    publish = mode == "publish"
    grants = api.VideoGrants(room_join=True, room=room_name(user.org_id), can_publish=publish, can_subscribe=not publish,
                             can_publish_data=False, hidden=not publish, can_publish_sources=["camera", "screen_share"] if publish else None)
    ident = identity(user.id) if publish else f"viewer-{user.id}"
    return api.AccessToken(cfg.livekit_api_key, cfg.livekit_api_secret).with_identity(ident).with_name(user.name).with_grants(grants).with_ttl(timedelta(hours=12)).to_jwt()


def _http_url(url: str) -> str:
    return url.replace("wss://", "https://").replace("ws://", "http://")


async def fetch_participants(org_id: int) -> dict[str, dict] | None:
    """{identity: {"camera": bool, "screen": bool}} for the org's room, or None if LiveKit can't be reached."""
    from livekit import api

    cfg = get_settings()
    try:
        async with api.LiveKitAPI(_http_url(cfg.livekit_url), cfg.livekit_api_key, cfg.livekit_api_secret) as lk:
            res = await lk.room.list_participants(api.ListParticipantsRequest(room=room_name(org_id)))
    except Exception as e:  # room not created yet = nobody streaming
        if "not_found" in str(e).lower() or "does not exist" in str(e).lower():
            return {}
        log.warning("LiveKit participants failed for org %s: %s", org_id, e)
        return None
    out = {}
    for p in res.participants:
        tracks = [t for t in p.tracks if not t.muted]
        out[p.identity] = {"camera": any(t.source == api.CAMERA for t in tracks), "screen": any(t.source == api.SCREEN_SHARE for t in tracks)}
    return out


def _online_since(db: Session, user_id: int) -> datetime | None:
    logs = open_logs(db, user_id, ("online",))
    return logs[0].started_at if logs else None


def verify_org(db: Session, org: Organization, participants: dict[str, dict] | None, now: datetime, tick_sec: int = TICK_SEC) -> int:
    """Credit one tick of monitored/unmonitored time to each online, checked-in employee. Returns samples written."""
    s = settings_for(org)
    tz = org_tz(org.timezone)
    today = now.astimezone(tz).date()
    grace = timedelta(seconds=int(s["monitoring"]["grace_sec"]))
    rows = db.execute(select(Attendance, User).join(User, User.id == Attendance.user_id).where(
        Attendance.org_id == org.id, Attendance.day == today, Attendance.check_out_at.is_(None), User.is_active.is_(True), User.presence == "online")).all()
    n = 0
    for a, u in rows:
        pol = policy_for(db, u, s, now)
        since = _online_since(db, u.id) or a.check_in_at
        if not pol["monitored"]:
            verdict, cam, scr = "EXEMPT", False, False
        elif now - since < grace:
            continue  # still getting their streams up
        elif participants is None:
            verdict, cam, scr = "INDETERMINATE", False, False
        else:
            p = participants.get(identity(u.id)) or {}
            cam, scr = bool(p.get("camera")), bool(p.get("screen"))
            ok = (cam or not pol["camera"]) and (scr or not pol["screen"])
            verdict = "VERIFIED" if ok else "UNVERIFIED"
            if ok:
                a.monitored_sec = (a.monitored_sec or 0) + tick_sec
                close_logs(db, u.id, ("screen_off",), now)
            else:
                a.unmonitored_sec = (a.unmonitored_sec or 0) + tick_sec
                if not open_logs(db, u.id, ("screen_off",)):
                    missing = [k for k, need, have in (("camera", pol["camera"], cam), ("screen", pol["screen"], scr)) if need and not have]
                    start_log(db, u, today, "screen_off", now, note=" and ".join(missing) + " not shared")
        db.add(MonitoringSample(org_id=org.id, user_id=u.id, day=today, at=now, verdict=verdict, camera=cam, screen=scr))
        n += 1
    return n


def auto_checkout_org(db: Session, org: Organization, now: datetime) -> int:
    """Close check-outs people forgot: at their last heartbeat once work_end + buffer passes, always by hard_checkout."""
    s = settings_for(org)
    if not s["auto_checkout"]:
        return 0
    tz = org_tz(org.timezone)
    buffer = timedelta(minutes=int(s["auto_checkout_buffer_min"]))
    n = 0
    for a in db.scalars(select(Attendance).where(Attendance.org_id == org.id, Attendance.check_out_at.is_(None))):
        if a.approval_status == "pending":
            continue  # late check-in still waiting for its approver
        u = db.get(User, a.user_id)
        hard = local_at(a.day, s["hard_checkout"], tz)
        end = local_at(a.day, s["work_end"], tz)
        seen = last_seen(u, a)
        if now >= hard:
            at = min(seen, hard)
        elif now > end + buffer and now - seen > buffer:
            at = seen
        else:
            continue
        check_out_record(db, a, at, s, auto=True)
        a.note = ((a.note + " · ") if a.note else "") + "Checked out automatically"
        n += 1
    return n


from app.integrations.sync import tick as integrations_tick  # noqa: E402
from app.sla.response import tick as sla_tick  # noqa: E402
from app.health import tick as health_tick  # noqa: E402


def run_tick_sync(participants_by_org: dict[int, dict | None], now: datetime | None = None, tick_sec: int = TICK_SEC) -> None:
    now = now or utcnow()
    with SessionLocal() as db:
        for org in db.scalars(select(Organization).where(Organization.is_active.is_(True))):
            try:
                auto_checkout_org(db, org, now)
                try:
                    with db.begin_nested():
                        sla_tick(db, org, now)
                except Exception:
                    log.exception("SLA sweep failed for org %s", org.id)
                try:
                    with db.begin_nested():
                        health_tick(db, org, now)
                except Exception:
                    log.exception("Health snapshot failed for org %s", org.id)
                if org.id in participants_by_org:
                    verify_org(db, org, participants_by_org.get(org.id), now, tick_sec=tick_sec)
                db.commit()
            except Exception:
                db.rollback()
                log.exception("HR tick failed for org %s", org.id)


def _orgs_to_verify() -> list[int]:
    with SessionLocal() as db:
        return [o.id for o in db.scalars(select(Organization).where(Organization.is_active.is_(True))) if settings_for(o)["monitoring"]["enabled"]]


async def hr_loop() -> None:
    """Background job: auto check-out and (when LiveKit is set up) the monitoring verifier."""
    while True:
        tick_sec = get_settings().hr_loop_seconds
        await asyncio.sleep(tick_sec)
        try:
            parts: dict[int, dict | None] = {}
            if livekit_ready():
                for org_id in await asyncio.to_thread(_orgs_to_verify):
                    parts[org_id] = await fetch_participants(org_id)
            await asyncio.to_thread(run_tick_sync, parts, None, tick_sec)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("HR background job failed")
        try:
            await asyncio.to_thread(integrations_tick)  # pull-based sources (IndiaMART, Sheets links)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Integrations background job failed")


def screen_off_open(db: Session, user_id: int) -> UserStatusLog | None:
    logs = open_logs(db, user_id, ("screen_off",))
    return logs[0] if logs else None
