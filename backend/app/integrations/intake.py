"""Turn a lead from any source into a CRM lead. Shared by every integration.

capture() is safe to call twice for the same enquiry: the (integration, external_id) pair is recorded
first, so a re-delivery (webhook retry, overlapping pull) is just reported as "duplicate".
A person we already have (same phone or email) is not duplicated: their lead gets a timeline note.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.integration_models import Integration, IntegrationEvent
from app.models import Activity, ActivityType, Lead, Role, Stage, User
from app.services import compute_score, normalize_phone

LABEL = {"justdial": "JustDial", "indiamart": "IndiaMART", "google_sheets": "Google Sheets", "meta": "Meta Lead Ads", "shopify": "Shopify"}


class PullError(Exception):
    """A pull-based source refused or failed, in words for the manager. status = HTTP status for "Sync now"."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


@dataclass
class Incoming:
    external_id: str | None
    name: str | None = None
    phone: str | None = None
    email: str | None = None
    company: str | None = None
    city: str | None = None
    requirement: str | None = None
    budget: str | None = None
    details: dict[str, str] = field(default_factory=dict)  # everything else worth keeping, shown on the timeline
    tags: list[str] = field(default_factory=list)  # extra tags for this lead (e.g. "abandoned-cart")
    raw: dict | None = None


@dataclass
class Result:
    status: str  # created | matched | duplicate | skipped | failed
    lead_id: int | None = None
    event_id: int | None = None
    error: str | None = None


def _s(v, n: int) -> str | None:
    v = ("" if v is None else str(v)).strip()
    return v[:n] or None


def fallback_id(raw: dict) -> str:
    """No id from the source: the same payload gives the same id, so an identical retry is still caught."""
    return "h:" + hashlib.sha256(json.dumps(raw, sort_keys=True, default=str).encode()).hexdigest()[:40]


def _trim(raw: dict | None) -> dict | None:
    if raw is None:
        return None
    text = json.dumps(raw, default=str)
    return raw if len(text) <= 8000 else {"_truncated": text[:8000]}


def next_owner(db: Session, integ: Integration) -> int | None:
    if integ.assign_mode == "unassigned":
        return None
    if integ.assign_mode == "owner":
        u = db.get(User, integ.owner_id) if integ.owner_id else None
        return u.id if u and u.is_active and u.org_id == integ.org_id else None
    q = select(User.id).where(User.org_id == integ.org_id, User.is_active.is_(True))
    q = q.where(User.id.in_(integ.assign_user_ids)) if integ.assign_user_ids else q.where(User.role == Role.rep)
    ids = list(db.scalars(q.order_by(User.id)))
    if not ids:
        return None
    after = [i for i in ids if integ.rr_last_user_id is not None and i > integ.rr_last_user_id]
    pick = after[0] if after else ids[0]
    integ.rr_last_user_id = pick
    return pick


def _find_existing(db: Session, org_id: int, phone: str | None, email: str | None) -> Lead | None:
    conds = []
    if phone:
        conds.append(Lead.phone == phone)
    if email:
        conds.append(func.lower(Lead.email) == email)
    if not conds:
        return None
    return db.scalar(select(Lead).where(Lead.org_id == org_id, or_(*conds)).order_by(Lead.created_at.desc()))


def _detail_text(inc: Incoming) -> str:
    bits = [f"{k}: {v}" for k, v in (("Requirement", inc.requirement), ("City", inc.city), ("Company", inc.company), ("Budget", inc.budget)) if v]
    bits += [f"{k}: {v}" for k, v in inc.details.items() if v not in (None, "")]
    return " · ".join(bits)[:1500]


def capture(db: Session, integ: Integration, inc: Incoming, *, test: bool = False) -> Result:
    """Record and apply one incoming lead. Commits nothing; the caller commits."""
    label = LABEL.get(integ.provider, integ.provider)
    ext = _s(inc.external_id, 200) or fallback_id(inc.raw or inc.__dict__)
    phone = normalize_phone(inc.phone) if inc.phone else None
    email = (inc.email or "").strip().lower() or None
    if email and ("@" not in email or len(email) > 255):
        email = None
    name = _s(inc.name, 200) or phone or email
    summary = " · ".join(x for x in (name, phone or _s(inc.phone, 30), inc.requirement and inc.requirement[:60]) if x)[:300]

    ev = IntegrationEvent(org_id=integ.org_id, integration_id=integ.id, external_id=ext, status="skipped", summary=summary,
                          payload=_trim(inc.raw), test=test)
    try:
        with db.begin_nested():
            db.add(ev)
            db.flush()
    except IntegrityError:
        return Result("duplicate")
    integ.last_event_at = utcnow()

    if not integ.enabled:
        ev.error = "Paused: this source was switched off when the lead arrived"
        return Result("skipped", event_id=ev.id, error=ev.error)
    if not (phone or email):
        ev.status, ev.error = "failed", f"No usable phone or email (phone: {inc.phone or 'none'})"
        return Result("failed", event_id=ev.id, error=ev.error)

    details = _detail_text(inc)
    existing = _find_existing(db, integ.org_id, phone, email)
    if existing:
        ev.status, ev.lead_id = "matched", existing.id
        db.add(Activity(org_id=integ.org_id, lead_id=existing.id, type=ActivityType.system,
                        content=f"New enquiry again via {label}" + (f" — {details}" if details else "")))
        if not existing.email and email:
            existing.email = email
        if not existing.phone and phone:
            existing.phone = phone
        if inc.tags:
            existing.tags = list(dict.fromkeys([*(existing.tags or []), *inc.tags]))
        if not existing.owner_id:
            existing.owner_id = next_owner(db, integ)
        if existing.stage == Stage.lost:  # they came back: give it another go
            existing.stage = Stage.new
            db.add(Activity(org_id=integ.org_id, lead_id=existing.id, type=ActivityType.stage_change, content=f"Lost → New (enquired again via {label})"))
        existing.updated_at = utcnow()
        return Result("matched", lead_id=existing.id, event_id=ev.id)

    lead = Lead(
        org_id=integ.org_id, owner_id=next_owner(db, integ), name=name, phone=phone, email=email,
        company=_s(inc.company, 200), city=_s(inc.city, 100), source=label, requirement=_s(inc.requirement, 2000),
        budget=_s(inc.budget, 100), tags=list(dict.fromkeys([*(integ.tags or []), *inc.tags, *(["test"] if test else [])])), stage=Stage.new,
    )
    db.add(lead)
    db.flush()
    db.add(Activity(org_id=integ.org_id, lead_id=lead.id, type=ActivityType.system,
                    content=f"Lead captured from {label}" + (f" ({integ.name})" if integ.name and integ.name != label else "") + (f" — {details}" if details else "")))
    lead.score = compute_score(lead)
    ev.status, ev.lead_id = "created", lead.id
    integ.leads_created = (integ.leads_created or 0) + 1
    return Result("created", lead_id=lead.id, event_id=ev.id)
