"""Lead integrations (JustDial, IndiaMART, Google Sheets, Meta Lead Ads, Shopify) and their delivery log."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, UTCDateTime, utcnow


class Integration(Base):
    """One connected source. A company can have several of the same kind (e.g. two sheets)."""

    __tablename__ = "integrations"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    provider: Mapped[str] = mapped_column(String(30), index=True)  # justdial | indiamart | google_sheets | meta | shopify
    name: Mapped[str] = mapped_column(String(120))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    token: Mapped[str] = mapped_column(String(64), unique=True)  # private part of the webhook URL
    config: Mapped[dict] = mapped_column(JSON, default=dict)  # provider settings; secrets stored encrypted (*_enc)
    # Who new leads go to: round_robin among assign_user_ids (empty = all active reps), one owner, or nobody.
    assign_mode: Mapped[str] = mapped_column(String(20), default="round_robin")
    assign_user_ids: Mapped[list] = mapped_column(JSON, default=list)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    rr_last_user_id: Mapped[int | None] = mapped_column(Integer)
    tags: Mapped[list] = mapped_column(JSON, default=list)

    leads_created: Mapped[int] = mapped_column(Integer, default=0)
    last_event_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_sync_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # pull-based sources
    sync_cursor: Mapped[str | None] = mapped_column(String(200))  # pull position (time / row / id)
    last_try_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # last pull attempt, ok or not (rate limits)
    last_error: Mapped[str | None] = mapped_column(String(500))
    last_error_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class IntegrationEvent(Base):
    """Every lead a source delivered, and what we did with it. external_id makes re-deliveries harmless."""

    __tablename__ = "integration_events"
    __table_args__ = (
        UniqueConstraint("integration_id", "external_id", name="uq_integration_event_once"),
        Index("ix_integration_event_recent", "integration_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    integration_id: Mapped[int] = mapped_column(ForeignKey("integrations.id", ondelete="CASCADE"))
    external_id: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20))  # created | matched | skipped | failed | baseline (a sheet row there before connecting; hidden)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"))
    summary: Mapped[str | None] = mapped_column(String(300))  # "Ravi Kumar · +9198… · Interior designers"
    error: Mapped[str | None] = mapped_column(Text)
    payload: Mapped[dict | None] = mapped_column(JSON)  # what arrived (trimmed), for "why did this fail?"
    test: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
