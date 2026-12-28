"""AI Call Intelligence endpoints.

Flow: upload recording / paste transcript -> background processing -> rep reviews suggestions ->
POST /apply updates the CRM. AI never changes a lead without the rep's approval.
"""

import uuid
from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.ai.llm import llm_status
from app.ai.pipeline import process_call
from app.ai.schemas import CallInsights
from app.ai.stt import stt_status
from app.api.leads import _change_stage, _set_followup
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, get_lead_or_404, is_manager, scoped_leads
from app.models import Activity, ActivityType, CallAnalysis, CallStatus, Lead, Organization, Stage, User
from app.lead_fields import CALL_EDITABLE_CORE, call_fields, normalize_value
from app.services import compute_score, org_tz

router = APIRouter(prefix="/api", tags=["call-intelligence"])

AUDIO_EXTENSIONS = {".mp3", ".m4a", ".wav", ".ogg", ".opus", ".aac", ".amr", ".3gp", ".webm", ".mp4", ".flac", ".wma"}
MIN_TRANSCRIPT_CHARS = 20
MAX_TRANSCRIPT_CHARS = 120_000


class CallOut(BaseModel):
    id: int
    lead_id: int
    lead_name: str | None
    user_id: int | None
    user_name: str | None
    status: CallStatus
    source: Literal["audio", "transcript"]
    original_filename: str | None
    duration_sec: int | None
    language: str | None
    transcript: str | None
    insights: dict | None
    error: str | None
    stt_model: str | None
    llm_model: str | None
    has_audio: bool
    origin: Literal["upload", "phone"] = "upload"
    call_at: datetime | None = None
    direction: str | None = None
    created_at: datetime
    applied_at: datetime | None


class ApplyIn(BaseModel):
    apply_requirement: bool = False
    apply_budget: bool = False
    apply_deal_value: bool = False
    apply_stage: bool = False
    apply_followup: bool = False
    mark_hot: bool = False
    # Rep-approved hot / warm / cold.
    temperature: Literal["hot", "warm", "cold"] | None = None
    # Rep-approved field values (possibly edited): name, email, company, city, requirement, budget, or "cf:<key>".
    field_values: dict[str, str] = {}
    # Rep may edit the suggested follow-up before applying (ISO datetime with timezone).
    followup_override: datetime | None = None
    notes: str | None = None


def call_out(c: CallAnalysis) -> CallOut:
    return CallOut(
        id=c.id,
        lead_id=c.lead_id,
        lead_name=c.lead.name if c.lead else None,
        user_id=c.user_id,
        user_name=c.user.name if c.user else None,
        status=CallStatus(c.status),
        source=c.source,
        original_filename=c.original_filename,
        duration_sec=c.duration_sec,
        language=c.language,
        transcript=c.transcript,
        insights=c.insights,
        error=c.error,
        stt_model=c.stt_model,
        llm_model=c.llm_model,
        has_audio=bool(c.audio_path and Path(c.audio_path).exists()),
        origin="phone" if c.origin == "phone" else "upload",
        call_at=c.call_at,
        direction=c.direction,
        created_at=c.created_at,
        applied_at=c.applied_at,
    )


def _get_call(db: Session, user: User, call_id: int) -> CallAnalysis:
    c = db.get(CallAnalysis, call_id)
    if not c or c.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Call not found")
    get_lead_or_404(db, user, c.lead_id)  # enforces rep/manager visibility
    return c


# ---------------------------------------------------------------- status
@router.get("/ai/status")
def ai_status(_: CurrentUser):
    s = get_settings()
    return {"llm": llm_status(), "stt": stt_status(), "max_upload_mb": s.max_upload_mb, "audio_extensions": sorted(AUDIO_EXTENSIONS),
            # Live coach streams audio through Sarvam (near real time) instead of 8-second clips.
            "live_streaming": bool(s.sarvam_api_key.strip())}


# ---------------------------------------------------------------- create
async def save_audio_upload(file: UploadFile, org_id: int) -> Path:
    """Stream an uploaded recording to uploads/<org>/<random><ext>, enforcing type and size limits."""
    s = get_settings()
    ext = Path(file.filename or "").suffix.lower()
    if ext not in AUDIO_EXTENSIONS:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"Unsupported audio type '{ext}'. Use MP3, M4A, WAV, OGG, AMR or similar.")
    folder = Path(s.upload_dir) / str(org_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"{uuid.uuid4().hex}{ext}"
    limit = s.max_upload_mb * 1024 * 1024
    size = 0
    try:
        with dest.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"Recording is larger than {s.max_upload_mb} MB.")
                out.write(chunk)
    except HTTPException:
        dest.unlink(missing_ok=True)
        raise
    if size == 0:
        dest.unlink(missing_ok=True)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The uploaded file is empty.")
    return dest


@router.post("/leads/{lead_id}/calls", response_model=CallOut, status_code=201)
async def create_call(
    lead_id: int,
    db: DB,
    user: CurrentUser,
    background: BackgroundTasks,
    file: UploadFile | None = File(None),
    transcript: str | None = Form(None),
    consent: bool = Form(False),
):
    lead = get_lead_or_404(db, user, lead_id)
    text = (transcript or "").strip()
    has_file = file is not None and bool(file.filename)
    if has_file == bool(text):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Send either an audio file or a transcript (not both).")

    call = CallAnalysis(org_id=user.org_id, lead_id=lead.id, user_id=user.id, status=CallStatus.queued, consent_confirmed=consent)
    if has_file:
        if not consent:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Confirm that the customer consented to recording.")
        dest = await save_audio_upload(file, user.org_id)
        call.source, call.audio_path, call.original_filename = "audio", str(dest), file.filename[:255]
    else:
        if len(text) < MIN_TRANSCRIPT_CHARS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Transcript is too short to analyse.")
        if len(text) > MAX_TRANSCRIPT_CHARS:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Transcript is too long (max 120,000 characters).")
        call.source, call.transcript = "transcript", text

    db.add(call)
    db.commit()
    db.refresh(call)
    background.add_task(process_call, call.id)
    return call_out(call)


# ---------------------------------------------------------------- read
@router.get("/leads/{lead_id}/calls", response_model=list[CallOut])
def lead_calls(lead_id: int, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    rows = db.scalars(
        select(CallAnalysis)
        .where(CallAnalysis.lead_id == lead.id)
        .options(selectinload(CallAnalysis.lead), selectinload(CallAnalysis.user))
        .order_by(CallAnalysis.created_at.desc())
    )
    return [call_out(c) for c in rows]


@router.get("/calls", response_model=list[CallOut])
def recent_calls(db: DB, user: CurrentUser, status_: CallStatus | None = Query(None, alias="status"), limit: int = Query(50, le=200)):
    visible = scoped_leads(user).with_only_columns(Lead.id)
    q = (
        select(CallAnalysis)
        .where(CallAnalysis.org_id == user.org_id, CallAnalysis.lead_id.in_(visible))
        .options(selectinload(CallAnalysis.lead), selectinload(CallAnalysis.user))
        .order_by(CallAnalysis.created_at.desc())
        .limit(limit)
    )
    if status_:
        q = q.where(CallAnalysis.status == status_)
    return [call_out(c) for c in db.scalars(q)]


@router.get("/calls/{call_id}", response_model=CallOut)
def get_call(call_id: int, db: DB, user: CurrentUser):
    return call_out(_get_call(db, user, call_id))


@router.get("/calls/{call_id}/audio")
def call_audio(call_id: int, db: DB, user: CurrentUser):
    c = _get_call(db, user, call_id)
    if not c.audio_path or not Path(c.audio_path).exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No audio for this call")
    return FileResponse(c.audio_path, filename=c.original_filename or Path(c.audio_path).name)


# ---------------------------------------------------------------- actions
@router.post("/calls/{call_id}/retry", response_model=CallOut)
def retry_call(call_id: int, db: DB, user: CurrentUser, background: BackgroundTasks):
    c = _get_call(db, user, call_id)
    if c.status != CallStatus.failed:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only failed calls can be retried")
    c.status, c.error = CallStatus.queued, None
    db.commit()
    background.add_task(process_call, c.id)
    return call_out(c)


def _apply_field_values(lead: Lead, org: Organization | None, values: dict[str, str]) -> list[str]:
    """Write the rep-approved values onto the lead. Returns 'Label: old → new' lines for the call note."""
    if not values:
        return []
    known = {f["key"]: f for f in call_fields(lead, org)}
    known |= {k: {"key": k, "label": lbl, "type": "text", "options": [], "current": getattr(lead, k) or ""} for k, (lbl, _) in CALL_EDITABLE_CORE.items()}
    custom = dict(lead.custom_fields or {})
    changed = []
    for key, raw in values.items():
        f = known.get(key)
        if not f:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Unknown field: {key}")
        v = normalize_value(f, raw)
        if v is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Invalid value for {f['label']}")
        old = str(f["current"] or "")
        if v == old:
            continue
        if key.startswith("cf:"):
            custom[key[3:]] = v
        else:
            setattr(lead, key, v[: CALL_EDITABLE_CORE[key][1]])
        changed.append(f"{f['label']}: {old or '—'} → {v}")
    if custom != (lead.custom_fields or {}):
        lead.custom_fields = custom
    return changed


@router.post("/calls/{call_id}/apply", response_model=CallOut)
def apply_call(call_id: int, body: ApplyIn, db: DB, user: CurrentUser):
    c = _get_call(db, user, call_id)
    if c.status == CallStatus.applied:
        raise HTTPException(status.HTTP_409_CONFLICT, "These suggestions were already applied")
    if c.status != CallStatus.ready or not c.insights:
        raise HTTPException(status.HTTP_409_CONFLICT, "Analysis is not ready yet")
    ins = CallInsights.model_validate(c.insights)
    lead = get_lead_or_404(db, user, c.lead_id)
    org = db.get(Organization, user.org_id)
    tz = org_tz(org.timezone if org else None)
    now = utcnow()

    # 1. Log the call itself, with the AI summary as its note.
    lines = [f"AI call summary: {ins.summary}", f"Next action: {ins.next_action}"]
    if body.notes and body.notes.strip():
        lines.append(f"Rep notes: {body.notes.strip()}")
    act = Activity(
        org_id=user.org_id,
        lead_id=lead.id,
        user_id=user.id,
        type=ActivityType.call,
        outcome=ins.call_outcome,
        duration_sec=c.duration_sec,
        content="\n".join(lines),
    )
    db.add(act)
    lead.last_contacted_at = now

    # 2. Field updates the rep approved.
    if body.apply_requirement and ins.requirement:
        lead.requirement = ins.requirement[:2000]
    if body.apply_budget and ins.budget:
        lead.budget = ins.budget[:100]
    if body.apply_deal_value and ins.budget_value_inr:
        lead.deal_value = float(ins.budget_value_inr)
    if body.mark_hot or body.temperature == "hot":
        lead.temperature = "hot"
        if "hot" not in (lead.tags or []):
            lead.tags = [*(lead.tags or []), "hot"]
    elif body.temperature:
        lead.temperature = body.temperature

    changed = _apply_field_values(lead, org, body.field_values)
    if changed:
        act.content += "\nUpdated from the call: " + "; ".join(changed)

    # 3. Stage (falls back to "contacted" for a connected first call, same as manual logging).
    if body.apply_stage and ins.suggested_stage:
        _change_stage(db, lead, user, Stage(ins.suggested_stage), ins.lost_reason)
    elif ins.call_outcome == "connected" and lead.stage == Stage.new:
        _change_stage(db, lead, user, Stage.contacted, None)

    # 4. Follow-up (rep-edited time wins over the AI suggestion).
    if lead.stage not in (Stage.won, Stage.lost):
        when: datetime | None = None
        if body.followup_override is not None:
            when = body.followup_override if body.followup_override.tzinfo else body.followup_override.replace(tzinfo=tz)
        elif body.apply_followup and ins.followup_at:
            when = datetime.fromisoformat(ins.followup_at).replace(tzinfo=tz)
        if when is not None:
            if when <= now:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Follow-up time must be in the future")
            _set_followup(db, lead, when)

    db.flush()
    c.status, c.applied_at, c.activity_id = CallStatus.applied, now, act.id
    lead.updated_at = now
    lead.score = compute_score(lead, now)
    db.commit()
    db.refresh(c)
    return call_out(c)


@router.delete("/calls/{call_id}", status_code=204)
def delete_call(call_id: int, db: DB, user: CurrentUser):
    c = _get_call(db, user, call_id)
    if not is_manager(user) and c.user_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only delete your own uploads")
    if c.status in (CallStatus.queued, CallStatus.transcribing, CallStatus.analyzing):
        raise HTTPException(status.HTTP_409_CONFLICT, "Wait for processing to finish before deleting")
    if c.audio_path:
        Path(c.audio_path).unlink(missing_ok=True)
    db.delete(c)
    db.commit()
