"""Agreements (SLA documents) the client signs online.

Flow: create (draft) -> send (new private link, valid N days; optional email) -> client opens /sign/<token>,
fills details, draws a signature -> signed: signed PDF is frozen and emailed, and an invoice is raised.
Sending again makes a new link and the old one stops working. Editing a sent agreement takes it back to draft.
"""

from __future__ import annotations

import hashlib
import logging
import secrets
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, is_manager
from app.invoices.calc import GSTIN_RE, inr, money
from app.mail.service import Attachment, EmailError, build_context, get_template, send_email, smtp_config
from app.models import Activity, ActivityType, Lead, Organization, User
from app.sla import agreement as A
from app.sla_models import Agreement

log = logging.getLogger("qorvex.agreements")
router = APIRouter(prefix="/api/agreements", tags=["agreements"])
public_router = APIRouter(prefix="/api/public/sign", tags=["agreements"])

LIVE = ("draft", "sent")


# ---------------------------------------------------------------- company settings
class AgreementSettings(BaseModel):
    default_title: str = Field("Service Level Agreement", min_length=1, max_length=200)
    default_body: str = Field(A.DEFAULT_BODY, max_length=30000)
    validity_months: int = Field(12, ge=0, le=120)  # 0 = no end date
    link_days: int = Field(7, ge=1, le=60)
    gst_mode: Literal["exclusive", "inclusive", "none"] = "exclusive"
    gst_rate: float = Field(18, ge=0, le=100)
    advance_type: Literal["percent", "fixed"] = "percent"
    advance_value: float = Field(50, ge=0)
    after_sign: Literal["proforma", "tax", "none"] = "proforma"  # invoice raised when the client signs
    email_invoice: bool = True
    provider_name: str | None = Field(None, max_length=120)


def settings_for(org: Organization) -> dict:
    raw = dict(org.agreement_settings or {})
    raw.pop("provider_signature", None)
    return AgreementSettings(**raw).model_dump()


def provider_signature(org: Organization) -> bytes | None:
    import base64

    s = (org.agreement_settings or {}).get("provider_signature")
    return base64.b64decode(s) if s else None


class SettingsIn(AgreementSettings):
    provider_signature: str | None = Field(None, max_length=3_000_000)  # data URL; "" = remove; None = keep


@router.get("/settings")
def get_agreement_settings(user: CurrentUser):
    return {**settings_for(user.org), "has_provider_signature": provider_signature(user.org) is not None, "tags": [{"tag": t, "label": l} for t, l in A.TAGS]}


@router.put("/settings")
def save_agreement_settings(body: SettingsIn, db: DB, user: Manager):
    import base64

    data = body.model_dump(exclude={"provider_signature"})
    old = (user.org.agreement_settings or {}).get("provider_signature")
    if body.provider_signature is None:
        sig = old
    elif body.provider_signature == "":
        sig = None
    else:
        try:
            sig = base64.b64encode(A.clean_signature(body.provider_signature)).decode()
        except A.BadSignature as e:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    user.org.agreement_settings = {**data, "provider_signature": sig}
    db.commit()
    return get_agreement_settings(user)


@router.get("/settings/provider-signature")
def get_provider_signature(user: CurrentUser):
    png = provider_signature(user.org)
    if not png:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No signature saved")
    return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------- schemas
class Service(BaseModel):
    description: str = Field(min_length=1, max_length=500)
    amount: Decimal = Field(ge=0, le=10_000_000_000)


class AgreementIn(BaseModel):
    lead_id: int | None = None
    title: str | None = Field(None, max_length=200)
    client_name: str = Field(min_length=1, max_length=200)
    client_email: EmailStr | None = None
    client_phone: str | None = Field(None, max_length=30)
    client_address: str | None = Field(None, max_length=500)
    client_gstin: str | None = Field(None, max_length=15)
    services: list[Service] = Field(min_length=1, max_length=50)
    gst_mode: Literal["exclusive", "inclusive", "none"] | None = None
    gst_rate: Decimal | None = Field(None, ge=0, le=100)
    advance_type: Literal["percent", "fixed"] | None = None
    advance_value: Decimal | None = Field(None, ge=0)
    effective_date: date | None = None
    expiry_date: date | None = None
    body: str | None = Field(None, max_length=30000)

    @field_validator("client_gstin")
    @classmethod
    def _gstin(cls, v: str | None) -> str | None:
        v = (v or "").strip().upper()
        if v and not GSTIN_RE.match(v):
            raise ValueError("GSTIN should look like 33ABCDE1234F1Z5")
        return v or None

    @field_validator("client_email", mode="before")
    @classmethod
    def _blank(cls, v):
        return v or None


class SendIn(BaseModel):
    email: bool = True  # False = just make a link to share yourself
    to: str | None = Field(None, max_length=500)
    cc: str | None = Field(None, max_length=500)


class SignIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    designation: str | None = Field(None, max_length=120)
    email: EmailStr
    phone: str | None = Field(None, max_length=30)
    company: str = Field(min_length=1, max_length=200)
    address: str | None = Field(None, max_length=500)
    gstin: str | None = Field(None, max_length=15)
    signature: str = Field(max_length=3_000_000)  # data URL
    agree: bool

    @field_validator("gstin")
    @classmethod
    def _gstin(cls, v: str | None) -> str | None:
        v = (v or "").strip().upper()
        if v and not GSTIN_RE.match(v):
            raise ValueError("GSTIN should look like 33ABCDE1234F1Z5")
        return v or None


# ---------------------------------------------------------------- helpers
def _f(v) -> float:
    return float(money(v))


def effective_status(a: Agreement, now: datetime | None = None) -> str:
    now = now or utcnow()
    if a.status == "sent" and a.token_expires_at and a.token_expires_at < now:
        return "expired"
    return a.status


def agreement_out(a: Agreement, names: dict[int, str] | None = None, *, full: bool = False) -> dict:
    out = {
        "id": a.id, "number": a.number, "title": a.title, "status": effective_status(a), "lead_id": a.lead_id,
        "client_name": a.client_name, "client_email": a.client_email, "total": _f(a.total), "advance_amount": _f(a.advance_amount),
        "effective_date": a.effective_date, "expiry_date": a.expiry_date, "sent_at": a.sent_at, "sent_to": a.sent_to,
        "viewed_at": a.viewed_at, "signed_at": a.signed_at, "token_expires_at": a.token_expires_at, "invoice_id": a.invoice_id,
        "created_by": (names or {}).get(a.created_by_id), "created_at": a.created_at,
    }
    if full:
        out.update({
            "client_phone": a.client_phone, "client_address": a.client_address, "client_gstin": a.client_gstin,
            "services": [{"description": s["description"], "amount": float(s["amount"])} for s in a.services or []],
            "gst_mode": a.gst_mode, "gst_rate": float(a.gst_rate), "subtotal": _f(a.subtotal), "tax": _f(a.tax),
            "advance_type": a.advance_type, "advance_value": float(a.advance_value), "balance": _f(money(a.total) - money(a.advance_amount)),
            "body": a.body, "sign_token": a.sign_token if a.status == "sent" else None,
            "signer": {k: v for k, v in (a.signer or {}).items() if k != "user_agent"} if a.signed_at else None,
            "signed_hash": a.signed_hash,
        })
    return out


def _names(db: Session, org_id: int) -> dict[int, str]:
    return dict(db.execute(select(User.id, User.name).where(User.org_id == org_id)).all())


def _scoped(user: User):
    q = select(Agreement).where(Agreement.org_id == user.org_id)
    if not is_manager(user):
        mine = select(Lead.id).where(Lead.org_id == user.org_id, Lead.owner_id == user.id)
        q = q.where(or_(Agreement.lead_id.in_(mine), Agreement.created_by_id == user.id))
    return q


def _get(db: Session, user: User, agreement_id: int) -> Agreement:
    a = db.scalar(_scoped(user).where(Agreement.id == agreement_id))
    if not a:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agreement not found")
    return a


def _detail(db: Session, user: User, a: Agreement) -> dict:
    db.refresh(a)
    return agreement_out(a, _names(db, user.org_id), full=True)


def _next_number(db: Session, org_id: int) -> str:
    from app.invoices.calc import next_number

    return next_number(list(db.scalars(select(Agreement.number).where(Agreement.org_id == org_id))), "AGR-")


def _today(org: Organization) -> date:
    from app.services import org_tz

    return datetime.now(org_tz(org.timezone)).date()


def _add_months(d: date, months: int) -> date:
    y, m = divmod(d.month - 1 + months, 12)
    y, m = d.year + y, m + 1
    import calendar

    return date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def apply_body(a: Agreement, body: AgreementIn, org: Organization, lead: Lead | None) -> None:
    s = settings_for(org)
    a.lead_id = lead.id if lead else None
    a.title = (body.title or "").strip() or s["default_title"]
    a.client_name = body.client_name.strip()
    a.client_email = str(body.client_email) if body.client_email else (lead.email if lead else None)
    a.client_phone = (body.client_phone or "").strip() or (lead.phone if lead else None)
    a.client_address = (body.client_address or "").strip() or None
    a.client_gstin = body.client_gstin
    a.services = [{"description": x.description.strip(), "amount": str(money(x.amount))} for x in body.services]
    a.gst_mode = body.gst_mode or s["gst_mode"]
    a.gst_rate = body.gst_rate if body.gst_rate is not None else Decimal(str(s["gst_rate"]))
    a.advance_type = body.advance_type or s["advance_type"]
    a.advance_value = money(body.advance_value if body.advance_value is not None else s["advance_value"])
    if a.advance_type == "percent" and a.advance_value > 100:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Advance can't be more than 100%")
    t = A.compute([x.amount for x in body.services], a.gst_mode, a.gst_rate, a.advance_type, a.advance_value)
    a.subtotal, a.tax, a.total, a.advance_amount = t.subtotal, t.tax, t.total, t.advance
    a.effective_date = body.effective_date or a.effective_date or _today(org)
    months = s["validity_months"]
    a.expiry_date = body.expiry_date or (_add_months(a.effective_date, months) - timedelta(days=1) if months else None)
    if a.expiry_date and a.expiry_date < a.effective_date:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "End date is before the start date")
    a.body = body.body if body.body is not None else (a.body or s["default_body"])


def _pdf(db: Session, a: Agreement) -> bytes:
    if a.signed_pdf:
        return a.signed_pdf
    from app.api.invoices import profile_for

    org = db.get(Organization, a.org_id)
    s = settings_for(org)
    return A.build_pdf(a, profile_for(org), org.name, provider_signature(org), s["provider_name"])


def _log(db: Session, a: Agreement, user_id: int | None, text: str) -> None:
    if a.lead_id:
        db.add(Activity(org_id=a.org_id, lead_id=a.lead_id, user_id=user_id, type=ActivityType.system, content=text))


def sign_url(request: Request, token: str) -> str:
    base = get_settings().public_app_url.strip().rstrip("/") or (request.headers.get("origin") or "").rstrip("/") or str(request.base_url).rstrip("/")
    return f"{base}/sign/{token}"


def _agreement_ctx(a: Agreement, url: str | None = None, expires: datetime | None = None) -> dict:
    exp = expires or a.token_expires_at
    return {"agreement": {"number": a.number, "total": f"Rs. {inr(a.total)}", "sign_url": url or "", "expires": exp.strftime("%d %b %Y") if exp else ""}}


# ---------------------------------------------------------------- staff endpoints
@router.get("/meta")
def meta(user: CurrentUser):
    s = settings_for(user.org)
    return {"defaults": s, "tags": [{"tag": t, "label": l} for t, l in A.TAGS], "next_number": None}


@router.get("/summary")
def summary(db: DB, user: CurrentUser):
    rows = db.scalars(_scoped(user)).all()
    now = utcnow()
    out = {"total": 0, "draft": 0, "awaiting": 0, "expired": 0, "signed": 0, "signed_value": 0.0, "pipeline_value": 0.0}
    for a in rows:
        st = effective_status(a, now)
        if st == "cancelled":
            continue
        out["total"] += 1
        if st == "draft":
            out["draft"] += 1
        elif st == "sent":
            out["awaiting"] += 1
            out["pipeline_value"] += _f(a.total)
        elif st == "expired":
            out["expired"] += 1
        elif st == "signed":
            out["signed"] += 1
            out["signed_value"] += _f(a.total)
    return out


@router.get("")
def list_agreements(db: DB, user: CurrentUser, status_: str | None = None, lead_id: int | None = None, q: str | None = None):
    query = _scoped(user)
    now = utcnow()
    if status_ == "sent":
        query = query.where(Agreement.status == "sent", or_(Agreement.token_expires_at.is_(None), Agreement.token_expires_at >= now))
    elif status_ == "expired":
        query = query.where(Agreement.status == "sent", Agreement.token_expires_at < now)
    elif status_:
        query = query.where(Agreement.status == status_)
    if lead_id is not None:
        query = query.where(Agreement.lead_id == lead_id)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.where(or_(Agreement.number.ilike(like), Agreement.client_name.ilike(like), Agreement.title.ilike(like)))
    names = _names(db, user.org_id)
    return [agreement_out(a, names) for a in db.scalars(query.order_by(Agreement.created_at.desc()).limit(500))]


@router.post("", status_code=201)
def create(body: AgreementIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    if not lead and not is_manager(user):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the lead this agreement is for")
    a = Agreement(org_id=user.org_id, number=_next_number(db, user.org_id), status="draft", created_by_id=user.id)
    apply_body(a, body, user.org, lead)
    db.add(a)
    db.flush()
    _log(db, a, user.id, f"Agreement {a.number} drafted for Rs. {inr(a.total)}")
    db.commit()
    return _detail(db, user, a)


@router.get("/{agreement_id}")
def get_agreement(agreement_id: int, db: DB, user: CurrentUser):
    return _detail(db, user, _get(db, user, agreement_id))


@router.put("/{agreement_id}")
def update(agreement_id: int, body: AgreementIn, db: DB, user: CurrentUser):
    a = _get(db, user, agreement_id)
    if a.status not in LIVE:
        raise HTTPException(status.HTTP_409_CONFLICT, "A signed or cancelled agreement can't be changed")
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    if not lead and not is_manager(user):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the lead this agreement is for")
    apply_body(a, body, user.org, lead)
    if a.status == "sent":  # the client must not sign something different from what they were sent
        a.status, a.sign_token, a.token_expires_at = "draft", None, None
        _log(db, a, user.id, f"Agreement {a.number} edited; the old signing link was switched off")
    db.commit()
    return _detail(db, user, a)


@router.delete("/{agreement_id}", status_code=204)
def delete(agreement_id: int, db: DB, user: CurrentUser):
    a = _get(db, user, agreement_id)
    if a.status != "draft" or a.sent_at:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a draft that was never sent can be deleted. Cancel it instead.")
    if not (is_manager(user) or a.created_by_id == user.id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a manager or whoever created it can delete it")
    db.delete(a)
    db.commit()


@router.post("/{agreement_id}/cancel")
def cancel(agreement_id: int, db: DB, user: CurrentUser):
    a = _get(db, user, agreement_id)
    if a.status not in LIVE:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an unsigned agreement can be cancelled")
    if not (is_manager(user) or a.created_by_id == user.id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a manager or whoever created it can cancel it")
    a.status, a.sign_token, a.token_expires_at = "cancelled", None, None
    _log(db, a, user.id, f"Agreement {a.number} cancelled")
    db.commit()
    return _detail(db, user, a)


@router.post("/{agreement_id}/send")
def send(agreement_id: int, body: SendIn, request: Request, db: DB, user: CurrentUser):
    """New signing link (the previous one stops working). Emails it unless email=false."""
    a = _get(db, user, agreement_id)
    if a.status not in LIVE:
        raise HTTPException(status.HTTP_409_CONFLICT, "This agreement is already signed or cancelled")
    org = user.org
    token = secrets.token_urlsafe(32)
    expires = utcnow() + timedelta(days=settings_for(org)["link_days"])
    url = sign_url(request, token)
    if body.email:
        to = (body.to or a.client_email or "").strip()
        if not to:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Add the client's email address, or copy the link instead")
        t = get_template(db, org.id, "agreement_sign_request")
        lead = db.get(Lead, a.lead_id) if a.lead_id else None
        ctx = build_context(db, org, lead, user, extra=_agreement_ctx(a, url, expires))
        if not lead:
            ctx["lead"] = {"name": a.client_name, "first_name": a.client_name.split(" ")[0], "email": a.client_email or ""}
        try:
            send_email(db, org, to=to, cc=body.cc, subject=t["subject"], body=t["body"], ctx=ctx,
                       attachments=[Attachment(f"{a.number}.pdf", _pdf(db, a))], lead=lead, sender=user,
                       template_key="agreement_sign_request", related=("agreement", a.id))
        except EmailError as e:
            db.commit()  # keeps the failed-email log; the agreement and its old link are untouched
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e
        a.sent_to = to
        _log(db, a, user.id, f"Agreement {a.number} sent to {to} for signature")
    else:
        _log(db, a, user.id, f"Signing link created for agreement {a.number}")
    a.sign_token, a.token_expires_at, a.viewed_at = token, expires, None
    a.status, a.sent_at = "sent", utcnow()
    db.commit()
    out = _detail(db, user, a)
    out["sign_url"] = url
    return out


@router.get("/{agreement_id}/pdf")
def pdf(agreement_id: int, db: DB, user: CurrentUser, download: bool = False):
    a = _get(db, user, agreement_id)
    disp = "attachment" if download else "inline"
    return Response(_pdf(db, a), media_type="application/pdf", headers={"Content-Disposition": f'{disp}; filename="{a.number}.pdf"'})


# ---------------------------------------------------------------- public signing page
def _by_token(db: Session, token: str) -> Agreement:
    a = db.scalar(select(Agreement).where(Agreement.sign_token == token)) if token and len(token) <= 64 else None
    if not a or a.status not in ("sent", "signed"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This signing link isn't valid. Ask the sender for a new one.")
    return a


def public_view(db: Session, a: Agreement) -> dict:
    from app.api.invoices import profile_for

    org = db.get(Organization, a.org_id)
    seller = profile_for(org)
    st = effective_status(a)
    text = A.render(a.body, A.context(a, org.name, seller))
    return {
        "status": st, "number": a.number, "title": a.title,
        "company": {"name": seller.get("legal_name") or org.name, "address": seller.get("address"), "gstin": seller.get("gstin"),
                    "phone": seller.get("phone"), "email": seller.get("email")},
        "client": {"name": a.client_name, "email": a.client_email, "phone": a.client_phone, "address": a.client_address, "gstin": a.client_gstin},
        "services": [{"description": s["description"], "amount": float(s["amount"])} for s in a.services or []],
        "gst_mode": a.gst_mode, "gst_rate": float(a.gst_rate), "subtotal": _f(a.subtotal), "tax": _f(a.tax), "total": _f(a.total),
        "advance": _f(a.advance_amount), "balance": _f(money(a.total) - money(a.advance_amount)),
        "effective_date": a.effective_date, "expiry_date": a.expiry_date, "link_expires_at": a.token_expires_at,
        "blocks": [{"kind": k, "text": t} for k, t in A.blocks(text)],
        "signed_at": a.signed_at, "signer_name": (a.signer or {}).get("name") if a.signed_at else None,
        "emails_copy": smtp_config(org) is not None,
    }


@public_router.get("/{token}")
def public_get(token: str, db: DB):
    a = _by_token(db, token)
    if effective_status(a) == "sent" and not a.viewed_at:
        a.viewed_at = utcnow()
        _log(db, a, None, f"Client opened agreement {a.number}")
        db.commit()
    return public_view(db, a)


@public_router.get("/{token}/pdf")
def public_pdf(token: str, db: DB):
    a = _by_token(db, token)
    if effective_status(a) == "expired":
        raise HTTPException(status.HTTP_410_GONE, "This link has expired. Ask the sender for a new one.")
    return Response(_pdf(db, a), media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="{a.number}.pdf"'})


@public_router.post("/{token}")
def public_sign(token: str, body: SignIn, request: Request, db: DB):
    a = _by_token(db, token)
    st = effective_status(a)
    if st == "signed":
        raise HTTPException(status.HTTP_409_CONFLICT, "This agreement is already signed")
    if st == "expired":
        raise HTTPException(status.HTTP_410_GONE, "This link has expired. Ask the sender for a new one.")
    if not body.agree:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Please tick the box to agree to the terms")
    try:
        png = A.clean_signature(body.signature)
    except A.BadSignature as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e

    a.signer = {"name": body.name.strip(), "designation": (body.designation or "").strip() or None, "email": str(body.email),
                "phone": (body.phone or "").strip() or None, "company": body.company.strip(), "address": (body.address or "").strip() or None,
                "gstin": body.gstin, "ip": request.client.host if request.client else None,
                "user_agent": (request.headers.get("user-agent") or "")[:300]}
    a.client_name = body.company.strip() or a.client_name
    a.client_email = a.client_email or str(body.email)
    a.client_address = a.signer["address"] or a.client_address
    a.client_gstin = body.gstin or a.client_gstin
    a.client_phone = a.client_phone or a.signer["phone"]
    a.signature_png, a.signed_at, a.status = png, utcnow(), "signed"
    a.signed_pdf = None
    a.signed_pdf = _pdf(db, a)
    a.signed_hash = hashlib.sha256(a.signed_pdf).hexdigest()
    _log(db, a, None, f"Agreement {a.number} signed by {a.signer['name']} ({a.signer['email']})")
    db.commit()
    after_signing(db, a)
    return public_view(db, a)


def after_signing(db: Session, a: Agreement) -> None:
    """Raise the invoice and email the signed copy. Never undoes the signature if something here fails."""
    org = db.get(Organization, a.org_id)
    creator = db.get(User, a.created_by_id) if a.created_by_id else None
    s = settings_for(org)
    inv = None
    if s["after_sign"] != "none" and creator and creator.is_active:
        try:
            inv = _raise_invoice(db, a, creator, s["after_sign"])
            db.commit()
        except Exception:
            db.rollback()
            log.exception("Could not raise the invoice for agreement %s", a.id)
    if not smtp_config(org) or not creator:
        return
    lead = db.get(Lead, a.lead_id) if a.lead_id else None
    t = get_template(db, org.id, "agreement_signed")
    ctx = build_context(db, org, lead, creator, extra=_agreement_ctx(a))
    if not lead:
        ctx["lead"] = {"name": a.client_name, "first_name": (a.signer or {}).get("name", "").split(" ")[0], "email": a.client_email or ""}
    att = [Attachment(f"{a.number}-signed.pdf", a.signed_pdf)]
    to = ", ".join(dict.fromkeys(x for x in ((a.signer or {}).get("email"), creator.email) if x))
    try:
        if t and t["enabled"]:
            send_email(db, org, to=to, subject=t["subject"], body=t["body"], ctx=ctx, attachments=att, lead=lead, sender=creator,
                       template_key="agreement_signed", related=("agreement", a.id))
        db.commit()
    except EmailError:
        db.commit()
        log.warning("Signed-copy email failed for agreement %s", a.id)
    if inv is not None and s["email_invoice"] and inv.client_email:
        from app.api.invoices import email_invoice, refresh_money

        try:
            email_invoice(db, creator, inv)
            inv.sent_at, inv.sent_to = utcnow(), inv.client_email
            refresh_money(inv)
            db.commit()
        except EmailError:
            db.commit()
            log.warning("Invoice email failed for agreement %s", a.id)


def _issuer(db: Session, a: Agreement, creator: User) -> User:
    """Who the invoice is raised as: the creator if they can still see the lead, else its owner, else an admin."""
    from app.deps import scoped_leads
    from app.models import Role

    if not a.lead_id or db.scalar(scoped_leads(creator).where(Lead.id == a.lead_id)):
        return creator
    lead = db.get(Lead, a.lead_id)
    owner = db.get(User, lead.owner_id) if lead and lead.owner_id else None
    if owner and owner.is_active:
        return owner
    admin = db.scalar(select(User).where(User.org_id == a.org_id, User.role == Role.admin, User.is_active.is_(True)))
    return admin or creator


def _raise_invoice(db: Session, a: Agreement, creator: User, kind: str):
    from app.api.invoices import InvoiceIn, ItemIn, create_invoice

    rate = Decimal(0) if a.gst_mode == "none" else Decimal(a.gst_rate)

    def excl(v) -> Decimal:  # price before GST
        v = money(v)
        return money(v * 100 / (100 + rate)) if a.gst_mode == "inclusive" and rate else v

    if money(a.advance_amount) > 0 and money(a.advance_amount) < money(a.total):
        gross = money(a.advance_amount)
        items = [ItemIn(description=f"Advance for {a.title} ({a.number})", quantity=Decimal(1),
                        unit_price=money(gross * 100 / (100 + rate)) if rate else gross, tax_rate=rate)]
    else:
        items = [ItemIn(description=s["description"], quantity=Decimal(1), unit_price=excl(s["amount"]), tax_rate=rate) for s in a.services]
    signer = a.signer or {}
    body = InvoiceIn(type=kind, lead_id=a.lead_id, client_name=a.client_name, client_email=a.client_email or signer.get("email"),
                     client_phone=a.client_phone, client_address=a.client_address, client_gstin=a.client_gstin, items=items,
                     notes=f"As per agreement {a.number} signed on {a.signed_at:%d %b %Y}.")
    inv = create_invoice(db, _issuer(db, a, creator), body, agreement_id=a.id)
    a.invoice_id = inv.id
    _log(db, a, None, f"{'Proforma' if kind == 'proforma' else 'Invoice'} {inv.number} raised from agreement {a.number}")
    return inv
