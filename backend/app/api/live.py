"""Live Call Coach: listen to a call as it happens and warn the rep before the lead is lost.

Flow (browser drives it):
  1. Every few seconds the browser sends a short audio clip from the laptop mic -> /live/transcribe
     (Gemini audio by default, or local Whisper with LIVE_STT_PROVIDER=local_whisper; no audio is kept).
  2. With the transcript so far it asks /live/coach -> loss-risk level, signals, and what to say next.
  3. When the call ends the browser saves the full transcript through the normal Call Intelligence
     endpoint (POST /api/leads/{id}/calls), so the rep gets the full analysis and one-click CRM updates.
"""

from __future__ import annotations

import re
import uuid
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.ai.llm import AIError, GeminiProvider, get_llm, llm_status
from app.ai.schemas import LiveCoach
from app.ai.service import COMMON_RULES, run_ai
from app.ai.stt import transcribe_clip
from app.api.copilot import LANGUAGE_RULE
from app.core.config import get_settings
from app.deps import DB, CurrentUser, get_lead_or_404
from app.models import CallAnalysis, Organization
from app.lead_fields import lead_details

router = APIRouter(prefix="/api/leads/{lead_id}/live", tags=["live-call"])

MAX_CLIP_BYTES = 5 * 1024 * 1024
MAX_COACH_CHARS = 8000  # the most recent part of the call matters most

# Whisper sometimes "hears" these on silence or noise.
_HALLUCINATIONS = re.compile(
    r"^(thank you( for watching)?|thanks for watching|subscribe|you|bye|\.+|music|\[.*\]|\(.*\))[.!\s]*$",
    re.IGNORECASE,
)

SYSTEM = f"""You are Qorvex Live Call Coach. You listen to a phone call that is happening RIGHT NOW between an Indian
sales executive and a customer, and you quietly coach the executive on screen so the lead is not lost.

The transcript comes from live speech recognition through a laptop mic next to a phone on speaker: it mixes Tamil,
English and Tanglish, has errors, and does not label speakers. Infer who is speaking from context.

{COMMON_RULES}
- Focus on the LAST part of the transcript: what just happened and what the executive should say next.
- Loss signals to watch: price/budget worry, comparing competitors, "think and tell", "call later", "not now",
  "send on WhatsApp" as a brush-off, family/boss must decide, location/loan doubts, distrust, losing interest,
  short or irritated replies, the executive talking too much or pushing.
- risk_level: low = engaged and moving forward; medium = hesitation or an unhandled objection; high = the customer
  is trying to end the call, declined, or is clearly going to a competitor.
- say_now must be honest and calm: acknowledge the concern, then move to a small concrete next step (visit,
  call-back time, sending specific details). Never invent discounts, offers, approvals or prices. No pressure or
  false urgency.
- Spoken and short: 1-2 sentences, no emojis."""


SCRIPT_RULE = {
    "": "Write Tamil words in Roman (English) letters, the way people type Tanglish; English words in English.",
    "ta": "Write Tamil in Tamil script; English words in English.",
    "en": "Write in English.",
    "hi": "Write Hindi words in Roman letters (Hinglish); English words in English.",
}


def _gemini_transcribe(data: bytes, mime: str, language: str, context: str) -> tuple[str, str | None]:
    llm = get_llm()
    if not isinstance(llm, GeminiProvider):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, llm_status()["hint"] or "Gemini is not configured for live transcription.")
    instructions = (
        "This is a few seconds of audio from a LIVE phone sales call in India (phone on speaker, laptop mic). "
        "Transcribe exactly what is said. " + SCRIPT_RULE[language] + " "
        "If you can tell who is speaking, start each line with 'Rep:' (the salesperson) or 'Customer:'. "
        "Output ONLY the transcript. If there is no clear speech, output nothing. Never add words that were not said.\n"
        f"Previous words, for context only (do not repeat them): {context or '(start of call)'}"
    )
    return llm.transcribe_audio(data=data, mime_type=mime, instructions=instructions), None


class LiveText(BaseModel):
    text: str
    language: str | None


class CoachIn(BaseModel):
    transcript: str = Field(min_length=10, max_length=200_000)
    language: Literal["tanglish", "tamil", "english", "hindi"] = "tanglish"


@router.post("/transcribe", response_model=LiveText)
def live_transcribe(
    lead_id: int,
    db: DB,
    user: CurrentUser,
    file: UploadFile = File(...),
    consent: bool = Form(False),
    language: str = Form(""),
    context: str = Form(""),
):
    """Transcribe one short clip. Sync on purpose: FastAPI runs it in a worker thread."""
    get_lead_or_404(db, user, lead_id)
    if not consent:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Confirm that the customer agreed to AI listening on this call.")
    if language not in ("", "ta", "en", "hi"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "language must be '', 'ta', 'en' or 'hi'")
    data = file.file.read(MAX_CLIP_BYTES + 1)
    if len(data) > MAX_CLIP_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Audio clip is too large.")
    if len(data) < 1000:  # an empty/too-short clip: nothing to transcribe
        return LiveText(text="", language=None)

    mime = (file.content_type or "audio/webm").split(";")[0].strip()
    if not mime.startswith("audio/"):
        mime = "audio/webm"
    try:
        if get_settings().live_stt_provider == "gemini":
            text, lang = _gemini_transcribe(data, mime, language, context[-300:])
        else:
            folder = Path(get_settings().upload_dir) / "live-tmp"
            folder.mkdir(parents=True, exist_ok=True)
            tmp = folder / f"{uuid.uuid4().hex}.webm"
            try:
                tmp.write_bytes(data)
                text, lang = transcribe_clip(str(tmp), language=language or None, context=context[-300:])
            finally:
                tmp.unlink(missing_ok=True)  # never keep live audio
    except AIError as e:
        code = status.HTTP_503_SERVICE_UNAVAILABLE if e.busy else status.HTTP_422_UNPROCESSABLE_CONTENT
        raise HTTPException(code, e.message) from e
    text = text.strip()
    if _HALLUCINATIONS.match(text):
        text = ""
    return LiveText(text=text, language=lang)


@router.post("/coach", response_model=LiveCoach)
def live_coach(lead_id: int, body: CoachIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    org = db.get(Organization, user.org_id)
    ctx = [
        f"Selling company: {org.name if org else 'unknown'} (industry: {org.industry if org and org.industry else 'unknown'})",
        f"Customer: {lead.name} | stage: {lead.stage} | city: {lead.city or 'unknown'} | source: {lead.source or 'unknown'}",
        f"Known requirement: {lead.requirement or 'unknown'} | known budget: {lead.budget or 'unknown'}",
    ]
    if lead.custom_fields:
        ctx.append(lead_details(lead))
    last = db.scalar(
        select(CallAnalysis)
        .where(CallAnalysis.lead_id == lead.id, CallAnalysis.insights.is_not(None))
        .order_by(CallAnalysis.created_at.desc())
        .limit(1)
    )
    if last and last.insights:
        ctx.append(f"Previous call summary: {last.insights.get('summary', '')}")
    transcript = body.transcript.strip()
    if len(transcript) > MAX_COACH_CHARS:
        transcript = "…" + transcript[-MAX_COACH_CHARS:]
    prompt = (
        "<data>\n" + "\n".join(ctx) + "\n</data>\n\n"
        "<live_transcript>\n" + transcript + "\n</live_transcript>\n\n"
        f"Language for say_now and ask_next: {LANGUAGE_RULE[body.language]}\n"
        "All other fields in English. Return the JSON."
    )
    coach, _ = run_ai(SYSTEM, prompt, LiveCoach)
    coach.risk_score = max(0, min(100, coach.risk_score))
    coach.signals = coach.signals[:3]
    coach.avoid = coach.avoid[:2]
    coach.still_missing = coach.still_missing[:3]
    return coach
