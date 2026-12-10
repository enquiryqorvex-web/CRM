"""Invoices: proforma and tax invoices with GST (CGST+SGST or IGST), payments, PDF, and emailing.

Who can do what
- Managers/admins: every invoice in the company; billing profile; cancel; delete payments.
- Reps: invoices for leads they own (or that they created); must pick a lead.
Status follows the money: draft -> sent -> partially_paid -> paid. cancelled / converted are final.
A proforma can be converted into a tax invoice; its payments move across.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, is_manager
from app.invoice_models import Invoice, InvoiceItem, InvoicePayment
from app.invoices.calc import GSTIN_RE, STATES, Line, compute, derive_status, inr, is_overdue, money, net_payable, next_number, state_of_gstin
from app.invoices.pdf import build_pdf
from app.mail.service import Attachment, EmailError, build_context, get_template, send_email
from app.models import Activity, ActivityType, Lead, Organization, User
from app.services import org_tz

router = APIRouter(prefix="/api/invoices", tags=["invoices"])
billing_router = APIRouter(prefix="/api/billing", tags=["invoices"])

FINAL = ("cancelled", "converted")


def today_for(org: Organization) -> date:
    return datetime.now(org_tz(org.timezone)).date()


# ---------------------------------------------------------------- billing profile (seller details)
class Bank(BaseModel):
    account_name: str | None = Field(None, max_length=120)
    account_no: str | None = Field(None, max_length=40)
    ifsc: str | None = Field(None, max_length=20)
    bank_name: str | None = Field(None, max_length=120)
    branch: str | None = Field(None, max_length=120)
    upi: str | None = Field(None, max_length=100)


class BillingProfile(BaseModel):
    legal_name: str | None = Field(None, max_length=200)
    gstin: str | None = Field(None, max_length=15)
    pan: str | None = Field(None, max_length=10)
    address: str | None = Field(None, max_length=500)
    state: str | None = Field(None, max_length=60)
    pincode: str | None = Field(None, max_length=10)
    phone: str | None = Field(None, max_length=30)
    email: str | None = Field(None, max_length=200)
    bank: Bank = Field(default_factory=Bank)
    proforma_prefix: str = Field("PI-", min_length=1, max_length=15)
    tax_prefix: str = Field("INV-", min_length=1, max_length=15)
    default_tax_rate: float = Field(18, ge=0, le=100)
    default_due_days: int = Field(15, ge=0, le=365)
    default_notes: str | None = Field(None, max_length=2000)
    default_terms: str | None = Field(None, max_length=4000)

    @field_validator("gstin")
    @classmethod
    def _gstin(cls, v: str | None) -> str | None:
        v = (v or "").strip().upper()
        if v and not GSTIN_RE.match(v):
            raise ValueError("GSTIN should look like 33ABCDE1234F1Z5")
        return v or None

    @field_validator("state")
    @classmethod
    def _state(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if v and v not in STATES.values():
            raise ValueError("Pick a state from the list")
        return v or None


def profile_for(org: Organization) -> dict:
    p = BillingProfile(**(org.billing_profile or {})).model_dump()
    if not p["state"] and p["gstin"]:
        p["state"] = state_of_gstin(p["gstin"])
    return p


@billing_router.get("/profile")
def get_profile(user: CurrentUser):
    return {**profile_for(user.org), "states": sorted(STATES.values()), "state_codes": STATES, "org_name": user.org.name}


@billing_router.put("/profile")
def save_profile(body: BillingProfile, db: DB, user: Manager):
    data = body.model_dump()
    if data["gstin"] and not data["state"]:
        data["state"] = state_of_gstin(data["gstin"])
    user.org.billing_profile = data
    db.commit()
    return get_profile(user)


# ---------------------------------------------------------------- schemas
class ItemIn(BaseModel):
    description: str = Field(min_length=1, max_length=500)
    hsn: str | None = Field(None, max_length=20)
    quantity: Decimal = Field(Decimal(1), gt=0, le=1_000_000)
    unit_price: Decimal = Field(ge=0, le=10_000_000_000)
    discount_pct: Decimal = Field(Decimal(0), ge=0, le=100)
    tax_rate: Decimal = Field(Decimal(18), ge=0, le=100)


class InvoiceIn(BaseModel):
    type: Literal["proforma", "tax"] = "tax"
    lead_id: int | None = None
    number: str | None = Field(None, max_length=40)
    client_name: str = Field(min_length=1, max_length=200)
    client_email: str | None = Field(None, max_length=255)
    client_phone: str | None = Field(None, max_length=30)
    client_address: str | None = Field(None, max_length=500)
    client_gstin: str | None = Field(None, max_length=15)
    client_state: str | None = Field(None, max_length=60)
    supply_type: Literal["intra", "inter"] | None = None  # None = work it out from the states
    issue_date: date | None = None
    due_date: date | None = None
    items: list[ItemIn] = Field(min_length=1, max_length=100)
    tds_amount: Decimal = Field(Decimal(0), ge=0)
    notes: str | None = Field(None, max_length=2000)
    terms: str | None = Field(None, max_length=4000)

    @field_validator("client_gstin")
    @classmethod
    def _gstin(cls, v: str | None) -> str | None:
        v = (v or "").strip().upper()
        if v and not GSTIN_RE.match(v):
            raise ValueError("Client GSTIN should look like 33ABCDE1234F1Z5")
        return v or None


class PaymentIn(BaseModel):
    kind: Literal["received", "refund"] = "received"
    amount: Decimal = Field(gt=0, le=10_000_000_000)
    method: Literal["upi", "bank", "cash", "card", "cheque", "other"] | None = None
    reference: str | None = Field(None, max_length=100)
    paid_on: date | None = None
    note: str | None = Field(None, max_length=300)
    send_receipt: bool = False


class SendIn(BaseModel):
    to: str | None = Field(None, max_length=500)
    cc: str | None = Field(None, max_length=500)
    subject: str | None = Field(None, max_length=300)
    body: str | None = Field(None, max_length=20000)


# ---------------------------------------------------------------- output
def _f(v) -> float:
    return float(money(v))


def invoice_out(inv: Invoice, today: date, names: dict[int, str] | None = None, *, full: bool = False, can_manage: bool = False) -> dict:
    due = net_payable(inv.total, inv.tds_amount)
    balance = max(Decimal(0), due - money(inv.paid)) if inv.status not in FINAL else Decimal(0)
    out = {
        "id": inv.id, "number": inv.number, "type": inv.type, "status": inv.status, "lead_id": inv.lead_id,
        "client_name": inv.client_name, "client_email": inv.client_email, "client_phone": inv.client_phone,
        "client_address": inv.client_address, "client_gstin": inv.client_gstin, "client_state": inv.client_state,
        "supply_type": inv.supply_type, "issue_date": inv.issue_date, "due_date": inv.due_date,
        "subtotal": _f(inv.subtotal), "discount_total": _f(inv.discount_total), "cgst": _f(inv.cgst), "sgst": _f(inv.sgst),
        "igst": _f(inv.igst), "total": _f(inv.total), "tds_amount": _f(inv.tds_amount), "net_payable": _f(due),
        "paid": _f(inv.paid), "balance": _f(balance), "overdue": is_overdue(inv.status, inv.due_date, today) and balance > 0,
        "linked_invoice_id": inv.linked_invoice_id, "agreement_id": inv.agreement_id, "sent_at": inv.sent_at, "sent_to": inv.sent_to,
        "created_by": (names or {}).get(inv.created_by_id), "created_at": inv.created_at,
    }
    if full:
        out["notes"], out["terms"] = inv.notes, inv.terms
        out["items"] = [{"id": it.id, "description": it.description, "hsn": it.hsn, "quantity": float(it.quantity), "unit_price": _f(it.unit_price),
                         "discount_pct": float(it.discount_pct), "tax_rate": float(it.tax_rate), "taxable": _f(it.taxable), "tax": _f(it.tax),
                         "amount": _f(it.amount)} for it in inv.items]
        out["payments"] = [{"id": p.id, "kind": p.kind, "amount": _f(p.amount), "method": p.method, "reference": p.reference,
                            "paid_on": p.paid_on, "note": p.note, "by": (names or {}).get(p.created_by_id)} for p in inv.payments]
        out["can_edit"] = inv.status not in FINAL and money(inv.paid) == 0
        out["can_manage"] = can_manage
    return out


def _names(db: Session, org_id: int) -> dict[int, str]:
    return dict(db.execute(select(User.id, User.name).where(User.org_id == org_id)).all())


# ---------------------------------------------------------------- access
def _scoped(user: User):
    q = select(Invoice).where(Invoice.org_id == user.org_id)
    if not is_manager(user):
        mine = select(Lead.id).where(Lead.org_id == user.org_id, Lead.owner_id == user.id)
        q = q.where(or_(Invoice.lead_id.in_(mine), Invoice.created_by_id == user.id))
    return q


def _get(db: Session, user: User, invoice_id: int) -> Invoice:
    inv = db.scalar(_scoped(user).where(Invoice.id == invoice_id).options(selectinload(Invoice.items), selectinload(Invoice.payments)))
    if not inv:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invoice not found")
    return inv


def _detail(db: Session, user: User, inv: Invoice) -> dict:
    db.refresh(inv)
    out = invoice_out(inv, today_for(user.org), _names(db, user.org_id), full=True, can_manage=is_manager(user))
    out["linked_number"] = db.scalar(select(Invoice.number).where(Invoice.id == inv.linked_invoice_id)) if inv.linked_invoice_id else None
    return out


# ---------------------------------------------------------------- core helpers
def apply_items(inv: Invoice, items: list[ItemIn], supply_type: str) -> None:
    lines = [Line(i.description.strip(), i.quantity, i.unit_price, i.discount_pct, i.tax_rate, (i.hsn or "").strip() or None) for i in items]
    t = compute(lines, supply_type)
    inv.items.clear()
    for pos, ln in enumerate(lines):
        inv.items.append(InvoiceItem(position=pos, description=ln.description, hsn=ln.hsn, quantity=ln.quantity, unit_price=money(ln.unit_price),
                                     discount_pct=ln.discount_pct, tax_rate=ln.tax_rate, taxable=ln.taxable, tax=ln.tax, amount=ln.amount))
    inv.subtotal, inv.discount_total, inv.cgst, inv.sgst, inv.igst, inv.total = t.subtotal, t.discount, t.cgst, t.sgst, t.igst, t.total
    inv.supply_type = supply_type


def refresh_money(inv: Invoice) -> None:
    received = sum((money(p.amount) for p in inv.payments if p.kind == "received"), Decimal(0))
    refunded = sum((money(p.amount) for p in inv.payments if p.kind == "refund"), Decimal(0))
    inv.paid = received - refunded
    inv.status = derive_status(current=inv.status, total=inv.total, tds=inv.tds_amount, paid=inv.paid, sent=inv.sent_at is not None)


def _supply(body_supply: str | None, client_state: str | None, seller_state: str | None) -> str:
    if body_supply:
        return body_supply
    if client_state and seller_state and client_state != seller_state:
        return "inter"
    return "intra"


def _existing_numbers(db: Session, org_id: int) -> list[str]:
    return list(db.scalars(select(Invoice.number).where(Invoice.org_id == org_id)))


def suggest_number(db: Session, org: Organization, type_: str) -> str:
    p = profile_for(org)
    return next_number(_existing_numbers(db, org.id), p["proforma_prefix"] if type_ == "proforma" else p["tax_prefix"])


def create_invoice(db: Session, user: User, body: InvoiceIn, *, agreement_id: int | None = None) -> Invoice:
    """Shared by the API and by agreements (an SLA signed + paid becomes an invoice)."""
    org = user.org
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    if not lead and not is_manager(user):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the lead this invoice is for")
    seller = profile_for(org)
    client_state = (body.client_state or "").strip() or state_of_gstin(body.client_gstin)
    if client_state and client_state not in STATES.values():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the client's state from the list")
    today = today_for(org)
    number = (body.number or "").strip() or suggest_number(db, org, body.type)
    if number in _existing_numbers(db, org.id):
        raise HTTPException(status.HTTP_409_CONFLICT, f"Invoice number {number} is already used")
    issue = body.issue_date or today
    inv = Invoice(
        org_id=org.id, lead_id=lead.id if lead else None, number=number, type=body.type, status="draft",
        client_name=body.client_name.strip(), client_email=(body.client_email or "").strip() or (lead.email if lead else None) or None,
        client_phone=(body.client_phone or "").strip() or (lead.phone if lead else None) or None, client_address=(body.client_address or "").strip() or None,
        client_gstin=body.client_gstin, client_state=client_state, issue_date=issue,
        due_date=body.due_date or (issue + timedelta(days=int(seller["default_due_days"]))),
        tds_amount=money(body.tds_amount), notes=body.notes if body.notes is not None else seller["default_notes"],
        terms=body.terms if body.terms is not None else seller["default_terms"], created_by_id=user.id, agreement_id=agreement_id,
    )
    apply_items(inv, body.items, _supply(body.supply_type, client_state, seller["state"]))
    if money(inv.tds_amount) > money(inv.total):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "TDS can't be more than the invoice total")
    db.add(inv)
    if lead:
        db.add(Activity(org_id=org.id, lead_id=lead.id, user_id=user.id, type=ActivityType.system,
                        content=f"{'Proforma' if inv.type == 'proforma' else 'Invoice'} {number} created for Rs. {inr(inv.total)}"))
    try:
        db.flush()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, f"Invoice number {number} is already used") from e
    return inv


def email_invoice(db: Session, user: User, inv: Invoice, body: SendIn | None = None, template_key: str = "invoice_send",
                  payment: Decimal | None = None) -> str:
    """Email the PDF. Returns who it went to. Raises EmailError."""
    org = user.org
    body = body or SendIn()
    to = (body.to or inv.client_email or "").strip()
    if not to:
        raise EmailError("Add the client's email address first")
    t = get_template(db, org.id, template_key)
    lead = db.get(Lead, inv.lead_id) if inv.lead_id else None
    ctx = build_context(db, org, lead, user, extra=invoice_ctx(inv, payment))
    if not lead:
        ctx["lead"] = {"name": inv.client_name, "first_name": inv.client_name.split(" ")[0], "email": inv.client_email or ""}
    pdf = build_pdf(inv, profile_for(org), org.name)
    send_email(db, org, to=to, cc=body.cc, subject=body.subject or t["subject"], body=body.body or t["body"], ctx=ctx,
               attachments=[Attachment(f"{inv.number}.pdf".replace("/", "-"), pdf)], lead=lead, sender=user,
               template_key=template_key, related=("invoice", inv.id))
    return to


def invoice_ctx(inv: Invoice, payment: Decimal | None = None) -> dict:
    due = net_payable(inv.total, inv.tds_amount)
    return {
        "invoice": {"number": inv.number, "type": "Proforma invoice" if inv.type == "proforma" else "Tax invoice",
                    "total": f"Rs. {inr(inv.total)}", "balance": f"Rs. {inr(max(Decimal(0), due - money(inv.paid)))}",
                    "due_date": inv.due_date.strftime("%d %b %Y") if inv.due_date else ""},
        "payment": {"amount": f"Rs. {inr(payment)}" if payment is not None else ""},
    }


# ---------------------------------------------------------------- endpoints
@router.get("/next-number")
def next_invoice_number(db: DB, user: CurrentUser, type: Literal["proforma", "tax"] = "tax"):
    return {"number": suggest_number(db, user.org, type)}


@router.get("/summary")
def summary(db: DB, user: CurrentUser):
    today = today_for(user.org)
    rows = db.scalars(_scoped(user).where(Invoice.status.notin_(FINAL))).all()
    out = {"invoiced": Decimal(0), "received": Decimal(0), "outstanding": Decimal(0), "overdue": Decimal(0), "overdue_count": 0, "count": len(rows), "drafts": 0}
    for inv in rows:
        due = net_payable(inv.total, inv.tds_amount)
        bal = max(Decimal(0), due - money(inv.paid))
        out["invoiced"] += money(inv.total)
        out["received"] += money(inv.paid)
        out["outstanding"] += bal
        out["drafts"] += inv.status == "draft"
        if bal > 0 and is_overdue(inv.status, inv.due_date, today):
            out["overdue"] += bal
            out["overdue_count"] += 1
    return {k: (_f(v) if isinstance(v, Decimal) else v) for k, v in out.items()}


@router.get("")
def list_invoices(db: DB, user: CurrentUser, status_: str | None = None, type: Literal["proforma", "tax"] | None = None,
                  lead_id: int | None = None, q: str | None = None):
    today = today_for(user.org)
    query = _scoped(user)
    if status_ == "overdue":
        query = query.where(Invoice.status.in_(("draft", "sent", "partially_paid")), Invoice.due_date < today)
    elif status_ == "open":
        query = query.where(Invoice.status.in_(("draft", "sent", "partially_paid")))
    elif status_:
        query = query.where(Invoice.status == status_)
    if type:
        query = query.where(Invoice.type == type)
    if lead_id is not None:
        query = query.where(Invoice.lead_id == lead_id)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.where(or_(Invoice.number.ilike(like), Invoice.client_name.ilike(like)))
    rows = db.scalars(query.order_by(Invoice.created_at.desc()).limit(500)).all()
    names = _names(db, user.org_id)
    out = [invoice_out(i, today, names) for i in rows]
    return [o for o in out if o["overdue"]] if status_ == "overdue" else out


@router.post("", status_code=201)
def create(body: InvoiceIn, db: DB, user: CurrentUser):
    inv = create_invoice(db, user, body)
    db.commit()
    return _detail(db, user, inv)


@router.get("/{invoice_id}")
def get_invoice(invoice_id: int, db: DB, user: CurrentUser):
    return _detail(db, user, _get(db, user, invoice_id))


@router.put("/{invoice_id}")
def update(invoice_id: int, body: InvoiceIn, db: DB, user: CurrentUser):
    inv = _get(db, user, invoice_id)
    if inv.status in FINAL or money(inv.paid) != 0:
        raise HTTPException(status.HTTP_409_CONFLICT, "This invoice has payments or is closed, so it can't be edited")
    if body.type != inv.type:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Use Convert to turn a proforma into a tax invoice")
    org = user.org
    lead = get_lead_or_404(db, user, body.lead_id) if body.lead_id else None
    if not lead and not is_manager(user):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the lead this invoice is for")
    number = (body.number or "").strip() or inv.number
    if number != inv.number and number in _existing_numbers(db, org.id):
        raise HTTPException(status.HTTP_409_CONFLICT, f"Invoice number {number} is already used")
    seller = profile_for(org)
    client_state = (body.client_state or "").strip() or state_of_gstin(body.client_gstin)
    if client_state and client_state not in STATES.values():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick the client's state from the list")
    inv.number, inv.lead_id = number, lead.id if lead else None
    inv.client_name = body.client_name.strip()
    inv.client_email = (body.client_email or "").strip() or (lead.email if lead else None) or None
    inv.client_phone = (body.client_phone or "").strip() or (lead.phone if lead else None) or None
    inv.client_address = (body.client_address or "").strip() or None
    inv.client_gstin, inv.client_state = body.client_gstin, client_state
    inv.issue_date = body.issue_date or inv.issue_date
    inv.due_date = body.due_date or inv.due_date
    inv.tds_amount, inv.notes, inv.terms = money(body.tds_amount), body.notes, body.terms
    apply_items(inv, body.items, _supply(body.supply_type, client_state, seller["state"]))
    if money(inv.tds_amount) > money(inv.total):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "TDS can't be more than the invoice total")
    refresh_money(inv)
    inv.updated_at = utcnow()
    db.commit()
    return _detail(db, user, inv)


@router.delete("/{invoice_id}", status_code=204)
def delete(invoice_id: int, db: DB, user: CurrentUser):
    inv = _get(db, user, invoice_id)
    if inv.status != "draft" or inv.payments:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an unsent draft can be deleted. Cancel it instead.")
    if not (is_manager(user) or inv.created_by_id == user.id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only a manager or whoever created it can delete it")
    db.delete(inv)
    db.commit()


@router.post("/{invoice_id}/cancel")
def cancel(invoice_id: int, db: DB, user: Manager):
    inv = _get(db, user, invoice_id)
    if inv.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "Already closed")
    if money(inv.paid) != 0:
        raise HTTPException(status.HTTP_409_CONFLICT, "Refund the payments before cancelling")
    inv.status, inv.updated_at = "cancelled", utcnow()
    db.commit()
    return _detail(db, user, inv)


@router.post("/{invoice_id}/mark-sent")
def mark_sent(invoice_id: int, db: DB, user: CurrentUser):
    """Shared outside the CRM (WhatsApp, printed): stop showing it as a draft."""
    inv = _get(db, user, invoice_id)
    if inv.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "Already closed")
    inv.sent_at = inv.sent_at or utcnow()
    refresh_money(inv)
    db.commit()
    return _detail(db, user, inv)


@router.post("/{invoice_id}/convert", status_code=201)
def convert(invoice_id: int, db: DB, user: CurrentUser):
    """Proforma -> tax invoice with the same items. Payments move to the tax invoice."""
    pro = _get(db, user, invoice_id)
    if pro.type != "proforma" or pro.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only an open proforma can be converted")
    tax = Invoice(
        org_id=pro.org_id, lead_id=pro.lead_id, number=suggest_number(db, user.org, "tax"), type="tax", status="draft",
        client_name=pro.client_name, client_email=pro.client_email, client_phone=pro.client_phone, client_address=pro.client_address,
        client_gstin=pro.client_gstin, client_state=pro.client_state, issue_date=today_for(user.org), due_date=pro.due_date,
        tds_amount=pro.tds_amount, notes=pro.notes, terms=pro.terms, linked_invoice_id=pro.id, created_by_id=user.id, agreement_id=pro.agreement_id,
    )
    apply_items(tax, [ItemIn(description=i.description, hsn=i.hsn, quantity=i.quantity, unit_price=i.unit_price, discount_pct=i.discount_pct,
                             tax_rate=i.tax_rate) for i in pro.items], pro.supply_type)
    db.add(tax)
    db.flush()
    for p in list(pro.payments):
        pro.payments.remove(p)
        tax.payments.append(p)
    pro.paid = Decimal(0)
    pro.status, pro.linked_invoice_id, pro.updated_at = "converted", tax.id, utcnow()
    refresh_money(tax)
    if pro.lead_id:
        db.add(Activity(org_id=pro.org_id, lead_id=pro.lead_id, user_id=user.id, type=ActivityType.system,
                        content=f"Proforma {pro.number} converted to tax invoice {tax.number}"))
    db.commit()
    return _detail(db, user, tax)


@router.post("/{invoice_id}/payments", status_code=201)
def add_payment(invoice_id: int, body: PaymentIn, db: DB, user: CurrentUser):
    inv = _get(db, user, invoice_id)
    if inv.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "This invoice is closed")
    amount = money(body.amount)
    due = net_payable(inv.total, inv.tds_amount)
    if body.kind == "received" and money(inv.paid) + amount > due:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"That's more than the balance due (Rs. {inr(due - money(inv.paid))})")
    if body.kind == "refund" and amount > money(inv.paid):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Refund is more than what was paid")
    inv.payments.append(InvoicePayment(kind=body.kind, amount=amount, method=body.method, reference=(body.reference or "").strip() or None,
                                       paid_on=body.paid_on or today_for(user.org), note=body.note, created_by_id=user.id))
    refresh_money(inv)
    inv.updated_at = utcnow()
    if inv.lead_id:
        word = "received" if body.kind == "received" else "refunded"
        db.add(Activity(org_id=inv.org_id, lead_id=inv.lead_id, user_id=user.id, type=ActivityType.system,
                        content=f"Payment {word}: Rs. {inr(amount)} on {inv.number}" + (f" ({body.method})" if body.method else "")))
    db.commit()
    warning = None
    if body.send_receipt and body.kind == "received":
        t = get_template(db, user.org_id, "payment_received")
        if t and t["enabled"]:
            try:
                email_invoice(db, user, inv, SendIn(), template_key="payment_received", payment=amount)
                db.commit()
            except EmailError as e:
                db.commit()
                warning = f"Payment saved, but the receipt email failed: {e}"
    out = _detail(db, user, inv)
    out["warning"] = warning
    return out


@router.delete("/{invoice_id}/payments/{payment_id}")
def delete_payment(invoice_id: int, payment_id: int, db: DB, user: Manager):
    inv = _get(db, user, invoice_id)
    p = next((x for x in inv.payments if x.id == payment_id), None)
    if not p:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    if inv.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "This invoice is closed")
    inv.payments.remove(p)
    refresh_money(inv)
    db.commit()
    return _detail(db, user, inv)


@router.get("/{invoice_id}/pdf")
def pdf(invoice_id: int, db: DB, user: CurrentUser, download: bool = False):
    inv = _get(db, user, invoice_id)
    data = build_pdf(inv, profile_for(user.org), user.org.name)
    name = f"{inv.number}.pdf".replace("/", "-").replace('"', "")
    disp = "attachment" if download else "inline"
    return Response(data, media_type="application/pdf", headers={"Content-Disposition": f'{disp}; filename="{name}"'})


@router.post("/{invoice_id}/send")
def send(invoice_id: int, body: SendIn, db: DB, user: CurrentUser):
    inv = _get(db, user, invoice_id)
    if inv.status in FINAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "This invoice is closed")
    try:
        to = email_invoice(db, user, inv, body)
    except EmailError as e:
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e
    inv.sent_at, inv.sent_to = utcnow(), to
    refresh_money(inv)
    db.commit()
    return _detail(db, user, inv)
