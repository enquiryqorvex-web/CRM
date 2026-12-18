"""Hiring: job openings, candidates, their applications to jobs, interviews, each interviewer's scorecard,
and the company websites whose careers forms send applications in."""

from datetime import date, datetime

from sqlalchemy import JSON, Boolean, Date, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, UTCDateTime, utcnow

STAGES = ("new", "screening", "shortlisted", "interview", "offered", "hired", "rejected", "withdrawn")
OPEN_STAGES = ("new", "screening", "shortlisted", "interview", "offered")
CLOSED_STAGES = ("hired", "rejected", "withdrawn")
JOB_STATUSES = ("draft", "open", "on_hold", "closed")
EMPLOYMENT_TYPES = ("full_time", "part_time", "contract", "internship")
WORK_MODES = ("onsite", "hybrid", "remote")
SOURCES = ("careers_page", "referral", "job_portal", "linkedin", "walk_in", "agency", "campus", "other")
INTERVIEW_MODES = ("in_person", "video", "phone")
INTERVIEW_STATUSES = ("scheduled", "completed", "cancelled", "no_show")
RESULTS = ("pass", "hold", "fail")
REJECT_REASONS = ("Skills don't match", "Not enough experience", "Salary expectation too high", "Notice period too long",
                  "Didn't clear the interview", "Not reachable", "Candidate not interested", "Position filled", "Other")
CALL_OUTCOMES = ("interested", "call_back", "not_interested", "no_answer", "busy", "switched_off", "wrong_number")


class JobOpening(Base):
    __tablename__ = "job_openings"
    __table_args__ = (UniqueConstraint("org_id", "number", name="uq_job_org_number"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)  # JOB-0001 per company
    title: Mapped[str] = mapped_column(String(150))
    department_id: Mapped[int | None] = mapped_column(ForeignKey("departments.id", ondelete="SET NULL"))
    location: Mapped[str | None] = mapped_column(String(120))
    employment_type: Mapped[str] = mapped_column(String(20), default="full_time")
    work_mode: Mapped[str] = mapped_column(String(10), default="onsite")
    exp_min: Mapped[float | None] = mapped_column(Float)
    exp_max: Mapped[float | None] = mapped_column(Float)
    salary_min: Mapped[float | None] = mapped_column(Float)  # yearly, in the company's currency
    salary_max: Mapped[float | None] = mapped_column(Float)
    openings: Mapped[int] = mapped_column(Integer, default=1)
    description: Mapped[str] = mapped_column(Text, default="")
    skills: Mapped[list] = mapped_column(JSON, default=list)
    # The interview plan: [{"name": "HR round", "mode": "video", "duration_min": 45, "questions": ["..."]}]
    rounds: Mapped[list] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(10), default="open", index=True)
    is_public: Mapped[bool] = mapped_column(Boolean, default=False)  # listed on the careers page / website form
    # Applicants pick their own first-interview time (right after applying, or from a link the recruiter sends).
    self_book: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    booking_panel_ids: Mapped[list | None] = mapped_column(JSON)  # interviewers for that self-booked interview
    hiring_manager_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    closing_date: Mapped[date | None] = mapped_column(Date)
    # AI Recruitment: score every new applicant against this job, and the questions the screening link asks.
    ai_auto: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    screening_questions: Mapped[list | None] = mapped_column(JSON)
    client_id: Mapped[int | None] = mapped_column(ForeignKey("recruit_clients.id", ondelete="SET NULL"), index=True)  # agency mode
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Candidate(Base):
    __tablename__ = "candidates"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(150))
    email: Mapped[str | None] = mapped_column(String(255), index=True)  # stored lower-case
    phone: Mapped[str | None] = mapped_column(String(20), index=True)  # digits, last 10 for India
    location: Mapped[str | None] = mapped_column(String(120))
    current_company: Mapped[str | None] = mapped_column(String(150))
    current_title: Mapped[str | None] = mapped_column(String(150))
    experience_years: Mapped[float | None] = mapped_column(Float)
    current_ctc: Mapped[float | None] = mapped_column(Float)
    expected_ctc: Mapped[float | None] = mapped_column(Float)
    notice_days: Mapped[int | None] = mapped_column(Integer)
    skills: Mapped[list] = mapped_column(JSON, default=list)
    source: Mapped[str] = mapped_column(String(20), default="other")
    source_detail: Mapped[str | None] = mapped_column(String(150))  # portal name, who referred, agency
    linkedin_url: Mapped[str | None] = mapped_column(String(300))
    resume_path: Mapped[str | None] = mapped_column(String(500))
    resume_name: Mapped[str | None] = mapped_column(String(200))
    resume_type: Mapped[str | None] = mapped_column(String(100))
    resume_text: Mapped[str | None] = mapped_column(Text)  # plain text pulled from the resume, for AI scoring and search
    notes: Mapped[str | None] = mapped_column(Text)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class JobApplication(Base):
    """One candidate in one job's pipeline."""

    __tablename__ = "job_applications"
    __table_args__ = (UniqueConstraint("job_id", "candidate_id", name="uq_application_job_candidate"),
                      Index("ix_applications_org_stage", "org_id", "stage"))

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("job_openings.id", ondelete="CASCADE"), index=True)
    candidate_id: Mapped[int] = mapped_column(ForeignKey("candidates.id", ondelete="CASCADE"), index=True)
    stage: Mapped[str] = mapped_column(String(15), default="new")
    position: Mapped[float] = mapped_column(Float, default=0)  # order inside the board column
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)  # recruiter / caller
    rating: Mapped[int | None] = mapped_column(Integer)  # 1-5, recruiter's gut feel
    reject_reason: Mapped[str | None] = mapped_column(String(300))
    next_call_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_call_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_call_outcome: Mapped[str | None] = mapped_column(String(20))
    site_id: Mapped[int | None] = mapped_column(ForeignKey("career_sites.id", ondelete="SET NULL"))  # applied through this website
    booking_key: Mapped[str | None] = mapped_column(String(40))  # the candidate's "pick your interview time" link
    booking_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # AI resume score against the job (0-100). Advice only: the AI never rejects anyone by itself.
    ai_status: Mapped[str | None] = mapped_column(String(10), index=True)  # pending | done | failed | skipped
    ai_score: Mapped[int | None] = mapped_column(Integer)
    ai_verdict: Mapped[str | None] = mapped_column(String(10))  # strong | good | maybe | weak
    ai_summary: Mapped[dict | None] = mapped_column(JSON)  # reason, strengths, gaps, matched / missing skills
    ai_scored_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    # Screening questionnaire the candidate fills from a link (salary, notice, location, job questions).
    screen_key: Mapped[str | None] = mapped_column(String(40), index=True)
    screen_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    screen_done_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    screen_answers: Mapped[list | None] = mapped_column(JSON)  # [{question, answer}]
    screen_score: Mapped[int | None] = mapped_column(Integer)
    screen_summary: Mapped[dict | None] = mapped_column(JSON)  # summary, flags
    stage_changed_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    job: Mapped[JobOpening] = relationship()
    candidate: Mapped[Candidate] = relationship()
    interviews: Mapped[list["Interview"]] = relationship(back_populates="application", cascade="all, delete-orphan",
                                                         order_by="Interview.starts_at")


class Interview(Base):
    __tablename__ = "interviews"
    __table_args__ = (Index("ix_interviews_org_start", "org_id", "starts_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("job_applications.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))  # "HR round", "Technical 1"
    mode: Mapped[str] = mapped_column(String(10), default="video")
    starts_at: Mapped[datetime] = mapped_column(UTCDateTime)
    duration_min: Mapped[int] = mapped_column(Integer, default=45)
    location: Mapped[str | None] = mapped_column(String(500))  # room, address or meeting link
    status: Mapped[str] = mapped_column(String(10), default="scheduled", index=True)
    result: Mapped[str | None] = mapped_column(String(5))  # pass | hold | fail, once every scorecard is in
    sequence: Mapped[int] = mapped_column(Integer, default=0)  # calendar invite revision
    reminded_24h: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    reminded_2h: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    noshow_followed: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    application: Mapped[JobApplication] = relationship(back_populates="interviews")
    panel: Mapped[list["InterviewPanel"]] = relationship(cascade="all, delete-orphan", order_by="InterviewPanel.id")


class InterviewPanel(Base):
    """One interviewer on one interview, and their own scorecard (hidden from the other panelists until they submit)."""

    __tablename__ = "interview_panel"
    __table_args__ = (UniqueConstraint("interview_id", "user_id", name="uq_panel_interview_user"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    interview_id: Mapped[int] = mapped_column(ForeignKey("interviews.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    result: Mapped[str | None] = mapped_column(String(5))  # pass | hold | fail
    rating: Mapped[int | None] = mapped_column(Integer)  # 1-5 overall
    scores: Mapped[dict | None] = mapped_column(JSON)  # {"Communication": 4, "Problem solving": 3, ...}
    feedback: Mapped[str | None] = mapped_column(Text)
    submitted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class RecruitActivity(Base):
    """Timeline of an application: created, stage moves, notes, calls, interviews, emails."""

    __tablename__ = "recruit_activities"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("job_applications.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(12))  # created | stage | note | call | interview | email
    outcome: Mapped[str | None] = mapped_column(String(30))
    text: Mapped[str] = mapped_column(Text, default="")
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class CareerSite(Base):
    """A company website (or job board page) that shows the open jobs and sends applications straight into Hiring.
    The key goes in the careers link / embed code; applications remember which site they came from."""

    __tablename__ = "career_sites"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))  # "Main website", "Chennai branch site"
    url: Mapped[str | None] = mapped_column(String(300))  # where it's placed, e.g. https://sunrise.in/careers
    key: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))  # who calls these applicants
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class RecruitClient(Base):
    """Agency mode: a company you hire for. Its jobs, candidates and placements stay grouped under it."""

    __tablename__ = "recruit_clients"

    id: Mapped[int] = mapped_column(primary_key=True)
    org_id: Mapped[int] = mapped_column(ForeignKey("organizations.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(150))
    contact_name: Mapped[str | None] = mapped_column(String(150))
    email: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(20))
    fee_percent: Mapped[float | None] = mapped_column(Float)  # placement fee as % of annual CTC
    notes: Mapped[str | None] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
