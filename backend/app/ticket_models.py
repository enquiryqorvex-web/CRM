"""Support tickets: staff raise problems or requests; their company's managers and the Qorvex owner handle them."""

from datetime import datetime, timedelta
from enum import StrEnum

from sqlalchemy import Boolean, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, UTCDateTime, utcnow


class TicketType(StrEnum):
    support = "support"  # something is broken / needs help
    request = "request"  # asking for something new (feature, more users, a number...)


class TicketStatus(StrEnum):
    open = "open"
    in_progress = "in_progress"
    resolved = "resolved"
    closed = "closed"


class TicketPriority(StrEnum):
    low = "low"
    medium = "medium"
    high = "high"
    urgent = "urgent"


ACTIVE_STATUSES = (TicketStatus.open, TicketStatus.in_progress)

CATEGORIES: dict[str, list[tuple[str, str]]] = {
    TicketType.support: [
        ("general", "General"),
        ("bug", "Something is broken"),
        ("login_access", "Login / access"),
        ("leads", "Leads"),
        ("calls", "Calls"),
        ("whatsapp", "WhatsApp"),
        ("customer_complaint", "Customer complaint (WhatsApp)"),
        ("attendance", "Attendance / HR"),
        ("billing", "Billing / wallet"),
        ("other", "Other"),
    ],
    TicketType.request: [
        ("new_feature", "New feature"),
        ("config_change", "Settings change"),
        ("number_activation", "Number activation"),
        ("extra_users", "Extra users"),
        ("integration", "Integration"),
        ("other", "Other"),
    ],
}

# Time to resolve, by priority. A ticket still open after this is "overdue".
SLA_HOURS = {TicketPriority.urgent: 4, TicketPriority.high: 24, TicketPriority.medium: 48, TicketPriority.low: 72}


def due_for(priority: str, start: datetime) -> datetime:
    return start + timedelta(hours=SLA_HOURS.get(priority, SLA_HOURS[TicketPriority.medium]))


class Ticket(Base):
    __tablename__ = "tickets"
    __table_args__ = (
        UniqueConstraint("org_id", "number", name="uq_ticket_org_number"),
        Index("ix_tickets_org_status", "org_id", "status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)  # #1, #2 ... per company
    type: Mapped[str] = mapped_column(String(20), default=TicketType.support)
    category: Mapped[str] = mapped_column(String(40), default="general")
    subject: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text)
    priority: Mapped[str] = mapped_column(String(10), default=TicketPriority.medium)
    status: Mapped[str] = mapped_column(String(20), default=TicketStatus.open)

    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    assignee_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"), index=True)

    due_at: Mapped[datetime] = mapped_column(UTCDateTime)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # Feedback from the person who raised it, once it's resolved/closed. Cleared if it's reopened,
    # so the rating is always about the latest fix.
    rating: Mapped[int | None] = mapped_column(Integer)  # 1-5
    feedback: Mapped[str | None] = mapped_column(Text)
    rated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    created_by = relationship("User", foreign_keys=[created_by_id])
    assignee = relationship("User", foreign_keys=[assignee_id])
    lead = relationship("Lead")
    org = relationship("Organization")
    replies: Mapped[list["TicketReply"]] = relationship(
        back_populates="ticket", cascade="all, delete-orphan", order_by="TicketReply.id"
    )
    attachments: Mapped[list["TicketAttachment"]] = relationship(
        back_populates="ticket", cascade="all, delete-orphan", order_by="TicketAttachment.id"
    )


class TicketReply(Base):
    __tablename__ = "ticket_replies"

    id: Mapped[int] = mapped_column(primary_key=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), index=True)
    # Exactly one author: a CRM user, or the Qorvex platform owner (support team).
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("platform_owners.id", ondelete="SET NULL"))
    message: Mapped[str] = mapped_column(Text)
    is_internal: Mapped[bool] = mapped_column(Boolean, default=False)  # hidden from the person who raised it
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    ticket: Mapped[Ticket] = relationship(back_populates="replies")
    user = relationship("User")
    owner = relationship("PlatformOwner")


class TicketAttachment(Base):
    """A file added to a ticket (screenshot, log, document). Stored under uploads/tickets/<org>/."""

    __tablename__ = "ticket_attachments"

    id: Mapped[int] = mapped_column(primary_key=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("tickets.id", ondelete="CASCADE"), index=True)
    # Exactly one uploader: a CRM user, or the Qorvex platform owner.
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("platform_owners.id", ondelete="SET NULL"))
    filename: Mapped[str] = mapped_column(String(200))  # original name, shown to people
    path: Mapped[str] = mapped_column(String(500))  # where it is on disk (random name)
    content_type: Mapped[str] = mapped_column(String(100))
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    ticket: Mapped[Ticket] = relationship(back_populates="attachments")
    user = relationship("User")
    owner = relationship("PlatformOwner")
