"""AI Accounts: the company's Tally masters (items, parties), the AI's learning memory, order drafts waiting in the
Approve Inbox, and the audit trail. Tally stays the books of record; these tables are the working copy the AI uses."""

from datetime import date, datetime

from sqlalchemy import JSON, Boolean, Date, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, UTCDateTime, utcnow

PARTY_KINDS = ("customer", "supplier")
DRAFT_STATUSES = ("needs_review", "ready", "approved", "posting", "posted", "rejected", "failed")  # posting: with the Tally Bridge now
OPEN_DRAFT = ("needs_review", "ready")
DRAFT_SOURCES = ("manual", "whatsapp", "email")


class AcctItem(Base):
    """A stock item, as in Tally (name, unit, rate, GST, stock)."""

    __tablename__ = "acct_items"
    __table_args__ = (UniqueConstraint("org_id", "name", name="uq_acct_item_org_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))  # exactly as in Tally: vouchers are posted with this name
    aliases: Mapped[list] = mapped_column(JSON, default=list)  # Tally aliases / other names people use
    code: Mapped[str | None] = mapped_column(String(60))
    unit: Mapped[str] = mapped_column(String(20), default="Nos")
    rate: Mapped[float | None] = mapped_column(Float)  # selling price per unit, before GST
    gst_rate: Mapped[float] = mapped_column(Float, default=18)
    hsn: Mapped[str | None] = mapped_column(String(20))
    stock_qty: Mapped[float | None] = mapped_column(Float)  # None = not tracked
    group: Mapped[str | None] = mapped_column(String(120))
    tally_guid: Mapped[str | None] = mapped_column(String(80))
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AcctParty(Base):
    """A customer (dealer) or supplier ledger, as in Tally."""

    __tablename__ = "acct_parties"
    __table_args__ = (UniqueConstraint("org_id", "name", name="uq_acct_party_org_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))  # Tally ledger name
    kind: Mapped[str] = mapped_column(String(10), default="customer")
    phone: Mapped[str | None] = mapped_column(String(20), index=True)  # last 10 digits: matches WhatsApp senders
    email: Mapped[str | None] = mapped_column(String(255))
    gstin: Mapped[str | None] = mapped_column(String(15))
    state: Mapped[str | None] = mapped_column(String(60))  # decides CGST+SGST vs IGST
    city: Mapped[str | None] = mapped_column(String(80))
    credit_limit: Mapped[float | None] = mapped_column(Float)
    credit_days: Mapped[int | None] = mapped_column(Integer)
    outstanding: Mapped[float] = mapped_column(Float, default=0)  # what they owe us now (from Tally)
    tally_guid: Mapped[str | None] = mapped_column(String(80))
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AcctAlias(Base):
    """Learning memory: "blue elbow" from this dealer means this item. party_id empty = for everyone."""

    __tablename__ = "acct_aliases"
    __table_args__ = (UniqueConstraint("org_id", "party_id", "phrase", name="uq_acct_alias"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    party_id: Mapped[int | None] = mapped_column(ForeignKey("acct_parties.id", ondelete="CASCADE"), index=True)
    phrase: Mapped[str] = mapped_column(String(200))  # normalised words, see app/accounts.py norm()
    item_id: Mapped[int] = mapped_column(ForeignKey("acct_items.id", ondelete="CASCADE"))
    uses: Mapped[int] = mapped_column(Integer, default=1)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AcctDraft(Base):
    """A sales voucher the AI prepared from an order. Waits in the Approve Inbox; once approved it goes to Tally."""

    __tablename__ = "acct_drafts"
    __table_args__ = (UniqueConstraint("org_id", "number", name="uq_acct_draft_number"), Index("ix_acct_drafts_org_status", "org_id", "status"))

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    voucher_type: Mapped[str] = mapped_column(String(20), default="sales")
    source: Mapped[str] = mapped_column(String(10), default="manual")
    source_ref: Mapped[str | None] = mapped_column(String(120))  # WhatsApp message id, email id
    sender: Mapped[str | None] = mapped_column(String(120))  # phone / email it came from
    raw_text: Mapped[str] = mapped_column(Text, default="")
    party_id: Mapped[int | None] = mapped_column(ForeignKey("acct_parties.id", ondelete="SET NULL"), index=True)
    party_text: Mapped[str | None] = mapped_column(String(200))  # what the order said about the customer
    party_confidence: Mapped[float | None] = mapped_column(Float)
    lines: Mapped[list] = mapped_column(JSON, default=list)
    flags: Mapped[list] = mapped_column(JSON, default=list)  # [{code, text}] credit limit, stock, price...
    subtotal: Mapped[float] = mapped_column(Float, default=0)
    tax: Mapped[float] = mapped_column(Float, default=0)
    total: Mapped[float] = mapped_column(Float, default=0)
    confidence: Mapped[float | None] = mapped_column(Float)  # lowest line confidence
    status: Mapped[str] = mapped_column(String(15), default="needs_review")
    voucher_date: Mapped[date | None] = mapped_column(Date)
    narration: Mapped[str | None] = mapped_column(String(500))
    engine: Mapped[str | None] = mapped_column(String(10))  # ai | basic
    reject_reason: Mapped[str | None] = mapped_column(String(300))
    approved_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    posted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    tally_voucher_no: Mapped[str | None] = mapped_column(String(60))
    confirm_status: Mapped[str | None] = mapped_column(String(200))  # WhatsApp confirmation to the dealer: sent | no_chat | failed: why
    error: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AcctAudit(Base):
    """Who did what, when: every draft created, edited, approved, rejected, posted. Never edited or deleted."""

    __tablename__ = "acct_audit"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    draft_id: Mapped[int | None] = mapped_column(ForeignKey("acct_drafts.id", ondelete="SET NULL"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(30))
    detail: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class AcctTallyLink(Base):
    """The company's Tally Bridge: the small program on the Tally PC that carries work between Qorvex and Tally.
    Only a hash of its key is kept; the key itself is shown once, when it is made."""

    __tablename__ = "acct_tally_links"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), unique=True)
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    key_hint: Mapped[str] = mapped_column(String(12))  # last characters, so people can tell keys apart
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # bridge last asked for work
    bridge_version: Mapped[str | None] = mapped_column(String(20))
    tally_ok: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # bridge could reach Tally last time
    tally_error: Mapped[str | None] = mapped_column(String(300))
    sync_requested: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")  # "Sync now", and the first sync
    last_sync_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_sync: Mapped[dict | None] = mapped_column(JSON)  # counts from the last sync, or its error


class AcctTallyTask(Base):
    """One piece of work handed to the bridge: read items / parties, post a voucher, or check whether a voucher got in."""

    __tablename__ = "acct_tally_tasks"
    __table_args__ = (Index("ix_acct_tally_tasks_org_status", "org_id", "status"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(10))  # items | parties | post | verify
    draft_id: Mapped[int | None] = mapped_column(ForeignKey("acct_drafts.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(String(10), default="sent")  # sent | done | failed | lost
    error: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    done_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
