"""Response-time SLA on leads.

Three targets, each can be switched off (0):
- first_response: a new lead gets its first call / WhatsApp / email from the team within N minutes.
- followup: a scheduled follow-up isn't left undone for more than N minutes past its time.
- stage: a lead doesn't sit in one stage longer than the hours set for that stage.

The sweep (every few minutes, from the HR background loop) opens a breach when a target is missed and
closes it when the work gets done. Clocks can run on working hours only (HR work_start..work_end,
skipping weekly offs and holidays), so a lead that arrives at 11 pm isn't "late" by morning.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import hr
from app.core.database import utcnow
from app.models import Activity, ActivityType, Lead, Organization, Stage
from app.services import org_tz
from app.sla_models import SlaBreach

log = logging.getLogger("qorvex.sla")

CONTACT_TYPES = (ActivityType.call, ActivityType.whatsapp, ActivityType.email)
OPEN_STAGES = [s.value for s in Stage if s.value not in ("won", "lost")]
KIND_LABEL = {"first_response": "First response", "followup": "Follow-up overdue", "stage": "Stuck in stage"}
LOOKBACK = timedelta(days=7)  # only leads created in the last week are chased for a first response


class SlaSettings(BaseModel):
    enabled: bool = True
    first_response_min: int = Field(30, ge=0, le=10080)
    followup_grace_min: int = Field(60, ge=0, le=10080)
    stage_hours: dict[str, float] = Field(default_factory=lambda: {"new": 24, "contacted": 72, "interested": 120, "demo": 168, "negotiation": 240})
    working_hours_only: bool = True
    email_alerts: bool = False  # email the owner's TL when a breach opens
    enabled_since: datetime | None = None  # leads created before this are never chased
    silent_days: int = Field(5, ge=1, le=90)  # Silent Leads: open lead with no team activity for this many days


def settings_for(org: Organization) -> dict:
    s = SlaSettings(**(org.sla_settings or {})).model_dump()
    s["stage_hours"] = {k: float(s["stage_hours"].get(k, 0) or 0) for k in OPEN_STAGES}
    return s


# ---------------------------------------------------------------- working-hours clock
def calendar(org: Organization) -> tuple[dict, object, dict]:
    s = hr.settings_for(org)
    return s, org_tz(org.timezone), hr.holiday_map(s)


def add_minutes(start: datetime, minutes: float, org: Organization, working_only: bool, cal=None) -> datetime:
    """start + minutes, counting only working time when working_only. Aware UTC in and out."""
    if not working_only:
        return start + timedelta(minutes=minutes)
    s, tz, hol = cal or calendar(org)
    t = start.astimezone(tz)
    left = timedelta(minutes=minutes)
    for _ in range(400):  # at most ~a year of days
        d = t.date()
        if hr.is_working_day(d, s, hol):
            ws, we = hr.local_at(d, s["work_start"], tz), hr.local_at(d, s["work_end"], tz)
            if we > ws:
                cur = max(t, ws)
                if cur < we:
                    room = we - cur
                    if left <= room:
                        return (cur + left).astimezone(UTC)
                    left -= room
        t = datetime.combine(d + timedelta(days=1), datetime.min.time(), tz)
    return (start + timedelta(minutes=minutes)).astimezone(UTC)


def minutes_between(a: datetime, b: datetime, org: Organization, working_only: bool, cal=None) -> int:
    """Working minutes from a to b (for "how late"). Walks day by day."""
    if b <= a:
        return 0
    if not working_only:
        return int((b - a).total_seconds() // 60)
    s, tz, hol = cal or calendar(org)
    total = timedelta()
    t, end = a.astimezone(tz), b.astimezone(tz)
    for _ in range(400):
        d = t.date()
        if d > end.date():
            break
        if hr.is_working_day(d, s, hol):
            ws, we = hr.local_at(d, s["work_start"], tz), hr.local_at(d, s["work_end"], tz)
            lo, hi = max(t, ws), min(end, we)
            if hi > lo:
                total += hi - lo
        t = datetime.combine(d + timedelta(days=1), datetime.min.time(), tz)
    return int(total.total_seconds() // 60)


# ---------------------------------------------------------------- sweep
def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def _first_contacts(db: Session, org_id: int, leads: list[Lead]) -> dict[int, datetime]:
    """Earliest call / WhatsApp / email by a team member, at or after the lead was created (60 s grace)."""
    if not leads:
        return {}
    created = {lead.id: _aware(lead.created_at) - timedelta(seconds=60) for lead in leads}
    rows = db.execute(
        select(Activity.lead_id, Activity.created_at)
        .where(Activity.org_id == org_id, Activity.lead_id.in_(list(created)), Activity.user_id.is_not(None), Activity.type.in_(CONTACT_TYPES))
        .order_by(Activity.created_at)
    ).all()
    out: dict[int, datetime] = {}
    for lid, at in rows:
        at = _aware(at)
        if lid not in out and at >= created[lid]:
            out[lid] = at
    return out


def _stage_entered(db: Session, org_id: int, leads: list[Lead]) -> dict[int, datetime]:
    ids = [lead.id for lead in leads]
    rows = dict(db.execute(
        select(Activity.lead_id, func.max(Activity.created_at))
        .where(Activity.org_id == org_id, Activity.lead_id.in_(ids), Activity.type == ActivityType.stage_change)
        .group_by(Activity.lead_id)
    ).all()) if ids else {}
    out = {}
    for lead in leads:
        at = rows.get(lead.id) or lead.created_at
        out[lead.id] = at if at.tzinfo else at.replace(tzinfo=UTC)
    return out


def _open(db: Session, org_id: int) -> dict[tuple[int, str], SlaBreach]:
    return {(b.lead_id, b.kind): b for b in db.scalars(select(SlaBreach).where(SlaBreach.org_id == org_id, SlaBreach.resolved_at.is_(None)))}


def _resolve(b: SlaBreach, at: datetime, org: Organization, working: bool, cal=None) -> None:
    b.resolved_at = at
    b.late_min = minutes_between(b.due_at, at, org, working, cal)


def sweep_org(db: Session, org: Organization, now: datetime | None = None) -> list[SlaBreach]:
    """Open / close breaches for one company. Returns the breaches opened now. Caller commits."""
    now = now or utcnow()
    s = settings_for(org)
    opened: list[SlaBreach] = []
    open_ = _open(db, org.id)
    if not s["enabled"]:
        for b in open_.values():  # switched off: nothing should stay red
            b.resolved_at, b.late_min = now, None
        return opened
    working = s["working_hours_only"]
    cal = calendar(org) if working else None
    since = s["enabled_since"] or (now - LOOKBACK)
    since = since if since.tzinfo else since.replace(tzinfo=UTC)

    def open_breach(lead: Lead, kind: str, due: datetime, stage: str | None = None):
        if (lead.id, kind) in open_:
            return
        b = SlaBreach(org_id=org.id, lead_id=lead.id, owner_id=lead.owner_id, kind=kind, stage=stage, due_at=due, breached_at=now)
        try:
            with db.begin_nested():
                db.add(b)
                db.flush()
        except IntegrityError:  # this exact breach was already recorded (and closed) once
            return
        open_[(lead.id, kind)] = b
        opened.append(b)

    # 1) first response
    fr_min = s["first_response_min"]
    pending = db.scalars(select(Lead).where(Lead.org_id == org.id, Lead.first_response_at.is_(None),
                                            Lead.created_at >= max(since, now - LOOKBACK))).all()
    firsts = _first_contacts(db, org.id, pending)
    for lead in pending:
        created = lead.created_at if lead.created_at.tzinfo else lead.created_at.replace(tzinfo=UTC)
        if lead.id in firsts:
            lead.first_response_at = firsts[lead.id]
            if b := open_.pop((lead.id, "first_response"), None):
                _resolve(b, firsts[lead.id], org, working, cal)
            continue
        if fr_min and lead.stage in OPEN_STAGES:
            due = add_minutes(created, fr_min, org, working, cal)
            if now > due:
                open_breach(lead, "first_response", due)
    for (lid, kind), b in list(open_.items()):  # a breach whose lead dropped out of the window above
        if kind == "first_response":
            lead = db.get(Lead, lid)
            if lead is None or lead.first_response_at or lead.stage not in OPEN_STAGES:
                _resolve(b, (lead.first_response_at if lead and lead.first_response_at else now), org, working, cal)
                open_.pop((lid, kind))

    # 2) follow-ups left undone
    grace = s["followup_grace_min"]
    if grace:
        cutoff = now - timedelta(minutes=grace)
        late = db.scalars(select(Lead).where(Lead.org_id == org.id, Lead.stage.in_(OPEN_STAGES), Lead.next_followup_at.is_not(None),
                                             Lead.next_followup_at <= cutoff, Lead.next_followup_at >= since)).all()
        for lead in late:
            fu = lead.next_followup_at
            if lead.last_contacted_at and lead.last_contacted_at >= fu:
                continue
            open_breach(lead, "followup", fu + timedelta(minutes=grace))
    for (lid, kind), b in list(open_.items()):
        if kind != "followup":
            continue
        lead = db.get(Lead, lid)
        due_fu = b.due_at - timedelta(minutes=grace)
        if lead is None or lead.stage not in OPEN_STAGES:
            _resolve(b, now, org, working, cal)
        elif lead.last_contacted_at and lead.last_contacted_at >= due_fu:
            _resolve(b, lead.last_contacted_at, org, working, cal)
        elif lead.next_followup_at is None or lead.next_followup_at != due_fu:  # rescheduled or cleared
            _resolve(b, now, org, working, cal)
        else:
            continue
        open_.pop((lid, kind))

    # 3) stuck in a stage
    limits = {k: v for k, v in s["stage_hours"].items() if v > 0}
    if limits:
        leads = db.scalars(select(Lead).where(Lead.org_id == org.id, Lead.stage.in_(list(limits)))).all()
        entered = _stage_entered(db, org.id, leads)
        for lead in leads:
            since_stage = entered[lead.id]
            due = add_minutes(since_stage, limits[lead.stage] * 60, org, working, cal)
            if now > due and due >= since:
                b = open_.get((lead.id, "stage"))
                if b and b.stage != lead.stage:
                    _resolve(b, now, org, working, cal)
                    open_.pop((lead.id, "stage"))
                open_breach(lead, "stage", due, lead.stage)
    for (lid, kind), b in list(open_.items()):
        if kind == "stage":
            lead = db.get(Lead, lid)
            if lead is None or lead.stage != b.stage or lead.stage not in limits:
                _resolve(b, now, org, working, cal)
                open_.pop((lid, kind))
    return opened


def alert(db: Session, org: Organization, breaches: list[SlaBreach]) -> None:
    """Email the owner's TL (else the owner) about new breaches, one email per person. Best effort."""
    from app.hr_db import team_lead_of
    from app.mail.service import EmailError, send_email, smtp_config
    from app.models import User

    if not breaches or not settings_for(org)["email_alerts"] or not smtp_config(org):
        return
    by_person: dict[int, list[SlaBreach]] = {}
    for b in breaches:
        owner = db.get(User, b.owner_id) if b.owner_id else None
        to = (team_lead_of(db, owner) if owner else None) or owner
        if to and to.email and to.is_active:
            by_person.setdefault(to.id, []).append(b)
    for uid, items in by_person.items():
        person = db.get(User, uid)
        lines = []
        for b in items[:30]:
            lead = db.get(Lead, b.lead_id)
            who = db.get(User, b.owner_id).name if b.owner_id else "Unassigned"
            lines.append(f"- {KIND_LABEL[b.kind]}{f' ({b.stage})' if b.stage else ''}: {lead.name if lead else '?'} - {who}")
        body = f"Hi {person.name.split(' ')[0]},\n\n{len(items)} lead(s) just missed a response-time target:\n\n" + "\n".join(lines) + \
            "\n\nOpen Qorvex → SLA to see them."
        try:
            send_email(db, org, to=person.email, subject=f"SLA alert: {len(items)} lead(s) need attention", body=body, ctx={},
                       template_key=None, related=("sla", items[0].id))
        except EmailError:
            log.warning("SLA alert email failed for org %s", org.id)
    for b in breaches:
        b.alerted = True


_last_run: dict[int, datetime] = {}
EVERY = timedelta(minutes=5)


def tick(db: Session, org: Organization, now: datetime) -> None:
    """Called each minute from the HR loop; does the work at most every 5 minutes per company."""
    last = _last_run.get(org.id)
    if last and now - last < EVERY:
        return
    _last_run[org.id] = now
    opened = sweep_org(db, org, now)
    db.flush()
    alert(db, org, opened)
