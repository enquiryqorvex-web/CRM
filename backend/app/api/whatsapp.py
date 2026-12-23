"""WhatsApp Business: settings, Meta webhook, inbox, AI assistant, templates, bulk campaigns, tools and public API."""

import csv
import hashlib
import hmac
import io
import json
import re
import secrets
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, File, Form, Header, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from app import accounts_wa
from app.ai import billing
from app.ai.llm import AIError
from app.ai.service import run_ai
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, is_manager
from app.lead_fields import fields_for
from app.models import Activity, ActivityType, CallOutcome, Lead, Organization, Stage, User
from app.services import compute_score
from app.wa_models import WaAccount, WaCampaign, WaConversation, WaFlow, WaHandoff, WaMessage, WaRecipient, WaTemplate
from app.whatsapp import ai as wai
from app.whatsapp import flow_masters as fm
from app.whatsapp import flows
from app.whatsapp import handoff
from app.whatsapp import service as svc
from app.whatsapp import voice as wvoice
from app.whatsapp.crypto import decrypt, encrypt, hash_key
from app.whatsapp.meta import MetaClient, MetaError, var_count

router = APIRouter(prefix="/api/whatsapp", tags=["whatsapp"])


def _err(e: svc.SendError):
    return HTTPException(e.status, e.message)


# ================================================================== settings
class AccountOut(BaseModel):
    mode: Literal["test", "live"]
    status: str
    status_detail: str | None
    phone_number_id: str | None
    waba_id: str | None
    display_phone: str | None
    verified_name: str | None
    quality_rating: str | None
    has_token: bool
    token_unreadable: bool
    has_app_secret: bool
    webhook_url: str
    verify_token: str
    last_webhook_at: datetime | None
    api_key_hint: str | None
    graph_version: str


def _account_out(acc: WaAccount, request: Request) -> AccountOut:
    base = (get_settings().public_api_url or str(request.base_url)).rstrip("/")
    return AccountOut(
        mode=acc.mode, status=acc.status, status_detail=acc.status_detail, phone_number_id=acc.phone_number_id, waba_id=acc.waba_id,
        display_phone=acc.display_phone, verified_name=acc.verified_name, quality_rating=acc.quality_rating,
        has_token=bool(acc.access_token_enc), token_unreadable=bool(acc.access_token_enc) and decrypt(acc.access_token_enc) is None,
        has_app_secret=bool(acc.app_secret_enc), webhook_url=f"{base}/api/whatsapp/webhook", verify_token=acc.verify_token,
        last_webhook_at=acc.last_webhook_at, api_key_hint=acc.api_key_hint, graph_version=get_settings().meta_graph_version,
    )


@router.get("/account", response_model=AccountOut)
def get_account(request: Request, db: DB, user: CurrentUser):
    return _account_out(svc.get_account(db, user.org_id), request)


class AccountIn(BaseModel):
    mode: Literal["test", "live"] | None = None
    phone_number_id: str | None = Field(default=None, max_length=40)
    waba_id: str | None = Field(default=None, max_length=40)
    access_token: str | None = Field(default=None, max_length=1000)  # write-only; "" clears
    app_secret: str | None = Field(default=None, max_length=200)


@router.put("/account", response_model=AccountOut)
def save_account(body: AccountIn, request: Request, db: DB, user: Manager):
    acc = svc.get_account(db, user.org_id)
    data = body.model_dump(exclude_unset=True)
    for k in ("phone_number_id", "waba_id"):
        if k in data:
            v = re.sub(r"\D", "", data[k] or "")
            if v and db.scalar(select(WaAccount.id).where(WaAccount.phone_number_id == v, WaAccount.org_id != user.org_id)) and k == "phone_number_id":
                raise HTTPException(409, "This WhatsApp number is already connected to another company.")
            setattr(acc, k, v or None)
    if "access_token" in data:
        acc.access_token_enc = encrypt((data["access_token"] or "").strip() or None)
    if "app_secret" in data:
        acc.app_secret_enc = encrypt((data["app_secret"] or "").strip() or None)
    if "mode" in data:
        if data["mode"] == "live" and not (acc.phone_number_id and acc.access_token_enc):
            raise HTTPException(422, "Add the Phone number ID and access token before going live.")
        acc.mode = data["mode"]
    if {"phone_number_id", "access_token"} & data.keys():
        acc.status, acc.status_detail = "not_connected", None  # new credentials: run Test connection again
    db.commit()
    return _account_out(acc, request)


@router.post("/account/test", response_model=AccountOut)
def test_account(request: Request, db: DB, user: Manager):
    """Ask Meta for the number's details: proves the IDs and token work."""
    acc = svc.get_account(db, user.org_id)
    live = acc.mode
    acc.mode = "live"  # always test the real credentials
    try:
        info = MetaClient(acc).phone_info()
        acc.display_phone = info.get("display_phone_number")
        acc.verified_name = info.get("verified_name")
        acc.quality_rating = info.get("quality_rating")
        acc.status, acc.status_detail = "connected", None
    except MetaError as e:
        acc.status, acc.status_detail = "error", e.message
    acc.mode = live
    db.commit()
    return _account_out(acc, request)


class ApiKeyOut(BaseModel):
    api_key: str


@router.post("/account/api-key", response_model=ApiKeyOut)
def new_api_key(db: DB, user: Manager):
    acc = svc.get_account(db, user.org_id)
    key = "qvx_" + secrets.token_urlsafe(32)
    acc.api_key_hash, acc.api_key_hint = hash_key(key), key[:8] + "…" + key[-4:]
    db.commit()
    return ApiKeyOut(api_key=key)


@router.delete("/account/api-key", status_code=204)
def revoke_api_key(db: DB, user: Manager):
    acc = svc.get_account(db, user.org_id)
    acc.api_key_hash = acc.api_key_hint = None
    db.commit()


@router.post("/account/rotate-verify-token", response_model=AccountOut)
def rotate_verify_token(request: Request, db: DB, user: Manager):
    acc = svc.get_account(db, user.org_id)
    acc.verify_token = secrets.token_urlsafe(24)
    db.commit()
    return _account_out(acc, request)


# ================================================================== Meta webhook (public)
@router.get("/webhook", include_in_schema=False)
def verify_webhook(db: DB, mode: str = Query("", alias="hub.mode"), token: str = Query("", alias="hub.verify_token"),
                   challenge: str = Query("", alias="hub.challenge")):
    if mode == "subscribe" and token and db.scalar(select(WaAccount.id).where(WaAccount.verify_token == token)):
        return PlainTextResponse(challenge)
    raise HTTPException(403, "Verification failed")


@router.post("/webhook", include_in_schema=False)
async def receive_webhook(request: Request, bg: BackgroundTasks, db: DB, x_hub_signature_256: str = Header(default="")):
    raw = await request.body()
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "Bad JSON") from None
    # Signature: checked with the app secret of the company that owns the number (when they added one).
    pnids = {(c.get("value", {}).get("metadata") or {}).get("phone_number_id") for e in payload.get("entry", []) for c in e.get("changes", [])}
    for acc in db.scalars(select(WaAccount).where(WaAccount.phone_number_id.in_([p for p in pnids if p]))):
        secret = decrypt(acc.app_secret_enc)
        if secret:
            good = "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(good, x_hub_signature_256):
                raise HTTPException(403, "Bad signature")
    voice_jobs: list[tuple[int, bool]] = []
    handoffs: list[tuple[int, str, str | None]] = []
    order_jobs: list[int] = []
    for conv_id in svc.handle_webhook(db, payload, voice_jobs, order_jobs=order_jobs, handoffs=handoffs):
        bg.add_task(svc.assistant_reply, conv_id)
    for msg_id, reply in voice_jobs:
        bg.add_task(wvoice.process, msg_id, reply)
    for msg_id in order_jobs:  # dealers' orders → AI Accounts (reading may take a few seconds: not inside Meta's request)
        bg.add_task(accounts_wa.capture, msg_id)
    for conv_id, reason, mtype in handoffs:
        bg.add_task(handoff.run, conv_id, reason, mtype)
    return {"ok": True}


# ================================================================== inbox
class ConvOut(BaseModel):
    id: int
    wa_id: str
    name: str | None
    lead_id: int | None
    lead_name: str | None = None
    lead_stage: str | None = None
    assigned_to: int | None
    assignee_name: str | None = None
    status: str
    needs_human: bool
    bot_paused: bool
    opted_out: bool
    unread: int
    last_message_at: datetime | None
    last_inbound_at: datetime | None
    last_preview: str | None
    window_open: bool
    window_closes_at: datetime | None


class MsgOut(BaseModel):
    id: int
    direction: str
    type: str
    body: str | None
    template_name: str | None
    status: str
    error: str | None
    sender: str
    user_name: str | None = None
    created_at: datetime
    voice: dict | None = None  # Voice Note Intelligence (incoming audio)
    has_audio: bool = False
    has_media: bool = False  # incoming photo / video / document that can be opened (GET /messages/{id}/media)
    media_mime: str | None = None


def _conv_out(c: WaConversation) -> ConvOut:
    return ConvOut(
        id=c.id, wa_id=c.wa_id, name=c.name, lead_id=c.lead_id, lead_name=c.lead.name if c.lead else None,
        lead_stage=c.lead.stage if c.lead else None, assigned_to=c.assigned_to, assignee_name=c.assignee.name if c.assignee else None,
        status=c.status, needs_human=c.needs_human, bot_paused=c.bot_paused, opted_out=c.opted_out, unread=c.unread or 0,
        last_message_at=c.last_message_at, last_inbound_at=c.last_inbound_at, last_preview=c.last_preview,
        window_open=svc.window_open(c), window_closes_at=(c.last_inbound_at + svc.WINDOW) if c.last_inbound_at else None,
    )


def _msg_out(m: WaMessage) -> MsgOut:
    voice = None
    if m.voice is not None:
        voice = {k: v for k, v in m.voice.items() if k != "file"}
    return MsgOut(id=m.id, direction=m.direction, type=m.type, body=m.body, template_name=m.template_name, status=m.status,
                  error=m.error, sender=m.sender, user_name=m.user.name if m.user else None, created_at=m.created_at,
                  voice=voice, has_audio=bool(m.voice and m.voice.get("file")) or (m.type == "audio" and bool(m.media_id)),
                  has_media=m.type in MEDIA_TYPES and (bool(m.media_id) or _media_path(m) is not None),
                  media_mime=m.media_mime if m.type in MEDIA_TYPES else None)


def _scoped(user: User):
    q = select(WaConversation).where(WaConversation.org_id == user.org_id)
    if not is_manager(user):
        q = q.outerjoin(Lead, Lead.id == WaConversation.lead_id).where(or_(WaConversation.assigned_to == user.id, Lead.owner_id == user.id))
    return q


def _conv(db, user: User, conv_id: int) -> WaConversation:
    c = db.scalar(_scoped(user).where(WaConversation.id == conv_id))
    if not c:
        raise HTTPException(404, "Chat not found")
    return c


class InboxOut(BaseModel):
    items: list[ConvOut]
    counts: dict[str, int]


@router.get("/conversations", response_model=InboxOut)
def list_conversations(db: DB, user: CurrentUser, q: str | None = None,
                       filter: Literal["all", "unread", "needs_human", "mine", "unassigned", "closed"] = "all", limit: int = Query(100, le=300)):
    base = _scoped(user).where(WaConversation.last_message_at.is_not(None))  # a contact with no messages yet isn't a chat
    sub = base.subquery()
    counts = {
        "all": db.scalar(select(func.count()).select_from(sub).where(sub.c.status == "open")) or 0,
        "unread": db.scalar(select(func.count()).select_from(sub).where(sub.c.unread > 0)) or 0,
        "needs_human": db.scalar(select(func.count()).select_from(sub).where(sub.c.needs_human.is_(True), sub.c.status == "open")) or 0,
        "mine": db.scalar(select(func.count()).select_from(sub).where(sub.c.assigned_to == user.id, sub.c.status == "open")) or 0,
        "unassigned": db.scalar(select(func.count()).select_from(sub).where(sub.c.assigned_to.is_(None), sub.c.status == "open")) or 0,
    }
    qq = base
    if filter == "closed":
        qq = qq.where(WaConversation.status == "closed")
    elif filter != "unread":
        qq = qq.where(WaConversation.status == "open")
    if filter == "unread":
        qq = qq.where(WaConversation.unread > 0)
    elif filter == "needs_human":
        qq = qq.where(WaConversation.needs_human.is_(True))
    elif filter == "mine":
        qq = qq.where(WaConversation.assigned_to == user.id)
    elif filter == "unassigned":
        qq = qq.where(WaConversation.assigned_to.is_(None))
    if q and q.strip():
        like = f"%{q.strip()}%"
        in_msgs = select(WaMessage.id).where(WaMessage.conversation_id == WaConversation.id, WaMessage.body.ilike(like)).exists()
        qq = qq.where(or_(WaConversation.name.ilike(like), WaConversation.wa_id.like(f"%{re.sub(r'[^0-9]', '', q) or '~'}%"),
                          WaConversation.last_preview.ilike(like), in_msgs))  # any message, incl. voice note transcripts
    rows = db.scalars(qq.order_by(WaConversation.last_message_at.desc().nulls_last(), WaConversation.id.desc()).limit(limit)).all()
    return InboxOut(items=[_conv_out(c) for c in rows], counts=counts)


class ThreadOut(BaseModel):
    conversation: ConvOut
    messages: list[MsgOut]
    handoff: "HandoffOut | None" = None


@router.get("/conversations/{conv_id}", response_model=ThreadOut)
def get_thread(conv_id: int, db: DB, user: CurrentUser, mark_read: bool = True):
    c = _conv(db, user, conv_id)
    msgs = db.scalars(select(WaMessage).where(WaMessage.conversation_id == c.id).order_by(WaMessage.created_at.desc(), WaMessage.id.desc()).limit(300)).all()
    if mark_read and c.unread:
        c.unread = 0
        db.commit()
    h = handoff.latest(db, c.id)
    return ThreadOut(conversation=_conv_out(c), messages=[_msg_out(m) for m in reversed(msgs)], handoff=_handoff_out(h) if h else None)


class TextIn(BaseModel):
    text: str = Field(min_length=1, max_length=4096)


@router.post("/conversations/{conv_id}/messages", response_model=MsgOut)
def send_message(conv_id: int, body: TextIn, db: DB, user: CurrentUser):
    c = _conv(db, user, conv_id)
    acc = svc.get_account(db, user.org_id)
    try:
        m = svc.send_text(db, acc, c, body.text.strip(), sender="user", user_id=user.id)
    except svc.SendError as e:
        raise _err(e) from e
    svc.drop_drafts(db, c.id)  # a person wrote their own reply: the AI's draft is no longer needed
    if c.assigned_to is None:
        c.assigned_to = user.id
    c.needs_human = False
    _log_activity(db, c, user, body.text)
    db.commit()
    return _msg_out(m)


def _log_activity(db, c: WaConversation, user: User, text: str):
    if c.lead_id:
        db.add(Activity(org_id=c.org_id, lead_id=c.lead_id, user_id=user.id, type=ActivityType.whatsapp, content=text[:2000]))
        lead = db.get(Lead, c.lead_id)
        if lead:
            lead.last_contacted_at = utcnow()


class TemplateSendIn(BaseModel):
    template_id: int
    params: list[str] = []


@router.post("/conversations/{conv_id}/template", response_model=MsgOut)
def send_template_msg(conv_id: int, body: TemplateSendIn, db: DB, user: CurrentUser):
    c = _conv(db, user, conv_id)
    tpl = db.scalar(select(WaTemplate).where(WaTemplate.id == body.template_id, WaTemplate.org_id == user.org_id))
    if not tpl:
        raise HTTPException(404, "Template not found")
    try:
        m = svc.send_template(db, svc.get_account(db, user.org_id), c, tpl, body.params, sender="user", user_id=user.id)
    except svc.SendError as e:
        raise _err(e) from e
    _log_activity(db, c, user, f"Template: {tpl.name}\n{m.body}")
    db.commit()
    return _msg_out(m)


class ConvPatch(BaseModel):
    assigned_to: int | None = None
    status: Literal["open", "closed"] | None = None
    bot_paused: bool | None = None
    needs_human: bool | None = None
    name: str | None = Field(default=None, max_length=200)


@router.patch("/conversations/{conv_id}", response_model=ConvOut)
def update_conversation(conv_id: int, body: ConvPatch, db: DB, user: CurrentUser):
    c = _conv(db, user, conv_id)
    data = body.model_dump(exclude_unset=True)
    if "assigned_to" in data:
        uid = data.pop("assigned_to")
        if uid is not None:
            if not db.scalar(select(User.id).where(User.id == uid, User.org_id == user.org_id, User.is_active.is_(True))):
                raise HTTPException(422, "Unknown user")
            if not is_manager(user) and uid != user.id:
                raise HTTPException(403, "Only managers can assign chats to others")
        c.assigned_to = uid
    for k, v in data.items():
        setattr(c, k, v)
    db.commit()
    return _conv_out(c)


class StartIn(BaseModel):
    lead_id: int | None = None
    phone: str | None = None
    name: str | None = None


@router.post("/conversations/start", response_model=ConvOut)
def start_conversation(body: StartIn, db: DB, user: CurrentUser):
    """Open (or find) the chat for a lead or a phone number."""
    lead = None
    if body.lead_id:
        from app.deps import get_lead_or_404

        lead = get_lead_or_404(db, user, body.lead_id)
        phone = lead.phone
    else:
        phone = body.phone
    wa = svc.wa_digits(phone)
    if not wa:
        raise HTTPException(422, "This lead has no valid mobile number")
    c = svc.conversation_for(db, user.org_id, wa, (lead.name if lead else body.name))
    if lead and not c.lead_id:
        c.lead_id = lead.id
    if c.assigned_to is None:
        c.assigned_to = lead.owner_id if lead and lead.owner_id else user.id
    db.commit()
    return _conv_out(c)


@router.post("/conversations/{conv_id}/lead", response_model=ConvOut)
def lead_from_conversation(conv_id: int, db: DB, user: CurrentUser):
    c = _conv(db, user, conv_id)
    if c.lead_id:
        raise HTTPException(409, "Already linked to a lead")
    existing = svc.find_lead(db, user.org_id, c.wa_id)
    if existing:
        c.lead_id = existing.id
    else:
        if c.assigned_to is None and not is_manager(user):
            c.assigned_to = user.id
        svc.create_lead_from_conv(db, c, user.id)
    db.commit()
    return _conv_out(c)


class SimulateIn(BaseModel):
    phone: str
    name: str | None = None
    text: str = Field(min_length=1, max_length=2000)


@router.post("/simulate", response_model=ConvOut)
def simulate_incoming(body: SimulateIn, bg: BackgroundTasks, db: DB, user: CurrentUser):
    """Test mode: pretend a customer messaged you, to try the inbox and the assistant without Meta."""
    acc = svc.get_account(db, user.org_id)
    if acc.mode == "live":
        raise HTTPException(409, "Simulator works in test mode only.")
    wa = svc.wa_digits(body.phone)
    if not wa:
        raise HTTPException(422, "Enter a valid mobile number")
    jobs: list[tuple[int, str, str | None]] = []
    order_jobs: list[int] = []
    c, reply = svc.ingest_inbound(db, acc, wa, body.name, body.text.strip(), handoffs=jobs, order_jobs=order_jobs)
    if reply:
        bg.add_task(svc.assistant_reply, c.id)
    for msg_id in order_jobs:
        bg.add_task(accounts_wa.capture, msg_id)
    for conv_id, reason, mtype in jobs:
        bg.add_task(handoff.run, conv_id, reason, mtype)
    return _conv_out(c)


@router.post("/simulate/voice", response_model=ConvOut)
async def simulate_voice(bg: BackgroundTasks, db: DB, user: CurrentUser, file: UploadFile = File(...), phone: str = Form(...),
                         name: str | None = Form(None)):
    """Test mode: pretend a customer sent a WhatsApp voice note (upload or record one) to try Voice Note Intelligence."""
    acc = svc.get_account(db, user.org_id)
    if acc.mode == "live":
        raise HTTPException(409, "Simulator works in test mode only.")
    wa = svc.wa_digits(phone)
    if not wa:
        raise HTTPException(422, "Enter a valid mobile number")
    data = await file.read(wvoice.MAX_BYTES + 1)
    if not data:
        raise HTTPException(422, "The audio file is empty")
    if len(data) > wvoice.MAX_BYTES:
        raise HTTPException(413, "Voice notes can be at most 16 MB (WhatsApp's limit)")
    jobs: list[tuple[int, bool]] = []
    c, _ = svc.ingest_inbound(db, acc, wa, (name or "").strip() or None, wvoice.PREFIX, mtype="audio",
                              media_mime=file.content_type, voice_jobs=jobs)
    for msg_id, reply in jobs:
        m = db.get(WaMessage, msg_id)
        m.voice = {**(m.voice or {}), "file": wvoice.save_audio(user.org_id, msg_id, data, file.content_type, file.filename)}
        db.commit()
        bg.add_task(wvoice.process, msg_id, reply)
    return _conv_out(c)


def _voice_msg(db, user: User, msg_id: int) -> WaMessage:
    m = db.scalar(select(WaMessage).where(WaMessage.id == msg_id, WaMessage.org_id == user.org_id, WaMessage.type == "audio"))
    if not m:
        raise HTTPException(404, "Voice note not found")
    _conv(db, user, m.conversation_id)  # reps: only their own chats
    return m


@router.get("/messages/{msg_id}/audio")
def voice_audio(msg_id: int, db: DB, user: CurrentUser):
    """Play a customer's voice note in the inbox (downloaded from Meta the first time if needed)."""
    m = _voice_msg(db, user, msg_id)
    path = wvoice.audio_path(m)
    if path is None and m.media_id:
        try:
            data, mime = MetaClient(svc.get_account(db, user.org_id)).download_media(m.media_id, wvoice.MAX_BYTES)
        except MetaError as e:
            raise HTTPException(502, e.message) from e
        m.voice = {**(m.voice or {}), "file": wvoice.save_audio(m.org_id, m.id, data, mime or m.media_mime)}
        db.commit()
        path = wvoice.audio_path(m)
    if path is None:
        raise HTTPException(404, "The audio for this voice note isn't available")
    return FileResponse(path, media_type=wvoice.mime_of(path))


@router.post("/messages/{msg_id}/voice", response_model=MsgOut)
def voice_retry(msg_id: int, bg: BackgroundTasks, db: DB, user: CurrentUser):
    """Run Voice Note Intelligence again (e.g. after the AI was busy). Never sends anything to the customer."""
    m = _voice_msg(db, user, msg_id)
    m.voice = {**(m.voice or {}), "status": "processing", "error": None}
    db.commit()
    bg.add_task(wvoice.process, m.id, False)
    return _msg_out(m)


# ------------------------------------------------------------------ approve mode: AI drafts
class ApproveIn(BaseModel):
    text: str | None = Field(default=None, max_length=4096)  # edited text; empty = send the draft as it is


def _draft(db, user: User, msg_id: int) -> WaMessage:
    m = db.scalar(select(WaMessage).where(WaMessage.id == msg_id, WaMessage.org_id == user.org_id, WaMessage.status == "draft"))
    if not m:
        raise HTTPException(404, "This draft was already sent or replaced")
    _conv(db, user, m.conversation_id)
    return m


@router.post("/messages/{msg_id}/approve", response_model=MsgOut)
def approve_draft(msg_id: int, body: ApproveIn, db: DB, user: CurrentUser):
    """Approve mode: send the AI's draft reply (edited or as it is)."""
    m = _draft(db, user, msg_id)
    c = db.get(WaConversation, m.conversation_id)
    text = (body.text or "").strip() or (m.body or "")
    db.delete(m)
    db.flush()
    try:
        sent = svc.send_text(db, svc.get_account(db, user.org_id), c, text, sender="assistant", user_id=user.id)
    except svc.SendError as e:
        db.rollback()
        raise _err(e) from e
    return _msg_out(sent)


@router.delete("/messages/{msg_id}", status_code=204)
def discard_draft(msg_id: int, db: DB, user: CurrentUser):
    db.delete(_draft(db, user, msg_id))
    db.commit()


# ------------------------------------------------------------------ photos, videos, documents
MEDIA_TYPES = ("image", "video", "document", "sticker")
MEDIA_MAX = 16 * 1024 * 1024
MEDIA_EXT = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "video/mp4": ".mp4",
             "video/3gpp": ".3gp", "application/pdf": ".pdf", "text/plain": ".txt", "application/msword": ".doc",
             "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
             "application/vnd.ms-excel": ".xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx"}
SIM_MEDIA = {"image/jpeg", "image/png", "image/webp", "application/pdf"}


def _media_dir(org_id: int):
    from pathlib import Path

    d = Path(get_settings().upload_dir) / "wa_media" / str(org_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def _media_path(m: WaMessage):
    found = sorted(_media_dir(m.org_id).glob(f"{m.id}.*"))
    return found[0] if found else None


def _save_media(m: WaMessage, data: bytes, mime: str | None) -> None:
    ext = MEDIA_EXT.get((mime or "").split(";")[0].strip().lower(), ".bin")
    (_media_dir(m.org_id) / f"{m.id}{ext}").write_bytes(data)


@router.get("/messages/{msg_id}/media")
def message_media(msg_id: int, db: DB, user: CurrentUser):
    """Open a photo / video / document the customer sent (downloaded from Meta the first time, then kept)."""
    m = db.scalar(select(WaMessage).where(WaMessage.id == msg_id, WaMessage.org_id == user.org_id, WaMessage.type.in_(MEDIA_TYPES)))
    if not m:
        raise HTTPException(404, "File not found")
    _conv(db, user, m.conversation_id)  # reps: only their own chats
    path = _media_path(m)
    if path is None and m.media_id:
        try:
            data, mime = MetaClient(svc.get_account(db, user.org_id)).download_media(m.media_id, MEDIA_MAX)
        except MetaError as e:
            raise HTTPException(502, e.message) from e
        if not m.media_mime:
            m.media_mime = mime
            db.commit()
        _save_media(m, data, mime or m.media_mime)
        path = _media_path(m)
    if path is None:
        raise HTTPException(404, "This file isn't available any more")
    mime = (m.media_mime or "application/octet-stream").split(";")[0]
    if mime not in MEDIA_EXT:  # never let a customer's file render as a web page in the CRM
        mime = "application/octet-stream"
    return FileResponse(path, media_type=mime, headers={"X-Content-Type-Options": "nosniff"})


@router.post("/simulate/media", response_model=ConvOut)
async def simulate_media(bg: BackgroundTasks, db: DB, user: CurrentUser, file: UploadFile = File(...), phone: str = Form(...),
                         name: str | None = Form(None), caption: str | None = Form(None, max_length=1000)):
    """Test mode: pretend a customer sent a photo or PDF, to try the inbox and the hand-off to the team."""
    acc = svc.get_account(db, user.org_id)
    if acc.mode == "live":
        raise HTTPException(409, "Simulator works in test mode only.")
    wa = svc.wa_digits(phone)
    if not wa:
        raise HTTPException(422, "Enter a valid mobile number")
    mime = (file.content_type or "").split(";")[0].lower()
    if mime not in SIM_MEDIA:
        raise HTTPException(422, "Choose a JPG, PNG, WEBP photo or a PDF")
    data = await file.read(MEDIA_MAX + 1)
    if not data:
        raise HTTPException(422, "The file is empty")
    if len(data) > MEDIA_MAX:
        raise HTTPException(413, "Files can be at most 16 MB")
    mtype = "document" if mime == "application/pdf" else "image"
    cap = (caption or "").strip() or (file.filename if mtype == "document" else "") or ""
    jobs: list[tuple[int, str, str | None]] = []
    c, reply = svc.ingest_inbound(db, acc, wa, (name or "").strip() or None, f"[{mtype}] {cap}".strip(), mtype=mtype,
                                  media_mime=mime, handoffs=jobs)
    m = db.scalar(select(WaMessage).where(WaMessage.conversation_id == c.id, WaMessage.direction == "in").order_by(WaMessage.id.desc()).limit(1))
    if m:
        _save_media(m, data, mime)
    if reply:
        bg.add_task(svc.assistant_reply, c.id)
    for conv_id, reason, mt in jobs:
        bg.add_task(handoff.run, conv_id, reason, mt)
    return _conv_out(c)


# ================================================================== contacts
SOURCE = {"customer": "Messaged you", "campaign": "Broadcast", "api": "API", "user": "You messaged", "assistant": "You messaged",
          "flow": "You messaged"}


class ContactOut(BaseModel):
    id: int
    name: str | None
    wa_id: str
    email: str | None
    tags: list[str]
    notes: str | None
    lead_id: int | None
    lead_name: str | None
    lead_stage: str | None
    assignee_name: str | None
    opted_out: bool
    source: str
    messages: int
    last_message_at: datetime | None
    last_preview: str | None
    created_at: datetime


class ContactList(BaseModel):
    items: list[ContactOut]
    total: int
    tags: list[str]  # every tag in use, for the filter


def _contact_out(c: WaConversation, first: str | None, n: int) -> ContactOut:
    return ContactOut(id=c.id, name=c.name, wa_id=c.wa_id, email=c.email, tags=c.tags or [], notes=c.notes, lead_id=c.lead_id,
                      lead_name=c.lead.name if c.lead else None, lead_stage=c.lead.stage if c.lead else None,
                      assignee_name=c.assignee.name if c.assignee else None, opted_out=c.opted_out, source=SOURCE.get(first or "", "Added"),
                      messages=n, last_message_at=c.last_message_at, last_preview=c.last_preview, created_at=c.created_at)


def _contact_extras(db, ids: list[int]) -> tuple[dict[int, str], dict[int, int]]:
    """First message's sender (how the contact came in) and message count, for a page of contacts."""
    if not ids:
        return {}, {}
    counts = dict(db.execute(select(WaMessage.conversation_id, func.count()).where(WaMessage.conversation_id.in_(ids), WaMessage.status != "draft")
                             .group_by(WaMessage.conversation_id)).all())
    firsts = select(WaMessage.conversation_id, func.min(WaMessage.id).label("mid")).where(WaMessage.conversation_id.in_(ids)).group_by(WaMessage.conversation_id).subquery()
    senders = dict(db.execute(select(WaMessage.conversation_id, WaMessage.sender).join(firsts, firsts.c.mid == WaMessage.id)).all())
    return senders, counts


def _clean_tags(tags: list[str] | None) -> list[str]:
    return list(dict.fromkeys(t.strip().lower()[:30] for t in (tags or []) if t and t.strip()))[:15]


@router.get("/contacts", response_model=ContactList)
def list_contacts(db: DB, user: CurrentUser, q: str | None = None, tag: str | None = None,
                  show: Literal["all", "leads", "not_leads", "opted_out", "never_messaged"] = "all",
                  limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    """Everyone you've messaged or who messaged you (and contacts added by hand or imported)."""
    qq = _scoped(user)
    if q and q.strip():
        like, digits = f"%{q.strip()}%", re.sub(r"[^0-9]", "", q)
        qq = qq.where(or_(WaConversation.name.ilike(like), WaConversation.email.ilike(like), WaConversation.notes.ilike(like),
                          WaConversation.wa_id.like(f"%{digits or '~'}%")))
    if show == "leads":
        qq = qq.where(WaConversation.lead_id.is_not(None))
    elif show == "not_leads":
        qq = qq.where(WaConversation.lead_id.is_(None))
    elif show == "opted_out":
        qq = qq.where(WaConversation.opted_out.is_(True))
    elif show == "never_messaged":
        qq = qq.where(WaConversation.last_message_at.is_(None))
    rows = db.scalars(qq.order_by(WaConversation.last_message_at.desc().nulls_last(), WaConversation.id.desc())).all()
    if tag:
        rows = [c for c in rows if tag in (c.tags or [])]
    all_tags = sorted({t for c in db.scalars(_scoped(user).where(WaConversation.tags.is_not(None))) for t in (c.tags or [])})
    page = rows[offset: offset + limit]
    senders, counts = _contact_extras(db, [c.id for c in page])
    return ContactList(items=[_contact_out(c, senders.get(c.id), counts.get(c.id, 0)) for c in page], total=len(rows), tags=all_tags)


class ContactIn(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    phone: str = Field(min_length=6, max_length=30)
    email: str | None = Field(default=None, max_length=200)
    tags: list[str] = Field(default=[], max_length=15)
    notes: str | None = Field(default=None, max_length=2000)


@router.post("/contacts", response_model=ContactOut, status_code=201)
def add_contact(body: ContactIn, db: DB, user: CurrentUser):
    wa = svc.wa_digits(body.phone)
    if not wa:
        raise HTTPException(422, "Enter a valid mobile number with country code, e.g. +91 98400 11111")
    if db.scalar(select(WaConversation.id).where(WaConversation.org_id == user.org_id, WaConversation.wa_id == wa)):
        raise HTTPException(409, "This number is already in your contacts")
    c = svc.conversation_for(db, user.org_id, wa, (body.name or "").strip() or None)
    c.email, c.tags, c.notes = (body.email or "").strip() or None, _clean_tags(body.tags), (body.notes or "").strip() or None
    if c.assigned_to is None and not is_manager(user):
        c.assigned_to = user.id  # a rep can see the contacts they add
    db.commit()
    return _contact_out(c, None, 0)


class ContactPatch(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    email: str | None = Field(default=None, max_length=200)
    tags: list[str] | None = Field(default=None, max_length=15)
    notes: str | None = Field(default=None, max_length=2000)
    opted_out: bool | None = None


@router.patch("/contacts/{cid}", response_model=ContactOut)
def edit_contact(cid: int, body: ContactPatch, db: DB, user: CurrentUser):
    c = _conv(db, user, cid)
    data = body.model_dump(exclude_unset=True)
    if "opted_out" in data:
        if not is_manager(user):
            raise HTTPException(403, "Only a manager can block or unblock messages to a contact")
        c.opted_out = bool(data["opted_out"])
    if "name" in data:
        c.name = (data["name"] or "").strip() or None
    if "email" in data:
        c.email = (data["email"] or "").strip() or None
    if "tags" in data:
        c.tags = _clean_tags(data["tags"])
    if "notes" in data:
        c.notes = (data["notes"] or "").strip() or None
    db.commit()
    senders, counts = _contact_extras(db, [c.id])
    return _contact_out(c, senders.get(c.id), counts.get(c.id, 0))


@router.delete("/contacts/{cid}", status_code=204)
def delete_contact(cid: int, db: DB, user: CurrentUser):
    c = _conv(db, user, cid)
    if db.scalar(select(WaMessage.id).where(WaMessage.conversation_id == c.id).limit(1)):
        raise HTTPException(409, "This contact has a chat history, so it can't be deleted. Block messages instead.")
    db.delete(c)
    db.commit()


class ContactsImportIn(BaseModel):
    contacts: list[dict] = Field(max_length=5000)  # [{name, phone, email?}]
    tags: list[str] = Field(default=[], max_length=15)  # added to every imported contact


class ContactsImportOut(BaseModel):
    added: int
    updated: int
    invalid: int


@router.post("/contacts/import", response_model=ContactsImportOut)
def import_contacts_list(body: ContactsImportIn, db: DB, user: CurrentUser):
    """Save a list of numbers as WhatsApp contacts (not leads). Existing contacts get the tags, and a name if they had none."""
    added = updated = bad = 0
    tags = _clean_tags(body.tags)
    seen: set[str] = set()
    for row in body.contacts:
        wa = svc.wa_digits(row.get("phone"))
        if not wa or wa in seen:
            bad += not wa
            continue
        seen.add(wa)
        exists = db.scalar(select(WaConversation).where(WaConversation.org_id == user.org_id, WaConversation.wa_id == wa))
        c = exists or svc.conversation_for(db, user.org_id, wa, str(row.get("name") or "").strip()[:200] or None)
        if exists and not c.name and row.get("name"):
            c.name = str(row["name"]).strip()[:200]
        if row.get("email") and not c.email:
            c.email = str(row["email"]).strip()[:200]
        if tags:
            c.tags = _clean_tags([*(c.tags or []), *tags])
        if not exists and c.assigned_to is None and not is_manager(user):
            c.assigned_to = user.id
        updated += bool(exists)
        added += not exists
    db.commit()
    return ContactsImportOut(added=added, updated=updated, invalid=bad)


# ================================================================== assistant
class AssistantCfg(BaseModel):
    assistant_enabled: bool = False
    assistant_name: str = Field(default="Assistant", max_length=60)
    business_info: str | None = Field(default=None, max_length=12000)
    assistant_language: Literal["auto", "english", "tanglish", "tamil", "hindi"] = "auto"
    handoff_keywords: list[str] = []
    welcome_message: str | None = Field(default=None, max_length=1000)
    system_prompt: str | None = Field(default=None, max_length=8000)
    auto_create_leads: bool = True
    auto_fill_leads: bool = True
    # Hand-off to the team
    handoff_alerts: bool = True
    handoff_after: int = Field(default=handoff.DEFAULT_AFTER, ge=0, le=50)
    handoff_on_hot: bool = True
    handoff_message: str | None = Field(default=None, max_length=500)
    # AI Support
    approve_mode: bool = False
    auto_ticket: bool = True
    minutes_per_reply: int = Field(default=2, ge=0, le=60)
    staff_hourly_cost: int = Field(default=150, ge=0, le=100000)


def _cfg(acc: WaAccount) -> AssistantCfg:
    return AssistantCfg(**{k: v for k in AssistantCfg.model_fields if (v := getattr(acc, k)) is not None})


@router.get("/assistant", response_model=AssistantCfg)
def get_assistant(db: DB, user: CurrentUser):
    return _cfg(svc.get_account(db, user.org_id))


@router.put("/assistant", response_model=AssistantCfg)
def save_assistant(body: AssistantCfg, db: DB, user: Manager):
    acc = svc.get_account(db, user.org_id)
    for k, v in body.model_dump().items():
        if k == "handoff_keywords":
            v = list(dict.fromkeys(x.strip().lower()[:40] for x in v if x.strip()))[:30]
        setattr(acc, k, v)
    db.commit()
    return _cfg(acc)


class PromptOut(BaseModel):
    prompt: str


@router.post("/assistant/prompt", response_model=PromptOut)
def full_prompt(body: AssistantCfg, db: DB, user: CurrentUser):
    """The complete system prompt the AI gets, built from the settings on screen (for checking, nothing is saved)."""
    acc = svc.get_account(db, user.org_id)
    tmp = WaAccount(**{**{k: getattr(acc, k) for k in ("org_id", "verify_token")}, **body.model_dump()})
    return PromptOut(prompt=wai.assistant_system(tmp, db.get(Organization, user.org_id)))


class TryTurn(BaseModel):
    role: Literal["customer", "business"]
    text: str = Field(max_length=2000)


class TryIn(BaseModel):
    messages: list[TryTurn] = Field(min_length=1, max_length=30)
    config: AssistantCfg | None = None  # unsaved settings from the page


@router.post("/assistant/try", response_model=wai.AssistantReply)
def try_assistant(body: TryIn, db: DB, user: CurrentUser):
    """Playground: chat with the assistant using the settings on screen. Nothing is sent or saved."""
    acc = svc.get_account(db, user.org_id)
    if body.config:
        acc = WaAccount(**{**{k: getattr(acc, k) for k in ("org_id", "verify_token")}, **body.config.model_dump()})
    org = db.get(Organization, user.org_id)
    try:
        with billing.metered(user.org_id, "wa_auto_reply", user_id=user.id, ref="playground"):
            hist = [(t.role, t.text) for t in body.messages]
            return svc.run_assistant(acc, org, hist, None, svc.knowledge_for(db, user.org_id, hist))
    except billing.NoCredits as e:
        raise HTTPException(402, e.message) from e
    except AIError as e:
        raise HTTPException(502 if e.retryable else 503, e.message) from e


# ================================================================== templates
class ButtonIn(BaseModel):
    type: Literal["QUICK_REPLY", "URL", "PHONE_NUMBER", "FLOW"]
    text: str = Field(min_length=1, max_length=25)
    url: str | None = Field(default=None, max_length=2000)
    phone: str | None = Field(default=None, max_length=20)
    flow_id: str | None = Field(default=None, max_length=40, pattern=r"^\d*$")  # FLOW: the Flow's ID from WhatsApp Manager
    navigate_screen: str | None = Field(default=None, max_length=60)  # FLOW: first screen to open (optional)
    # QUICK_REPLY only, CRM-side: what happens when the customer taps it. Meta never sees these.
    action: Literal["flow", "ai"] | None = None
    start_flow: int | None = None  # action "flow": a Flow Templates chatbot flow of this organisation


class ButtonActionIn(BaseModel):
    action: Literal["flow", "ai"] | None = None
    start_flow: int | None = None


class TemplateActionsIn(BaseModel):
    buttons: list[ButtonActionIn] = Field(max_length=10)  # one per template button, in order


def _button_action(db, org_id: int, btype: str, action: str | None, start_flow: int | None) -> dict:
    """Check a button's tap action and return the keys to store on it ({} for none)."""
    if not action:
        return {}
    if btype != "QUICK_REPLY":
        raise HTTPException(422, "Only quick reply buttons can start a flow or an AI reply")
    if action == "ai":
        return {"action": "ai"}
    f = db.scalar(select(WaFlow).where(WaFlow.id == start_flow, WaFlow.org_id == org_id)) if start_flow else None
    if not f:
        raise HTTPException(422, "Choose which flow the button starts")
    problems = [p for p in flows.issues(f.nodes, ["button"])]  # a button-started flow needs no trigger keyword
    if problems:
        raise HTTPException(422, f"Flow '{f.name}' isn't ready: {problems[0]}")
    return {"action": "flow", "start_flow": f.id}


class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    language: str = Field(default="en", pattern=r"^[a-z]{2,3}(_[A-Z]{2})?$")
    category: Literal["MARKETING", "UTILITY", "AUTHENTICATION"] = "MARKETING"
    header: str | None = Field(default=None, max_length=60)
    body: str = Field(default="", max_length=1024)
    footer: str | None = Field(default=None, max_length=60)
    buttons: list[ButtonIn] = Field(default=[], max_length=10)
    examples: list[str] = []
    # AUTHENTICATION (OTP) only: Meta writes the text itself; these are the only choices.
    otp_button_text: str = Field(default="Copy code", min_length=1, max_length=25)
    security_recommendation: bool = True
    code_expiration_minutes: int | None = Field(default=10, ge=1, le=90)


class TemplateOut(BaseModel):
    id: int
    name: str
    language: str
    category: str
    header: str | None
    body: str
    footer: str | None
    buttons: list[dict]
    examples: list[str]
    status: str
    reason: str | None
    variables: int
    updated_at: datetime


def _tpl_out(t: WaTemplate) -> TemplateOut:
    return TemplateOut(id=t.id, name=t.name, language=t.language, category=t.category, header=t.header, body=t.body, footer=t.footer,
                       buttons=t.buttons or [], examples=t.examples or [], status=t.status, reason=t.reason, variables=var_count(t.body),
                       updated_at=t.updated_at)


@router.get("/templates", response_model=list[TemplateOut])
def list_templates(db: DB, user: CurrentUser):
    return [_tpl_out(t) for t in db.scalars(select(WaTemplate).where(WaTemplate.org_id == user.org_id).order_by(WaTemplate.updated_at.desc()))]


@router.post("/templates", response_model=TemplateOut, status_code=201)
def create_template(body: TemplateIn, db: DB, user: Manager):
    name = re.sub(r"[^a-z0-9_]+", "_", body.name.strip().lower()).strip("_")[:120]
    if not name:
        raise HTTPException(422, "Give the template a name")
    if db.scalar(select(WaTemplate.id).where(WaTemplate.org_id == user.org_id, WaTemplate.name == name, WaTemplate.language == body.language)):
        raise HTTPException(409, f"A template named {name} ({body.language}) already exists")
    if body.category == "AUTHENTICATION":
        return _create_auth_template(name, body, db, user)
    if not body.body.strip():
        raise HTTPException(422, "Write the message text")
    flows = [b for b in body.buttons if b.type == "FLOW"]
    if len(flows) > 1:
        raise HTTPException(422, "A template can have only one Flow button")
    if flows and not flows[0].flow_id:
        raise HTTPException(422, "Add the Flow ID (WhatsApp Manager → Flows) for the Flow button")
    n = var_count(body.body)
    nums = sorted({int(x) for x in re.findall(r"\{\{(\d+)\}\}", body.body)})
    if nums and nums != list(range(1, n + 1)):
        raise HTTPException(422, "Variables must be numbered in order: {{1}}, {{2}}, {{3}}…")
    if n and len([e for e in body.examples if e.strip()]) < n:
        raise HTTPException(422, f"Meta needs a sample value for each of the {n} variable(s)")
    if re.search(r"^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$", body.body):
        raise HTTPException(422, "Meta rejects templates that start or end with a variable. Add some words around it.")
    t = WaTemplate(org_id=user.org_id, name=name, language=body.language, category=body.category, header=(body.header or "").strip() or None,
                   body=body.body.strip(), footer=(body.footer or "").strip() or None,
                   buttons=[{**{k: v for k, v in b.model_dump(exclude={"action", "start_flow"}).items() if v not in (None, "")},
                             **_button_action(db, user.org_id, b.type, b.action, b.start_flow)} for b in body.buttons],
                   examples=[e.strip() for e in body.examples][:n], status="PENDING")
    return _submit_template(t, db, user)


def _create_auth_template(name: str, body: TemplateIn, db, user) -> TemplateOut:
    """One-time-password template. Meta fixes the wording: "<code> is your verification code." plus the options."""
    text = "{{1}} is your verification code." + (" For your security, do not share this code." if body.security_recommendation else "")
    mins = body.code_expiration_minutes
    t = WaTemplate(org_id=user.org_id, name=name, language=body.language, category="AUTHENTICATION", header=None, body=text,
                   footer=f"This code expires in {mins} minutes." if mins else None,
                   buttons=[{"type": "OTP", "otp_type": "COPY_CODE", "text": body.otp_button_text.strip(),
                             "security": body.security_recommendation, **({"expiry": mins} if mins else {})}],
                   examples=["123456"], status="PENDING")
    return _submit_template(t, db, user)


def _submit_template(t: WaTemplate, db, user) -> TemplateOut:
    db.add(t)
    db.flush()
    acc = svc.get_account(db, user.org_id)
    try:
        res = MetaClient(acc).create_template(t)
    except MetaError as e:
        db.rollback()
        raise HTTPException(502, f"Meta rejected the template: {e.message}") from e
    t.meta_id, t.status = res.get("id"), (res.get("status") or "PENDING").upper()
    db.commit()
    return _tpl_out(t)


@router.post("/templates/sync", response_model=list[TemplateOut])
def sync_templates(db: DB, user: Manager):
    """Pull templates and their approval status from Meta (also brings in ones made in Meta's own tools)."""
    acc = svc.get_account(db, user.org_id)
    if acc.mode != "live":
        raise HTTPException(409, "Sync works when WhatsApp is live. In test mode templates are approved instantly.")
    try:
        remote = MetaClient(acc).list_templates()
    except MetaError as e:
        raise HTTPException(502, e.message) from e
    for r in remote:
        comps = {c.get("type"): c for c in r.get("components", [])}
        body = (comps.get("BODY") or {}).get("text") or ""
        t = db.scalar(select(WaTemplate).where(WaTemplate.org_id == user.org_id, WaTemplate.name == r["name"], WaTemplate.language == r.get("language", "en")))
        if not t:
            t = WaTemplate(org_id=user.org_id, name=r["name"], language=r.get("language", "en"), body=body)
            db.add(t)
        t.meta_id, t.status, t.category = r.get("id"), (r.get("status") or "PENDING").upper(), r.get("category", t.category or "MARKETING")
        t.reason = r.get("rejected_reason") if r.get("rejected_reason") not in (None, "NONE") else None
        t.body = body or t.body
        hdr = comps.get("HEADER") or {}
        t.header = hdr.get("text") if hdr.get("format") == "TEXT" else t.header
        t.footer = (comps.get("FOOTER") or {}).get("text") or t.footer
        btns = (comps.get("BUTTONS") or {}).get("buttons") or []
        if btns:
            # Keep the CRM-only tap actions (start a flow / AI reply) of quick reply buttons Meta still has
            kept = {(b.get("text") or "").strip(): {k: b[k] for k in ("action", "start_flow") if k in b}
                    for b in (t.buttons or []) if b.get("type") == "QUICK_REPLY" and b.get("action")}
            t.buttons = [{"type": b.get("type"), "text": b.get("text"), **({"url": b["url"]} if b.get("url") else {}),
                          **({"phone": b["phone_number"]} if b.get("phone_number") else {}),
                          **({"flow_id": str(b["flow_id"])} if b.get("flow_id") else {}),
                          **({"navigate_screen": b["navigate_screen"]} if b.get("navigate_screen") else {}),
                          **({"otp_type": b["otp_type"]} if b.get("otp_type") else {}),
                          **(kept.get((b.get("text") or "").strip(), {}) if b.get("type") == "QUICK_REPLY" else {})} for b in btns]
        ex = ((comps.get("BODY") or {}).get("example") or {}).get("body_text") or [[]]
        t.examples = ex[0] if ex else []
        t.updated_at = utcnow()
    db.commit()
    return list_templates(db, user)


@router.put("/templates/{tpl_id}/actions", response_model=TemplateOut)
def set_template_actions(tpl_id: int, body: TemplateActionsIn, db: DB, user: Manager):
    """What each quick reply button does when tapped (start a flow / AI reply). CRM-only, so an approved
    template changes straight away, with no new review by Meta."""
    t = db.scalar(select(WaTemplate).where(WaTemplate.id == tpl_id, WaTemplate.org_id == user.org_id))
    if not t:
        raise HTTPException(404, "Template not found")
    old = t.buttons or []
    if len(body.buttons) != len(old):
        raise HTTPException(422, "Send one entry per template button")
    t.buttons = [{**{k: v for k, v in b.items() if k not in ("action", "start_flow")},
                  **_button_action(db, user.org_id, b.get("type", ""), a.action, a.start_flow)} for b, a in zip(old, body.buttons)]
    db.commit()
    return _tpl_out(t)


@router.delete("/templates/{tpl_id}", status_code=204)
def delete_template(tpl_id: int, db: DB, user: Manager):
    t = db.scalar(select(WaTemplate).where(WaTemplate.id == tpl_id, WaTemplate.org_id == user.org_id))
    if not t:
        raise HTTPException(404, "Template not found")
    if db.scalar(select(WaCampaign.id).where(WaCampaign.template_id == t.id, WaCampaign.status.in_(["scheduled", "running"]))):
        raise HTTPException(409, "A scheduled or running campaign uses this template")
    try:
        MetaClient(svc.get_account(db, user.org_id)).delete_template(t.name, t.meta_id)
    except MetaError as e:
        if t.status != "REJECTED":
            raise HTTPException(502, e.message) from e
    db.delete(t)
    db.commit()


# ================================================================== hand-off to the team
class HandoffOut(BaseModel):
    id: int
    reason: str
    reason_label: str
    purpose: str | None
    user_id: int | None
    user_name: str | None
    status: str
    error: str | None
    outcome: str | None
    done_at: datetime | None
    created_at: datetime


def _handoff_out(h: WaHandoff) -> HandoffOut:
    return HandoffOut(id=h.id, reason=h.reason, reason_label=handoff.REASONS.get(h.reason, h.reason), purpose=h.purpose, user_id=h.user_id,
                      user_name=h.user.name if h.user else None, status=h.status, error=h.error, outcome=h.outcome, done_at=h.done_at,
                      created_at=h.created_at)


ThreadOut.model_rebuild()


class HandoffPerson(BaseModel):
    id: int
    name: str
    role: str
    phone: str | None
    has_whatsapp_number: bool


class HandoffSetupOut(BaseModel):
    template: TemplateOut | None
    app_url: str
    app_url_fixed: bool  # PUBLIC_APP_URL is set on the server, so the links always use it
    business_phone: str | None
    people: list[HandoffPerson]


def _app_url(given: str | None) -> str:
    return (get_settings().public_app_url or given or "").strip().rstrip("/")


@router.get("/handoff/setup", response_model=HandoffSetupOut)
def handoff_setup(db: DB, user: CurrentUser, app_url: str | None = None):
    """Everything the Assistant page shows about hand-off alerts: the alert template and who can receive alerts."""
    acc = svc.get_account(db, user.org_id)
    t = handoff.alert_template(db, user.org_id)
    biz = svc.wa_digits(acc.display_phone or "")
    people = db.scalars(select(User).where(User.org_id == user.org_id, User.is_active.is_(True)).order_by(User.role, User.name)).all()
    return HandoffSetupOut(
        template=_tpl_out(t) if t else None, app_url=_app_url(app_url), app_url_fixed=bool(get_settings().public_app_url),
        business_phone=acc.display_phone,
        people=[HandoffPerson(id=u.id, name=u.name, role=u.role, phone=u.phone,
                              has_whatsapp_number=bool(svc.wa_digits(u.phone or "")) and svc.wa_digits(u.phone or "") != biz) for u in people],
    )


class HandoffTemplateIn(BaseModel):
    app_url: str = Field(default="", max_length=300)  # the CRM's address as the browser sees it (used when PUBLIC_APP_URL isn't set)


@router.post("/handoff/template", response_model=TemplateOut, status_code=201)
def create_handoff_template(body: HandoffTemplateIn, db: DB, user: Manager):
    """Create (or re-create after a rejection) the lead alert template and send it to Meta for approval."""
    base = _app_url(body.app_url)
    if not re.fullmatch(r"https?://[^\s/?#]+(/[^\s?#]*)?", base):
        raise HTTPException(422, "The CRM's web address is needed for the alert's buttons (set PUBLIC_APP_URL on the server).")
    acc = svc.get_account(db, user.org_id)
    if acc.mode == "live" and not base.startswith("https://"):
        raise HTTPException(422, "Meta needs an https:// address for the buttons. Open the CRM on its public https address "
                                 "or set PUBLIC_APP_URL on the server.")
    for old in db.scalars(select(WaTemplate).where(WaTemplate.org_id == user.org_id, WaTemplate.name == handoff.TEMPLATE_NAME)).all():
        if old.status in ("APPROVED", "PENDING", "IN_APPEAL"):
            raise HTTPException(409, f"The lead alert template already exists ({old.status.lower()}).")
        try:
            MetaClient(acc).delete_template(old.name, old.meta_id)
        except MetaError:
            pass  # a rejected template may already be gone at Meta
        db.delete(old)
    db.flush()
    t = WaTemplate(org_id=user.org_id, name=handoff.TEMPLATE_NAME, language="en", category="UTILITY", header=None,
                   body=handoff.TEMPLATE_BODY, footer=handoff.TEMPLATE_FOOTER, buttons=handoff.template_buttons(base),
                   examples=["Ravi Kumar", "+91 98400 11111", "2BHK in Velachery, budget 60L, wants a site visit"], status="PENDING")
    return _submit_template(t, db, user)


@router.post("/handoff/test", response_model=HandoffOut)
def test_handoff_alert(db: DB, user: CurrentUser):
    """Send a sample lead alert to yourself, using your latest chat, to see what reps receive."""
    acc = svc.get_account(db, user.org_id)
    conv = db.scalar(_scoped(user).order_by(WaConversation.last_message_at.desc().nulls_last(), WaConversation.id.desc()).limit(1))
    if not conv:
        raise HTTPException(409, "There's no chat yet. Use the simulator in the inbox to create one, then try again.")
    h = handoff.notify(db, acc, conv, "test", None, to=user)
    if h.status != "sent":
        raise HTTPException(409, h.error or "The test alert wasn't sent.")
    return _handoff_out(h)


# ------------------------------------------------------------------ the alert's "Call & follow up" page (no login)
class CallPageOut(BaseModel):
    expired: bool
    company: str
    name: str
    phone: str
    tel: str
    purpose: str | None
    reason_label: str
    source: str | None
    alerted: str | None
    conversation_id: int
    lead_id: int | None
    outcome: str | None
    done_at: datetime | None
    created_at: datetime


def _by_token(db, token: str) -> WaHandoff:
    h = db.scalar(select(WaHandoff).where(WaHandoff.token == token)) if 16 <= len(token) <= 48 else None
    if not h:
        raise HTTPException(404, "This link isn't valid.")
    return h


@router.get("/h/{token}", response_model=CallPageOut, tags=["whatsapp public"])
def call_page(token: str, db: DB):
    h = _by_token(db, token)
    conv = db.get(WaConversation, h.conversation_id)
    lead = db.get(Lead, h.lead_id) if h.lead_id else (db.get(Lead, conv.lead_id) if conv.lead_id else None)
    org = db.get(Organization, h.org_id)
    return CallPageOut(
        expired=h.expires_at < utcnow(), company=org.name if org else "", name=conv.name or (lead.name if lead else "") or "Customer",
        phone=handoff.nice_phone(conv.wa_id), tel="+" + conv.wa_id, purpose=h.purpose, reason_label=handoff.REASONS.get(h.reason, h.reason),
        source=lead.source if lead else "WhatsApp", alerted=h.user.name if h.user else None, conversation_id=conv.id,
        lead_id=lead.id if lead else None, outcome=h.outcome, done_at=h.done_at, created_at=h.created_at,
    )


class CallLogIn(BaseModel):
    outcome: CallOutcome
    note: str | None = Field(default=None, max_length=1000)
    followup_at: datetime | None = None


@router.post("/h/{token}/log", response_model=CallPageOut, tags=["whatsapp public"])
def call_page_log(token: str, body: CallLogIn, db: DB):
    """Log the call made from the alert: a call on the lead's timeline (as the person alerted) and the next follow-up."""
    h = _by_token(db, token)
    if h.expires_at < utcnow():
        raise HTTPException(410, "This link has expired. Open the chat in the CRM to log the call.")
    conv = db.get(WaConversation, h.conversation_id)
    lead = db.get(Lead, h.lead_id) if h.lead_id else (db.get(Lead, conv.lead_id) if conv.lead_id else None)
    if lead is None:
        lead = svc.create_lead_from_conv(db, conv, h.user_id)
    h.lead_id = lead.id
    labels = {"connected": "Connected", "no_answer": "No answer", "busy": "Busy", "callback": "Call back later",
              "wrong_number": "Wrong number", "not_interested": "Not interested"}
    text = f"Call from the WhatsApp lead alert: {labels.get(body.outcome, body.outcome)}."
    if body.note and body.note.strip():
        text += "\n" + body.note.strip()
    db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=h.user_id, type=ActivityType.call, outcome=body.outcome, content=text))
    lead.last_contacted_at = utcnow()
    if body.followup_at:
        lead.next_followup_at = body.followup_at
    if body.outcome == CallOutcome.connected and lead.stage == Stage.new:
        lead.stage = Stage.contacted
    h.outcome, h.done_at = body.outcome, utcnow()
    db.commit()
    return call_page(token, db)


# ================================================================== campaigns
class ContactIn(BaseModel):
    name: str | None = Field(default=None, max_length=200)
    phone: str = Field(max_length=40)
    extra: dict[str, str] = {}  # other Excel columns, usable as {{n}} values


class Audience(BaseModel):
    mode: Literal["leads", "contacts"] = "leads"  # CRM leads, or numbers typed / uploaded from Excel
    contacts: list[ContactIn] = Field(default=[], max_length=20000)
    stages: list[Stage] = []
    sources: list[str] = []
    owner_ids: list[int] = []
    cities: list[str] = []
    lead_ids: list[int] = []


class VarIn(BaseModel):
    source: Literal["field", "text"]
    value: str = Field(max_length=500)
    fallback: str | None = Field(default=None, max_length=200)


class CampaignIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    template_id: int
    audience: Audience = Audience()
    variables: list[VarIn] = []
    scheduled_at: datetime | None = None
    launch: bool = False


class CampaignOut(BaseModel):
    id: int
    name: str
    template_id: int | None
    template_name: str | None
    audience: dict
    variables: list[dict]
    status: str
    scheduled_at: datetime | None
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime
    stats: dict[str, int]


def _camp_out(db, c: WaCampaign) -> CampaignOut:
    rows = db.execute(select(WaRecipient.status, func.count()).where(WaRecipient.campaign_id == c.id).group_by(WaRecipient.status)).all()
    st = {s: n for s, n in rows}
    total = sum(st.values())
    # A read message was also delivered and sent, and a reply means it was read: count cumulatively.
    replied = st.get("replied", 0)
    read = st.get("read", 0) + replied
    delivered = st.get("delivered", 0) + read
    sent = st.get("sent", 0) + delivered
    stats = {"total": total, "pending": st.get("pending", 0), "sent": sent, "delivered": delivered, "read": read, "replied": replied, "failed": st.get("failed", 0)}
    return CampaignOut(id=c.id, name=c.name, template_id=c.template_id, template_name=c.template.name if c.template else None, audience=c.audience or {},
                       variables=c.variables or [], status=c.status, scheduled_at=c.scheduled_at, started_at=c.started_at, finished_at=c.finished_at,
                       created_at=c.created_at, stats=stats)


class AudiencePreviewIn(BaseModel):
    audience: Audience
    variables: list[VarIn] = []


class AudiencePreviewOut(BaseModel):
    will_send: int
    matched: int
    opted_out: int
    invalid_phone: int
    missing_values: int
    sample: list[dict]


@router.post("/campaigns/preview", response_model=AudiencePreviewOut)
def preview_audience(body: AudiencePreviewIn, db: DB, user: Manager):
    s = svc.audience_summary(db, user.org_id, body.audience.model_dump(mode="json"), [v.model_dump() for v in body.variables])
    org = db.get(Organization, user.org_id)
    sample = [{"name": t.name, "phone": t.phone, "params": svc.resolve_params([v.model_dump() for v in body.variables], t, org)} for t in s["leads"][:5]]
    return AudiencePreviewOut(will_send=len(s["leads"]), matched=s["matched"], opted_out=s["opted_out"], invalid_phone=s["invalid_phone"],
                              missing_values=s["missing_values"], sample=sample)


class ContactsParsed(BaseModel):
    contacts: list[ContactIn]
    columns: list[str]  # extra columns found (usable as template values)
    invalid: int
    duplicates: int


NAME_HDR = re.compile(r"^(full\s*)?(name|customer|customer name|contact name|client|client name|lead name|person)$", re.I)
PHONE_HDR = re.compile(r"(phone|mobile|whats\s*app|number|contact\s*no|cell|mob)", re.I)
ANY_PHONE = re.compile(r"\+?\d[\d\s().-]{7,18}\d")
SKIP_COLS = {"s no", "sno", "s.no", "sl no", "sl.no", "serial no", "#", "no", "sr no", "sr.no"}


def _txt(v) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, datetime):
        return v.date().isoformat()
    return str(v).strip()


def _rows_to_contacts(rows: list[list]) -> tuple[list[dict], list[str]]:
    rows = [[_txt(c) for c in r] for r in rows if r and any(_txt(c) for c in r)]
    if not rows:
        return [], []
    head = rows[0]
    phone_col = next((i for i, h in enumerate(head) if PHONE_HDR.search(h) and not ANY_PHONE.fullmatch(h)), None)
    name_col = next((i for i, h in enumerate(head) if NAME_HDR.match(h)), None)
    if phone_col is not None:
        body, headers = rows[1:], head
    else:  # no header row: find the column that holds phone numbers
        width = max(len(r) for r in rows)
        hits = [sum(1 for r in rows[:50] if i < len(r) and svc.wa_digits(r[i])) for i in range(width)]
        if not hits or max(hits) == 0:
            return [], []
        phone_col = hits.index(max(hits))
        has_header = not svc.wa_digits(head[phone_col] if phone_col < len(head) else "")
        body, headers = (rows[1:], head) if has_header else (rows, [""] * width)
        if name_col is None:  # first text column that isn't the phone
            name_col = next((i for i in range(width) if i != phone_col and any(i < len(r) and r[i] and not ANY_PHONE.fullmatch(r[i]) for r in body[:20])), None)
    extra_cols = [(i, h) for i, h in enumerate(headers) if i not in (phone_col, name_col) and h and h.lower() not in SKIP_COLS]
    out = []
    for r in body:
        cell = lambda i: r[i] if i is not None and i < len(r) else ""  # noqa: E731
        out.append({"name": cell(name_col)[:200] or None, "phone": cell(phone_col)[:40],
                    "extra": {h[:60]: cell(i)[:500] for i, h in extra_cols if cell(i)}})
    return out, [h[:60] for _, h in extra_cols]


def _text_to_contacts(text: str) -> list[dict]:
    """One contact per line: "Name, 98400 12345", "98400 12345 - Name" or just the number. Commas / spaces also split many numbers."""
    out = []
    for line in text.splitlines():
        nums = ANY_PHONE.findall(line)
        if not nums:
            continue
        name = ANY_PHONE.sub(" ", line) if len(nums) == 1 else ""
        name = re.sub(r"\s+", " ", re.sub(r"[,;:\t|-]+", " ", name)).strip() or None
        out += [{"name": name[:200] if name else None, "phone": n.strip(), "extra": {}} for n in nums]
    return out


@router.post("/campaigns/contacts/parse", response_model=ContactsParsed)
async def parse_campaign_contacts(user: Manager, file: UploadFile | None = File(None), text: str | None = Form(None, max_length=2_000_000)):
    """Numbers for a campaign from an Excel / CSV file (Name, Phone, any other columns) or typed / pasted numbers."""
    cols: list[str] = []
    if file is not None:
        raw = await file.read()
        if len(raw) > 10_000_000:
            raise HTTPException(413, "File too large (max 10 MB)")
        fname = (file.filename or "").lower()
        if fname.endswith((".xlsx", ".xlsm")):
            from openpyxl import load_workbook

            try:
                wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
            except Exception as e:  # corrupt / not really xlsx
                raise HTTPException(422, "Couldn't read this Excel file. Save it as .xlsx and try again.") from e
            rows = [list(r) for r in wb.active.iter_rows(values_only=True, max_row=25000)]
        elif fname.endswith((".csv", ".txt")):
            rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig", errors="replace"))))
        else:
            raise HTTPException(415, "Upload a .xlsx or .csv file")
        found, cols = _rows_to_contacts(rows)
    else:
        found = _text_to_contacts(text or "")
    seen, contacts, bad, dup = set(), [], 0, 0
    for c in found:
        wa = svc.wa_digits(c["phone"])
        if not wa:
            bad += 1
            continue
        if wa in seen:
            dup += 1
            continue
        seen.add(wa)
        contacts.append(ContactIn(name=c["name"], phone="+" + wa, extra=c["extra"]))
    if len(contacts) > 20000:
        raise HTTPException(422, "Max 20,000 numbers per campaign. Split the file.")
    return ContactsParsed(contacts=contacts, columns=cols, invalid=bad, duplicates=dup)


@router.get("/campaigns/contacts/sample")
def campaign_contacts_sample(user: Manager):
    """Sample Excel for campaign numbers."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Contacts"
    ws.append(["Name", "Phone", "City", "Offer"])
    for row in [("Priya Sharma", "9840012345", "Chennai", "10% off"), ("Arun Kumar", "+91 98765 43210", "Coimbatore", "Free site visit"),
                ("Fatima", "919123456780", "Madurai", "10% off")]:
        ws.append(list(row))
    for c in ws[1]:
        c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="00B484")
    for col, w in zip("ABCD", (24, 20, 16, 20)):
        ws.column_dimensions[col].width = w
    for r in range(2, 5):
        ws[f"B{r}"].number_format = "@"
    ws["F1"] = "Name and Phone are needed. Extra columns (City, Offer…) can fill the template's {{1}}, {{2}} values."
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="campaign-numbers-sample.xlsx"'})


@router.get("/campaigns", response_model=list[CampaignOut])
def list_campaigns(db: DB, user: Manager):
    return [_camp_out(db, c) for c in db.scalars(select(WaCampaign).where(WaCampaign.org_id == user.org_id).order_by(WaCampaign.created_at.desc()))]


@router.post("/campaigns", response_model=CampaignOut, status_code=201)
def create_campaign(body: CampaignIn, bg: BackgroundTasks, db: DB, user: Manager):
    tpl = db.scalar(select(WaTemplate).where(WaTemplate.id == body.template_id, WaTemplate.org_id == user.org_id))
    if not tpl:
        raise HTTPException(404, "Template not found")
    if len(body.variables) < var_count(tpl.body):
        raise HTTPException(422, f"Template needs {var_count(tpl.body)} value(s) for its variables")
    c = WaCampaign(org_id=user.org_id, name=body.name.strip(), template_id=tpl.id, audience=body.audience.model_dump(mode="json"),
                   variables=[v.model_dump() for v in body.variables][: var_count(tpl.body)], created_by=user.id)
    db.add(c)
    db.commit()
    if body.launch:
        return launch_campaign(c.id, LaunchIn(scheduled_at=body.scheduled_at), bg, db, user)
    return _camp_out(db, c)


class LaunchIn(BaseModel):
    scheduled_at: datetime | None = None


@router.post("/campaigns/{camp_id}/launch", response_model=CampaignOut)
def launch_campaign(camp_id: int, body: LaunchIn, bg: BackgroundTasks, db: DB, user: Manager):
    c = db.scalar(select(WaCampaign).where(WaCampaign.id == camp_id, WaCampaign.org_id == user.org_id))
    if not c:
        raise HTTPException(404, "Campaign not found")
    if c.status != "draft":
        raise HTTPException(409, f"Campaign is already {c.status}")
    if not c.template or c.template.status != "APPROVED":
        raise HTTPException(409, "The template isn't approved by Meta yet")
    acc = svc.get_account(db, user.org_id)
    if acc.mode == "live" and acc.status != "connected":
        raise HTTPException(409, "WhatsApp isn't connected. Use Test connection in WhatsApp Settings first.")
    svc.launch(db, c, body.scheduled_at)
    if not db.scalar(select(WaRecipient.id).where(WaRecipient.campaign_id == c.id).limit(1)):
        c.status = "draft"
        db.query(WaRecipient).filter(WaRecipient.campaign_id == c.id).delete()
        db.commit()
        raise HTTPException(422, "No one to send to: the audience is empty after removing opted-out, invalid and incomplete contacts")
    if c.status == "running":
        bg.add_task(svc.process_campaign, c.id)
    return _camp_out(db, c)


@router.post("/campaigns/{camp_id}/cancel", response_model=CampaignOut)
def cancel_campaign(camp_id: int, db: DB, user: Manager):
    c = db.scalar(select(WaCampaign).where(WaCampaign.id == camp_id, WaCampaign.org_id == user.org_id))
    if not c:
        raise HTTPException(404, "Campaign not found")
    if c.status in ("done", "cancelled"):
        raise HTTPException(409, f"Campaign is already {c.status}")
    c.status, c.finished_at = "cancelled", utcnow()
    db.commit()
    return _camp_out(db, c)


@router.delete("/campaigns/{camp_id}", status_code=204)
def delete_campaign(camp_id: int, db: DB, user: Manager):
    c = db.scalar(select(WaCampaign).where(WaCampaign.id == camp_id, WaCampaign.org_id == user.org_id))
    if not c:
        raise HTTPException(404, "Campaign not found")
    if c.status in ("running", "scheduled"):
        raise HTTPException(409, "Cancel the campaign first")
    db.query(WaRecipient).filter(WaRecipient.campaign_id == c.id).delete()
    db.delete(c)
    db.commit()


class RecipientOut(BaseModel):
    name: str | None
    wa_id: str
    lead_id: int | None
    status: str
    error: str | None
    sent_at: datetime | None


@router.get("/campaigns/{camp_id}/recipients", response_model=list[RecipientOut])
def campaign_recipients(camp_id: int, db: DB, user: Manager, status_filter: str | None = Query(None, alias="status")):
    c = db.scalar(select(WaCampaign).where(WaCampaign.id == camp_id, WaCampaign.org_id == user.org_id))
    if not c:
        raise HTTPException(404, "Campaign not found")
    q = select(WaRecipient).where(WaRecipient.campaign_id == c.id)
    if status_filter:
        q = q.where(WaRecipient.status == status_filter)
    return [RecipientOut(name=r.name, wa_id=r.wa_id, lead_id=r.lead_id, status=r.status, error=r.error, sent_at=r.sent_at)
            for r in db.scalars(q.order_by(WaRecipient.id).limit(2000))]


# ================================================================== tools
class ExtractOut(wai.ChatExtraction):
    model: str = ""


@router.post("/tools/extract/{conv_id}", response_model=ExtractOut)
def extract_from_chat(conv_id: int, db: DB, user: CurrentUser):
    """AI reads the chat and pulls out lead details (name, requirement, budget, business fields…)."""
    c = _conv(db, user, conv_id)
    hist = svc.history_of(db, c.id, 60)
    if not any(w == "customer" for w, _ in hist):
        raise HTTPException(422, "The customer hasn't written anything yet")
    org = db.get(Organization, user.org_id)
    out, model = run_ai(wai.extraction_system(org), wai.chat_block(hist) + "\n\nReturn the JSON.", wai.ChatExtraction,
                        user=user, action="wa_extract", ref=f"conv:{c.id}")
    return ExtractOut(**out.model_dump(), model=model)


class ApplyIn(BaseModel):
    values: dict[str, str]
    overwrite: bool = False
    note: str | None = Field(default=None, max_length=2000)


class ApplyOut(BaseModel):
    lead_id: int
    changed: list[str]


@router.post("/tools/extract/{conv_id}/apply", response_model=ApplyOut)
def apply_extraction(conv_id: int, body: ApplyIn, db: DB, user: CurrentUser):
    c = _conv(db, user, conv_id)
    if not c.lead_id:
        svc.create_lead_from_conv(db, c, user.id)
    lead = db.get(Lead, c.lead_id)
    org = db.get(Organization, user.org_id)
    changed = svc.apply_fields(lead, body.values, org, only_empty=not body.overwrite)
    if body.note and body.note.strip():
        db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.note, content="WhatsApp chat summary:\n" + body.note.strip()))
    if changed:
        db.add(Activity(org_id=lead.org_id, lead_id=lead.id, user_id=user.id, type=ActivityType.system, content="Filled from WhatsApp chat: " + ", ".join(changed)))
    lead.score = compute_score(lead)
    db.commit()
    return ApplyOut(lead_id=lead.id, changed=changed)


class ParsedContact(BaseModel):
    name: str | None
    phone: str
    messages: int = 0
    first_seen: str | None = None
    last_seen: str | None = None
    sample: str | None = None
    existing_lead_id: int | None = None


class ParseOut(BaseModel):
    contacts: list[ParsedContact]
    lines: int


# "12/05/24, 10:15 pm - Name: text"  or  "[12/05/24, 10:15:01 PM] Name: text"
LINE_RE = re.compile(r"^\[?(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[aApP]\.?\s?[mM]\.?)?)\]?\s*[-–]?\s*([^:]{1,80}):\s?(.*)$")
PHONE_RE = re.compile(r"(?<![\d])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?![\d])|\+\d[\d\s-]{7,16}\d")


@router.post("/tools/parse", response_model=ParseOut)
async def parse_contacts(db: DB, user: CurrentUser, file: UploadFile | None = File(None), text: str | None = Form(None, max_length=2_000_000)):
    """Pull contacts out of a WhatsApp chat export (.txt, group or 1:1) or any pasted text with phone numbers."""
    raw = (await file.read()).decode("utf-8-sig", errors="replace") if file else (text or "")
    if len(raw) > 5_000_000:
        raise HTTPException(413, "File too large (max 5 MB)")
    found: dict[str, ParsedContact] = {}

    def add(phone_raw: str, name: str | None, date: str | None, msg: str | None):
        wa = svc.wa_digits(phone_raw)
        if not wa:
            return
        c = found.get(wa) or ParsedContact(name=None, phone="+" + wa)
        if name and not c.name and not re.fullmatch(r"[\d\s+()-]+", name):
            c.name = name.strip()[:120]
        if msg is not None:
            c.messages += 1
            c.sample = c.sample or (msg[:120] if msg.strip() else None)
        if date:
            c.first_seen = c.first_seen or date
            c.last_seen = date
        found[wa] = c

    lines = raw.splitlines()
    for line in lines:
        m = LINE_RE.match(line.strip("‎  "))
        if m:
            date, _, who, msg = m.groups()
            who = who.strip("‎ ~")
            if PHONE_RE.fullmatch(who.replace(" ", " ").strip()):
                add(who, None, date, msg)
            for p in PHONE_RE.findall(msg):
                add(p, None, date, None)
            if not PHONE_RE.search(who):
                continue
        else:
            for p in PHONE_RE.findall(line):
                # "Name - 98400 12345" / "Name: 98400 12345" lines from pasted lists
                name = re.sub(r"[\d+()\s:,-]+$", "", line.split(p)[0]).strip(" :-,\t") or None
                add(p, name if name and len(name) < 60 else None, None, None)
    phones = ["+" + k for k in found]
    existing = dict(db.execute(select(Lead.phone, Lead.id).where(Lead.org_id == user.org_id, Lead.phone.in_(phones))).all()) if phones else {}
    out = []
    for c in found.values():
        c.existing_lead_id = existing.get(c.phone)
        out.append(c)
    out.sort(key=lambda c: (-c.messages, c.name or "~"))
    return ParseOut(contacts=out[:5000], lines=len(lines))


class ImportContactsIn(BaseModel):
    contacts: list[dict] = Field(max_length=5000)  # [{name, phone, note?}]
    source: str = Field(default="WhatsApp", max_length=100)
    assign_to_me: bool = False


class ImportContactsOut(BaseModel):
    created: int
    duplicates: int
    invalid: int


@router.post("/tools/import", response_model=ImportContactsOut)
def import_contacts(body: ImportContactsIn, db: DB, user: CurrentUser):
    existing = set(db.scalars(select(Lead.phone).where(Lead.org_id == user.org_id, Lead.phone.is_not(None))))
    created = dup = bad = 0
    owner = user.id if (body.assign_to_me or not is_manager(user)) else None
    for row in body.contacts:
        wa = svc.wa_digits(row.get("phone"))
        if not wa:
            bad += 1
            continue
        phone = "+" + wa
        if phone in existing:
            dup += 1
            continue
        lead = Lead(org_id=user.org_id, owner_id=owner, name=(str(row.get("name") or "").strip() or phone)[:200], phone=phone,
                    source=body.source.strip() or "WhatsApp", stage=Stage.new, tags=[], deal_value=0,
                    requirement=(str(row.get("note") or "").strip()[:1000] or None))
        lead.score = compute_score(lead)
        db.add(lead)
        existing.add(phone)
        created += 1
    db.commit()
    return ImportContactsOut(created=created, duplicates=dup, invalid=bad)


@router.get("/tools/export")
def export_csv(db: DB, user: Manager, kind: Literal["contacts", "messages"] = "contacts"):
    buf = io.StringIO()
    w = csv.writer(buf)
    if kind == "contacts":
        w.writerow(["Name", "WhatsApp number", "Email", "Tags", "Notes", "Lead", "Stage", "Assigned to", "Status", "Opted out", "Last message",
                    "Last message at", "Added"])
        for c in db.scalars(select(WaConversation).where(WaConversation.org_id == user.org_id).order_by(WaConversation.last_message_at.desc())):
            w.writerow([c.name or "", "+" + c.wa_id, c.email or "", ", ".join(c.tags or []), c.notes or "", c.lead.name if c.lead else "",
                        c.lead.stage if c.lead else "", c.assignee.name if c.assignee else "", c.status, "yes" if c.opted_out else "",
                        c.last_preview or "", c.last_message_at.isoformat() if c.last_message_at else "", c.created_at.isoformat()])
    else:
        w.writerow(["Time (UTC)", "Customer", "WhatsApp number", "Direction", "Sent by", "Type", "Template", "Status", "Message"])
        rows = db.execute(select(WaMessage, WaConversation).join(WaConversation, WaConversation.id == WaMessage.conversation_id)
                          .where(WaMessage.org_id == user.org_id).order_by(WaMessage.created_at).limit(200000)).all()
        for m, c in rows:
            w.writerow([m.created_at.isoformat(), c.name or "", "+" + c.wa_id, m.direction, m.sender, m.type, m.template_name or "", m.status, m.body or ""])
    return Response("﻿" + buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="whatsapp-{kind}-{utcnow():%Y%m%d}.csv"'})


class StatsOut(BaseModel):
    mode: str
    connected: bool
    unread: int
    needs_human: int
    open_chats: int
    sent_7d: int
    received_7d: int
    assistant_replies_7d: int


@router.get("/stats", response_model=StatsOut)
def stats(db: DB, user: CurrentUser):
    acc = svc.get_account(db, user.org_id)
    sub = _scoped(user).subquery()
    since = utcnow().replace(microsecond=0) - timedelta(days=7)

    def count(*where):
        return db.scalar(select(func.count()).select_from(WaMessage).where(WaMessage.org_id == user.org_id, WaMessage.created_at >= since, *where)) or 0

    return StatsOut(
        mode=acc.mode, connected=acc.mode == "test" or acc.status == "connected",
        unread=db.scalar(select(func.coalesce(func.sum(sub.c.unread), 0))) or 0,
        needs_human=db.scalar(select(func.count()).select_from(sub).where(sub.c.needs_human.is_(True), sub.c.status == "open")) or 0,
        open_chats=db.scalar(select(func.count()).select_from(sub).where(sub.c.status == "open")) or 0,
        sent_7d=count(WaMessage.direction == "out"), received_7d=count(WaMessage.direction == "in"),
        assistant_replies_7d=count(WaMessage.sender == "assistant"),
    )


# ================================================================== public API (X-API-Key)
def _api_account(db, key: str) -> WaAccount:
    acc = db.scalar(select(WaAccount).where(WaAccount.api_key_hash == hash_key(key))) if key else None
    if not acc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API key")
    return acc


class ApiTextIn(BaseModel):
    to: str = Field(description="Mobile number with country code, e.g. +919840012345")
    text: str = Field(min_length=1, max_length=4096)


class ApiTemplateIn(BaseModel):
    to: str
    template: str = Field(description="Template name")
    language: str = "en"
    params: list[str] = []


class ApiSentOut(BaseModel):
    id: str | None
    status: str
    conversation_id: int


@router.post("/v1/messages", response_model=ApiSentOut, tags=["whatsapp public api"])
def api_send_text(body: ApiTextIn, db: DB, x_api_key: str = Header(default="")):
    acc = _api_account(db, x_api_key)
    wa = svc.wa_digits(body.to)
    if not wa:
        raise HTTPException(422, "Invalid 'to' number")
    c = svc.conversation_for(db, acc.org_id, wa)
    try:
        m = svc.send_text(db, acc, c, body.text, sender="api")
    except svc.SendError as e:
        raise _err(e) from e
    return ApiSentOut(id=m.wamid, status=m.status, conversation_id=c.id)


@router.post("/v1/templates/send", response_model=ApiSentOut, tags=["whatsapp public api"])
def api_send_template(body: ApiTemplateIn, db: DB, x_api_key: str = Header(default="")):
    acc = _api_account(db, x_api_key)
    wa = svc.wa_digits(body.to)
    if not wa:
        raise HTTPException(422, "Invalid 'to' number")
    tpl = db.scalar(select(WaTemplate).where(WaTemplate.org_id == acc.org_id, WaTemplate.name == body.template, WaTemplate.language == body.language))
    if not tpl:
        raise HTTPException(404, f"Template {body.template} ({body.language}) not found")
    c = svc.conversation_for(db, acc.org_id, wa)
    try:
        m = svc.send_template(db, acc, c, tpl, body.params, sender="api")
    except svc.SendError as e:
        raise _err(e) from e
    return ApiSentOut(id=m.wamid, status=m.status, conversation_id=c.id)


class ApiLeadIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    phone: str
    email: str | None = None
    city: str | None = None
    source: str | None = "API"
    requirement: str | None = None


@router.post("/v1/leads", tags=["whatsapp public api"], status_code=201)
def api_create_lead(body: ApiLeadIn, db: DB, x_api_key: str = Header(default="")):
    """Add a lead from your website / form tool. Duplicate numbers return the existing lead."""
    acc = _api_account(db, x_api_key)
    wa = svc.wa_digits(body.phone)
    if not wa:
        raise HTTPException(422, "Invalid phone")
    lead = svc.find_lead(db, acc.org_id, wa)
    if lead:
        return {"id": lead.id, "created": False}
    lead = Lead(org_id=acc.org_id, name=body.name.strip(), phone="+" + wa, email=(body.email or "").lower() or None, city=body.city,
                source=body.source or "API", requirement=body.requirement, stage=Stage.new, tags=[], deal_value=0)
    lead.score = compute_score(lead)
    db.add(lead)
    db.flush()
    db.add(Activity(org_id=acc.org_id, lead_id=lead.id, type=ActivityType.system, content="Lead created via API"))
    db.commit()
    return {"id": lead.id, "created": True}


# ================================================================== flow templates (chatbot flows)
FLOW_CATS = ("Customer Support", "Lead Generation", "Appointment Booking", "Sales", "Survey", "Onboarding", "Education", "Other")


class FlowIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    category: str = "Other"
    status: Literal["live", "standby"] = "standby"
    keywords: list[str] = Field(default=[], max_length=30)
    nodes: list[dict] = Field(default=[], max_length=flows.MAX_NODES)


class FlowOut(FlowIn):
    id: int
    runs: int
    completed: int
    active: int
    updated_at: datetime


def _flow_out(db, f: WaFlow) -> FlowOut:
    active = db.scalar(select(func.count()).select_from(WaConversation).where(WaConversation.flow_id == f.id)) or 0
    return FlowOut(id=f.id, name=f.name, description=f.description, category=f.category, status=f.status, keywords=f.keywords or [],
                   nodes=f.nodes or [], runs=f.runs or 0, completed=f.completed or 0, active=active, updated_at=f.updated_at)


def _flow(db, user, flow_id: int) -> WaFlow:
    f = db.scalar(select(WaFlow).where(WaFlow.id == flow_id, WaFlow.org_id == user.org_id))
    if not f:
        raise HTTPException(404, "Flow not found")
    return f


def _apply_flow(f: WaFlow, body: FlowIn) -> None:
    f.name = body.name.strip()
    f.description = (body.description or "").strip() or None
    f.category = body.category if body.category in FLOW_CATS else "Other"
    f.keywords = list(dict.fromkeys(k.strip().lower()[:40] for k in body.keywords if k.strip()))[:30]
    f.nodes = flows.clean_nodes(body.nodes)
    if body.status == "live":
        problems = flows.issues(f.nodes, f.keywords)
        if problems:
            raise HTTPException(422, "Can't go live yet: " + "; ".join(problems[:3]))
    f.status = body.status


@router.get("/flows", response_model=list[FlowOut])
def list_flows(db: DB, user: CurrentUser):
    return [_flow_out(db, f) for f in db.scalars(select(WaFlow).where(WaFlow.org_id == user.org_id).order_by(WaFlow.updated_at.desc()))]


@router.get("/flows/masters")
def flow_masters(user: CurrentUser):
    """Built-in starter flows to copy."""
    return fm.masters()


class FlowTestIn(BaseModel):
    nodes: list[dict] = Field(max_length=flows.MAX_NODES)
    node_id: str | None = None
    text: str = Field(default="", max_length=2000)


class FlowTestOut(BaseModel):
    replies: list[dict]
    node_id: str | None
    ended: bool
    effects: list[str]


@router.post("/flows/test", response_model=FlowTestOut)
def test_flow(body: FlowTestIn, user: CurrentUser):
    """Run the (unsaved) flow from the editor: node_id null starts it; otherwise the text is the customer's reply."""
    nodes = flows.clean_nodes(body.nodes)
    ids = {n["id"] for n in nodes}
    out = flows.begin(nodes) if not body.node_id or body.node_id not in ids else flows.step(nodes, body.node_id, body.text)
    return FlowTestOut(replies=[{"text": r.text, "options": r.options} for r in out.replies], node_id=out.node_id, ended=out.ended,
                       effects=out.effects)


class FlowJsonIn(BaseModel):
    json_text: str = Field(min_length=2, max_length=500_000)


@router.post("/flows/from-json", response_model=FlowIn)
def flow_from_json(body: FlowJsonIn, user: CurrentUser):
    """Turn pasted / uploaded flow JSON into a flow for the editor (not saved)."""
    try:
        data = json.loads(body.json_text)
    except json.JSONDecodeError as e:
        raise HTTPException(422, f"That isn't valid JSON (line {e.lineno}, column {e.colno}: {e.msg})") from e
    try:
        f = flows.from_json(data)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if f["category"] not in FLOW_CATS:
        f["category"] = "Other"
    return FlowIn(**f)


class FlowGenIn(BaseModel):
    description: str = Field(min_length=10, max_length=3000)


@router.post("/flows/generate", response_model=FlowIn)
def generate_flow(body: FlowGenIn, db: DB, user: Manager):
    """AI flow builder: plain-English description -> nodes for the canvas (not saved)."""
    org = db.get(Organization, user.org_id)
    allowed = set(wai.STANDARD_KEYS) | {f["key"] for f in fields_for(org)}
    system = fm.draft_system(org, wai.field_catalogue(org))
    prompt = f"<description>\n{body.description.strip()}\n</description>\n\nReturn the JSON."
    try:
        with billing.metered(user.org_id, "flow_builder", user_id=user.id):  # the repair round is part of the same charge
            draft, _ = run_ai(system, prompt, fm.FlowDraft)
            problems = fm.draft_problems(draft, allowed)
            if problems:  # one repair round: small models sometimes skip nodes they link to
                fixed, _ = run_ai(system, prompt + "\n\nYour previous answer had these problems. Fix them and return the full JSON again:\n- "
                                  + "\n- ".join(problems) + "\n\nPrevious answer:\n" + draft.model_dump_json(), fm.FlowDraft)
                if len(fm.draft_problems(fixed, allowed)) < len(problems):
                    draft = fixed
    except billing.NoCredits as e:
        raise HTTPException(402, e.message) from e
    return FlowIn(name=draft.name[:120] or "New flow", description=body.description.strip()[:1000],
                  category=draft.category if draft.category in FLOW_CATS else "Other", status="standby",
                  keywords=[k.strip().lower()[:40] for k in draft.keywords if k.strip()][:10], nodes=fm.draft_to_nodes(draft, allowed))


@router.post("/flows", response_model=FlowOut, status_code=201)
def create_flow(body: FlowIn, db: DB, user: Manager):
    f = WaFlow(org_id=user.org_id, created_by=user.id)
    _apply_flow(f, body)
    db.add(f)
    db.commit()
    return _flow_out(db, f)


@router.get("/flows/{flow_id}", response_model=FlowOut)
def get_flow(flow_id: int, db: DB, user: CurrentUser):
    return _flow_out(db, _flow(db, user, flow_id))


@router.put("/flows/{flow_id}", response_model=FlowOut)
def update_flow(flow_id: int, body: FlowIn, db: DB, user: Manager):
    f = _flow(db, user, flow_id)
    _apply_flow(f, body)
    f.updated_at = utcnow()
    if f.status != "live":  # customers inside it fall back to the assistant / team
        db.query(WaConversation).filter(WaConversation.flow_id == f.id).update({"flow_id": None, "flow_node": None})
    db.commit()
    return _flow_out(db, f)


class FlowStatusIn(BaseModel):
    status: Literal["live", "standby"]


@router.post("/flows/{flow_id}/status", response_model=FlowOut)
def set_flow_status(flow_id: int, body: FlowStatusIn, db: DB, user: Manager):
    f = _flow(db, user, flow_id)
    if body.status == "live":
        problems = flows.issues(f.nodes or [], f.keywords or [])
        if problems:
            raise HTTPException(422, "Can't go live yet: " + "; ".join(problems[:3]))
    else:
        db.query(WaConversation).filter(WaConversation.flow_id == f.id).update({"flow_id": None, "flow_node": None})
    f.status = body.status
    db.commit()
    return _flow_out(db, f)


@router.post("/flows/{flow_id}/duplicate", response_model=FlowOut, status_code=201)
def duplicate_flow(flow_id: int, db: DB, user: Manager):
    f = _flow(db, user, flow_id)
    c = WaFlow(org_id=user.org_id, created_by=user.id, name=f"{f.name} (copy)"[:120], description=f.description, category=f.category,
               status="standby", keywords=list(f.keywords or []), nodes=[dict(n) for n in f.nodes or []])
    db.add(c)
    db.commit()
    return _flow_out(db, c)


@router.delete("/flows/{flow_id}", status_code=204)
def delete_flow(flow_id: int, db: DB, user: Manager):
    f = _flow(db, user, flow_id)
    db.query(WaConversation).filter(WaConversation.flow_id == f.id).update({"flow_id": None, "flow_node": None})
    db.delete(f)
    db.commit()
