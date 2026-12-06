"""Core CRM data model. Every tenant-owned row carries org_id; all queries must be scoped by it."""

from datetime import datetime
from enum import StrEnum

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, UTCDateTime, utcnow


class Role(StrEnum):
    admin = "admin"
    manager = "manager"
    rep = "rep"


class Stage(StrEnum):
    new = "new"
    contacted = "contacted"
    interested = "interested"
    demo = "demo"  # site visit / demo / meeting
    negotiation = "negotiation"
    won = "won"
    lost = "lost"


OPEN_STAGES = [Stage.new, Stage.contacted, Stage.interested, Stage.demo, Stage.negotiation]


class ActivityType(StrEnum):
    call = "call"
    note = "note"
    whatsapp = "whatsapp"
    email = "email"
    stage_change = "stage_change"
    system = "system"


class CallOutcome(StrEnum):
    connected = "connected"
    no_answer = "no_answer"
    busy = "busy"
    callback = "callback"
    wrong_number = "wrong_number"
    not_interested = "not_interested"


class Organization(Base):
    __tablename__ = "organizations"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    industry: Mapped[str | None] = mapped_column(String(100))
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Kolkata")
    # Suspended companies can't log in. Wallet is placeholder credits for now (manual top-ups by the owner).
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    wallet_balance: Mapped[float] = mapped_column(Float, default=0, server_default="0")
    signup_source: Mapped[str] = mapped_column(String(20), default="owner", server_default="owner")  # owner | self
    # Extra lead details this business captures ([{key, label, type, options}]). None = industry preset.
    lead_fields: Mapped[list | None] = mapped_column(JSON, nullable=True)

    @property
    def lead_field_defs(self) -> list[dict]:
        from app.lead_fields import fields_for

        return fields_for(self)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    phone: Mapped[str | None] = mapped_column(String(20))
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default=Role.rep)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    org: Mapped[Organization] = relationship()


class Lead(Base):
    __tablename__ = "leads"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)

    name: Mapped[str] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(20), index=True)
    email: Mapped[str | None] = mapped_column(String(255))
    company: Mapped[str | None] = mapped_column(String(200))
    city: Mapped[str | None] = mapped_column(String(100))
    source: Mapped[str | None] = mapped_column(String(100))

    stage: Mapped[str] = mapped_column(String(20), default=Stage.new, index=True)
    deal_value: Mapped[float] = mapped_column(Float, default=0)
    score: Mapped[int] = mapped_column(Integer, default=0)  # 0-100 priority score
    requirement: Mapped[str | None] = mapped_column(Text)
    budget: Mapped[str | None] = mapped_column(String(100))
    lost_reason: Mapped[str | None] = mapped_column(String(200))
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    custom_fields: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {field key: value}

    next_followup_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    last_contacted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    owner: Mapped[User | None] = relationship()


class Activity(Base):
    __tablename__ = "activities"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)

    type: Mapped[str] = mapped_column(String(20))
    outcome: Mapped[str | None] = mapped_column(String(30))
    duration_sec: Mapped[int | None] = mapped_column(Integer)
    content: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)

    user: Mapped[User | None] = relationship()


class CallStatus(StrEnum):
    queued = "queued"
    transcribing = "transcribing"
    analyzing = "analyzing"
    ready = "ready"  # AI suggestions waiting for the rep's approval
    applied = "applied"  # rep approved, CRM updated
    failed = "failed"


class CallAnalysis(Base):
    """One recorded/pasted call run through AI Call Intelligence."""

    __tablename__ = "call_analyses"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)

    status: Mapped[str] = mapped_column(String(20), default=CallStatus.queued, index=True)
    source: Mapped[str] = mapped_column(String(20))  # audio | transcript
    consent_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)

    audio_path: Mapped[str | None] = mapped_column(String(500))
    original_filename: Mapped[str | None] = mapped_column(String(255))
    duration_sec: Mapped[int | None] = mapped_column(Integer)
    language: Mapped[str | None] = mapped_column(String(20))
    transcript: Mapped[str | None] = mapped_column(Text)
    insights: Mapped[dict | None] = mapped_column(JSON)
    error: Mapped[str | None] = mapped_column(Text)
    stt_model: Mapped[str | None] = mapped_column(String(100))
    llm_model: Mapped[str | None] = mapped_column(String(100))

    activity_id: Mapped[int | None] = mapped_column(ForeignKey("activities.id"))
    applied_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    lead: Mapped[Lead] = relationship()
    user: Mapped[User | None] = relationship()


class AIReport(Base):
    """Saved AI output (lead briefs, lost-deal insights, daily summaries) so it isn't regenerated on every view."""

    __tablename__ = "ai_reports"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    kind: Mapped[str] = mapped_column(String(30), index=True)  # lead_brief | lost_deals | daily
    ref: Mapped[str] = mapped_column(String(100), index=True)  # lead id, period, date:scope
    content: Mapped[dict] = mapped_column(JSON)
    model: Mapped[str | None] = mapped_column(String(100))
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class Task(Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    assignee_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)

    title: Mapped[str] = mapped_column(String(300))
    due_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    done: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    done_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    lead: Mapped[Lead | None] = relationship()
    assignee: Mapped[User] = relationship()


class PlatformOwner(Base):
    """Qorvex platform owner (you): manages all companies from the owner portal. Not a CRM user."""

    __tablename__ = "platform_owners"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class WalletTxn(Base):
    """Every wallet change, so the balance is always explainable."""

    __tablename__ = "wallet_txns"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    amount: Mapped[float] = mapped_column(Float)  # + credit, - debit
    balance_after: Mapped[float] = mapped_column(Float)
    reason: Mapped[str] = mapped_column(String(300))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("platform_owners.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)

    owner: Mapped[PlatformOwner | None] = relationship()


# WhatsApp tables live in their own module; imported here so create_all() sees them.
from app import wa_models  # noqa: E402,F401
