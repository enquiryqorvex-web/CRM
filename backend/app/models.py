"""Core CRM data model. Every tenant-owned row carries org_id; all queries must be scoped by it."""

from datetime import date, datetime
from enum import StrEnum

from sqlalchemy import JSON, Boolean, Date, Float, ForeignKey, Integer, String, Text, UniqueConstraint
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
    # HR rules (work hours, weekly off, holidays, leave quota, office location). None = defaults (app/hr.py).
    hr_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    call_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # calling from the CRM (see api/telephony.py)
    email_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # SMTP sender (see app/mail/service.py)
    billing_profile: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # seller details on invoices (api/invoices.py)
    agreement_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # agreement template + provider signature (api/agreements.py)
    sla_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # response-time targets (app/sla/response.py)
    forecast_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # stage win chances (api/planning.py)
    health_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # relationship health weights (app/health.py)
    recruit_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # hiring: recruiters, scorecard (app/recruit.py)
    accounts_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # AI Accounts: Tally ledgers, users (app/accounts.py)
    modules: Mapped[list | None] = mapped_column(JSON, nullable=True)  # parts of Qorvex this company may use; NULL = all (app/modules.py)

    @property
    def enabled_modules(self) -> list[str]:
        from app.modules import enabled

        return enabled(self)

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
    # HR profile
    department_id: Mapped[int | None] = mapped_column(ForeignKey("departments.id"), index=True)
    designation: Mapped[str | None] = mapped_column(String(100))
    employee_code: Mapped[str | None] = mapped_column(String(30))
    joining_date: Mapped[date | None] = mapped_column(Date)
    reports_to_id: Mapped[int | None] = mapped_column(Integer)  # another user in the org (no FK: avoids a self-cycle)
    # Live work status while checked in: online | break | offline (see UserStatusLog for the timeline)
    presence: Mapped[str] = mapped_column(String(20), default="offline", server_default="offline")
    last_heartbeat_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # Screen/camera monitoring override: None = role default, "monitored" or "exempt"
    monitoring_mode: Mapped[str | None] = mapped_column(String(20))
    deleted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # removed by an admin: hidden, login closed, history kept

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
    temperature: Mapped[str | None] = mapped_column(String(10), index=True)  # hot / warm / cold (rep's call)
    lost_reason: Mapped[str | None] = mapped_column(String(200))
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    custom_fields: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {field key: value}

    next_followup_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    expected_close_on: Mapped[date | None] = mapped_column(Date)  # when the rep expects to close it (revenue forecast)
    last_contacted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    first_response_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # first call/WhatsApp/email by the team (SLA)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)
    # Recovery Center: a deleted lead stays here, hidden from every query (see app/audit.py), until restored or purged.
    deleted_at: Mapped[datetime | None] = mapped_column(UTCDateTime, index=True)
    deleted_by_id: Mapped[int | None] = mapped_column(Integer)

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
    # upload = recording/transcript added in the CRM; phone = synced by the Qorvex phone app after a SIM call.
    origin: Mapped[str] = mapped_column(String(10), default="upload", server_default="upload")
    call_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # when the phone call happened (phone origin)
    direction: Mapped[str | None] = mapped_column(String(10))  # outgoing | incoming (phone origin)

    activity_id: Mapped[int | None] = mapped_column(ForeignKey("activities.id"))
    applied_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    lead: Mapped[Lead] = relationship()
    user: Mapped[User | None] = relationship()


class PhoneCallStatus(StrEnum):
    analysing = "analysing"  # matched to a lead; a CallAnalysis was created
    unmatched = "unmatched"  # recording kept until someone links it to a lead or creates one
    logged = "logged"  # no recording / too short: kept as a call log entry only
    discarded = "discarded"  # someone decided it isn't a sales call; audio deleted


class PhoneCall(Base):
    """One finished call reported by a call source (cloud telephony), plus its recording if any."""

    __tablename__ = "phone_calls"
    __table_args__ = (UniqueConstraint("user_id", "device_call_id", name="uq_phone_call_device_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    device_call_id: Mapped[str] = mapped_column(String(100))  # the call source's id for this call; makes reports idempotent
    phone: Mapped[str | None] = mapped_column(String(20), index=True)  # normalised (+91...) or None
    phone_raw: Mapped[str] = mapped_column(String(40))
    direction: Mapped[str] = mapped_column(String(10))  # outgoing | incoming | missed | rejected
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    duration_sec: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(12), index=True)
    note: Mapped[str | None] = mapped_column(String(200))  # why it is unmatched / only logged
    lead_id: Mapped[int | None] = mapped_column(ForeignKey("leads.id", ondelete="SET NULL"), index=True)
    call_analysis_id: Mapped[int | None] = mapped_column(ForeignKey("call_analyses.id", ondelete="SET NULL"))
    audio_path: Mapped[str | None] = mapped_column(String(500))  # only while unmatched; then moves to the analysis
    original_filename: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)

    user: Mapped[User] = relationship()
    lead: Mapped[Lead | None] = relationship()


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


class PlatformSetting(Base):
    """Platform-wide settings the owner edits in the owner portal (e.g. key "ai_billing": AI price list)."""

    __tablename__ = "platform_settings"

    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class AiUsage(Base):
    """One AI action by a company (an auto-reply, a voice note, a minute of live coaching…): what it really cost
    us in Gemini tokens, and what the company was charged from its wallet. See app/ai/billing.py."""

    __tablename__ = "ai_usage"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    action: Mapped[str] = mapped_column(String(40), index=True)
    units: Mapped[float] = mapped_column(Float, default=1)  # 1 per action; minutes for live coaching
    charged: Mapped[float] = mapped_column(Float, default=0)  # INR taken from the wallet
    cost: Mapped[float] = mapped_column(Float, default=0)  # INR we paid Gemini (tokens x model price)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    calls: Mapped[int] = mapped_column(Integer, default=0)
    model: Mapped[str | None] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(12), default="ok")  # ok | failed (cost without a charge)
    ref: Mapped[str | None] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


# ---------------------------------------------------------------- HRMS
class LeaveStatus(StrEnum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"
    cancelled = "cancelled"


class Department(Base):
    __tablename__ = "departments"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    head_id: Mapped[int | None] = mapped_column(Integer)  # user id of the department head
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Attendance(Base):
    """One row per employee per working day (the org's local date)."""

    __tablename__ = "attendance"
    __table_args__ = (UniqueConstraint("user_id", "day", name="uq_attendance_user_day"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    check_in_at: Mapped[datetime] = mapped_column(UTCDateTime)
    check_out_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # present | half_day | wfh | absent | leave. Computed at check-out; a manager can override it.
    status: Mapped[str] = mapped_column(String(20), default="present", server_default="present")
    status_locked: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # set by a manager edit
    auto_checkout: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    comp_off_earned: Mapped[float] = mapped_column(Float, default=0, server_default="0")
    break_min: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    idle_min: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    monitored_sec: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    unmonitored_sec: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    edited_by_id: Mapped[int | None] = mapped_column(Integer)
    in_lat: Mapped[float | None] = mapped_column(Float)
    in_lng: Mapped[float | None] = mapped_column(Float)
    in_accuracy: Mapped[float | None] = mapped_column(Float)  # metres, as reported by the device
    out_lat: Mapped[float | None] = mapped_column(Float)
    out_lng: Mapped[float | None] = mapped_column(Float)
    out_accuracy: Mapped[float | None] = mapped_column(Float)
    note: Mapped[str | None] = mapped_column(String(300))
    # Late check-in approval (hr setting late_checkin_approval). None = not needed.
    # pending: checked in late with a reason, waiting for the TL / admin; the day doesn't count until approved.
    late_reason: Mapped[str | None] = mapped_column(String(500))
    approval_status: Mapped[str | None] = mapped_column(String(20), index=True)  # pending | approved | rejected
    approval_by_id: Mapped[int | None] = mapped_column(Integer)
    approval_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    approval_note: Mapped[str | None] = mapped_column(String(300))


class LeaveRequest(Base):
    __tablename__ = "leave_requests"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    leave_type: Mapped[str] = mapped_column(String(20))
    start_date: Mapped[date] = mapped_column(Date, index=True)
    end_date: Mapped[date] = mapped_column(Date, index=True)
    half_day: Mapped[bool] = mapped_column(Boolean, default=False)
    from_time: Mapped[str | None] = mapped_column(String(5))  # permission only: "HH:MM"
    to_time: Mapped[str | None] = mapped_column(String(5))
    days: Mapped[float] = mapped_column(Float)
    reason: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(20), default=LeaveStatus.pending, index=True)
    decided_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    decision_note: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    user: Mapped[User] = relationship(foreign_keys=[user_id])
    approvals: Mapped[list["LeaveApproval"]] = relationship(cascade="all, delete-orphan", order_by="LeaveApproval.id")


class LeaveApproval(Base):
    """One row per approver the applicant picked. All must approve; one rejection rejects."""

    __tablename__ = "leave_approvals"

    id: Mapped[int] = mapped_column(primary_key=True)
    leave_id: Mapped[int] = mapped_column(ForeignKey("leave_requests.id", ondelete="CASCADE"), index=True)
    approver_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | approved | rejected
    comment: Mapped[str | None] = mapped_column(String(300))
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class UserStatusLog(Base):
    """Work-status timeline: online, break, offline, idle (away from screen), screen_off (not monitored)."""

    __tablename__ = "user_status_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    status: Mapped[str] = mapped_column(String(20))
    started_at: Mapped[datetime] = mapped_column(UTCDateTime)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    note: Mapped[str | None] = mapped_column(String(200))


class MonitoringSample(Base):
    """What the verifier saw for one employee at one minute: VERIFIED / UNVERIFIED / EXEMPT / INDETERMINATE."""

    __tablename__ = "monitoring_samples"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    verdict: Mapped[str] = mapped_column(String(20))
    camera: Mapped[bool] = mapped_column(Boolean, default=False)
    screen: Mapped[bool] = mapped_column(Boolean, default=False)


class MonitoringExemption(Base):
    __tablename__ = "monitoring_exemptions"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    scope: Mapped[str] = mapped_column(String(10))  # all | camera | screen
    reason: Mapped[str] = mapped_column(String(300))
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_by_id: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    revoked_by_id: Mapped[int | None] = mapped_column(Integer)


class MonitoringAudit(Base):
    """Who changed whose monitoring, and how."""

    __tablename__ = "monitoring_audit"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    actor_id: Mapped[int] = mapped_column(Integer)
    user_id: Mapped[int | None] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(String(40))
    detail: Mapped[str | None] = mapped_column(String(400))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


# WhatsApp tables live in their own module; imported here so create_all() sees them.
from app import wa_models  # noqa: E402,F401

# Support tickets.
from app import ticket_models  # noqa: E402,F401

# Email templates and send log.
from app import mail_models  # noqa: E402,F401

# Invoices.
from app import invoice_models  # noqa: E402,F401

# Agreements (e-sign) and response-time SLA.
from app import sla_models  # noqa: E402,F401

# Lead integrations (JustDial, IndiaMART, Sheets, Meta, Shopify).
from app import integration_models  # noqa: E402,F401

# Hiring: jobs, candidates, interviews.
from app import recruit_models  # noqa: E402,F401
from app import accounts_models  # noqa: E402,F401


class AuditLog(Base):
    """Who changed what on a lead, and when. One row per lead per save; rows saved together share a batch."""

    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    entity: Mapped[str] = mapped_column(String(20), default="lead")
    entity_id: Mapped[int] = mapped_column(Integer, index=True)
    entity_name: Mapped[str | None] = mapped_column(String(200))
    user_id: Mapped[int | None] = mapped_column(Integer, index=True)  # None = system / integration
    action: Mapped[str] = mapped_column(String(20))  # create / update / delete / restore / purge
    changes: Mapped[dict] = mapped_column(JSON, default=dict)  # {field: [old, new]}
    batch: Mapped[str] = mapped_column(String(32), index=True)
    source: Mapped[str] = mapped_column(String(20), default="app")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    undone_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    undone_by_id: Mapped[int | None] = mapped_column(Integer)


class DuplicateAttempt(Base):
    """Duplicate Prevention Lock: someone tried to add a lead whose phone / email already exists.

    status: blocked (warned, stopped) / pending (asked a manager) / approved / rejected / overridden (manager created anyway).
    """

    __tablename__ = "duplicate_attempts"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    user_id: Mapped[int | None] = mapped_column(Integer, index=True)
    source: Mapped[str] = mapped_column(String(20), default="manual")  # manual / edit / import
    name: Mapped[str | None] = mapped_column(String(200))
    phone: Mapped[str | None] = mapped_column(String(20))
    email: Mapped[str | None] = mapped_column(String(255))
    payload: Mapped[dict | None] = mapped_column(JSON)  # the new lead as typed, to create it on approval
    matches: Mapped[list] = mapped_column(JSON, default=list)  # [{id, name, owner_id, owner_name, match: [phone, email]}]
    status: Mapped[str] = mapped_column(String(20), default="blocked", index=True)
    note: Mapped[str | None] = mapped_column(Text)  # requester's reason / manager's override reason
    decided_by_id: Mapped[int | None] = mapped_column(Integer)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    decision_note: Mapped[str | None] = mapped_column(Text)
    lead_id: Mapped[int | None] = mapped_column(Integer)  # the lead created (override / approval) or edited
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class ForecastSnapshot(Base):
    """Revenue forecast as it stood when a month / quarter began (first look in that period), to compare with what was won."""

    __tablename__ = "forecast_snapshots"
    __table_args__ = (UniqueConstraint("org_id", "kind", "period", name="uq_forecast_snapshot"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    kind: Mapped[str] = mapped_column(String(10))  # month / quarter
    period: Mapped[str] = mapped_column(String(10))  # 2026-12 / 2026-Q4
    team: Mapped[float] = mapped_column(Float, default=0)
    owners: Mapped[dict] = mapped_column(JSON, default=dict)  # {owner_id or "none": expected}
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class HealthSnapshot(Base):
    """Customer Relationship Health Passport: one score per lead per day, for the trend line."""

    __tablename__ = "health_snapshots"
    __table_args__ = (UniqueConstraint("lead_id", "day", name="uq_health_lead_day"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    lead_id: Mapped[int] = mapped_column(ForeignKey("leads.id", ondelete="CASCADE"), index=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    score: Mapped[int | None] = mapped_column(Integer)  # None = not enough data
    parts: Mapped[dict] = mapped_column(JSON, default=dict)  # {metric: score or None}
