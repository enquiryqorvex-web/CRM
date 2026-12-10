"""Phone calls: every call from a call source (cloud telephony) lands here, is matched to a lead, and is analysed.

Flow
  1. A call source reports a finished call (number, direction, time, length, recording) -> ingest_call().
     Reporting the same call again (same external id) is harmless.
  2. The number is matched to one of the rep's leads:
       matched + recording   -> a CallAnalysis is queued; the rep reviews the AI suggestions in the CRM
                                (same review -> edit -> apply flow as uploaded calls).
       unknown + recording   -> kept as "unmatched" until the rep links it to a lead, creates a lead, or discards it.
       no recording / short  -> logged on the lead's timeline when the number matches; unknown numbers are ignored
                                (personal calls are not stored).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.ai.pipeline import process_call
from app.api.calls import CallOut, call_out
from app.api.leads import create_lead
from app.core.database import utcnow
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager, scoped_leads
from app.models import (
    Activity,
    ActivityType,
    CallAnalysis,
    CallOutcome,
    CallStatus,
    Lead,
    PhoneCall,
    PhoneCallStatus,
    User,
)
from app.schemas import LeadCreate
from app.services import normalize_phone

router = APIRouter(prefix="/api", tags=["phone-calls"])

DIRECTIONS = ("outgoing", "incoming", "missed", "rejected")
MIN_ANALYSE_SEC = 15  # shorter recordings (ringing, "call you later") aren't worth an AI run


# ---------------------------------------------------------------- shared helpers
def match_lead(db: Session, user: User, phone: str | None) -> tuple[Lead | None, str | None]:
    """The user's own lead with this number (any lead in the org for managers), else a reason why not."""
    if not phone:
        return None, "Hidden or invalid number"
    lead = db.scalar(scoped_leads(user).where(Lead.phone == phone).limit(1))
    if lead:
        return lead, None
    other = db.scalar(select(Lead).where(Lead.org_id == user.org_id, Lead.phone == phone).limit(1))
    if other:
        # Reps can't see other reps' leads, so only the owner is named; a manager can link it.
        owner = other.owner.name if other.owner else "unassigned"
        return None, f"This number is another team member's lead (owner: {owner}). Ask a manager to link it."[:200]
    return None, "No lead has this number"


def start_analysis(db: Session, pc: PhoneCall, lead: Lead, audio_path: str, filename: str | None) -> CallAnalysis:
    call = CallAnalysis(
        org_id=pc.org_id,
        lead_id=lead.id,
        user_id=pc.user_id,
        status=CallStatus.queued,
        source="audio",
        consent_confirmed=True,  # the call source announces recording to the customer
        audio_path=audio_path,
        original_filename=filename,
        duration_sec=pc.duration_sec or None,
        origin="phone",
        call_at=pc.started_at,
        direction=pc.direction if pc.direction in ("outgoing", "incoming") else None,
    )
    db.add(call)
    db.flush()
    pc.status, pc.lead_id, pc.call_analysis_id, pc.audio_path, pc.note = PhoneCallStatus.analysing, lead.id, call.id, None, None
    return call


def log_on_timeline(db: Session, pc: PhoneCall, lead: Lead) -> None:
    """A call without a usable recording still belongs on the lead's history."""
    m, s = divmod(pc.duration_sec, 60)
    answered = pc.duration_sec > 0 and pc.direction not in ("missed", "rejected")
    outcome = CallOutcome.connected if answered else CallOutcome.no_answer
    what = {"outgoing": "Outgoing", "incoming": "Incoming", "missed": "Missed", "rejected": "Rejected"}[pc.direction]
    db.add(
        Activity(
            org_id=pc.org_id,
            lead_id=lead.id,
            user_id=pc.user_id,
            type=ActivityType.call,
            outcome=outcome,
            duration_sec=pc.duration_sec or None,
            content=f"{what} phone call ({m}:{s:02d}). No recording analysed.",
            created_at=pc.started_at,
        )
    )
    if answered and (lead.last_contacted_at is None or lead.last_contacted_at < pc.started_at):
        lead.last_contacted_at = pc.started_at


class PhoneCallOut(BaseModel):
    id: int
    user_id: int
    user_name: str | None
    phone: str | None
    phone_raw: str
    direction: str
    started_at: datetime
    duration_sec: int
    status: str
    note: str | None
    lead_id: int | None
    lead_name: str | None
    call_analysis_id: int | None
    has_audio: bool
    duplicate: bool = False


def phone_call_out(pc: PhoneCall, duplicate: bool = False) -> PhoneCallOut:
    return PhoneCallOut(
        id=pc.id,
        user_id=pc.user_id,
        user_name=pc.user.name if pc.user else None,
        phone=pc.phone,
        phone_raw=pc.phone_raw,
        direction=pc.direction,
        started_at=pc.started_at,
        duration_sec=pc.duration_sec,
        status=pc.status,
        note=pc.note,
        lead_id=pc.lead_id,
        lead_name=pc.lead.name if pc.lead else None,
        call_analysis_id=pc.call_analysis_id,
        has_audio=bool(pc.audio_path and Path(pc.audio_path).exists()),
        duplicate=duplicate,
    )


# ---------------------------------------------------------------- ingest (used by every call source)
class CallRejected(ValueError):
    """The reported call is invalid (bad direction / time); nothing was stored."""


def ingest_call(
    db: Session,
    user: User,
    *,
    external_id: str,
    phone: str,
    direction: str,
    started_at: datetime,
    duration_sec: int,
    audio: Path | None = None,
    filename: str | None = None,
    lead: Lead | None = None,
) -> tuple[PhoneCallOut, int | None]:
    """Stores one finished call and returns it plus the id of a CallAnalysis to run (or None).

    The caller has already saved the recording (if any) under the upload dir; from here this function owns the file
    and deletes it when it isn't needed. The caller commits nothing: this function commits.
    lead: the lead the call was placed from (CRM dialer). The caller must have checked the user can see it.
    Without it the lead is found by phone number.
    """
    if direction not in DIRECTIONS:
        raise CallRejected(f"direction must be one of {', '.join(DIRECTIONS)}")
    if started_at.tzinfo is None:
        raise CallRejected("started_at must include a timezone offset")
    started_at = started_at.astimezone(UTC)
    if started_at > utcnow() + timedelta(minutes=10):
        raise CallRejected("started_at is in the future")
    duration_sec = max(0, min(int(duration_sec), 86_400))

    def drop_audio() -> None:
        if audio:
            audio.unlink(missing_ok=True)

    existing = db.scalar(select(PhoneCall).where(PhoneCall.user_id == user.id, PhoneCall.device_call_id == external_id))
    if existing:
        drop_audio()
        return phone_call_out(existing, duplicate=True), None

    norm = normalize_phone(phone) if phone.strip() else None
    why: str | None = None
    if lead is None:
        lead, why = match_lead(db, user, norm)
    had_audio = audio is not None
    answered = direction in ("outgoing", "incoming") and duration_sec > 0
    analysable = had_audio and answered and duration_sec >= MIN_ANALYSE_SEC
    if not analysable:
        drop_audio()

    if not analysable and lead is None:
        # Not a lead and nothing to analyse: probably a personal call. Nothing is stored.
        return PhoneCallOut(
            id=0, user_id=user.id, user_name=user.name, phone=norm, phone_raw=phone[:40], direction=direction,
            started_at=started_at, duration_sec=duration_sec, status="ignored", note=why, lead_id=None,
            lead_name=None, call_analysis_id=None, has_audio=False,
        ), None

    pc = PhoneCall(
        org_id=user.org_id,
        user_id=user.id,
        device_call_id=external_id,
        phone=norm,
        phone_raw=phone[:40] or "unknown",
        direction=direction,
        started_at=started_at,
        duration_sec=duration_sec,
        status=PhoneCallStatus.logged,
    )
    db.add(pc)
    try:
        db.flush()
    except IntegrityError:  # the same call arrived twice at the same moment
        db.rollback()
        drop_audio()
        existing = db.scalar(select(PhoneCall).where(PhoneCall.user_id == user.id, PhoneCall.device_call_id == external_id))
        if existing is None:
            raise
        return phone_call_out(existing, duplicate=True), None

    queued: int | None = None
    name = (filename or (audio.name if audio else ""))[:255] or None
    if analysable and lead:
        queued = start_analysis(db, pc, lead, str(audio), name).id
    elif analysable:
        pc.status, pc.note, pc.audio_path, pc.original_filename = PhoneCallStatus.unmatched, why, str(audio), name
    else:
        pc.lead_id = lead.id
        pc.note = "Not answered" if not answered else ("No recording" if not had_audio else "Too short to analyse")
        log_on_timeline(db, pc, lead)
    db.commit()
    db.refresh(pc)
    return phone_call_out(pc), queued


# ---------------------------------------------------------------- CRM endpoints
def _get_phone_call(db: Session, user: User, pc_id: int) -> PhoneCall:
    pc = db.get(PhoneCall, pc_id)
    if not pc or pc.org_id != user.org_id or (not is_manager(user) and pc.user_id != user.id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Call not found")
    return pc


def _require_unmatched(pc: PhoneCall) -> None:
    if pc.status != PhoneCallStatus.unmatched:
        raise HTTPException(status.HTTP_409_CONFLICT, "This call was already handled")
    if not pc.audio_path or not Path(pc.audio_path).exists():
        raise HTTPException(status.HTTP_409_CONFLICT, "The recording for this call is missing")


@router.get("/phone-calls", response_model=list[PhoneCallOut])
def list_phone_calls(
    db: DB,
    user: CurrentUser,
    status_: Literal["unmatched", "analysing", "logged", "discarded"] | None = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=500),
):
    q = select(PhoneCall).where(PhoneCall.org_id == user.org_id).order_by(PhoneCall.started_at.desc()).limit(limit)
    if not is_manager(user):
        q = q.where(PhoneCall.user_id == user.id)
    if status_:
        q = q.where(PhoneCall.status == status_)
    return [phone_call_out(pc) for pc in db.scalars(q)]


@router.get("/phone-calls/summary")
def phone_calls_summary(db: DB, user: CurrentUser):
    unmatched = select(func.count()).select_from(PhoneCall).where(
        PhoneCall.org_id == user.org_id, PhoneCall.status == PhoneCallStatus.unmatched
    )
    if not is_manager(user):
        unmatched = unmatched.where(PhoneCall.user_id == user.id)
    visible = scoped_leads(user).with_only_columns(Lead.id)
    # Same set the CRM lists: calls on leads this user can see (own leads for reps, the whole team for managers).
    to_review = select(func.count()).select_from(CallAnalysis).where(
        CallAnalysis.org_id == user.org_id, CallAnalysis.lead_id.in_(visible), CallAnalysis.status == CallStatus.ready
    )
    return {"unmatched": db.scalar(unmatched) or 0, "to_review": db.scalar(to_review) or 0}


@router.get("/phone-calls/{pc_id}/audio")
def phone_call_audio(pc_id: int, db: DB, user: CurrentUser):
    from fastapi.responses import FileResponse

    pc = _get_phone_call(db, user, pc_id)
    if not pc.audio_path or not Path(pc.audio_path).exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No audio for this call")
    return FileResponse(pc.audio_path, filename=pc.original_filename or Path(pc.audio_path).name)


class LinkIn(BaseModel):
    lead_id: int


@router.post("/phone-calls/{pc_id}/link", response_model=CallOut)
def link_phone_call(pc_id: int, body: LinkIn, db: DB, user: CurrentUser, background: BackgroundTasks):
    pc = _get_phone_call(db, user, pc_id)
    _require_unmatched(pc)
    lead = get_lead_or_404(db, user, body.lead_id)
    call = start_analysis(db, pc, lead, pc.audio_path, pc.original_filename)
    db.commit()
    db.refresh(call)
    background.add_task(process_call, call.id)
    return call_out(call)


class NewLeadIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    city: str | None = Field(None, max_length=100)
    requirement: str | None = Field(None, max_length=2000)


@router.post("/phone-calls/{pc_id}/create-lead", response_model=CallOut)
def phone_call_create_lead(pc_id: int, body: NewLeadIn, db: DB, user: CurrentUser, background: BackgroundTasks):
    pc = _get_phone_call(db, user, pc_id)
    _require_unmatched(pc)
    if not pc.phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "This call has no valid number. Create the lead manually and link the call.")
    # The rep who made the call owns the new lead (a manager creating it on their behalf keeps that).
    owner_id = pc.user_id if is_manager(user) else None
    created = create_lead(
        LeadCreate(name=body.name, phone=pc.phone, city=body.city, requirement=body.requirement, source="Phone call", owner_id=owner_id),
        db,
        user,
    )
    pc = _get_phone_call(db, user, pc_id)  # create_lead committed; reload
    lead = get_lead_or_404(db, user, created.id)
    call = start_analysis(db, pc, lead, pc.audio_path, pc.original_filename)
    db.commit()
    db.refresh(call)
    background.add_task(process_call, call.id)
    return call_out(call)


@router.post("/phone-calls/{pc_id}/discard", response_model=PhoneCallOut)
def discard_phone_call(pc_id: int, db: DB, user: CurrentUser):
    pc = _get_phone_call(db, user, pc_id)
    if pc.status != PhoneCallStatus.unmatched:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only unmatched calls can be discarded")
    if pc.audio_path:
        Path(pc.audio_path).unlink(missing_ok=True)
    pc.status, pc.audio_path, pc.note = PhoneCallStatus.discarded, None, f"Discarded by {user.name}"[:200]
    db.commit()
    db.refresh(pc)
    return phone_call_out(pc)
