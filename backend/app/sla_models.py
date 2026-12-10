"""SLA: service agreements the client e-signs, and response-time SLA breaches on leads."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import JSON, Boolean, Date, ForeignKey, Index, Integer, LargeBinary, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, UTCDateTime, utcnow

MONEY = Numeric(14, 2)


class Agreement(Base):
    """A service agreement. draft -> sent -> signed (or cancelled). "expired" is worked out from the link date."""

    __tablename__ = "agreements"
    __table_args__ = (UniqueConstraint("org_id", "number", name="uq_agreement_org_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"), index=True)
    number: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200), default="Service Level Agreement")
    status: Mapped[str] = mapped_column(String(20), default="draft", index=True)  # draft | sent | signed | cancelled

    client_name: Mapped[str] = mapped_column(String(200))
    client_email: Mapped[str | None] = mapped_column(String(255))
    client_phone: Mapped[str | None] = mapped_column(String(30))
    client_address: Mapped[str | None] = mapped_column(String(500))
    client_gstin: Mapped[str | None] = mapped_column(String(15))

    services: Mapped[list] = mapped_column(JSON, default=list)  # [{description, amount}]
    gst_mode: Mapped[str] = mapped_column(String(10), default="exclusive")  # exclusive (+GST) | inclusive | none
    gst_rate: Mapped[Decimal] = mapped_column(Numeric(5, 2), default=18)
    subtotal: Mapped[Decimal] = mapped_column(MONEY, default=0)  # before GST
    tax: Mapped[Decimal] = mapped_column(MONEY, default=0)
    total: Mapped[Decimal] = mapped_column(MONEY, default=0)
    advance_type: Mapped[str] = mapped_column(String(10), default="percent")  # percent | fixed
    advance_value: Mapped[Decimal] = mapped_column(MONEY, default=0)
    advance_amount: Mapped[Decimal] = mapped_column(MONEY, default=0)
    effective_date: Mapped[date] = mapped_column(Date)
    expiry_date: Mapped[date | None] = mapped_column(Date)
    body: Mapped[str] = mapped_column(Text, default="")  # terms with {{tags}}; frozen into the signed PDF

    sign_token: Mapped[str | None] = mapped_column(String(64), unique=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    sent_to: Mapped[str | None] = mapped_column(String(500))
    viewed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    signed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    signer: Mapped[dict | None] = mapped_column(JSON)  # {name, designation, email, phone, company, address, gstin, ip, user_agent}
    signature_png: Mapped[bytes | None] = mapped_column(LargeBinary)
    signed_pdf: Mapped[bytes | None] = mapped_column(LargeBinary)
    signed_hash: Mapped[str | None] = mapped_column(String(64))  # sha256 of the signed PDF

    invoice_id: Mapped[int | None] = mapped_column(ForeignKey("invoices.id", ondelete="SET NULL"))
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class SlaBreach(Base):
    """A lead missed a response-time target. Stays open until the work is done (then resolved_at is set)."""

    __tablename__ = "sla_breaches"
    __table_args__ = (
        UniqueConstraint("lead_id", "kind", "due_at", name="uq_sla_breach_once"),
        Index("ix_sla_breach_open", "org_id", "resolved_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))  # first_response | followup | stage
    stage: Mapped[str | None] = mapped_column(String(20))
    due_at: Mapped[datetime] = mapped_column(UTCDateTime)
    breached_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    late_min: Mapped[int | None] = mapped_column(Integer)  # how late it was when resolved
    alerted: Mapped[bool] = mapped_column(Boolean, default=False)
