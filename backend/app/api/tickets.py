"""Support tickets & requests.

Anyone in a company can raise a ticket. Managers/admins of that company see and handle all of
them; a rep sees only tickets they raised or that are assigned to them. The Qorvex platform owner
sees every company's tickets from the owner portal (second router below).

Rules (kept deliberately simple):
- Managers can change status, priority and assignee. The assignee can change status.
- The person who raised it can only close it, or reopen it.
- Assigning an open ticket moves it to "in progress". Replying on a resolved ticket as the
  person who raised it reopens it.
- Internal notes are written and seen only by staff (managers, the assignee, the platform owner).
- Every ticket gets a due time from its priority (SLA_HOURS); past that while still active = overdue.
- Files (screenshots, logs, documents) can be attached by anyone who can reply. Up to 10 MB each,
  20 per ticket, only common safe types. The uploader or a manager can remove one.
- Once resolved/closed, the person who raised it can rate the fix 1-5 with a comment. Reopening
  clears the rating, so it's always about the latest fix.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.api.owner import Owner
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager
from app.models import Organization, PlatformOwner, User
from app.ticket_models import (
    ACTIVE_STATUSES,
    CATEGORIES,
    SLA_HOURS,
    Ticket,
    TicketAttachment,
    TicketPriority,
    TicketReply,
    TicketStatus,
    TicketType,
    due_for,
)

router = APIRouter(prefix="/api/tickets", tags=["tickets"])
owner_router = APIRouter(prefix="/api/owner/tickets", tags=["owner"])

TypeLit = Literal["support", "request"]
StatusLit = Literal["open", "in_progress", "resolved", "closed"]
PriorityLit = Literal["low", "medium", "high", "urgent"]

MAX_FILE_MB = 10
MAX_FILES = 20
# Extension -> type we serve it as. Decided here, never from what the browser claims.
FILE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
    ".pdf": "application/pdf", ".txt": "text/plain", ".log": "text/plain", ".csv": "text/csv",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".zip": "application/zip", ".mp4": "video/mp4", ".webm": "video/webm",
}


# ---------------------------------------------------------------- schemas
class Person(BaseModel):
    id: int
    name: str


class TicketIn(BaseModel):
    type: TypeLit = "support"
    category: str = "general"
    subject: str = Field(min_length=3, max_length=200)
    description: str = Field(min_length=1, max_length=5000)
    priority: PriorityLit = "medium"
    lead_id: int | None = None

    @field_validator("subject", "description")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("This field is required")
        return v


class TicketPatch(BaseModel):
    status: StatusLit | None = None
    priority: PriorityLit | None = None
    assignee_id: int | None = None
    unassign: bool = False  # assignee_id=None alone means "no change"


class ReplyIn(BaseModel):
    message: str = Field(min_length=1, max_length=5000)
    is_internal: bool = False


class FeedbackIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(default=None, max_length=1000)


class AttachmentOut(BaseModel):
    id: int
    filename: str
    content_type: str
    size: int
    uploaded_by: str
    from_support: bool
    mine: bool
    can_delete: bool
    created_at: datetime


class ReplyOut(BaseModel):
    id: int
    author: str
    from_support: bool  # written by the Qorvex team (platform owner)
    mine: bool
    message: str
    is_internal: bool
    created_at: datetime


class TicketOut(BaseModel):
    id: int
    number: int
    type: str
    category: str
    category_label: str
    subject: str
    description: str
    priority: str
    status: str
    created_by: Person | None
    assignee: Person | None
    lead: Person | None
    due_at: datetime
    overdue: bool
    resolved_at: datetime | None
    created_at: datetime
    updated_at: datetime
    reply_count: int
    attachment_count: int
    rating: int | None
    feedback: str | None
    rated_at: datetime | None
    org_id: int
    org_name: str | None = None


class Allowed(BaseModel):
    statuses: list[str]  # statuses this viewer may move the ticket to
    manage: bool  # can change priority / assignee
    internal: bool  # can read & write internal notes
    attach: bool  # can add files
    rate: bool  # can leave feedback (the person who raised it, once resolved/closed)


class TicketDetail(TicketOut):
    replies: list[ReplyOut]
    attachments: list[AttachmentOut]
    allowed: Allowed


class TicketStats(BaseModel):
    open: int
    in_progress: int
    resolved: int
    closed: int
    overdue: int
    attention: int  # sidebar badge: new tickets for managers, my active assigned ones for reps
    rated: int  # tickets with feedback
    avg_rating: float | None


# ---------------------------------------------------------------- helpers
def _label(type_: str, category: str) -> str:
    return dict(CATEGORIES.get(type_, [])).get(category, category.replace("_", " ").title())


def _overdue(t: Ticket, now: datetime | None = None) -> bool:
    return t.status in ACTIVE_STATUSES and t.due_at < (now or utcnow())


def _person(u) -> Person | None:
    return Person(id=u.id, name=u.name) if u else None


def _visible_replies(t: Ticket, internal: bool) -> list[TicketReply]:
    return [r for r in t.replies if internal or not r.is_internal]


def ticket_out(t: Ticket, *, internal: bool, org_name: str | None = None) -> TicketOut:
    return TicketOut(
        id=t.id,
        number=t.number,
        type=t.type,
        category=t.category,
        category_label=_label(t.type, t.category),
        subject=t.subject,
        description=t.description,
        priority=t.priority,
        status=t.status,
        created_by=_person(t.created_by),
        assignee=_person(t.assignee),
        lead=_person(t.lead),
        due_at=t.due_at,
        overdue=_overdue(t),
        resolved_at=t.resolved_at,
        created_at=t.created_at,
        updated_at=t.updated_at,
        reply_count=len(_visible_replies(t, internal)),
        attachment_count=len(t.attachments),
        rating=t.rating,
        feedback=t.feedback,
        rated_at=t.rated_at,
        org_id=t.org_id,
        org_name=org_name,
    )


def _reply_out(r: TicketReply, *, me_user: int | None = None, me_owner: int | None = None) -> ReplyOut:
    if r.owner_id or r.owner:
        author = f"{r.owner.name} · Qorvex support" if r.owner else "Qorvex support"
    else:
        author = r.user.name if r.user else "Deleted user"
    return ReplyOut(
        id=r.id,
        author=author,
        from_support=r.owner_id is not None,
        mine=(me_user is not None and r.user_id == me_user) or (me_owner is not None and r.owner_id == me_owner),
        message=r.message,
        is_internal=r.is_internal,
        created_at=r.created_at,
    )


def _attachment_out(a: TicketAttachment, *, me_user: int | None = None, me_owner: int | None = None,
                    manager: bool = False) -> AttachmentOut:
    if a.owner_id or a.owner:
        who = f"{a.owner.name} · Qorvex support" if a.owner else "Qorvex support"
    else:
        who = a.user.name if a.user else "Deleted user"
    mine = (me_user is not None and a.user_id == me_user) or (me_owner is not None and a.owner_id == me_owner)
    return AttachmentOut(
        id=a.id, filename=a.filename, content_type=a.content_type, size=a.size, uploaded_by=who,
        from_support=a.owner_id is not None, mine=mine, can_delete=mine or manager or me_owner is not None,
        created_at=a.created_at,
    )


def _is_staff(user: User, t: Ticket) -> bool:
    return is_manager(user) or t.assignee_id == user.id


def _allowed_statuses(user: User, t: Ticket) -> list[str]:
    if _is_staff(user, t):
        return [s.value for s in TicketStatus]
    if t.created_by_id == user.id:
        # The person who raised it can close it, or reopen it.
        return [TicketStatus.open, TicketStatus.closed] if t.status != TicketStatus.closed else [TicketStatus.open]
    return []


def _set_status(t: Ticket, new: str) -> None:
    t.status = new
    if new in (TicketStatus.resolved, TicketStatus.closed):
        t.resolved_at = t.resolved_at or utcnow()
    else:
        t.resolved_at = None
        t.rating = t.feedback = t.rated_at = None  # reopened: the old rating no longer applies
    if new == TicketStatus.open and t.due_at < utcnow():
        # Reopened: give the team a fresh SLA window instead of showing it overdue at once.
        t.due_at = due_for(t.priority, utcnow())


def _load(db: Session, ticket_id: int) -> Ticket | None:
    return db.scalar(
        select(Ticket)
        .where(Ticket.id == ticket_id)
        .options(
            selectinload(Ticket.replies).selectinload(TicketReply.user),
            selectinload(Ticket.replies).selectinload(TicketReply.owner),
            selectinload(Ticket.attachments).selectinload(TicketAttachment.user),
            selectinload(Ticket.attachments).selectinload(TicketAttachment.owner),
            selectinload(Ticket.created_by),
            selectinload(Ticket.assignee),
            selectinload(Ticket.lead),
        )
    )


def _get_visible(db: Session, user: User, ticket_id: int) -> Ticket:
    t = _load(db, ticket_id)
    if (
        not t
        or t.org_id != user.org_id
        or not (is_manager(user) or user.id in (t.created_by_id, t.assignee_id))
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ticket not found")
    return t


def _scoped(user: User):
    q = select(Ticket).where(Ticket.org_id == user.org_id)
    if not is_manager(user):
        q = q.where(or_(Ticket.created_by_id == user.id, Ticket.assignee_id == user.id))
    return q


def _filter(q, *, type: str | None, status_: str | None, q_text: str | None):
    if type:
        q = q.where(Ticket.type == type)
    if status_ == "overdue":
        q = q.where(Ticket.status.in_(ACTIVE_STATUSES), Ticket.due_at < utcnow())
    elif status_ == "active":
        q = q.where(Ticket.status.in_(ACTIVE_STATUSES))
    elif status_:
        q = q.where(Ticket.status == status_)
    if q_text and q_text.strip():
        like = f"%{q_text.strip()}%"
        num = q_text.strip().lstrip("#")
        conds = [Ticket.subject.ilike(like), Ticket.description.ilike(like)]
        if num.isdigit():
            conds.append(Ticket.number == int(num))
        q = q.where(or_(*conds))
    return q


def _detail(t: Ticket, user: User) -> TicketDetail:
    internal = _is_staff(user, t)
    base = ticket_out(t, internal=internal)
    return TicketDetail(
        **base.model_dump(),
        replies=[_reply_out(r, me_user=user.id) for r in _visible_replies(t, internal)],
        attachments=[_attachment_out(a, me_user=user.id, manager=is_manager(user)) for a in t.attachments],
        allowed=Allowed(
            statuses=_allowed_statuses(user, t),
            manage=is_manager(user),
            internal=internal,
            attach=_can_write(user, t) and len(t.attachments) < MAX_FILES,
            rate=t.created_by_id == user.id and t.status in (TicketStatus.resolved, TicketStatus.closed),
        ),
    )


def _can_write(user: User, t: Ticket) -> bool:
    """Reply or attach: anyone who can see it, except the requester on a closed ticket (reopen first)."""
    return t.status != TicketStatus.closed or _is_staff(user, t)


async def _save_file(file: UploadFile, org_id: int) -> tuple[Path, str, str, int]:
    """Stream an upload to uploads/tickets/<org>/<random><ext>. Returns (path, name, type, size)."""
    name = Path((file.filename or "").replace("\\", "/")).name.strip()[:200]
    ext = Path(name).suffix.lower()
    if not name or ext not in FILE_TYPES:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "This file type can't be attached. Use an image, PDF, Word/Excel/PowerPoint, text, CSV, ZIP or MP4.",
        )
    folder = Path(get_settings().upload_dir) / "tickets" / str(org_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"{uuid.uuid4().hex}{ext}"
    limit, size = MAX_FILE_MB * 1024 * 1024, 0
    try:
        with dest.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"Files can be up to {MAX_FILE_MB} MB.")
                out.write(chunk)
    except BaseException:
        dest.unlink(missing_ok=True)
        raise
    if size == 0:
        dest.unlink(missing_ok=True)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That file is empty.")
    return dest, name, FILE_TYPES[ext], size


async def _attach(db: Session, t: Ticket, file: UploadFile, *, user_id: int | None = None, owner_id: int | None = None) -> None:
    if len(t.attachments) >= MAX_FILES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"A ticket can have up to {MAX_FILES} files.")
    path, name, ctype, size = await _save_file(file, t.org_id)
    db.add(TicketAttachment(ticket_id=t.id, user_id=user_id, owner_id=owner_id, filename=name,
                            path=str(path), content_type=ctype, size=size))
    t.updated_at = utcnow()
    try:
        db.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    db.expire_all()


def _find_attachment(t: Ticket, attachment_id: int) -> TicketAttachment:
    a = next((a for a in t.attachments if a.id == attachment_id), None)
    if not a:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found")
    return a


def _send_file(a: TicketAttachment) -> FileResponse:
    if not Path(a.path).is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This file is no longer available")
    # Always a download (never rendered by the browser as a page) and no type guessing.
    return FileResponse(a.path, media_type=a.content_type, filename=a.filename,
                        headers={"X-Content-Type-Options": "nosniff"})


def _remove_attachment(db: Session, t: Ticket, a: TicketAttachment) -> None:
    path = a.path
    db.delete(a)
    t.updated_at = utcnow()
    db.commit()
    Path(path).unlink(missing_ok=True)
    db.expire_all()


# ---------------------------------------------------------------- CRM endpoints
@router.get("/meta")
def meta():
    return {
        "types": [TicketType.support, TicketType.request],
        "statuses": [s.value for s in TicketStatus],
        "priorities": [p.value for p in TicketPriority],
        "categories": {k: [{"key": a, "label": b} for a, b in v] for k, v in CATEGORIES.items()},
        "sla_hours": {k.value: v for k, v in SLA_HOURS.items()},
    }


@router.get("/stats", response_model=TicketStats)
def stats(db: DB, user: CurrentUser):
    base = _scoped(user).subquery()
    rows = dict(db.execute(select(base.c.status, func.count()).group_by(base.c.status)).all())
    overdue = db.scalar(
        select(func.count()).select_from(base).where(base.c.status.in_(ACTIVE_STATUSES), base.c.due_at < utcnow())
    )
    if is_manager(user):
        attention = rows.get(TicketStatus.open, 0)
    else:
        attention = db.scalar(
            select(func.count())
            .select_from(Ticket)
            .where(Ticket.org_id == user.org_id, Ticket.assignee_id == user.id, Ticket.status.in_(ACTIVE_STATUSES))
        )
    rated, avg = db.execute(
        select(func.count(base.c.rating), func.avg(base.c.rating)).select_from(base).where(base.c.rating.is_not(None))
    ).one()
    return TicketStats(
        rated=rated or 0,
        avg_rating=round(float(avg), 1) if avg is not None else None,
        open=rows.get(TicketStatus.open, 0),
        in_progress=rows.get(TicketStatus.in_progress, 0),
        resolved=rows.get(TicketStatus.resolved, 0),
        closed=rows.get(TicketStatus.closed, 0),
        overdue=overdue or 0,
        attention=attention or 0,
    )


@router.get("", response_model=list[TicketOut])
def list_tickets(
    db: DB,
    user: CurrentUser,
    type: TypeLit | None = None,
    status_: Literal["open", "in_progress", "resolved", "closed", "active", "overdue"] | None = None,
    scope: Literal["all", "mine", "assigned"] = "all",
    q: str | None = None,
    lead_id: int | None = None,
):
    query = _filter(_scoped(user), type=type, status_=status_, q_text=q)
    if scope == "mine":
        query = query.where(Ticket.created_by_id == user.id)
    elif scope == "assigned":
        query = query.where(Ticket.assignee_id == user.id)
    if lead_id is not None:
        query = query.where(Ticket.lead_id == lead_id)
    query = query.options(
        selectinload(Ticket.created_by), selectinload(Ticket.assignee), selectinload(Ticket.lead),
        selectinload(Ticket.replies), selectinload(Ticket.attachments),
    ).order_by(Ticket.updated_at.desc()).limit(300)
    return [ticket_out(t, internal=_is_staff(user, t)) for t in db.scalars(query)]


@router.get("/{ticket_id}", response_model=TicketDetail)
def get_ticket(ticket_id: int, db: DB, user: CurrentUser):
    return _detail(_get_visible(db, user, ticket_id), user)


@router.post("", response_model=TicketDetail, status_code=201)
def create_ticket(body: TicketIn, db: DB, user: CurrentUser):
    keys = [k for k, _ in CATEGORIES[body.type]]
    if body.category not in keys:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick a category from the list")
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    now = utcnow()
    for attempt in range(3):  # numbers are per company; retry if two tickets race for the same one
        number = (db.scalar(select(func.max(Ticket.number)).where(Ticket.org_id == user.org_id)) or 0) + 1
        t = Ticket(
            org_id=user.org_id,
            number=number,
            type=body.type,
            category=body.category,
            subject=body.subject,
            description=body.description,
            priority=body.priority,
            status=TicketStatus.open,
            created_by_id=user.id,
            lead_id=lead.id if lead else None,
            due_at=due_for(body.priority, now),
            created_at=now,
            updated_at=now,
        )
        db.add(t)
        try:
            db.commit()
            break
        except IntegrityError:
            db.rollback()
            if attempt == 2:
                raise
    return _detail(_get_visible(db, user, t.id), user)


@router.patch("/{ticket_id}", response_model=TicketDetail)
def update_ticket(ticket_id: int, body: TicketPatch, db: DB, user: CurrentUser):
    t = _get_visible(db, user, ticket_id)
    manager = is_manager(user)
    if (body.priority or body.assignee_id is not None or body.unassign) and not manager:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a manager can change priority or assignee")

    if body.priority and body.priority != t.priority:
        t.priority = body.priority
        if t.status in ACTIVE_STATUSES:
            t.due_at = due_for(body.priority, t.created_at)

    if body.unassign:
        t.assignee_id = None
    elif body.assignee_id is not None and body.assignee_id != t.assignee_id:
        a = db.get(User, body.assignee_id)
        if not a or a.org_id != user.org_id or not a.is_active:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Pick someone from your team")
        t.assignee_id = a.id
        if t.status == TicketStatus.open and not body.status:
            t.status = TicketStatus.in_progress

    if body.status and body.status != t.status:
        if body.status not in _allowed_statuses(user, t):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only close or reopen your own ticket")
        _set_status(t, body.status)

    t.updated_at = utcnow()
    db.commit()
    db.expire_all()
    return _detail(_get_visible(db, user, t.id), user)


@router.post("/{ticket_id}/replies", response_model=TicketDetail, status_code=201)
def add_reply(ticket_id: int, body: ReplyIn, db: DB, user: CurrentUser):
    t = _get_visible(db, user, ticket_id)
    message = body.message.strip()
    if not message:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Write a message")
    internal = body.is_internal and _is_staff(user, t)
    if body.is_internal and not internal:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers or the assignee can add internal notes")
    if not _can_write(user, t):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This ticket is closed. Reopen it to reply.")
    db.add(TicketReply(ticket_id=t.id, user_id=user.id, message=message, is_internal=internal))
    if not internal and t.created_by_id == user.id and t.status == TicketStatus.resolved:
        _set_status(t, TicketStatus.open)  # "still not fixed"
    t.updated_at = utcnow()
    db.commit()
    db.expire_all()
    return _detail(_get_visible(db, user, t.id), user)


@router.post("/{ticket_id}/attachments", response_model=TicketDetail, status_code=201)
async def add_attachment(ticket_id: int, db: DB, user: CurrentUser, file: UploadFile = File(...)):
    t = _get_visible(db, user, ticket_id)
    if not _can_write(user, t):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This ticket is closed. Reopen it to add files.")
    await _attach(db, t, file, user_id=user.id)
    return _detail(_get_visible(db, user, ticket_id), user)


@router.get("/{ticket_id}/attachments/{attachment_id}")
def get_attachment(ticket_id: int, attachment_id: int, db: DB, user: CurrentUser):
    return _send_file(_find_attachment(_get_visible(db, user, ticket_id), attachment_id))


@router.delete("/{ticket_id}/attachments/{attachment_id}", response_model=TicketDetail)
def delete_attachment(ticket_id: int, attachment_id: int, db: DB, user: CurrentUser):
    t = _get_visible(db, user, ticket_id)
    a = _find_attachment(t, attachment_id)
    if a.user_id != user.id and not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the person who added it or a manager can remove it")
    _remove_attachment(db, t, a)
    return _detail(_get_visible(db, user, ticket_id), user)


@router.post("/{ticket_id}/feedback", response_model=TicketDetail)
def leave_feedback(ticket_id: int, body: FeedbackIn, db: DB, user: CurrentUser):
    t = _get_visible(db, user, ticket_id)
    if t.created_by_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the person who raised it can rate it")
    if t.status not in (TicketStatus.resolved, TicketStatus.closed):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You can rate it once it's resolved")
    t.rating = body.rating
    t.feedback = (body.comment or "").strip() or None
    t.rated_at = utcnow()
    db.commit()
    db.expire_all()
    return _detail(_get_visible(db, user, ticket_id), user)


# ---------------------------------------------------------------- owner portal (Qorvex support)
class OwnerTicketPatch(BaseModel):
    status: StatusLit | None = None
    priority: PriorityLit | None = None


class OwnerTicketDetail(TicketOut):
    replies: list[ReplyOut]
    attachments: list[AttachmentOut]


def _owner_detail(db: Session, t: Ticket, owner: PlatformOwner) -> OwnerTicketDetail:
    org = db.get(Organization, t.org_id)
    base = ticket_out(t, internal=True, org_name=org.name if org else None)
    return OwnerTicketDetail(
        **base.model_dump(),
        replies=[_reply_out(r, me_owner=owner.id) for r in t.replies],
        attachments=[_attachment_out(a, me_owner=owner.id) for a in t.attachments],
    )


def _owner_get(db: Session, ticket_id: int) -> Ticket:
    t = _load(db, ticket_id)
    if not t:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ticket not found")
    return t


@owner_router.get("", response_model=list[TicketOut])
def owner_list(
    db: DB,
    owner: Owner,
    org_id: int | None = None,
    type: TypeLit | None = None,
    status_: Literal["open", "in_progress", "resolved", "closed", "active", "overdue"] | None = None,
    q: str | None = None,
):
    query = _filter(select(Ticket), type=type, status_=status_, q_text=q)
    if org_id is not None:
        query = query.where(Ticket.org_id == org_id)
    query = query.options(
        selectinload(Ticket.created_by), selectinload(Ticket.assignee), selectinload(Ticket.lead),
        selectinload(Ticket.replies), selectinload(Ticket.attachments),
    ).order_by(Ticket.updated_at.desc()).limit(300)
    tickets = list(db.scalars(query))
    names = dict(db.execute(select(Organization.id, Organization.name).where(Organization.id.in_({t.org_id for t in tickets}))).all())
    return [ticket_out(t, internal=True, org_name=names.get(t.org_id)) for t in tickets]


@owner_router.get("/{ticket_id}", response_model=OwnerTicketDetail)
def owner_get(ticket_id: int, db: DB, owner: Owner):
    return _owner_detail(db, _owner_get(db, ticket_id), owner)


@owner_router.patch("/{ticket_id}", response_model=OwnerTicketDetail)
def owner_update(ticket_id: int, body: OwnerTicketPatch, db: DB, owner: Owner):
    t = _owner_get(db, ticket_id)
    if body.priority and body.priority != t.priority:
        t.priority = body.priority
        if t.status in ACTIVE_STATUSES:
            t.due_at = due_for(body.priority, t.created_at)
    if body.status and body.status != t.status:
        _set_status(t, body.status)
    t.updated_at = utcnow()
    db.commit()
    db.expire_all()
    return _owner_detail(db, _owner_get(db, ticket_id), owner)


@owner_router.post("/{ticket_id}/replies", response_model=OwnerTicketDetail, status_code=201)
def owner_reply(ticket_id: int, body: ReplyIn, db: DB, owner: Owner):
    t = _owner_get(db, ticket_id)
    message = body.message.strip()
    if not message:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Write a message")
    db.add(TicketReply(ticket_id=t.id, owner_id=owner.id, message=message, is_internal=body.is_internal))
    if not body.is_internal and t.status == TicketStatus.open:
        t.status = TicketStatus.in_progress  # support has picked it up
    t.updated_at = utcnow()
    db.commit()
    db.expire_all()
    return _owner_detail(db, _owner_get(db, ticket_id), owner)


@owner_router.post("/{ticket_id}/attachments", response_model=OwnerTicketDetail, status_code=201)
async def owner_add_attachment(ticket_id: int, db: DB, owner: Owner, file: UploadFile = File(...)):
    await _attach(db, _owner_get(db, ticket_id), file, owner_id=owner.id)
    return _owner_detail(db, _owner_get(db, ticket_id), owner)


@owner_router.get("/{ticket_id}/attachments/{attachment_id}")
def owner_get_attachment(ticket_id: int, attachment_id: int, db: DB, owner: Owner):
    return _send_file(_find_attachment(_owner_get(db, ticket_id), attachment_id))


@owner_router.delete("/{ticket_id}/attachments/{attachment_id}", response_model=OwnerTicketDetail)
def owner_delete_attachment(ticket_id: int, attachment_id: int, db: DB, owner: Owner):
    t = _owner_get(db, ticket_id)
    _remove_attachment(db, t, _find_attachment(t, attachment_id))
    return _owner_detail(db, _owner_get(db, ticket_id), owner)
