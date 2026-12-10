"""Calling from the CRM: the rep clicks Call on a lead, talks through the browser (headset), the Live Coach listens,
and the recording goes through the normal phone-call flow (ingest_call -> AI analysis -> rep reviews -> apply).

Each company turns calling on in CRM > Phone calls > Settings (admins only); stored in Organization.call_settings.

Modes
  off   No Call button.
  demo  Local demo. No real call is placed: the browser plays a recorded customer voice, records the
        conversation (rep mic + customer) and uploads it here when the rep hangs up. Nothing is charged.
  (Exotel / Plivo come later. There the provider places the call and records it, and a signed webhook reports
  the finished call to ingest_call; the browser side and everything after ingest stays the same.)
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel

from app.ai.pipeline import process_call
from app.api.calls import save_audio_upload
from app.api.phone import CallRejected, PhoneCallOut, ingest_call
from app.deps import DB, CurrentUser, get_lead_or_404
from app.models import Organization, Role, User

router = APIRouter(prefix="/api/telephony", tags=["telephony"])

CallMode = Literal["off", "demo"]
PROVIDER_OF: dict[str, str] = {"off": "none", "demo": "fake"}  # mode -> browser dialer implementation


def call_mode(org: Organization) -> CallMode:
    mode = (org.call_settings or {}).get("mode")
    return mode if mode in PROVIDER_OF else "off"


class TelephonyStatus(BaseModel):
    provider: str
    enabled: bool
    demo: bool  # the customer is a recording, no real call


@router.get("/status", response_model=TelephonyStatus)
def telephony_status(db: DB, user: CurrentUser):
    mode = call_mode(db.get(Organization, user.org_id))
    return TelephonyStatus(provider=PROVIDER_OF[mode], enabled=mode != "off", demo=mode == "demo")


class CallSettings(BaseModel):
    mode: CallMode


@router.get("/settings", response_model=CallSettings)
def get_call_settings(db: DB, user: CurrentUser):
    return CallSettings(mode=call_mode(db.get(Organization, user.org_id)))


@router.put("/settings", response_model=CallSettings)
def put_call_settings(body: CallSettings, db: DB, user: CurrentUser):
    require_admin(user)
    org = db.get(Organization, user.org_id)
    org.call_settings = {**(org.call_settings or {}), "mode": body.mode}  # new dict so SQLAlchemy sees the change
    db.commit()
    return CallSettings(mode=call_mode(org))


def require_admin(user: User) -> None:
    if user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an admin can change calling settings")


class DemoCallOut(BaseModel):
    phone_call: PhoneCallOut
    call_analysis_id: int | None


@router.post("/fake/calls", response_model=DemoCallOut)
async def finish_demo_call(
    db: DB,
    user: CurrentUser,
    background: BackgroundTasks,
    lead_id: int = Form(...),
    call_id: str = Form(..., min_length=8, max_length=64),
    started_at: datetime = Form(...),
    duration_sec: int = Form(..., ge=0, le=86_400),
    file: UploadFile | None = File(None),
):
    """The demo dialer reports a finished call with its recording (real providers do this via webhook)."""
    if call_mode(db.get(Organization, user.org_id)) != "demo":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Demo calling is off")
    lead = get_lead_or_404(db, user, lead_id)
    saved = await save_audio_upload(file, user.org_id) if file is not None and file.filename else None
    try:
        out, queued = ingest_call(
            db,
            user,
            external_id=f"demo:{call_id}",
            phone=lead.phone or "",
            direction="outgoing",
            started_at=started_at,
            duration_sec=duration_sec,
            audio=saved,
            filename=f"Demo call {lead.name}.webm"[:255],
            lead=lead,
        )
    except CallRejected as e:
        if saved:
            saved.unlink(missing_ok=True)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    if queued:
        background.add_task(process_call, queued)
    return DemoCallOut(phone_call=out, call_analysis_id=out.call_analysis_id)
