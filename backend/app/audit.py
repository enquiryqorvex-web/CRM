"""Undo & Recovery: soft delete for leads, and an automatic change log.

- Soft delete: a deleted lead keeps its row (deleted_at set). Every ORM SELECT hides it automatically, so no
  page, report or count needs to know about deleted leads. Pass execution_options(include_deleted=True) to see them.
- Change log: whenever a lead is created, edited, deleted, restored or purged, one AuditLog row records who did it
  and the old/new value of each field that matters. Everything saved in one commit shares a batch id, so a bulk
  action (50 leads re-assigned, an import, a bulk delete) can be undone in one go.

The person is taken from session.info["actor_id"] (set when the request is authenticated); none = system.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import uuid4

from sqlalchemy import event, insert, inspect, select
from sqlalchemy.orm import Session, with_loader_criteria

from app.core.database import utcnow
from app.models import AuditLog, Lead, Task, User

AUDIT_FIELDS = (
    "name", "phone", "email", "company", "city", "source", "stage", "deal_value", "requirement", "budget",
    "temperature", "lost_reason", "tags", "custom_fields", "owner_id", "next_followup_at", "expected_close_on",
)
DATETIME_FIELDS = {"next_followup_at"}


def jsonable(v):
    if isinstance(v, datetime):  # always UTC, so values compare equal however they were typed in
        return (v if v.tzinfo else v.replace(tzinfo=UTC)).astimezone(UTC).isoformat()
    if isinstance(v, date):
        return v.isoformat()
    return v


def parse(field: str, v):
    if field in DATETIME_FIELDS and isinstance(v, str):
        return datetime.fromisoformat(v)
    if field == "expected_close_on" and isinstance(v, str):
        return date.fromisoformat(v)
    return v


def _empty(v) -> bool:
    return v is None or v == "" or v == [] or v == {}


# ---------------------------------------------------------------- hide deleted leads everywhere
@event.listens_for(Session, "do_orm_execute")
def _hide_deleted(state):
    if state.is_select and not state.is_column_load and not state.execution_options.get("include_deleted", False):
        state.statement = state.statement.options(
            with_loader_criteria(Lead, lambda cls: cls.deleted_at.is_(None), include_aliases=True)
        )


def with_deleted(stmt):
    return stmt.execution_options(include_deleted=True)


# ---------------------------------------------------------------- record changes
def batch_of(session: Session) -> str:
    return session.info.setdefault("audit_batch", uuid4().hex)


@event.listens_for(Session, "after_flush")
def _record(session: Session, _ctx) -> None:
    rows: list[dict] = []
    extra: dict = session.info.get("audit_extra", {})

    def row(lead: Lead, action: str, changes: dict) -> None:
        if lead.id in extra:
            changes = {**changes, **extra.pop(lead.id)}
        rows.append({
            "org_id": lead.org_id, "entity": "lead", "entity_id": lead.id, "entity_name": (lead.name or "")[:200],
            "user_id": session.info.get("actor_id"), "action": action, "changes": changes, "batch": batch_of(session),
            "source": session.info.get("audit_source", "app"), "created_at": utcnow(),
        })

    for obj in session.new:
        if isinstance(obj, Lead):
            row(obj, "create", {f: [None, jsonable(getattr(obj, f))] for f in AUDIT_FIELDS if not _empty(getattr(obj, f))})
    for obj in session.dirty:
        if not isinstance(obj, Lead):
            continue
        ins = inspect(obj)
        changes = {}
        for f in AUDIT_FIELDS:
            h = ins.attrs[f].history
            if h.has_changes():
                old, new = jsonable(h.deleted[0] if h.deleted else None), jsonable(h.added[0] if h.added else None)
                if old != new and not (_empty(old) and _empty(new)):
                    changes[f] = [old, new]
        action = "update"
        dh = ins.attrs.deleted_at.history
        if dh.has_changes():
            was, now = (dh.deleted[0] if dh.deleted else None), (dh.added[0] if dh.added else None)
            if was is None and now is not None:
                action = "delete"
            elif was is not None and now is None:
                action = "restore"
        if action == "update" and not changes:
            continue
        row(obj, action, changes)
    for obj in session.deleted:
        if isinstance(obj, Lead):
            row(obj, "purge", {})
    if rows:
        session.connection().execute(insert(AuditLog.__table__), rows)


@event.listens_for(Session, "after_commit")
@event.listens_for(Session, "after_rollback")
def _new_batch(session: Session) -> None:
    session.info.pop("audit_batch", None)
    session.info.pop("audit_extra", None)


# ---------------------------------------------------------------- delete / restore
def soft_delete(db: Session, lead: Lead, user: User | None) -> None:
    """Move a lead to the Recovery Center. Its open tasks are closed (and reopened on restore)."""
    if lead.deleted_at:
        return
    now = utcnow()
    tasks = db.scalars(select(Task).where(Task.lead_id == lead.id, Task.done.is_(False))).all()
    for t in tasks:
        t.done, t.done_at = True, now
    db.info.setdefault("audit_extra", {})[lead.id] = {"_tasks": [t.id for t in tasks]}
    lead.deleted_at = now
    lead.deleted_by_id = user.id if user else None


def restore(db: Session, lead: Lead) -> str | None:
    """Bring a deleted lead back. Returns why not, if it can't be."""
    if not lead.deleted_at:
        return None
    if lead.phone and db.scalar(select(Lead.id).where(Lead.org_id == lead.org_id, Lead.phone == lead.phone, Lead.id != lead.id)):
        return "Another lead now has this phone number"
    last = db.scalar(select(AuditLog).where(AuditLog.org_id == lead.org_id, AuditLog.entity_id == lead.id, AuditLog.action == "delete")
                     .order_by(AuditLog.id.desc()))
    for tid in (last.changes or {}).get("_tasks", []) if last else []:
        t = db.get(Task, tid)
        if t and t.lead_id == lead.id and t.done:
            t.done, t.done_at = False, None
    lead.deleted_at = None
    lead.deleted_by_id = None
    return None


def any_lead(db: Session, org_id: int, lead_id: int) -> Lead | None:
    return db.scalar(with_deleted(select(Lead).where(Lead.org_id == org_id, Lead.id == lead_id)))
