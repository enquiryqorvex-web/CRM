import csv
import io
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, UploadFile, status
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.audit import batch_of, soft_delete
from app.core.database import utcnow
from app.duplicates import find_matches, log_attempt
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager, scoped_leads
from app.models import Activity, ActivityType, CallOutcome, DuplicateAttempt, Lead, Role, Stage, Task, User
from app.schemas import (
    ActivityCreate,
    ActivityOut,
    ImportResult,
    LeadCreate,
    LeadOut,
    LeadPage,
    LeadUpdate,
)
from app.lead_fields import IGNORED_COLUMNS, MAX_FIELDS, fields_for, preset_for, slug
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
    temperature: Literal["hot", "warm", "cold"] | None = None,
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
    if temperature:
        query = query.where(Lead.temperature == temperature)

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


def _cell_text(v) -> str:
    """Excel cell -> text: dates as YYYY-MM-DD, 5.0 as 5."""
    if isinstance(v, datetime):
        return v.date().isoformat() if (v.hour, v.minute, v.second) == (0, 0, 0) else v.strftime("%Y-%m-%d %H:%M")
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _clean_custom(values: dict | None) -> dict | None:
    """Trimmed, non-empty values only; keys must look like field keys."""
    out = {}
    for k, v in (values or {}).items():
        k = slug(k)
        v = str(v).strip()[:1000] if v is not None else ""
        if v:
            out[k] = v
    return out or None


class LeadCreateIn(LeadCreate):
    override_reason: str | None = Field(None, max_length=300)  # managers: create even though it matches a lead


def duplicate_error(attempt: DuplicateAttempt, matches: list[dict], user: User) -> HTTPException:
    hard = [m for m in matches if m["hard"]]
    what = " and ".join(sorted({f for m in hard for f in m["match"] if f in ("phone", "email")}))
    owner = hard[0]["owner_name"] or "nobody yet"
    return HTTPException(status.HTTP_409_CONFLICT, {
        "code": "duplicate", "attempt_id": attempt.id, "can_override": is_manager(user), "matches": jsonable_encoder(matches),
        "message": f"A lead with this {what} already exists ({hard[0]['name']}, owned by {owner})",
    })


@router.post("", response_model=LeadOut, status_code=201)
def create_lead(body: LeadCreateIn, db: DB, user: CurrentUser):
    phone = normalize_phone(body.phone) if body.phone else None
    if body.phone and not phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid phone number")
    matches = find_matches(db, user, name=body.name, phone=phone, email=body.email)
    override = (getattr(body, "override_reason", None) or "").strip()  # other routes pass a plain LeadCreate
    if any(m["hard"] for m in matches):
        if not override:
            payload = LeadCreate(**body.model_dump(exclude={"override_reason"})).model_dump(mode="json")
            payload["owner_id"] = body.owner_id or (None if is_manager(user) else user.id)
            a = log_attempt(db, user, user.org_id, source="manual", name=body.name, phone=phone, email=body.email, matches=matches, payload=payload)
            db.commit()
            raise duplicate_error(a, matches, user)
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a manager can add a duplicate. Ask for approval instead.")
    lead = _create(db, user, body, phone)
    if override and any(m["hard"] for m in matches):
        log_attempt(db, user, user.org_id, source="manual", name=body.name, phone=phone, email=body.email, matches=matches,
                    status="overridden", note=override, lead_id=lead.id)
        db.add(Activity(org_id=user.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.system,
                        content=f"Added although it matches an existing lead. Reason: {override}"))
    db.commit()
    db.refresh(lead)
    return lead_out(lead)


def _create(db: Session, user: User, body: LeadCreate, phone: str | None) -> Lead:
    """Make the lead (no duplicate check, no commit). Used by create_lead and duplicate approvals."""
    owner_id = _resolve_owner(db, user, body.owner_id) if body.owner_id else (None if is_manager(user) else user.id)
    lead = Lead(
        org_id=user.org_id,
        owner_id=owner_id,
        **body.model_dump(exclude={"owner_id", "phone", "next_followup_at", "stage", "custom_fields", "override_reason"}),
        custom_fields=_clean_custom(body.custom_fields),
        phone=phone,
        stage=body.stage,
    )
    db.add(lead)
    db.flush()
    db.add(Activity(org_id=user.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.system, content="Lead created"))
    if body.next_followup_at:
        _set_followup(db, lead, body.next_followup_at)
    lead.score = compute_score(lead)
    db.flush()
    return lead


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
        data["phone"] = phone
    if data.get("phone") or data.get("email"):
        new_phone = data.get("phone") if data.get("phone") != lead.phone else None
        new_email = data.get("email") if (data.get("email") or "").lower() != (lead.email or "").lower() else None
        hard = [m for m in find_matches(db, user, name=None, phone=new_phone, email=new_email, exclude_id=lead.id) if m["hard"]]
        if hard:
            a = log_attempt(db, user, user.org_id, source="edit", name=lead.name, phone=new_phone, email=new_email, matches=hard, lead_id=lead.id)
            db.commit()
            raise duplicate_error(a, hard, user)
    if "custom_fields" in data:
        data["custom_fields"] = _clean_custom(data["custom_fields"])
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


def hard_delete(db: Session, lead: Lead) -> None:
    """Remove a lead for good (Recovery Center 'Delete forever'). Normal delete is soft: see delete_lead."""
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


@router.delete("/{lead_id}", status_code=204)
def delete_lead(lead_id: int, db: DB, user: CurrentUser):
    """Moves the lead to the Recovery Center; it can be restored from there."""
    if not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers can delete leads")
    soft_delete(db, get_lead_or_404(db, user, lead_id), user)
    db.commit()


class BulkIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=1000)
    action: Literal["assign", "stage", "tag", "delete"]
    owner_id: int | None = None  # assign: None = unassign
    stage: Stage | None = None
    lost_reason: str | None = Field(None, max_length=200)
    tag: str | None = Field(None, max_length=40)


@router.post("/bulk")
def bulk(body: BulkIn, db: DB, user: CurrentUser):
    """One action on many leads, saved together so the Recovery Center can undo it in one go."""
    leads = db.scalars(scoped_leads(user).where(Lead.id.in_(set(body.ids)))).all()
    if not leads:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No matching leads")
    if body.action == "delete":
        if not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers can delete leads")
        for lead in leads:
            soft_delete(db, lead, user)
    elif body.action == "assign":
        if body.owner_id is None and not is_manager(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Only managers can unassign leads")
        owner_id = _resolve_owner(db, user, body.owner_id)
        for lead in leads:
            lead.owner_id = owner_id
            t = db.scalar(select(Task).where(Task.lead_id == lead.id, Task.done.is_(False), Task.title.like("Follow-up%")))
            if t and owner_id:
                t.assignee_id = owner_id
    elif body.action == "stage":
        if not body.stage:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick a stage")
        for lead in leads:
            _change_stage(db, lead, user, body.stage, body.lost_reason)
            lead.score = compute_score(lead)
    else:
        tag = (body.tag or "").strip()
        if not tag:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Type a tag")
        for lead in leads:
            if tag not in (lead.tags or []):
                lead.tags = [*(lead.tags or []), tag]
    for lead in leads:
        lead.updated_at = utcnow()
    db.flush()
    batch = batch_of(db)
    db.commit()
    return {"count": len(leads), "batch": batch}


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


def _map_headers(headers: list[str], skip: set[int] | frozenset = frozenset()) -> dict[str, int]:
    """Standard lead fields -> column index. Columns in `skip` belong to the company's own fields."""
    norm = [str(h or "").strip().lower().replace("_", " ") for h in headers]
    mapping: dict[str, int] = {}
    taken = lambda i: i in skip or i in mapping.values()  # noqa: E731
    for field, synonyms in HEADER_SYNONYMS.items():
        for syn in synonyms:  # exact match first, by synonym priority
            if syn in norm and not taken(norm.index(syn)):
                mapping[field] = norm.index(syn)
                break
        else:
            for i, h in enumerate(norm):
                if not taken(i) and any(syn in h for syn in synonyms[:3]):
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
    header_text = [str(h).strip() if h is not None else "" for h in headers]

    # The company's own fields win over the standard ones ("Property Type" is a field, not Requirement).
    org = user.org
    fields = list(fields_for(org))
    by_name = {}
    for f in fields:
        by_name[f["label"].strip().lower()] = f["key"]
        by_name[f["key"]] = f["key"]
    custom_cols: dict[int, str] = {}
    for i, h in enumerate(header_text):
        k = by_name.get(h.lower()) or by_name.get(slug(h))
        if h and k:
            custom_cols[i] = k
    mapping = _map_headers(header_text, set(custom_cols))
    # Any other column with a name becomes a new field, so nothing in the sheet is lost.
    new_fields = []
    for i, h in enumerate(header_text):
        if not h or i in custom_cols or i in mapping.values() or h.lower() in IGNORED_COLUMNS:
            continue
        if not any(i < len(r) and r[i] not in (None, "") for r in data):
            continue  # empty column
        key = slug(h)
        if key in {f["key"] for f in fields}:
            key = f"{key}_{i}"
        if len(fields) >= MAX_FIELDS:
            break
        f = {"key": key, "label": h[:60], "type": "text", "options": []}
        fields.append(f)
        new_fields.append(f)
        custom_cols[i] = key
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

    # Duplicate Prevention Lock: phone / email already in the CRM (or earlier in this file) -> row skipped and logged.
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    existing_phones: dict[str, dict | None] = {}
    existing_emails: dict[str, dict | None] = {}
    for lid, lname, lphone, lemail, lowner in db.execute(
        select(Lead.id, Lead.name, Lead.phone, Lead.email, Lead.owner_id).where(Lead.org_id == user.org_id, or_(Lead.phone.is_not(None), Lead.email.is_not(None))).order_by(Lead.id)
    ):
        info = {"id": lid, "name": lname, "owner_id": lowner, "owner_name": names.get(lowner) if lowner else None}
        if lphone:
            existing_phones.setdefault(lphone, info)  # the oldest lead with it is the original
        if lemail:
            existing_emails.setdefault(lemail.lower(), info)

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
            hit_p, hit_e = existing_phones.get(phone) if phone else None, existing_emails.get(email) if email else None
            hit = hit_p or hit_e
            if hit and duplicates <= 500:  # rows repeated inside the same file have no lead to point at
                match = [f for f, h in (("phone", hit_p), ("email", hit_e)) if h and h["id"] == hit["id"]]
                log_attempt(db, user, user.org_id, source="import", name=name, phone=phone, email=email,
                            matches=[{**hit, "match": match, "hard": True}])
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
            custom_fields=_clean_custom(
                {k: _cell_text(row[i]) for i, k in custom_cols.items() if i < len(row) and row[i] not in (None, "")}
            ),
            deal_value=value,
            stage=Stage.new,
            tags=[],
            created_at=now,
        )
        lead.score = compute_score(lead, now)
        db.add(lead)
        if phone:
            existing_phones[phone] = None
        if email:
            existing_emails[email] = None
        created += 1
    if new_fields:
        org.lead_fields = fields  # new JSON list, so SQLAlchemy sees the change
    db.commit()
    return ImportResult(
        created=created,
        duplicates=duplicates,
        invalid=invalid,
        column_mapping={f: str(headers[i]) for f, i in mapping.items()},
        custom_columns=[header_text[i] for i in sorted(custom_cols)],
        errors=errors,
    )


# ---------------------------------------------------------------- sample sheet
TEMPLATE_HEADERS = ["Name", "Phone", "Email", "Company", "City", "Source", "Requirement", "Budget", "Deal Value"]
TEMPLATE_ROWS = [
    ["Arun Kumar", "9840012345", "arun.kumar@example.com", "Sri Balaji Constructions", "Chennai", "Website", "2BHK flat near OMR", "50-60 L", 5500000],
    ["Priya Sharma", "9876501234", "priya@example.com", "Bright Future Academy", "Bengaluru", "Facebook Ads", "Data science course for 20 staff", "2-3 L", 250000],
    ["Mohammed Irfan", "9003456789", "irfan@example.com", "Irfan Textiles", "Coimbatore", "Referral", "Billing software with GST", "40-60 K", 45000],
    ["Lakshmi Narayanan", "9123456780", "lakshmi.n@example.com", "LN Hospitals", "Madurai", "Google Ads", "Clinic management app", "8-10 L", 900000],
    ["Rahul Verma", "9812345670", "rahul.verma@example.com", "Verma Motors", "Hyderabad", "Walk-in", "Fleet insurance for 12 vehicles", "3-4 L", 320000],
    ["Divya Raj", "9790011223", "divya@example.com", "Freshmart Supermarket", "Trichy", "IndiaMART", "POS + inventory for 3 branches", "1.5 L", 150000],
    ["Suresh Babu", "9445566778", "", "Self", "Salem", "Justdial", "Family Kashmir tour package, 5 pax", "1-1.2 L", 110000],
    ["Anjali Mehta", "9988776655", "anjali.m@example.com", "Mehta Exports", "Mumbai", "LinkedIn", "Website redesign + SEO", "3 L", 300000],
]
TEMPLATE_NOTES = [
    ("Column", "What to enter", "Required?"),
    ("Name", "Customer or contact person name", "Name or Phone needed"),
    ("Phone", "10-digit mobile (98400 12345, 098400 12345 or +91 98400 12345 all work)", "Phone or Email needed"),
    ("Email", "Email address", "Optional"),
    ("Company", "Business / organisation name", "Optional"),
    ("City", "City or area", "Optional"),
    ("Source", "Where the lead came from: Website, Facebook Ads, Referral, Walk-in, IndiaMART…", "Optional"),
    ("Requirement", "What the customer wants (product, service, course, property…)", "Optional"),
    ("Budget", "Customer's budget in words, e.g. 50-60 L", "Optional"),
    ("Deal Value", "Expected deal amount in rupees, numbers only", "Optional"),
]


@router.get("/import/template")
def import_template(user: CurrentUser):
    """A ready-to-fill Excel sheet with the columns the importer understands and sample rows."""
    from fastapi.responses import Response
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.worksheet.datavalidation import DataValidation

    from openpyxl.utils import get_column_letter

    # The company's own fields follow the standard columns, with example values from the preset.
    fields = fields_for(user.org)
    samples = {f["key"]: f.get("samples") or f.get("options") or [] for f in preset_for(user.org.industry)}
    head_fill = PatternFill("solid", fgColor="00B484")
    custom_fill = PatternFill("solid", fgColor="0F1012")
    head_font = Font(bold=True, color="FFFFFF")
    wb = Workbook()
    ws = wb.active
    ws.title = "Leads"
    ws.append(TEMPLATE_HEADERS + [f["label"] for f in fields])
    for n, row in enumerate(TEMPLATE_ROWS):
        extra = []
        for f in fields:
            ex = samples.get(f["key"]) or f.get("options") or []
            if f["type"] == "date":
                extra.append(f"2026-12-{10 + n:02d}")
            else:
                extra.append(ex[n % len(ex)] if ex else "")
        ws.append(row + extra)
    for i, c in enumerate(ws[1]):
        c.fill, c.font = (head_fill if i < len(TEMPLATE_HEADERS) else custom_fill), head_font
        c.alignment = Alignment(vertical="center")
    ws.row_dimensions[1].height = 22
    for col, width in zip("ABCDEFGHI", [22, 15, 28, 28, 14, 16, 38, 12, 14]):
        ws.column_dimensions[col].width = width
    for j, f in enumerate(fields, start=len(TEMPLATE_HEADERS) + 1):
        letter = get_column_letter(j)
        ws.column_dimensions[letter].width = max(16, len(f["label"]) + 4)
        if f["type"] == "select" and f["options"] and len(",".join(f["options"])) < 250:
            dv = DataValidation(type="list", formula1='"' + ",".join(o.replace(",", " ") for o in f["options"]) + '"', allow_blank=True, showErrorMessage=False)
            ws.add_data_validation(dv)
            dv.add(f"{letter}2:{letter}500")
        if f["type"] in ("text", "select"):
            for r in range(2, 501):
                ws[f"{letter}{r}"].number_format = "@"
    # Phone as text so Excel never turns it into 9.84E+09; deal value with Indian grouping.
    for r in range(2, 501):
        ws[f"B{r}"].number_format = "@"
        ws[f"I{r}"].number_format = "#,##,##0"
    for r in range(2, len(TEMPLATE_ROWS) + 2):
        ws[f"B{r}"].value = str(ws[f"B{r}"].value)
    sources = DataValidation(
        type="list",
        formula1='"Website,Facebook Ads,Instagram,Google Ads,Referral,Walk-in,IndiaMART,Justdial,LinkedIn,Cold call,Exhibition,Other"',
        allow_blank=True,
        showErrorMessage=False,  # suggestions only; any text is still accepted
    )
    ws.add_data_validation(sources)
    sources.add("F2:F500")
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(TEMPLATE_HEADERS) + len(fields))}{len(TEMPLATE_ROWS) + 1}"

    info = wb.create_sheet("How to fill")
    info.append(["Qorvex CRM: lead import sheet"])
    info["A1"].font = Font(bold=True, size=14)
    info.append(["Replace the sample rows on the 'Leads' sheet with your own leads (delete the samples first), save, then upload it on Import leads."])
    info.append(["Keep the first row as column names. Each row is one lead. Duplicate phone numbers or emails already in the CRM are skipped automatically."])
    info.append([])
    type_hint = {"text": "Text", "number": "Numbers only", "date": "Date, e.g. 2026-12-25", "select": "One of: "}
    notes = list(TEMPLATE_NOTES) + [
        (f["label"], type_hint[f["type"]] + (", ".join(f["options"]) if f["type"] == "select" else "") + "  (your company's field)", "Optional")
        for f in fields
    ]
    for i, row in enumerate(notes, start=5):
        info.append(list(row))
        if i == 5:
            for c in info[i]:
                c.fill, c.font = head_fill, head_font
    info.append([])
    info.append(["Extra columns are fine: any column we don't recognise is saved on the lead as a new field, nothing is lost."])
    info.column_dimensions["A"].width = 24
    info.column_dimensions["B"].width = 80
    info.column_dimensions["C"].width = 22

    buf = io.BytesIO()
    wb.save(buf)
    return Response(
        buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="qorvex-leads-sample.xlsx"'},
    )
