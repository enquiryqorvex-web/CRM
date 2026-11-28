import csv
import io
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, UploadFile, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager, scoped_leads
from app.models import Activity, ActivityType, CallOutcome, Lead, Role, Stage, Task, User
from app.schemas import (
    ActivityCreate,
    ActivityOut,
    ImportResult,
    LeadCreate,
    LeadOut,
    LeadPage,
    LeadUpdate,
)
from app.services import activity_out, compute_score, lead_out, normalize_phone

router = APIRouter(prefix="/api/leads", tags=["leads"])

STAGE_LABEL = {
    "new": "New",
    "contacted": "Contacted",
    "interested": "Interested",
    "demo": "Site visit / Demo",
    "negotiation": "Negotiation",
    "won": "Won",
    "lost": "Lost",
}


# ---------------------------------------------------------------- helpers
def _resolve_owner(db: Session, user: User, owner_id: int | None) -> int | None:
    if owner_id is None:
        return None
    if not is_manager(user) and owner_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Reps can only assign leads to themselves")
    owner = db.get(User, owner_id)
    if not owner or owner.org_id != user.org_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid owner")
    return owner_id


def _set_followup(db: Session, lead: Lead, when: datetime | None) -> None:
    """Keep lead.next_followup_at and its open follow-up task in sync."""
    lead.next_followup_at = when
    open_task = db.scalar(
        select(Task).where(Task.lead_id == lead.id, Task.done.is_(False), Task.title.like("Follow-up%"))
    )
    if when is None:
        if open_task:
            open_task.done, open_task.done_at = True, utcnow()
        return
    if open_task:
        open_task.due_at = when
        open_task.assignee_id = lead.owner_id or open_task.assignee_id
    elif lead.owner_id:
        db.add(
            Task(
                org_id=lead.org_id,
                lead_id=lead.id,
                assignee_id=lead.owner_id,
                title=f"Follow-up call: {lead.name}",
                due_at=when,
            )
        )


def _change_stage(db: Session, lead: Lead, user: User, new: Stage, lost_reason: str | None) -> None:
    if lead.stage == new:
        if new == Stage.lost and lost_reason:
            lead.lost_reason = lost_reason
        return
    if new == Stage.lost and not (lost_reason or lead.lost_reason):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "lost_reason is required when marking a lead lost")
    old = lead.stage
    lead.stage = new
    lead.lost_reason = (lost_reason or lead.lost_reason) if new == Stage.lost else None
    text = f"Stage: {STAGE_LABEL[old]} → {STAGE_LABEL[new]}"
    if new == Stage.lost:
        text += f" (reason: {lead.lost_reason})"
    db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.stage_change, content=text))
    if new in (Stage.won, Stage.lost):
        _set_followup(db, lead, None)


# ---------------------------------------------------------------- CRUD
@router.get("", response_model=LeadPage)
def list_leads(
    db: DB,
    user: CurrentUser,
    q: str | None = None,
    stage: list[Stage] | None = Query(None),
    owner_id: int | None = None,
    source: str | None = None,
    sort: Literal["score", "created", "updated", "followup", "value", "name"] = "score",
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=500),
):
    query = scoped_leads(user)
    if q:
        like = f"%{q.strip()}%"
        query = query.where(
            or_(Lead.name.ilike(like), Lead.phone.ilike(like), Lead.company.ilike(like), Lead.email.ilike(like), Lead.city.ilike(like))
        )
    if stage:
        query = query.where(Lead.stage.in_(stage))
    if owner_id is not None:
        query = query.where(Lead.owner_id == owner_id)
    if source:
        query = query.where(Lead.source == source)

    total = db.scalar(select(func.count()).select_from(query.subquery())) or 0
    order = {
        "score": [Lead.score.desc(), Lead.id.desc()],
        "created": [Lead.created_at.desc()],
        "updated": [Lead.updated_at.desc()],
        "followup": [Lead.next_followup_at.is_(None), Lead.next_followup_at.asc()],
        "value": [Lead.deal_value.desc()],
        "name": [Lead.name.asc()],
    }[sort]
    rows = db.scalars(query.order_by(*order).offset((page - 1) * page_size).limit(page_size)).all()
    return LeadPage(items=[lead_out(r) for r in rows], total=total, page=page, page_size=page_size)


@router.get("/sources", response_model=list[str])
def list_sources(db: DB, user: CurrentUser):
    rows = db.scalars(
        select(Lead.source).where(Lead.org_id == user.org_id, Lead.source.is_not(None)).distinct().order_by(Lead.source)
    ).all()
    return [r for r in rows if r]


@router.post("", response_model=LeadOut, status_code=201)
def create_lead(body: LeadCreate, db: DB, user: CurrentUser):
    phone = normalize_phone(body.phone) if body.phone else None
    if body.phone and not phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid phone number")
    if phone and db.scalar(select(Lead.id).where(Lead.org_id == user.org_id, Lead.phone == phone)):
        raise HTTPException(status.HTTP_409_CONFLICT, "A lead with this phone number already exists")

    owner_id = _resolve_owner(db, user, body.owner_id) if body.owner_id else (None if is_manager(user) else user.id)
    lead = Lead(
        org_id=user.org_id,
        owner_id=owner_id,
        **body.model_dump(exclude={"owner_id", "phone", "next_followup_at", "stage"}),
        phone=phone,
        stage=body.stage,
    )
    db.add(lead)
    db.flush()
    db.add(Activity(org_id=user.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.system, content="Lead created"))
    if body.next_followup_at:
        _set_followup(db, lead, body.next_followup_at)
    lead.score = compute_score(lead)
    db.commit()
    db.refresh(lead)
    return lead_out(lead)


@router.get("/{lead_id}", response_model=LeadOut)
def get_lead(lead_id: int, db: DB, user: CurrentUser):
    return lead_out(get_lead_or_404(db, user, lead_id))


@router.patch("/{lead_id}", response_model=LeadOut)
def update_lead(lead_id: int, body: LeadUpdate, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    data = body.model_dump(exclude_unset=True)

    if "phone" in data:
        phone = normalize_phone(data["phone"]) if data["phone"] else None
        if data["phone"] and not phone:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid phone number")
        dup = phone and db.scalar(
            select(Lead.id).where(Lead.org_id == user.org_id, Lead.phone == phone, Lead.id != lead.id)
        )
        if dup:
            raise HTTPException(status.HTTP_409_CONFLICT, "Another lead already has this phone number")
        data["phone"] = phone
    if "owner_id" in data:
        lead.owner_id = _resolve_owner(db, user, data.pop("owner_id"))
    stage = data.pop("stage", None)
    lost_reason = data.pop("lost_reason", None)
    followup_set = "next_followup_at" in data
    followup = data.pop("next_followup_at", None)

    for k, v in data.items():
        setattr(lead, k, v)
    if stage is not None:
        _change_stage(db, lead, user, stage, lost_reason)
    elif lost_reason is not None and lead.stage == Stage.lost:
        lead.lost_reason = lost_reason
    if followup_set:
        _set_followup(db, lead, followup)

    lead.updated_at = utcnow()
    lead.score = compute_score(lead)
    db.commit()
    db.refresh(lead)
    return lead_out(lead)


@router.delete("/{lead_id}", status_code=204)
def delete_lead(lead_id: int, db: DB, user: CurrentUser):
    if not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers can delete leads")
    lead = get_lead_or_404(db, user, lead_id)
    # Call analyses reference activities, so they go first (and take their audio files with them).
    from pathlib import Path

    from app.models import CallAnalysis

    for c in db.scalars(select(CallAnalysis).where(CallAnalysis.lead_id == lead.id)):
        if c.audio_path:
            Path(c.audio_path).unlink(missing_ok=True)
        db.delete(c)
    db.flush()
    db.query(Activity).filter(Activity.lead_id == lead.id).delete()
    db.query(Task).filter(Task.lead_id == lead.id).delete()
    db.delete(lead)
    db.commit()


# ---------------------------------------------------------------- activities
@router.get("/{lead_id}/activities", response_model=list[ActivityOut])
def list_activities(lead_id: int, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    rows = db.scalars(
        select(Activity).where(Activity.lead_id == lead.id).order_by(Activity.created_at.desc(), Activity.id.desc())
    ).all()
    return [activity_out(a) for a in rows]


@router.post("/{lead_id}/activities", response_model=ActivityOut, status_code=201)
def log_activity(lead_id: int, body: ActivityCreate, db: DB, user: CurrentUser):
    """Log a call/note and (optionally) update stage + follow-up in the same request."""
    lead = get_lead_or_404(db, user, lead_id)
    if body.type == ActivityType.stage_change:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Use new_stage to change stage")
    act = Activity(
        org_id=user.org_id,
        lead_id=lead.id,
        user_id=user.id,
        type=body.type,
        outcome=body.outcome if body.type == ActivityType.call else None,
        duration_sec=body.duration_sec if body.type == ActivityType.call else None,
        content=body.content,
    )
    db.add(act)
    now = utcnow()
    if body.type in (ActivityType.call, ActivityType.whatsapp, ActivityType.email):
        lead.last_contacted_at = now
        if body.type == ActivityType.call and body.outcome == CallOutcome.connected and lead.stage == Stage.new:
            _change_stage(db, lead, user, Stage.contacted, None)
    if body.new_stage:
        _change_stage(db, lead, user, body.new_stage, body.lost_reason)
    if body.next_followup_at is not None:
        _set_followup(db, lead, body.next_followup_at)
    elif body.type == ActivityType.call and lead.next_followup_at and lead.next_followup_at <= now:
        # The due follow-up has been done; clear it unless a new one was given.
        _set_followup(db, lead, None)
    lead.updated_at = now
    lead.score = compute_score(lead, now)
    db.commit()
    db.refresh(act)
    return activity_out(act)


# ---------------------------------------------------------------- import
HEADER_SYNONYMS: dict[str, list[str]] = {
    "name": ["name", "full name", "customer name", "lead name", "client name", "contact name", "customer", "client"],
    "phone": ["phone", "mobile", "phone number", "mobile number", "contact number", "contact", "whatsapp", "cell", "mobile no", "phone no"],
    "email": ["email", "e-mail", "email id", "mail", "email address"],
    "company": ["company", "company name", "organisation", "organization", "business", "firm"],
    "city": ["city", "location", "area", "place", "district"],
    "source": ["source", "lead source", "campaign", "channel", "platform"],
    "requirement": ["requirement", "requirements", "interest", "notes", "remarks", "comments", "property type", "course", "product"],
    "budget": ["budget", "budget range"],
    "deal_value": ["deal value", "value", "amount", "price", "deal amount"],
}


def _map_headers(headers: list[str]) -> dict[str, int]:
    norm = [str(h or "").strip().lower().replace("_", " ") for h in headers]
    mapping: dict[str, int] = {}
    for field, synonyms in HEADER_SYNONYMS.items():
        for syn in synonyms:  # exact match first, by synonym priority
            if syn in norm and norm.index(syn) not in mapping.values():
                mapping[field] = norm.index(syn)
                break
        else:
            for i, h in enumerate(norm):
                if i not in mapping.values() and any(syn in h for syn in synonyms[:3]):
                    mapping[field] = i
                    break
    return mapping


def _read_rows(file: UploadFile, raw: bytes) -> list[list]:
    name = (file.filename or "").lower()
    if name.endswith(".csv"):
        text = raw.decode("utf-8-sig", errors="replace")
        return [row for row in csv.reader(io.StringIO(text))]
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        return [list(r) for r in wb.active.iter_rows(values_only=True)]
    raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Upload a .xlsx or .csv file")


@router.post("/import", response_model=ImportResult)
async def import_leads(
    file: UploadFile,
    db: DB,
    user: CurrentUser,
    assign: Literal["round_robin", "me", "unassigned"] = "round_robin",
    source: str | None = None,
):
    raw = await file.read()
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "File too large (max 10 MB)")
    rows = [r for r in _read_rows(file, raw) if any(c not in (None, "") for c in r)]
    if len(rows) < 2:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "File has no data rows")
    headers, data = rows[0], rows[1:]
    mapping = _map_headers([str(h) if h is not None else "" for h in headers])
    if "name" not in mapping and "phone" not in mapping:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Could not find a Name or Phone column")

    if not is_manager(user):
        assign = "me"
    reps: list[int] = []
    if assign == "round_robin":
        reps = list(
            db.scalars(
                select(User.id).where(User.org_id == user.org_id, User.role == Role.rep, User.is_active.is_(True)).order_by(User.id)
            )
        ) or [user.id]

    existing_phones = set(db.scalars(select(Lead.phone).where(Lead.org_id == user.org_id, Lead.phone.is_not(None))))
    existing_emails = {e.lower() for e in db.scalars(select(Lead.email).where(Lead.org_id == user.org_id, Lead.email.is_not(None)))}

    def cell(row: list, field: str):
        i = mapping.get(field)
        if i is None or i >= len(row) or row[i] is None:
            return None
        v = str(row[i]).strip()
        return v or None

    created = duplicates = invalid = 0
    errors: list[str] = []
    now = utcnow()
    for n, row in enumerate(data, start=2):
        name, raw_phone, email = cell(row, "name"), cell(row, "phone"), cell(row, "email")
        phone = normalize_phone(raw_phone)
        email = email.lower() if email and "@" in email else None
        if not (phone or email):
            invalid += 1
            if len(errors) < 20:
                errors.append(f"Row {n}: invalid or missing phone ({raw_phone or 'empty'})")
            continue
        if (phone and phone in existing_phones) or (email and email in existing_emails):
            duplicates += 1
            continue
        value_raw = cell(row, "deal_value")
        try:
            value = float(str(value_raw).replace(",", "")) if value_raw else 0.0
        except ValueError:
            value = 0.0
        owner = {"me": user.id, "unassigned": None}.get(assign, reps[created % len(reps)] if reps else None)
        lead = Lead(
            org_id=user.org_id,
            owner_id=owner,
            name=name or phone or email,
            phone=phone,
            email=email,
            company=cell(row, "company"),
            city=cell(row, "city"),
            source=source or cell(row, "source") or "Excel import",
            requirement=cell(row, "requirement"),
            budget=cell(row, "budget"),
            deal_value=value,
            stage=Stage.new,
            tags=[],
            created_at=now,
        )
        lead.score = compute_score(lead, now)
        db.add(lead)
        if phone:
            existing_phones.add(phone)
        if email:
            existing_emails.add(email)
        created += 1
    db.commit()
    return ImportResult(
        created=created,
        duplicates=duplicates,
        invalid=invalid,
        column_mapping={f: str(headers[i]) for f, i in mapping.items()},
        errors=errors,
    )
