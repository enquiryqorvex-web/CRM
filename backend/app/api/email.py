"""Email: mailbox settings (Connect with Google, or SMTP), templates with merge tags, preview, sending to a lead, and the sent log.

- Admins connect the company mailbox. Managers edit templates. Anyone can email leads they can see.
- Built-in templates (invoices, agreements, follow-ups...) can be edited and reset; custom ones can be added.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select

from app.core.config import get_settings as app_settings
from app.core.database import utcnow
from app.mail import google
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, is_manager
from app.mail.service import (
    EMAIL_RE,
    SAMPLE_EXTRA,
    SAMPLE_LEAD,
    EmailError,
    body_to_html,
    build_context,
    get_template,
    render,
    send_email,
    smtp_config,
    wrap,
)
from app.mail.templates import CATEGORIES, DEFAULTS, variables_for
from app.mail_models import EmailLog, EmailTemplate
from app.models import Lead, Role, User
from app.models import Organization
from app.whatsapp.crypto import decrypt, encrypt

router = APIRouter(prefix="/api/email", tags=["email"])
lead_router = APIRouter(prefix="/api/leads", tags=["email"])

CategoryLit = Literal["lead", "meeting", "invoice", "agreement", "hiring", "general"]


def require_admin(user: User) -> None:
    if user.role != Role.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only an admin can change the mailbox")


# ---------------------------------------------------------------- mailbox settings
class EmailSettingsIn(BaseModel):
    enabled: bool = True
    host: str = Field(min_length=3, max_length=200)
    port: int = Field(587, ge=1, le=65535)
    security: Literal["starttls", "ssl", "none"] = "starttls"
    username: str | None = Field(None, max_length=200)
    password: str | None = Field(None, max_length=300)  # blank = keep the saved one
    from_email: str = Field(max_length=200)
    from_name: str | None = Field(None, max_length=120)
    reply_to: str | None = Field(None, max_length=200)

    @field_validator("from_email", "reply_to")
    @classmethod
    def _email(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if v and not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v or None

    @field_validator("host")
    @classmethod
    def _host(cls, v: str) -> str:
        v = v.strip()
        if not re.fullmatch(r"[A-Za-z0-9.-]+", v):
            raise ValueError("Enter the server name, e.g. smtp.gmail.com")
        return v


def _settings_out(org) -> dict:
    from app.mail.broadcast import daily_limit

    s = org.email_settings or {}
    g = s.get("google") or {}
    return {
        "provider": "google" if s.get("provider") == "google" else "smtp",
        "google_available": google.available(),
        "google_email": g.get("email") or "",
        "google_connected_at": g.get("connected_at"),
        "broadcast_daily_limit": daily_limit(org),
        "enabled": bool(s.get("enabled", True)),  # on by default for a new mailbox
        "host": s.get("host") or "",
        "port": s.get("port") or 587,
        "security": s.get("security") or "starttls",
        "username": s.get("username") or "",
        "from_email": s.get("from_email") or "",
        "from_name": s.get("from_name") or org.name,
        "reply_to": s.get("reply_to") or "",
        "has_password": bool(s.get("password_enc")),
        "configured": smtp_config(org) is not None,
    }


@router.get("/status")
def email_status(user: CurrentUser):
    """Whether the CRM can send email (drives the "Email" button on leads)."""
    return {"configured": smtp_config(user.org) is not None}


@router.get("/settings")
def get_settings(user: Manager):
    return _settings_out(user.org)


@router.put("/settings")
def save_settings(body: EmailSettingsIn, db: DB, user: CurrentUser):
    require_admin(user)
    org = user.org
    old = org.email_settings or {}
    data = body.model_dump(exclude={"password"})
    data["provider"] = "smtp"
    for keep in ("google", "broadcast_daily_limit"):  # a connected Google account stays connected, just unused
        if keep in old:
            data[keep] = old[keep]
    data["username"] = (body.username or "").strip() or body.from_email
    data["password_enc"] = encrypt(body.password) if body.password else old.get("password_enc")
    org.email_settings = data
    db.commit()
    return _settings_out(org)


# ---------------------------------------------------------------- Connect with Google
def _app_base(request: Request) -> str:
    return app_settings().public_app_url.strip().rstrip("/") or (request.headers.get("origin") or "").rstrip("/") or str(request.base_url).rstrip("/")


def _api_base(request: Request) -> str:
    return str(request.base_url).rstrip("/")


@router.get("/google/start")
def google_start(request: Request, user: CurrentUser, return_to: str | None = None):
    """The Google sign-in address. The browser goes there; Google sends it back to /google/callback, which then
    returns to the app (PUBLIC_APP_URL, else the app address the browser gave; it's signed into the state)."""
    require_admin(user)
    if not google.available():
        raise HTTPException(status.HTTP_409_CONFLICT, "Google sign-in isn't set up on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.")
    ret = _app_base(request)
    if not app_settings().public_app_url.strip() and return_to and re.fullmatch(r"https?://[A-Za-z0-9.-]+(:\d+)?", return_to):
        ret = return_to
    state = google.make_state(user.org_id, user.id, ret)
    return {"url": google.auth_url(state, _api_base(request), login_hint=user.email)}


@router.get("/google/callback", include_in_schema=False)
def google_callback(request: Request, db: DB, state: str = "", code: str = "", error: str = ""):
    """Google redirects the admin's browser here. Not logged in: the signed state says which company asked."""
    back = "/email?tab=mailbox"
    try:
        st = google.read_state(state)
    except google.GoogleError:
        return RedirectResponse(f"{_app_base(request)}{back}&google=expired", status_code=303)
    ret = st.get("ret") or _app_base(request)
    if error or not code:
        return RedirectResponse(f"{ret}{back}&google=cancelled", status_code=303)
    org = db.get(Organization, st["org"])
    admin = db.get(User, st["uid"])
    if not org or not admin or admin.org_id != org.id or admin.role != Role.admin or not admin.is_active:
        return RedirectResponse(f"{ret}{back}&google=denied", status_code=303)
    try:
        acct = google.exchange(code, _api_base(request))
    except google.GoogleError as e:
        from urllib.parse import quote

        return RedirectResponse(f"{ret}{back}&google=error&reason={quote(str(e)[:200])}", status_code=303)
    s = dict(org.email_settings or {})
    old = (s.get("google") or {}).get("refresh_enc")
    if old and decrypt(old) != acct["refresh_token"]:
        google.revoke(decrypt(old) or "")
    s["google"] = {"email": acct["email"], "name": acct["name"], "refresh_enc": encrypt(acct["refresh_token"]),
                   "connected_by": admin.id, "connected_at": utcnow().isoformat()}
    s["provider"], s["enabled"] = "google", True
    s.setdefault("from_name", org.name)
    org.email_settings = s
    db.commit()
    return RedirectResponse(f"{ret}{back}&google=connected", status_code=303)


@router.post("/google/use")
def google_use(db: DB, user: CurrentUser):
    """Switch back to the already-connected Google account (after using SMTP for a while)."""
    require_admin(user)
    s = dict(user.org.email_settings or {})
    if not (s.get("google") or {}).get("refresh_enc"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Connect a Google account first")
    s["provider"], s["enabled"] = "google", True
    user.org.email_settings = s
    db.commit()
    return _settings_out(user.org)


@router.post("/google/disconnect")
def google_disconnect(db: DB, user: CurrentUser):
    require_admin(user)
    s = dict(user.org.email_settings or {})
    g = s.pop("google", None) or {}
    if g.get("refresh_enc"):
        google.revoke(decrypt(g["refresh_enc"]) or "")
    if s.get("provider") == "google":
        s["provider"] = "smtp"
    user.org.email_settings = s
    db.commit()
    return _settings_out(user.org)


class SenderIn(BaseModel):
    from_name: str | None = Field(None, max_length=120)
    reply_to: str | None = Field(None, max_length=200)
    broadcast_daily_limit: int | None = Field(None, ge=1, le=10000)

    @field_validator("reply_to")
    @classmethod
    def _email(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if v and not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v or None


@router.patch("/settings")
def update_sender(body: SenderIn, db: DB, user: CurrentUser):
    """Sender name, reply-to and the daily broadcast limit, whichever way the mailbox is connected."""
    require_admin(user)
    s = dict(user.org.email_settings or {})
    for k in body.model_fields_set:
        v = getattr(body, k)
        if k == "from_name":
            v = (v or "").strip() or None
        s[k] = v
    user.org.email_settings = s
    db.commit()
    return _settings_out(user.org)


class TestIn(BaseModel):
    to: str | None = None


@router.post("/settings/test")
def test_settings(body: TestIn, db: DB, user: CurrentUser):
    require_admin(user)
    to = (body.to or user.email).strip()
    try:
        log = send_email(
            db, user.org, to=to, subject="Test email from {{company.name}}",
            body="Hi {{owner.name}},\n\nYour mailbox is connected. Emails from the CRM will be sent from this address.",
            ctx=build_context(db, user.org, sender=user), sender=user, template_key="test",
        )
    except EmailError as e:
        db.commit()  # keep the failed attempt in the log
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e
    db.commit()
    return {"ok": True, "to": log.to}


# ---------------------------------------------------------------- templates
class TemplateIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    category: CategoryLit = "general"
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20000)
    enabled: bool = True


class TemplateOut(BaseModel):
    key: str
    name: str
    category: str
    subject: str
    body: str
    enabled: bool
    builtin: bool
    edited: bool
    variables: list[dict]


def _out(t: dict) -> TemplateOut:
    return TemplateOut(**{k: t[k] for k in ("key", "name", "category", "subject", "body", "enabled", "builtin", "edited")},
                       variables=[{"tag": a, "label": b} for a, b in variables_for(t["category"])])


def _template_or_404(db, org_id: int, key: str) -> dict:
    t = get_template(db, org_id, key)
    if not t:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Template not found")
    return t


@router.get("/templates", response_model=list[TemplateOut])
def list_templates(db: DB, user: CurrentUser):
    keys = list(DEFAULTS)
    rows = db.scalars(
        select(EmailTemplate).where(EmailTemplate.org_id == user.org_id, EmailTemplate.archived_at.is_(None)).order_by(EmailTemplate.created_at)
    ).all()
    keys += [r.key for r in rows if r.key not in DEFAULTS]
    return [_out(t) for k in keys if (t := get_template(db, user.org_id, k))]


@router.get("/categories")
def categories():
    return [{"key": k, "label": v} for k, v in CATEGORIES.items()]


@router.post("/templates", response_model=TemplateOut, status_code=201)
def create_template(body: TemplateIn, db: DB, user: Manager):
    n = db.scalar(select(func.count()).select_from(EmailTemplate).where(EmailTemplate.org_id == user.org_id)) or 0
    key = f"custom_{n + 1}"
    while db.scalar(select(EmailTemplate.id).where(EmailTemplate.org_id == user.org_id, EmailTemplate.key == key)):
        n += 1
        key = f"custom_{n + 1}"
    db.add(EmailTemplate(org_id=user.org_id, key=key, updated_by_id=user.id, **body.model_dump()))
    db.commit()
    return _out(_template_or_404(db, user.org_id, key))


@router.put("/templates/{key}", response_model=TemplateOut)
def update_template(key: str, body: TemplateIn, db: DB, user: Manager):
    t = _template_or_404(db, user.org_id, key)
    row = db.scalar(select(EmailTemplate).where(EmailTemplate.org_id == user.org_id, EmailTemplate.key == key))
    data = body.model_dump()
    if t["builtin"]:
        data["category"] = DEFAULTS[key]["category"]  # built-ins keep their place (their tags depend on it)
    if not row:
        row = EmailTemplate(org_id=user.org_id, key=key)
        db.add(row)
    for k, v in data.items():
        setattr(row, k, v)
    row.updated_by_id, row.updated_at = user.id, utcnow()
    db.commit()
    return _out(_template_or_404(db, user.org_id, key))


@router.delete("/templates/{key}", status_code=204)
def delete_template(key: str, db: DB, user: Manager):
    """Built-in: back to the default text. Custom: removed (kept in the database for the sent log)."""
    _template_or_404(db, user.org_id, key)
    row = db.scalar(select(EmailTemplate).where(EmailTemplate.org_id == user.org_id, EmailTemplate.key == key))
    if row:
        if key in DEFAULTS:
            db.delete(row)
        else:
            row.archived_at = utcnow()
        db.commit()


@router.post("/templates/{key}/duplicate", response_model=TemplateOut, status_code=201)
def duplicate_template(key: str, db: DB, user: Manager):
    t = _template_or_404(db, user.org_id, key)
    return create_template(
        TemplateIn(name=f"{t['name']} (copy)"[:120], category=t["category"], subject=t["subject"], body=t["body"], enabled=True), db, user
    )


class PreviewIn(BaseModel):
    subject: str = Field("", max_length=300)
    body: str = Field("", max_length=20000)
    lead_id: int | None = None


@router.post("/preview")
def preview(body: PreviewIn, db: DB, user: CurrentUser):
    """Render with a real lead (if given) or sample data."""
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    ctx = build_context(db, user.org, lead, user, extra=None if lead else SAMPLE_EXTRA)
    if not lead:
        ctx["lead"] = SAMPLE_LEAD
    inner = body_to_html(render(body.body, ctx, escape=True))
    return {"subject": render(body.subject, ctx, escape=False), "html": wrap(user.org, inner), "sample": lead is None}


# ---------------------------------------------------------------- send to a lead
class SendIn(BaseModel):
    template_key: str | None = Field(None, max_length=60)
    to: str | None = Field(None, max_length=500)  # default: the lead's email
    cc: str | None = Field(None, max_length=500)
    subject: str = Field(min_length=1, max_length=300)
    body: str = Field(min_length=1, max_length=20000)


class LogOut(BaseModel):
    id: int
    lead_id: int | None
    lead_name: str | None
    template_key: str | None
    to: str
    cc: str | None
    subject: str
    attachments: str | None
    status: str
    error: str | None
    related_type: str | None
    related_id: int | None
    sent_by: str | None
    created_at: datetime


def _log_out(db, r: EmailLog) -> LogOut:
    lead = db.get(Lead, r.lead_id) if r.lead_id else None
    by = db.get(User, r.sent_by_id) if r.sent_by_id else None
    return LogOut(id=r.id, lead_id=r.lead_id, lead_name=lead.name if lead else None, template_key=r.template_key, to=r.to, cc=r.cc,
                  subject=r.subject, attachments=r.attachments, status=r.status, error=r.error, related_type=r.related_type,
                  related_id=r.related_id, sent_by=by.name if by else None, created_at=r.created_at)


@lead_router.post("/{lead_id}/email", response_model=LogOut, status_code=201)
def email_lead(lead_id: int, body: SendIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    to = (body.to or lead.email or "").strip()
    if not to:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "This lead has no email address. Add one first.")
    if body.template_key:
        _template_or_404(db, user.org_id, body.template_key)
    try:
        log = send_email(db, user.org, to=to, cc=body.cc, subject=body.subject, body=body.body,
                         ctx=build_context(db, user.org, lead, user), lead=lead, sender=user, template_key=body.template_key)
    except EmailError as e:
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e
    db.commit()
    return _log_out(db, log)


@router.get("/logs", response_model=list[LogOut])
def list_logs(db: DB, user: CurrentUser, lead_id: int | None = None, status_: Literal["sent", "failed"] | None = None, limit: int = 100):
    q = select(EmailLog).where(EmailLog.org_id == user.org_id)
    if lead_id is not None:
        get_lead_or_404(db, user, lead_id)
        q = q.where(EmailLog.lead_id == lead_id)
    elif not is_manager(user):
        mine = select(Lead.id).where(Lead.org_id == user.org_id, Lead.owner_id == user.id)
        q = q.where(or_(EmailLog.sent_by_id == user.id, EmailLog.lead_id.in_(mine)))
    if lead_id is None:
        q = q.where(or_(EmailLog.related_type.is_(None), EmailLog.related_type != "broadcast"))  # broadcasts have their own report
    if status_:
        q = q.where(EmailLog.status == status_)
    rows = db.scalars(q.order_by(EmailLog.created_at.desc()).limit(max(1, min(limit, 500)))).all()
    return [_log_out(db, r) for r in rows]

