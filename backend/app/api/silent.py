"""Silent Lead Leakage Detector: open leads nobody on the team has touched for N days.

"Touched" = any call / WhatsApp / email / note / stage change logged by a team member, or a follow-up task
completed on the lead. Leads with a follow-up planned in the future are not silent (someone has a plan).
Rules + SQL only, no AI. Managers see the whole company and can reassign; reps see their own leads.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from app.api.leads import _set_followup
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, is_manager, scoped_leads
from app.models import Activity, ActivityType, Lead, Task, User
from app.sla import response as R

router = APIRouter(prefix="/api/silent-leads", tags=["silent-leads"])

TOUCH_TYPES = (ActivityType.call, ActivityType.whatsapp, ActivityType.email, ActivityType.note, ActivityType.stage_change)
TYPE_LABEL = {"call": "Call", "whatsapp": "WhatsApp", "email": "Email", "note": "Note", "stage_change": "Stage change", "task": "Follow-up done", "contacted": "Contacted"}


def _aware(t: datetime | None) -> datetime | None:
    return t if t is None or t.tzinfo else t.replace(tzinfo=UTC)


def silent_days(user: User) -> int:
    return R.settings_for(user.org)["silent_days"]


def find_silent(db, user: User, days: int, owner_id: int | None = None, now: datetime | None = None) -> list[dict]:
    """Open leads (visible to this user) with no team touch for `days` days, most silent first."""
    now = now or utcnow()
    cutoff = now - timedelta(days=days)
    q = scoped_leads(user).where(
        Lead.stage.in_(R.OPEN_STAGES),
        Lead.created_at <= cutoff,  # a lead younger than the window can't have been silent that long
        or_(Lead.next_followup_at.is_(None), Lead.next_followup_at <= now),
    )
    if owner_id is not None:
        q = q.where(Lead.owner_id.is_(None)) if owner_id == 0 else q.where(Lead.owner_id == owner_id)  # 0 = unassigned
    leads = db.scalars(q).all()
    if not leads:
        return []
    ids = [lead.id for lead in leads]

    # latest team activity per lead, with its type
    last_act: dict[int, tuple[datetime, str]] = {}
    sub = (select(Activity.lead_id, func.max(Activity.created_at).label("at"))
           .where(Activity.org_id == user.org_id, Activity.lead_id.in_(ids), Activity.user_id.is_not(None), Activity.type.in_(TOUCH_TYPES))
           .group_by(Activity.lead_id).subquery())
    for lid, at, typ in db.execute(
        select(Activity.lead_id, Activity.created_at, Activity.type)
        .join(sub, (Activity.lead_id == sub.c.lead_id) & (Activity.created_at == sub.c.at))
        .where(Activity.user_id.is_not(None), Activity.type.in_(TOUCH_TYPES))
    ):
        last_act[lid] = (_aware(at), typ)
    done = dict(db.execute(select(Task.lead_id, func.max(Task.done_at))
                           .where(Task.org_id == user.org_id, Task.lead_id.in_(ids), Task.done.is_(True)).group_by(Task.lead_id)).all())

    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    out = []
    for lead in leads:
        cands = []
        if lead.id in last_act:
            cands.append(last_act[lead.id])
        if done.get(lead.id):
            cands.append((_aware(done[lead.id]), "task"))
        if lead.last_contacted_at:
            cands.append((_aware(lead.last_contacted_at), "contacted"))
        last_at, last_type = max(cands, key=lambda c: c[0]) if cands else (None, None)
        since = last_at or _aware(lead.created_at)
        if since > cutoff:
            continue
        out.append({
            "lead_id": lead.id, "name": lead.name, "phone": lead.phone, "company": lead.company, "stage": lead.stage,
            "deal_value": lead.deal_value or 0, "temperature": lead.temperature,
            "owner_id": lead.owner_id, "owner_name": names.get(lead.owner_id) if lead.owner_id else None,
            "last_activity_at": last_at, "last_activity": TYPE_LABEL.get(last_type) if last_type else None,
            "days_silent": (now - since).days, "next_followup_at": lead.next_followup_at,
            "status": "Follow-up Required",
        })
    out.sort(key=lambda r: (-r["days_silent"], -r["deal_value"]))
    return out


@router.get("")
def list_silent(db: DB, user: CurrentUser, days: int | None = None, owner_id: int | None = None):
    d = max(1, min(days or silent_days(user), 90))
    rows = find_silent(db, user, d, owner_id if is_manager(user) else None)
    by_owner: dict[int | None, dict] = {}
    for r in rows:
        o = by_owner.setdefault(r["owner_id"], {"owner_id": r["owner_id"], "owner_name": r["owner_name"] or "Unassigned", "count": 0, "value": 0.0})
        o["count"] += 1
        o["value"] += r["deal_value"]
    return {
        "days": d, "default_days": silent_days(user), "items": rows[:500],
        "summary": {"count": len(rows), "value": sum(r["deal_value"] for r in rows),
                    "oldest": rows[0]["days_silent"] if rows else 0,
                    "by_owner": sorted(by_owner.values(), key=lambda o: -o["count"])},
    }


@router.get("/count")
def count_silent(db: DB, user: CurrentUser):
    return {"count": len(find_silent(db, user, silent_days(user)))}


class SettingsIn(BaseModel):
    days: int = Field(ge=1, le=90)


@router.put("/settings")
def save_settings(body: SettingsIn, db: DB, user: Manager):
    s = dict(user.org.sla_settings or {})
    s["silent_days"] = body.days
    user.org.sla_settings = s
    db.commit()
    return {"days": body.days}


class FollowupIn(BaseModel):
    due_at: datetime
    note: str | None = Field(None, max_length=1000)
    assignee_id: int | None = None  # managers: hand it to someone else at the same time


class ReassignIn(BaseModel):
    owner_id: int
    note: str | None = Field(None, max_length=1000)


def _log(db, lead: Lead, user: User, text: str) -> None:
    db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=None, type=ActivityType.system, content=text))


def _member(db, user: User, uid: int) -> User:
    u = db.get(User, uid)
    if not u or u.org_id != user.org_id or not u.is_active:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Pick an active team member")
    return u


@router.post("/{lead_id}/followup")
def assign_followup(lead_id: int, body: FollowupIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    due = _aware(body.due_at)
    if due < utcnow() - timedelta(minutes=5):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Pick a time in the future")
    if body.assignee_id is not None and body.assignee_id != lead.owner_id:
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers can hand a lead to someone else")
        new = _member(db, user, body.assignee_id)
        _log(db, lead, user, f"Silent lead reassigned to {new.name} by {user.name}")
        lead.owner_id = new.id
    if not lead.owner_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Assign the lead to someone first")
    _set_followup(db, lead, due)
    note = (body.note or "").strip()
    _log(db, lead, user, f"Follow-up assigned by {user.name} (lead was silent)" + (f": {note}" if note else ""))
    lead.updated_at = utcnow()
    db.commit()
    return {"ok": True, "lead_id": lead.id, "owner_id": lead.owner_id, "next_followup_at": lead.next_followup_at}


@router.post("/{lead_id}/reassign")
def reassign(lead_id: int, body: ReassignIn, db: DB, user: Manager):
    lead = get_lead_or_404(db, user, lead_id)
    new = _member(db, user, body.owner_id)
    if new.id == lead.owner_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Already assigned to this person")
    old = db.get(User, lead.owner_id).name if lead.owner_id else "Unassigned"
    lead.owner_id = new.id
    open_task = db.scalar(select(Task).where(Task.lead_id == lead.id, Task.done.is_(False), Task.title.like("Follow-up%")))
    if open_task:
        open_task.assignee_id = new.id
    note = (body.note or "").strip()
    _log(db, lead, user, f"Silent lead moved from {old} to {new.name} by {user.name}" + (f": {note}" if note else ""))
    lead.updated_at = utcnow()
    db.commit()
    return {"ok": True, "lead_id": lead.id, "owner_id": new.id, "owner_name": new.name}
