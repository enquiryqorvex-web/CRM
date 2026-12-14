"""Duplicate Prevention Lock: find existing leads that match a new one.

Hard match (blocks): same phone (normalised) or same email (any case).
Soft match (warns only): same name, when the name is at least 3 letters.
Leads sitting in the Recovery Center are reported (in_bin) but never block: they're hidden, so offer to restore.
"""

from __future__ import annotations

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.audit import with_deleted
from app.deps import is_manager
from app.models import DuplicateAttempt, Lead, User

HARD = ("phone", "email")


def find_matches(db: Session, user: User, *, name: str | None, phone: str | None, email: str | None,
                 exclude_id: int | None = None, limit: int = 8) -> list[dict]:
    name_n = " ".join((name or "").lower().split())
    email_n = (email or "").strip().lower()
    conds = []
    if phone:
        conds.append(Lead.phone == phone)
    if email_n:
        conds.append(func.lower(Lead.email) == email_n)
    if len(name_n) >= 3:
        conds.append(func.lower(func.trim(Lead.name)) == name_n)
    if not conds:
        return []
    q = select(Lead).where(Lead.org_id == user.org_id, or_(*conds))
    if exclude_id:
        q = q.where(Lead.id != exclude_id)
    leads = db.scalars(with_deleted(q.order_by(Lead.deleted_at.is_not(None), Lead.id).limit(limit * 3))).all()
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    out = []
    for lead in leads:
        match = []
        if phone and lead.phone == phone:
            match.append("phone")
        if email_n and (lead.email or "").lower() == email_n:
            match.append("email")
        if len(name_n) >= 3 and " ".join(lead.name.lower().split()) == name_n:
            match.append("name")
        if not match:
            continue
        in_bin = lead.deleted_at is not None
        out.append({
            "id": lead.id, "name": lead.name, "stage": lead.stage, "company": lead.company,
            "owner_id": lead.owner_id, "owner_name": names.get(lead.owner_id) if lead.owner_id else None,
            "created_at": lead.created_at, "match": match, "in_bin": in_bin,
            "hard": (not in_bin) and any(m in HARD for m in match),
            "can_open": (not in_bin) and (is_manager(user) or lead.owner_id == user.id),
        })
    out.sort(key=lambda m: (not m["hard"], m["in_bin"], -len(m["match"])))
    return out[:limit]


def snapshot(matches: list[dict]) -> list[dict]:
    """What we keep in the attempt history (no datetimes, only what's needed to show it)."""
    return [{k: m[k] for k in ("id", "name", "owner_id", "owner_name", "match")} for m in matches if m["hard"]]


def log_attempt(db: Session, user: User | None, org_id: int, *, source: str, name: str | None, phone: str | None,
                email: str | None, matches: list[dict], status: str = "blocked", payload: dict | None = None,
                note: str | None = None, lead_id: int | None = None) -> DuplicateAttempt:
    a = DuplicateAttempt(org_id=org_id, user_id=user.id if user else None, source=source, name=(name or "")[:200] or None,
                         phone=phone, email=email, payload=payload, matches=snapshot(matches), status=status, note=note, lead_id=lead_id)
    db.add(a)
    return a
