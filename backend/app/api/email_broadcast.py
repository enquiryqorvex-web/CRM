"""Email broadcasts (managers): build an audience, write once with merge tags, test, send now or later, track results.
Plus the public unsubscribe page and open pixel that go in every broadcast email."""

from __future__ import annotations

import base64
import html
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.mail import broadcast as bc
from app.mail.service import EMAIL_RE, SAMPLE_LEAD, EmailError, body_to_html, render, send_email, smtp_config, wrap
from app.mail_models import EmailCampaign, EmailRecipient, EmailSuppression
from app.models import Lead, Organization, User

router = APIRouter(prefix="/api/email/broadcasts", tags=["email"])
public_router = APIRouter(prefix="/api/public/email", tags=["email"])


# ---------------------------------------------------------------- schemas
class ContactIn(BaseModel):
    email: str = Field(max_length=200)
    name: str | None = Field(None, max_length=200)
    extra: dict[str, str] | None = None


class AudienceIn(BaseModel):
    mode: Literal["leads", "contacts"] = "leads"
    stages: list[str] = []
    sources: list[str] = []
    owner_ids: list[int] = []
    cities: list[str] = []
    lead_ids: list[int] = []
    contacts: list[ContactIn] = Field(default_factory=list, max_length=bc.MAX_RECIPIENTS)


class CampaignIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    subject: str = Field("", max_length=300)
    body: str = Field("", max_length=50000)
    template_key: str | None = Field(None, max_length=60)
    audience: AudienceIn = AudienceIn()
    track_opens: bool = True

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return v.strip()


class LaunchIn(BaseModel):
    scheduled_at: datetime | None = None


class TestIn(BaseModel):
    to: str | None = Field(None, max_length=200)


def _camp_or_404(db, user: User, cid: int) -> EmailCampaign:
    c = db.get(EmailCampaign, cid)
    if not c or c.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Broadcast not found")
    return c


def _out(db, c: EmailCampaign, st: dict | None = None) -> dict:
    by = db.get(User, c.created_by_id) if c.created_by_id else None
    return {
        "id": c.id, "name": c.name, "subject": c.subject, "body": c.body, "template_key": c.template_key, "audience": c.audience or {},
        "track_opens": c.track_opens, "status": c.status, "scheduled_at": c.scheduled_at, "started_at": c.started_at,
        "finished_at": c.finished_at, "waiting_until": c.waiting_until, "note": c.note, "created_by": by.name if by else None,
        "created_at": c.created_at, "updated_at": c.updated_at,
        "stats": st or bc.stats(db, [c.id])[c.id],
    }


def _meta(db, org: Organization) -> dict:
    n, frees_at = bc.sent_window(db, org.id)
    return {"configured": smtp_config(org) is not None, "provider": bc.provider(org), "daily_limit": bc.daily_limit(org),
            "sent_24h": n, "frees_at": frees_at, "per_minute": bc.get_settings().email_broadcast_per_minute,
            "suppressed": db.scalar(select(func.count()).select_from(EmailSuppression).where(EmailSuppression.org_id == org.id)) or 0}


def _summary_out(s: dict) -> dict:
    return {k: s[k] for k in ("count", "no_email", "invalid", "duplicate", "suppressed")} | {
        "sample": [{"email": t.email, "name": t.name, "lead_id": t.lead.id if t.lead else None} for t in s["targets"][:8]]}


# ---------------------------------------------------------------- endpoints
@router.get("/meta")
def meta(db: DB, user: Manager):
    return _meta(db, user.org)


@router.get("")
def list_campaigns(db: DB, user: Manager):
    rows = db.scalars(select(EmailCampaign).where(EmailCampaign.org_id == user.org_id).order_by(EmailCampaign.created_at.desc()).limit(200)).all()
    st = bc.stats(db, [c.id for c in rows])
    return [_out(db, c, st[c.id]) for c in rows]


@router.post("/audience")
def audience_preview(body: AudienceIn, db: DB, user: Manager):
    return _summary_out(bc.summarize(db, user.org_id, body.model_dump()))


@router.post("", status_code=201)
def create(body: CampaignIn, db: DB, user: Manager):
    c = EmailCampaign(org_id=user.org_id, created_by_id=user.id, **body.model_dump(exclude={"audience"}), audience=body.audience.model_dump())
    db.add(c)
    db.commit()
    return _out(db, c)


@router.get("/{cid}")
def detail(cid: int, db: DB, user: Manager, show: Literal["all", "sent", "failed", "skipped", "pending", "opened", "unsubscribed"] = "all",
           limit: int = 500):
    c = _camp_or_404(db, user, cid)
    q = select(EmailRecipient).where(EmailRecipient.campaign_id == c.id)
    if show == "opened":
        q = q.where(EmailRecipient.opened_at.is_not(None))
    elif show == "unsubscribed":
        q = q.where(EmailRecipient.unsubscribed_at.is_not(None))
    elif show != "all":
        q = q.where(EmailRecipient.status == show)
    rows = db.scalars(q.order_by(EmailRecipient.id).limit(max(1, min(limit, 2000)))).all()
    out = _out(db, c)
    out["recipients"] = [{"id": r.id, "email": r.email, "name": r.name, "lead_id": r.lead_id, "status": r.status, "error": r.error,
                          "sent_at": r.sent_at, "opened_at": r.opened_at, "open_count": r.open_count, "unsubscribed_at": r.unsubscribed_at}
                         for r in rows]
    if c.status == "draft":
        out["audience_summary"] = _summary_out(bc.summarize(db, user.org_id, c.audience or {}))
    return out


@router.put("/{cid}")
def update(cid: int, body: CampaignIn, db: DB, user: Manager):
    c = _camp_or_404(db, user, cid)
    if c.status not in ("draft", "scheduled"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This broadcast has already started. Duplicate it to send a new one.")
    if c.status == "scheduled":  # editing a scheduled one puts it back to draft; recipients are rebuilt on launch
        db.query(EmailRecipient).filter(EmailRecipient.campaign_id == c.id).delete()
        c.status, c.scheduled_at = "draft", None
    for k, v in body.model_dump(exclude={"audience"}).items():
        setattr(c, k, v)
    c.audience, c.updated_at = body.audience.model_dump(), utcnow()
    db.commit()
    return _out(db, c)


@router.delete("/{cid}", status_code=204)
def delete(cid: int, db: DB, user: Manager):
    c = _camp_or_404(db, user, cid)
    if c.status == "running":
        raise HTTPException(status.HTTP_409_CONFLICT, "Stop the broadcast before deleting it")
    db.delete(c)
    db.commit()


def _check_content(c: EmailCampaign) -> None:
    if not c.subject.strip() or not c.body.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Add a subject and a message first")


@router.post("/{cid}/test")
def send_test(cid: int, body: TestIn, request: Request, db: DB, user: Manager):
    """Send one copy to yourself, filled in with the first recipient's details (or sample data)."""
    c = _camp_or_404(db, user, cid)
    _check_content(c)
    to = (body.to or user.email).strip()
    if not EMAIL_RE.match(to):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Enter a valid email address")
    s = bc.summarize(db, user.org_id, c.audience or {})
    t = s["targets"][0] if s["targets"] else bc.Target(SAMPLE_LEAD["email"], SAMPLE_LEAD["name"])
    ctx = bc.context_for(db, user.org, t, user)
    try:
        send_email(db, user.org, to=to, subject=f"[Test] {c.subject}", body=c.body, ctx=ctx, sender=user, template_key="broadcast_test",
                   unsubscribe_url=f"{str(request.base_url).rstrip('/')}/api/public/email/unsubscribe/test")
    except EmailError as e:
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e
    db.commit()
    return {"ok": True, "to": to, "as": t.email}


@router.post("/{cid}/launch")
def launch(cid: int, body: LaunchIn, request: Request, db: DB, user: Manager):
    c = _camp_or_404(db, user, cid)
    if c.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "This broadcast was already sent or scheduled")
    _check_content(c)
    if not smtp_config(user.org):
        raise HTTPException(status.HTTP_409_CONFLICT, "Connect a mailbox first (Email → Mailbox)")
    when = body.scheduled_at
    if when and when.tzinfo is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Send the time with its timezone")
    if when and when < utcnow():
        when = None  # a time in the past means now
    n = bc.launch(db, c, when, bc.get_settings().public_api_url.strip() or str(request.base_url))
    if not n:
        c.status = "draft"
        db.commit()
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nobody to send to: no one in this audience has a usable email address")
    return _out(db, c)


@router.post("/{cid}/cancel")
def cancel(cid: int, db: DB, user: Manager):
    c = _camp_or_404(db, user, cid)
    if c.status not in ("scheduled", "running"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a scheduled or sending broadcast can be stopped")
    c.status, c.finished_at, c.waiting_until = "cancelled", utcnow(), None
    pending = db.query(EmailRecipient).filter(EmailRecipient.campaign_id == c.id, EmailRecipient.status == "pending")
    pending.update({EmailRecipient.status: "skipped", EmailRecipient.error: "Broadcast stopped"})
    db.commit()
    return _out(db, c)


@router.post("/{cid}/duplicate", status_code=201)
def duplicate(cid: int, db: DB, user: Manager, who: Literal["same", "not_opened", "failed"] = "same"):
    """Copy as a new draft: same audience, or only those who didn't open / didn't get it."""
    c = _camp_or_404(db, user, cid)
    aud = dict(c.audience or {})
    label = "copy"
    if who != "same":
        q = select(EmailRecipient).where(EmailRecipient.campaign_id == c.id)
        q = q.where(EmailRecipient.status == "sent", EmailRecipient.opened_at.is_(None)) if who == "not_opened" else q.where(EmailRecipient.status == "failed")
        rows = db.scalars(q).all()
        if not rows:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nobody matches")
        aud = {"mode": "contacts", "contacts": [{"email": r.email, "name": r.name, "extra": r.extra} for r in rows]}
        label = "not opened" if who == "not_opened" else "retry"
    n = EmailCampaign(org_id=user.org_id, created_by_id=user.id, name=f"{c.name} ({label})"[:120], subject=c.subject, body=c.body,
                      template_key=c.template_key, audience=aud, track_opens=c.track_opens)
    db.add(n)
    db.commit()
    return _out(db, n)


# ---------------------------------------------------------------- suppression list
class SuppressIn(BaseModel):
    emails: list[str] = Field(min_length=1, max_length=5000)


@router.get("/suppressions/list")
def list_suppressions(db: DB, user: Manager, q: str = ""):
    s = select(EmailSuppression).where(EmailSuppression.org_id == user.org_id)
    if q.strip():
        s = s.where(EmailSuppression.email.contains(q.strip().lower()))
    rows = db.scalars(s.order_by(EmailSuppression.created_at.desc()).limit(500)).all()
    return [{"id": r.id, "email": r.email, "reason": r.reason, "created_at": r.created_at} for r in rows]


@router.post("/suppressions/list")
def add_suppressions(body: SuppressIn, db: DB, user: Manager):
    added = bad = 0
    for e in body.emails:
        e = bc.norm(e)
        if not EMAIL_RE.match(e):
            bad += 1
        elif bc.suppress(db, user.org_id, e, "manual", user_id=user.id):
            added += 1
            db.flush()
    db.commit()
    return {"added": added, "invalid": bad}


@router.delete("/suppressions/list/{sid}", status_code=204)
def remove_suppression(sid: int, db: DB, user: Manager):
    r = db.get(EmailSuppression, sid)
    if not r or r.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if r.reason == "unsubscribed":
        raise HTTPException(status.HTTP_409_CONFLICT, "This person unsubscribed themselves. Only they can opt back in.")
    db.delete(r)
    db.commit()


@router.post("/preview")
def preview(body: CampaignIn, db: DB, user: CurrentUser):
    """Render for the first person in the audience (or sample data)."""
    s = bc.summarize(db, user.org_id, body.audience.model_dump())
    t = s["targets"][0] if s["targets"] else bc.Target(SAMPLE_LEAD["email"], SAMPLE_LEAD["name"])
    ctx = bc.context_for(db, user.org, t, user)
    foot = ' · <a href="#" style="color:#a8a29e">Unsubscribe</a>'
    return {"subject": render(body.subject, ctx, escape=False), "html": wrap(user.org, body_to_html(render(body.body, ctx, escape=True)), foot),
            "as": t.email, "sample": not s["targets"]}


# ---------------------------------------------------------------- public: unsubscribe + open pixel
_GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def _page(title: str, text: str, form: bool = False) -> HTMLResponse:
    button = ('<form method="post"><button style="margin-top:18px;background:#1c1917;color:#fff;border:0;border-radius:10px;'
              'padding:11px 20px;font-size:15px;cursor:pointer">Unsubscribe</button></form>') if form else ""
    doc = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>{html.escape(title)}</title></head>
<body style="margin:0;background:#f5f5f4;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1c1917">
<div style="max-width:440px;margin:12vh auto;background:#fff;border-radius:16px;padding:32px;text-align:center;box-shadow:0 1px 3px #0001">
<h1 style="font-size:20px;margin:0 0 10px">{html.escape(title)}</h1><p style="color:#57534e;margin:0;line-height:1.5">{text}</p>{button}</div></body></html>"""
    return HTMLResponse(doc, headers={"X-Robots-Tag": "noindex", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


def _recipient(db, token: str, kind: str) -> tuple[EmailRecipient, EmailCampaign] | None:
    rid = bc.read_token(kind, token)
    r = db.get(EmailRecipient, rid) if rid else None
    if not r:
        return None
    return r, db.get(EmailCampaign, r.campaign_id)


@public_router.get("/unsubscribe/{token}", include_in_schema=False)
def unsubscribe_page(token: str, db: DB):
    """Shows a confirm button (mail scanners open links; only a real click should unsubscribe)."""
    if token == "test":
        return _page("This is a test email", "The unsubscribe link works in the real broadcast.")
    hit = _recipient(db, token, "u")
    if not hit:
        return _page("Link not valid", "This unsubscribe link is broken or too old.")
    r, c = hit
    org = db.get(Organization, c.org_id)
    if r.unsubscribed_at:
        return _page("You're unsubscribed", f"{html.escape(r.email)} won't get these emails from {html.escape(org.name)} any more.")
    return _page(f"Unsubscribe from {org.name}?", f"Stop marketing emails to <b>{html.escape(r.email)}</b>.", form=True)


@public_router.post("/unsubscribe/{token}", include_in_schema=False)
def unsubscribe(token: str, db: DB):
    """The button on the page, and Gmail / Yahoo's one-click unsubscribe (RFC 8058) both land here."""
    hit = _recipient(db, token, "u")
    if not hit:
        return _page("Link not valid", "This unsubscribe link is broken or too old.")
    r, c = hit
    if not r.unsubscribed_at:
        r.unsubscribed_at = utcnow()
        bc.suppress(db, c.org_id, r.email, "unsubscribed", campaign_id=c.id)
        if r.lead_id and (lead := db.get(Lead, r.lead_id)):
            from app.models import Activity, ActivityType

            db.add(Activity(org_id=c.org_id, lead_id=lead.id, type=ActivityType.email, content=f"Unsubscribed from email broadcasts ({r.email})"))
        db.commit()
    org = db.get(Organization, c.org_id)
    return _page("You're unsubscribed", f"{html.escape(r.email)} won't get these emails from {html.escape(org.name)} any more.")


@public_router.get("/open/{token}.gif", include_in_schema=False)
def opened(token: str, db: DB):
    hit = _recipient(db, token, "o")
    if hit:
        r, _ = hit
        r.open_count = (r.open_count or 0) + 1
        r.opened_at = r.opened_at or utcnow()
        db.commit()
    return Response(_GIF, media_type="image/gif", headers={"Cache-Control": "no-store, max-age=0"})
