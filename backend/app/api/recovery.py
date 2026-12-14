"""Undo & Recovery Center: deleted leads (restore / delete forever) and the change log (undo one change or a whole batch).

Managers only. "Delete forever" is admin only. Undo never overwrites newer work: a field that has been changed again
since is left alone and reported back.
"""

from __future__ import annotations

from collections import Counter
from datetime import timedelta

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from app.api.leads import STAGE_LABEL, _set_followup, hard_delete
from app.audit import AUDIT_FIELDS, any_lead, jsonable, parse, restore, soft_delete, with_deleted
from app.core.database import utcnow
from app.deps import DB, Manager
from app.models import Activity, ActivityType, AuditLog, Lead, Role, User
from app.services import compute_score

router = APIRouter(prefix="/api/recovery", tags=["recovery"])

ACTION_VERB = {"create": "added", "update": "edited", "delete": "deleted", "restore": "restored", "purge": "deleted forever"}


def _names(db, org_id: int) -> dict[int, str]:
    return dict(db.execute(select(User.id, User.name).where(User.org_id == org_id)).all())


# ---------------------------------------------------------------- recycle bin
@router.get("/bin")
def recycle_bin(db: DB, user: Manager, q: str | None = None, deleted_by: int | None = None):
    stmt = select(Lead).where(Lead.org_id == user.org_id, Lead.deleted_at.is_not(None))
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(Lead.name.ilike(like), Lead.phone.ilike(like), Lead.company.ilike(like), Lead.email.ilike(like)))
    if deleted_by is not None:
        stmt = stmt.where(Lead.deleted_by_id == deleted_by)
    leads = db.scalars(with_deleted(stmt.order_by(Lead.deleted_at.desc()).limit(1000))).all()
    names = _names(db, user.org_id)
    batch_of: dict[int, str] = {}
    if leads:
        for lid, b in db.execute(select(AuditLog.entity_id, AuditLog.batch).where(
                AuditLog.org_id == user.org_id, AuditLog.action == "delete", AuditLog.entity_id.in_([lead.id for lead in leads])).order_by(AuditLog.id)):
            batch_of[lid] = b
    items = [{
        "id": lead.id, "name": lead.name, "phone": lead.phone, "company": lead.company, "stage": lead.stage,
        "deal_value": lead.deal_value or 0, "owner_name": names.get(lead.owner_id) if lead.owner_id else None,
        "deleted_at": lead.deleted_at, "deleted_by_id": lead.deleted_by_id,
        "deleted_by_name": names.get(lead.deleted_by_id, "System") if lead.deleted_by_id else "System",
        "batch": batch_of.get(lead.id),
    } for lead in leads]
    # Many leads deleted together (one bulk action): offer to bring them all back at once.
    groups: dict[str, dict] = {}
    for it in items:
        if it["batch"]:
            g = groups.setdefault(it["batch"], {"batch": it["batch"], "count": 0, "deleted_by_name": it["deleted_by_name"], "deleted_at": it["deleted_at"]})
            g["count"] += 1
    return {"items": items, "groups": sorted((g for g in groups.values() if g["count"] > 1), key=lambda g: g["deleted_at"], reverse=True)}


class IdsIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=1000)


@router.post("/restore")
def restore_leads(body: IdsIn, db: DB, user: Manager):
    db.info["audit_source"] = "recovery"
    restored, skipped = 0, []
    for lid in dict.fromkeys(body.ids):
        lead = any_lead(db, user.org_id, lid)
        if not lead or not lead.deleted_at:
            continue
        if why := restore(db, lead):
            skipped.append({"id": lid, "name": lead.name, "reason": why})
            continue
        # The delete that put it in the bin now counts as undone in the change history.
        for e in db.scalars(select(AuditLog).where(AuditLog.org_id == user.org_id, AuditLog.entity_id == lid,
                                                   AuditLog.action == "delete", AuditLog.undone_at.is_(None))):
            e.undone_at, e.undone_by_id = utcnow(), user.id
        db.flush()  # so the next lead's phone check sees this one
        restored += 1
    db.commit()
    return {"restored": restored, "skipped": skipped}


@router.post("/purge")
def purge(body: IdsIn, db: DB, user: Manager):
    if user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an admin can delete leads forever")
    db.info["audit_source"] = "recovery"
    n = 0
    for lid in dict.fromkeys(body.ids):
        lead = any_lead(db, user.org_id, lid)
        if lead and lead.deleted_at:  # only from the bin: a live lead must be deleted first
            hard_delete(db, lead)
            n += 1
    db.commit()
    return {"purged": n}


# ---------------------------------------------------------------- change log
def _entry(e: AuditLog) -> dict:
    return {
        "id": e.id, "lead_id": e.entity_id, "lead_name": e.entity_name, "action": e.action,
        "changes": {k: v for k, v in (e.changes or {}).items() if not k.startswith("_")},
        "at": e.created_at, "undone_at": e.undone_at,
    }


@router.get("/history")
def history(db: DB, user: Manager, lead_id: int | None = None, user_id: int | None = None, action: str | None = None,
            days: int = Query(30, ge=1, le=365)):
    stmt = select(AuditLog).where(AuditLog.org_id == user.org_id, AuditLog.created_at >= utcnow() - timedelta(days=days))
    if lead_id is not None:
        stmt = stmt.where(AuditLog.entity_id == lead_id)
    if user_id is not None:
        stmt = stmt.where(AuditLog.user_id.is_(None)) if user_id == 0 else stmt.where(AuditLog.user_id == user_id)  # 0 = system
    if action:
        stmt = stmt.where(AuditLog.action == action)
    rows = db.scalars(stmt.order_by(AuditLog.id.desc()).limit(3000)).all()
    names = _names(db, user.org_id)
    batches: dict[str, dict] = {}
    for e in rows:
        b = batches.get(e.batch)
        if not b:
            if len(batches) >= 100:
                continue
            b = batches[e.batch] = {"batch": e.batch, "user_id": e.user_id, "user_name": names.get(e.user_id, "System") if e.user_id else "System",
                                    "source": e.source, "at": e.created_at, "entries": [], "_actions": Counter(), "_fields": Counter()}
        b["entries"].append(_entry(e))
        b["_actions"][e.action] += 1
        b["_fields"].update(k for k in (e.changes or {}) if not k.startswith("_") and e.action == "update")
    out = []
    for b in batches.values():
        acts, fields = b.pop("_actions"), b.pop("_fields")
        n = len(b["entries"])
        parts = [f"{ACTION_VERB[a]} {c} lead{'s' if c > 1 else ''}" for a, c in acts.most_common()]
        b["summary"] = ", ".join(parts) + (f" ({', '.join(f.replace('_id', '').replace('_', ' ') for f, _ in fields.most_common(3))})" if fields else "")
        b["count"] = n
        b["undone"] = all(x["undone_at"] for x in b["entries"])
        b["undoable"] = any(not x["undone_at"] and x["action"] != "purge" for x in b["entries"])
        b["entries"] = b["entries"][:200]
        out.append(b)
    return {"batches": out, "users": {str(k): v for k, v in names.items()}}


class UndoIn(BaseModel):
    batch: str | None = Field(None, max_length=32)
    entry_id: int | None = None


def _undo(db, e: AuditLog, user: User) -> list[str]:
    """Reverse one change. Returns what couldn't be reversed."""
    lead = any_lead(db, user.org_id, e.entity_id)
    if lead is None:
        return ["the lead was deleted forever"]
    problems: list[str] = []
    if e.action in ("create", "restore"):
        soft_delete(db, lead, user)
    elif e.action == "delete":
        if why := restore(db, lead):
            return [why]
    elif e.action == "update":
        if lead.deleted_at:
            return ["the lead is in the bin; restore it first"]
        for f, (old, new) in (e.changes or {}).items():
            if f.startswith("_") or f not in AUDIT_FIELDS:
                continue
            if jsonable(getattr(lead, f)) != new:
                problems.append(f"{f.replace('_id', '').replace('_', ' ')} was changed again later")
                continue
            if f == "owner_id" and old is not None and not db.scalar(select(User.id).where(User.id == old, User.org_id == user.org_id)):
                problems.append("the old owner no longer exists")
                continue
            if f == "next_followup_at":
                _set_followup(db, lead, parse(f, old))
            elif f == "stage":
                db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.stage_change,
                                content=f"Stage: {STAGE_LABEL.get(new, new)} → {STAGE_LABEL.get(old, old)} (undo)"))
                lead.stage = old
            else:
                setattr(lead, f, parse(f, old))
        lead.score = compute_score(lead)
        lead.updated_at = utcnow()
    else:
        return ["can't undo this"]
    e.undone_at, e.undone_by_id = utcnow(), user.id
    return problems


@router.post("/undo")
def undo(body: UndoIn, db: DB, user: Manager):
    if bool(body.batch) == bool(body.entry_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a batch or one change")
    stmt = select(AuditLog).where(AuditLog.org_id == user.org_id, AuditLog.undone_at.is_(None), AuditLog.action != "purge")
    stmt = stmt.where(AuditLog.batch == body.batch) if body.batch else stmt.where(AuditLog.id == body.entry_id)
    entries = db.scalars(stmt.order_by(AuditLog.id.desc())).all()
    if not entries:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Nothing left to undo here")
    db.info["audit_source"] = "undo"
    undone, problems = 0, []
    for e in entries:
        p = _undo(db, e, user)
        db.flush()
        if e.undone_at:
            undone += 1
        problems += [{"lead_id": e.entity_id, "name": e.entity_name, "reason": r} for r in p]
    db.commit()
    return {"undone": undone, "problems": problems}
