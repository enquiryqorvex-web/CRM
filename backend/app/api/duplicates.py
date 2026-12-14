"""Duplicate Prevention Lock: live check while typing, the attempt history, and manager approval.

Flow: a rep adds a lead whose phone/email exists -> blocked (409) and logged. The rep can ask a manager to approve it
anyway; the manager approves (the lead is created as typed) or rejects. Managers can also override on the spot with a
reason. Every attempt stays in the history.
"""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select

from app.api.leads import _create
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, is_manager
from app.duplicates import find_matches
from app.models import Activity, ActivityType, DuplicateAttempt, User
from app.schemas import LeadCreate
from app.services import normalize_phone

router = APIRouter(prefix="/api/duplicates", tags=["duplicates"])


class CheckIn(BaseModel):
    name: str | None = Field(None, max_length=200)
    phone: str | None = Field(None, max_length=30)
    email: EmailStr | None = None
    exclude_id: int | None = None


@router.post("/check")
def check(body: CheckIn, db: DB, user: CurrentUser):
    """Called as the user types. Never logs anything: only saving does."""
    phone = normalize_phone(body.phone) if body.phone else None
    matches = find_matches(db, user, name=body.name, phone=phone, email=body.email, exclude_id=body.exclude_id)
    return {"blocked": any(m["hard"] for m in matches), "matches": matches}


def _out(a: DuplicateAttempt, names: dict[int, str], me: User) -> dict:
    return {
        "id": a.id, "status": a.status, "source": a.source, "created_at": a.created_at,
        "user_id": a.user_id, "user_name": names.get(a.user_id, "System") if a.user_id else "System",
        "name": a.name, "phone": a.phone, "email": a.email, "matches": a.matches or [], "note": a.note,
        "decided_by_name": names.get(a.decided_by_id) if a.decided_by_id else None, "decided_at": a.decided_at,
        "decision_note": a.decision_note, "lead_id": a.lead_id,
        "can_request": a.status == "blocked" and a.source == "manual" and a.user_id == me.id and bool(a.payload),
        "can_decide": a.status == "pending" and is_manager(me),
    }


def _scope(user: User):
    q = select(DuplicateAttempt).where(DuplicateAttempt.org_id == user.org_id)
    return q if is_manager(user) else q.where(DuplicateAttempt.user_id == user.id)


@router.get("")
def attempts(db: DB, user: CurrentUser, status_: str | None = Query(None, alias="status"), source: str | None = None,
             user_id: int | None = None, days: int = Query(30, ge=1, le=365)):
    q = _scope(user).where(DuplicateAttempt.created_at >= utcnow() - timedelta(days=days))
    if status_:
        q = q.where(DuplicateAttempt.status == status_)
    if source:
        q = q.where(DuplicateAttempt.source == source)
    if user_id is not None and is_manager(user):
        q = q.where(DuplicateAttempt.user_id == user_id)
    rows = db.scalars(q.order_by(DuplicateAttempt.id.desc()).limit(500)).all()
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    return [_out(a, names, user) for a in rows]


@router.get("/stats")
def stats(db: DB, user: CurrentUser, days: int = Query(30, ge=1, le=365)):
    since = utcnow() - timedelta(days=days)
    rows = db.execute(_scope(user).with_only_columns(DuplicateAttempt.status, func.count())
                      .where(DuplicateAttempt.created_at >= since).group_by(DuplicateAttempt.status)).all()
    by = dict(rows)
    pending = db.scalar(_scope(user).with_only_columns(func.count()).where(DuplicateAttempt.status == "pending")) or 0
    top = []
    if is_manager(user):
        names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
        for uid, n in db.execute(select(DuplicateAttempt.user_id, func.count()).where(
                DuplicateAttempt.org_id == user.org_id, DuplicateAttempt.created_at >= since, DuplicateAttempt.source != "import")
                .group_by(DuplicateAttempt.user_id).order_by(func.count().desc()).limit(5)):
            top.append({"user_id": uid, "user_name": names.get(uid, "System") if uid else "System", "count": n})
    return {"days": days, "total": sum(by.values()), "by_status": by, "pending": pending, "top_users": top}


def _get(db, user: User, attempt_id: int) -> DuplicateAttempt:
    a = db.get(DuplicateAttempt, attempt_id)
    if not a or a.org_id != user.org_id or (not is_manager(user) and a.user_id != user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return a


class NoteIn(BaseModel):
    note: str | None = Field(None, max_length=500)


@router.post("/{attempt_id}/request")
def request_approval(attempt_id: int, body: NoteIn, db: DB, user: CurrentUser):
    a = _get(db, user, attempt_id)
    if a.user_id != user.id or a.status != "blocked" or a.source != "manual" or not a.payload:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This can't be sent for approval")
    a.status, a.note = "pending", (body.note or "").strip() or None
    db.commit()
    return {"ok": True, "status": a.status}


@router.post("/{attempt_id}/approve")
def approve(attempt_id: int, body: NoteIn, db: DB, user: Manager):
    a = _get(db, user, attempt_id)
    if a.status != "pending":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only a pending request can be approved")
    data = LeadCreate(**a.payload)
    requester = db.get(User, a.user_id) if a.user_id else None
    lead = _create(db, user, data, normalize_phone(data.phone) if data.phone else None)
    note = (body.note or "").strip()
    db.add(Activity(org_id=user.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.system,
                    content=f"Added after duplicate approval by {user.name}" + (f" (asked by {requester.name})" if requester else "") + (f": {note}" if note else "")))
    a.status, a.decided_by_id, a.decided_at, a.decision_note, a.lead_id = "approved", user.id, utcnow(), note or None, lead.id
    db.commit()
    return {"ok": True, "status": a.status, "lead_id": lead.id}


@router.post("/{attempt_id}/reject")
def reject(attempt_id: int, body: NoteIn, db: DB, user: Manager):
    a = _get(db, user, attempt_id)
    if a.status != "pending":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only a pending request can be rejected")
    a.status, a.decided_by_id, a.decided_at, a.decision_note = "rejected", user.id, utcnow(), (body.note or "").strip() or None
    db.commit()
    return {"ok": True, "status": a.status}
