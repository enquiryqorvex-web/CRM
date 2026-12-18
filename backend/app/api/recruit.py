"""Hiring: job openings, candidates, the pipeline board, interviews (Smart Slot Finder, invites) and scorecards.

Who can do what:
- Recruiters (managers, admins, and anyone listed in Hiring settings): everything.
- Callers (the recruiter/caller an application is assigned to): call, note, book interviews and move it between the
  early stages (new / screening / shortlisted / rejected) for their own applications.
- Interviewers: see the candidates they interview and fill their own scorecard. Salary details stay hidden from them.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app import recruit as R
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.mail.service import Attachment, EmailError, build_context, get_template, send_email, smtp_config
from app.models import Department, Organization, User
from app.recruit_models import (
    CALL_OUTCOMES, CLOSED_STAGES, EMPLOYMENT_TYPES, INTERVIEW_MODES, JOB_STATUSES, OPEN_STAGES, REJECT_REASONS, RESULTS, SOURCES,
    STAGES, WORK_MODES, Candidate, CareerSite, Interview, InterviewPanel, JobApplication, JobOpening, RecruitActivity, RecruitClient,
)
from app.services import org_tz

router = APIRouter(prefix="/api/hiring", tags=["hiring"])

STAGE_LABEL = {"new": "New", "screening": "Screening", "shortlisted": "Shortlisted", "interview": "Interview", "offered": "Offered",
               "hired": "Hired", "rejected": "Rejected", "withdrawn": "Withdrawn"}
EARLY = ("new", "screening", "shortlisted")
CALLER_TARGETS = ("new", "screening", "shortlisted", "rejected")
CONNECTED = ("interested", "call_back", "not_interested")
OUTCOME_LABEL = {"interested": "Interested", "call_back": "Call back later", "not_interested": "Not interested", "no_answer": "No answer",
                 "busy": "Busy", "switched_off": "Switched off", "wrong_number": "Wrong number"}
RESUME_MB = 5
RESUME_TYPES = {".pdf": "application/pdf", ".doc": "application/msword",
                ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}


def _aware(t: datetime | None) -> datetime | None:
    return t if t is None or t.tzinfo else t.replace(tzinfo=UTC)


def _iso(t: datetime | None) -> str | None:
    t = _aware(t)
    return t.isoformat() if t else None


def job_code(j: JobOpening) -> str:
    return f"JOB-{j.number:04d}"


def _log(db: Session, app: JobApplication, user: User | None, type_: str, text: str, outcome: str | None = None) -> None:
    db.add(RecruitActivity(org_id=app.org_id, application_id=app.id, type=type_, text=text[:4000], outcome=outcome,
                           user_id=user.id if user else None))


def _names(db: Session, ids) -> dict[int, str]:
    ids = {i for i in ids if i}
    return dict(db.execute(select(User.id, User.name).where(User.id.in_(ids))).all()) if ids else {}


def _members(db: Session, user: User, ids: list[int]) -> list[User]:
    ids = list(dict.fromkeys(ids))
    rows = db.scalars(select(User).where(User.id.in_(ids), User.org_id == user.org_id, User.is_active.is_(True))).all() if ids else []
    if len(rows) != len(ids):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick interviewers from your active team")
    return sorted(rows, key=lambda u: ids.index(u.id))


# ================================================================ meta & settings
@router.get("/meta")
def meta(user: CurrentUser):
    s = R.settings_for(user.org)
    return {
        "is_recruiter": R.is_recruiter(user),
        "stages": [{"key": k, "label": STAGE_LABEL[k]} for k in STAGES],
        "sources": list(SOURCES), "job_statuses": list(JOB_STATUSES), "employment_types": list(EMPLOYMENT_TYPES),
        "work_modes": list(WORK_MODES), "interview_modes": list(INTERVIEW_MODES), "reject_reasons": list(REJECT_REASONS),
        "call_outcomes": [{"key": k, "label": OUTCOME_LABEL[k], "connected": k in CONNECTED} for k in CALL_OUTCOMES],
        "criteria": s.criteria, "email_ready": smtp_config(user.org) is not None,
        "email_candidate": s.email_candidate, "email_panel": s.email_panel, "timezone": user.org.timezone,
        "agency_mode": s.agency_mode, "ai_ready": _ai_ready(), "ai_reminders": s.ai_reminders,
    }


def _ai_ready() -> bool:
    from app.ai.llm import get_llm

    return get_llm() is not None


@router.get("/settings")
def get_settings_(user: Manager):
    return R.settings_for(user.org).model_dump()


@router.put("/settings")
def save_settings(body: R.RecruitSettings, db: DB, user: Manager):
    ok = set(db.scalars(select(User.id).where(User.org_id == user.org_id, User.id.in_(body.recruiter_ids))))
    body.recruiter_ids = [i for i in body.recruiter_ids if i in ok]
    user.org.recruit_settings = body.model_dump()
    db.commit()
    return R.settings_for(user.org).model_dump()


# ================================================================ jobs
def clean_tags(v: list[str]) -> list[str]:
    out: list[str] = []
    for t in v:
        t = (t or "").strip()[:40]
        if t and t.lower() not in {x.lower() for x in out}:
            out.append(t)
    return out


class RoundIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    mode: Literal["in_person", "video", "phone"] = "video"
    duration_min: int = Field(45, ge=10, le=480)
    questions: list[str] = Field(default_factory=list, max_length=30)


class JobIn(BaseModel):
    title: str = Field(min_length=2, max_length=150)
    department_id: int | None = None
    location: str | None = Field(None, max_length=120)
    employment_type: Literal["full_time", "part_time", "contract", "internship"] = "full_time"
    work_mode: Literal["onsite", "hybrid", "remote"] = "onsite"
    exp_min: float | None = Field(None, ge=0, le=60)
    exp_max: float | None = Field(None, ge=0, le=60)
    salary_min: float | None = Field(None, ge=0)
    salary_max: float | None = Field(None, ge=0)
    openings: int = Field(1, ge=1, le=500)
    description: str = Field("", max_length=20000)
    skills: list[str] = Field(default_factory=list, max_length=30)
    rounds: list[RoundIn] = Field(default_factory=list, max_length=10)
    status: Literal["draft", "open", "on_hold", "closed"] = "open"
    is_public: bool = False
    self_book: bool = False
    booking_panel_ids: list[int] = Field(default_factory=list, max_length=10)
    hiring_manager_id: int | None = None
    closing_date: date | None = None
    ai_auto: bool = True
    screening_questions: list[str] = Field(default_factory=list, max_length=10)
    client_id: int | None = None

    @field_validator("skills")
    @classmethod
    def _skills(cls, v):
        return clean_tags(v)

    @field_validator("screening_questions")
    @classmethod
    def _questions(cls, v):
        return [q.strip()[:300] for q in v if q and q.strip()]

    @model_validator(mode="after")
    def _ranges(self):
        if self.exp_min is not None and self.exp_max is not None and self.exp_min > self.exp_max:
            raise ValueError("Minimum experience can't be more than the maximum")
        if self.salary_min is not None and self.salary_max is not None and self.salary_min > self.salary_max:
            raise ValueError("Minimum salary can't be more than the maximum")
        if self.self_book and not self.booking_panel_ids:
            raise ValueError("Pick who interviews the candidates who book their own time")
        return self


def _job_or_404(db: Session, user: User, job_id: int) -> JobOpening:
    j = db.get(JobOpening, job_id)
    if not j or j.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    return j


def _check_refs(db: Session, user: User, body: JobIn) -> None:
    if body.department_id:
        d = db.get(Department, body.department_id)
        if not d or d.org_id != user.org_id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown department")
    if body.hiring_manager_id:
        _members(db, user, [body.hiring_manager_id])
    if body.booking_panel_ids:
        _members(db, user, body.booking_panel_ids)
    if body.client_id:
        cl = db.get(RecruitClient, body.client_id)
        if not cl or cl.org_id != user.org_id:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown client")


def _stage_counts(db: Session, job_ids: list[int]) -> dict[int, dict[str, int]]:
    out: dict[int, dict[str, int]] = {j: {} for j in job_ids}
    if job_ids:
        for jid, stage, n in db.execute(select(JobApplication.job_id, JobApplication.stage, func.count())
                                        .where(JobApplication.job_id.in_(job_ids)).group_by(JobApplication.job_id, JobApplication.stage)):
            out[jid][stage] = n
    return out


def _clients(db: Session, org_id: int) -> dict[int, str]:
    return dict(db.execute(select(RecruitClient.id, RecruitClient.name).where(RecruitClient.org_id == org_id)).all())


def _job_out(j: JobOpening, counts: dict[str, int], names: dict[int, str], deps: dict[int, str], clients: dict[int, str] | None = None) -> dict:
    hired = counts.get("hired", 0)
    return {
        "id": j.id, "code": job_code(j), "title": j.title, "department_id": j.department_id, "department": deps.get(j.department_id),
        "location": j.location, "employment_type": j.employment_type, "work_mode": j.work_mode, "exp_min": j.exp_min, "exp_max": j.exp_max,
        "salary_min": j.salary_min, "salary_max": j.salary_max, "openings": j.openings, "description": j.description, "skills": j.skills or [],
        "rounds": j.rounds or [], "status": j.status, "is_public": j.is_public, "self_book": bool(j.self_book),
        "booking_panel_ids": j.booking_panel_ids or [], "hiring_manager_id": j.hiring_manager_id,
        "hiring_manager": names.get(j.hiring_manager_id), "closing_date": j.closing_date.isoformat() if j.closing_date else None,
        "created_at": _iso(j.created_at), "counts": counts, "applicants": sum(counts.values()), "hired": hired,
        "active": sum(n for s, n in counts.items() if s in OPEN_STAGES), "left": max(0, j.openings - hired),
        "ai_auto": bool(j.ai_auto if j.ai_auto is not None else True), "screening_questions": j.screening_questions or [],
        "client_id": j.client_id, "client": (clients or {}).get(j.client_id),
    }


@router.get("/jobs")
def list_jobs(db: DB, user: CurrentUser, status_: str | None = Query(None, alias="status"), client_id: int | None = None):
    q = select(JobOpening).where(JobOpening.org_id == user.org_id)
    if status_:
        q = q.where(JobOpening.status == status_)
    if client_id:
        q = q.where(JobOpening.client_id == client_id)
    jobs = db.scalars(q.order_by(JobOpening.status != "open", JobOpening.created_at.desc())).all()
    counts = _stage_counts(db, [j.id for j in jobs])
    names = _names(db, [j.hiring_manager_id for j in jobs])
    deps = dict(db.execute(select(Department.id, Department.name).where(Department.org_id == user.org_id)).all())
    clients = _clients(db, user.org_id)
    return [_job_out(j, counts[j.id], names, deps, clients) for j in jobs]


@router.post("/jobs", status_code=201)
def create_job(body: JobIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    _check_refs(db, user, body)
    for _ in range(5):
        n = (db.scalar(select(func.max(JobOpening.number)).where(JobOpening.org_id == user.org_id)) or 0) + 1
        j = JobOpening(org_id=user.org_id, number=n, created_by_id=user.id, **body.model_dump(exclude={"rounds"}),
                       rounds=[r.model_dump() for r in body.rounds])
        try:
            with db.begin_nested():
                db.add(j)
            break
        except IntegrityError:
            continue
    else:
        raise HTTPException(status.HTTP_409_CONFLICT, "Couldn't number the job, please try again")
    db.commit()
    return get_job(j.id, db, user)


@router.get("/jobs/{job_id}")
def get_job(job_id: int, db: DB, user: CurrentUser):
    j = _job_or_404(db, user, job_id)
    deps = dict(db.execute(select(Department.id, Department.name).where(Department.org_id == user.org_id)).all())
    return _job_out(j, _stage_counts(db, [j.id])[j.id], _names(db, [j.hiring_manager_id]), deps, _clients(db, user.org_id))


@router.put("/jobs/{job_id}")
def update_job(job_id: int, body: JobIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    j = _job_or_404(db, user, job_id)
    _check_refs(db, user, body)
    for k, v in body.model_dump(exclude={"rounds"}).items():
        setattr(j, k, v)
    j.rounds = [r.model_dump() for r in body.rounds]
    j.updated_at = utcnow()
    db.commit()
    return get_job(j.id, db, user)


@router.delete("/jobs/{job_id}", status_code=204)
def delete_job(job_id: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    j = _job_or_404(db, user, job_id)
    if db.scalar(select(func.count()).select_from(JobApplication).where(JobApplication.job_id == j.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, "This job has applicants. Close it instead of deleting it.")
    db.delete(j)
    db.commit()


# ================================================================ candidates
class CandidateIn(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    email: str | None = Field(None, max_length=255)
    phone: str | None = Field(None, max_length=30)
    location: str | None = Field(None, max_length=120)
    current_company: str | None = Field(None, max_length=150)
    current_title: str | None = Field(None, max_length=150)
    experience_years: float | None = Field(None, ge=0, le=60)
    current_ctc: float | None = Field(None, ge=0)
    expected_ctc: float | None = Field(None, ge=0)
    notice_days: int | None = Field(None, ge=0, le=365)
    skills: list[str] = Field(default_factory=list, max_length=30)
    source: Literal["careers_page", "referral", "job_portal", "linkedin", "walk_in", "agency", "campus", "other"] = "other"
    source_detail: str | None = Field(None, max_length=150)
    linkedin_url: str | None = Field(None, max_length=300)
    notes: str | None = Field(None, max_length=5000)

    @field_validator("skills")
    @classmethod
    def _skills(cls, v):
        return clean_tags(v)

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = R.norm_email(v)
        if v and ("@" not in v or "." not in v.split("@")[-1] or " " in v):
            raise ValueError("Check the email address")
        return v

    @field_validator("phone")
    @classmethod
    def _phone(cls, v):
        p = R.norm_phone(v)
        if v and v.strip() and (not p or len(p) < 8):
            raise ValueError("Check the phone number")
        return p


class CandidateCreate(CandidateIn):
    job_id: int | None = None  # also add them to this job's pipeline
    owner_id: int | None = None
    force: bool = False  # create even though email/phone matches someone (recruiters only)


def _dupes(db: Session, org_id: int, email: str | None, phone: str | None, exclude: int | None = None) -> list[Candidate]:
    conds = []
    if email:
        conds.append(Candidate.email == email)
    if phone:
        conds.append(Candidate.phone == phone)
    if not conds:
        return []
    q = select(Candidate).where(Candidate.org_id == org_id, or_(*conds))
    if exclude:
        q = q.where(Candidate.id != exclude)
    return db.scalars(q.limit(5)).all()


def _dupe_out(db: Session, c: Candidate, email: str | None, phone: str | None) -> dict:
    jobs = db.execute(select(JobOpening.title, JobApplication.stage).join(JobOpening, JobOpening.id == JobApplication.job_id)
                      .where(JobApplication.candidate_id == c.id)).all()
    return {"id": c.id, "name": c.name, "email": c.email, "phone": c.phone,
            "matched_on": "email" if email and c.email == email else "phone",
            "applications": [{"job": t, "stage": s} for t, s in jobs]}


def _cand_or_404(db: Session, user: User, cid: int) -> Candidate:
    c = db.get(Candidate, cid)
    if not c or c.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Candidate not found")
    return c


def _cand_out(c: Candidate, *, salary: bool = True, contact: bool = True) -> dict:
    return {
        "id": c.id, "name": c.name, "email": c.email if contact else None, "phone": c.phone if contact else None, "location": c.location,
        "current_company": c.current_company, "current_title": c.current_title, "experience_years": c.experience_years,
        "current_ctc": c.current_ctc if salary else None, "expected_ctc": c.expected_ctc if salary else None, "notice_days": c.notice_days,
        "skills": c.skills or [], "source": c.source, "source_detail": c.source_detail, "linkedin_url": c.linkedin_url,
        "resume_name": c.resume_name, "has_resume": bool(c.resume_path), "notes": c.notes if salary else None,
        "created_at": _iso(c.created_at),
    }


class DupCheckIn(BaseModel):
    email: str | None = None
    phone: str | None = None
    exclude_id: int | None = None


@router.post("/candidates/check")
def check_candidate(body: DupCheckIn, db: DB, user: CurrentUser):
    email, phone = R.norm_email(body.email), R.norm_phone(body.phone)
    if phone and len(phone) < 8:
        phone = None
    return {"matches": [_dupe_out(db, c, email, phone) for c in _dupes(db, user.org_id, email, phone, body.exclude_id)]}


@router.get("/candidates")
def list_candidates(db: DB, user: CurrentUser, q: str | None = None, source: str | None = None, skill: str | None = None,
                    min_exp: float | None = None, max_exp: float | None = None, location: str | None = None,
                    limit: int = Query(200, le=500)):
    R.require_recruiter(user)
    query = select(Candidate).where(Candidate.org_id == user.org_id)
    if q and q.strip():
        t = f"%{q.strip().lower()}%"
        digits = R.norm_phone(q)
        conds = [func.lower(Candidate.name).like(t), Candidate.email.like(t), func.lower(Candidate.current_company).like(t),
                 func.lower(Candidate.current_title).like(t), func.lower(Candidate.resume_text).like(t)]
        if digits and len(digits) >= 4:
            conds.append(Candidate.phone.like(f"%{digits}%"))
        query = query.where(or_(*conds))
    if source:
        query = query.where(Candidate.source == source)
    if min_exp is not None:
        query = query.where(Candidate.experience_years >= min_exp)
    if max_exp is not None:
        query = query.where(Candidate.experience_years <= max_exp)
    if location and location.strip():
        query = query.where(func.lower(Candidate.location).like(f"%{location.strip().lower()}%"))
    rows = db.scalars(query.order_by(Candidate.created_at.desc()).limit(limit)).all()
    if skill:
        s = skill.strip().lower()
        rows = [c for c in rows if any(s in x.lower() for x in c.skills or [])]
    apps: dict[int, list] = {}
    if rows:
        for cid, title, stage, aid in db.execute(select(JobApplication.candidate_id, JobOpening.title, JobApplication.stage, JobApplication.id)
                                                 .join(JobOpening, JobOpening.id == JobApplication.job_id)
                                                 .where(JobApplication.candidate_id.in_([c.id for c in rows]))):
            apps.setdefault(cid, []).append({"id": aid, "job": title, "stage": stage})
    return [{**_cand_out(c), "applications": apps.get(c.id, [])} for c in rows]


@router.post("/candidates", status_code=201)
def create_candidate(body: CandidateCreate, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    if not body.email and not body.phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Add an email or a phone number so you can reach them")
    job = _job_or_404(db, user, body.job_id) if body.job_id else None
    if job and job.status == "closed":
        raise HTTPException(status.HTTP_409_CONFLICT, "This job is closed")
    dupes = _dupes(db, user.org_id, body.email, body.phone)
    if dupes and not body.force:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "duplicate", "message": "This person is already in your candidates",
                                                       "matches": [_dupe_out(db, c, body.email, body.phone) for c in dupes]})
    c = Candidate(org_id=user.org_id, created_by_id=user.id, **body.model_dump(exclude={"job_id", "owner_id", "force"}))
    db.add(c)
    db.flush()
    app = _add_to_job(db, user, c, job, body.owner_id) if job else None
    db.commit()
    return {**_cand_out(c), "application_id": app.id if app else None}


@router.get("/candidates/{cid}")
def get_candidate(cid: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    c = _cand_or_404(db, user, cid)
    rows = db.execute(select(JobApplication, JobOpening).join(JobOpening, JobOpening.id == JobApplication.job_id)
                      .where(JobApplication.candidate_id == c.id).order_by(JobApplication.created_at.desc())).all()
    return {**_cand_out(c), "applications": [{"id": a.id, "job_id": j.id, "job": j.title, "code": job_code(j), "stage": a.stage,
                                              "created_at": _iso(a.created_at)} for a, j in rows]}


@router.put("/candidates/{cid}")
def update_candidate(cid: int, body: CandidateIn, db: DB, user: CurrentUser):
    c = _cand_or_404(db, user, cid)
    if not R.is_recruiter(user) and not db.scalar(select(JobApplication.id).where(JobApplication.candidate_id == c.id,
                                                                                    JobApplication.owner_id == user.id).limit(1)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only recruiters or the assigned caller can edit this candidate")
    if not body.email and not body.phone:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Keep an email or a phone number")
    dupes = _dupes(db, user.org_id, body.email, body.phone, exclude=c.id)
    if dupes:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "duplicate", "message": f"{dupes[0].name} already has this email or phone",
                                                       "matches": [_dupe_out(db, d, body.email, body.phone) for d in dupes]})
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    c.updated_at = utcnow()
    db.commit()
    return _cand_out(c)


@router.delete("/candidates/{cid}", status_code=204)
def delete_candidate(cid: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    c = _cand_or_404(db, user, cid)
    if db.scalar(select(JobApplication.id).where(JobApplication.candidate_id == c.id, JobApplication.stage == "hired").limit(1)):
        raise HTTPException(status.HTTP_409_CONFLICT, "This person was hired, so their record is kept")
    path = c.resume_path
    db.delete(c)
    db.commit()
    if path:
        Path(path).unlink(missing_ok=True)


def _sniff_ok(ext: str, head: bytes) -> bool:
    if ext == ".pdf":
        return head.startswith(b"%PDF")
    if ext == ".docx":
        return head.startswith(b"PK\x03\x04")
    return head.startswith(b"\xd0\xcf\x11\xe0")  # .doc


@router.post("/candidates/{cid}/resume")
async def upload_resume(cid: int, db: DB, user: CurrentUser, file: UploadFile = File(...)):
    c = _cand_or_404(db, user, cid)
    if not R.is_recruiter(user) and not db.scalar(select(JobApplication.id).where(JobApplication.candidate_id == c.id,
                                                                                    JobApplication.owner_id == user.id).limit(1)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only recruiters or the assigned caller can add a resume")
    name = Path((file.filename or "").replace("\\", "/")).name.strip()[:200]
    ext = Path(name).suffix.lower()
    if ext not in RESUME_TYPES:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Resume must be a PDF or Word file")
    data = await file.read(RESUME_MB * 1024 * 1024 + 1)
    if len(data) > RESUME_MB * 1024 * 1024:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"Resume can be up to {RESUME_MB} MB")
    if not data or not _sniff_ok(ext, data[:8]):
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "That file doesn't look like a real PDF or Word document")
    folder = Path(get_settings().upload_dir) / "resumes" / str(user.org_id)
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / f"{uuid.uuid4().hex}{ext}"
    dest.write_bytes(data)
    old = c.resume_path
    c.resume_path, c.resume_name, c.resume_type, c.updated_at = str(dest), name, RESUME_TYPES[ext], utcnow()
    from app.recruit_ai import extract_text

    c.resume_text = extract_text(data, ext) or None
    for a in db.scalars(select(JobApplication).where(JobApplication.candidate_id == c.id, JobApplication.stage.in_(OPEN_STAGES))):
        if a.job.ai_auto is not False:
            a.ai_status = "pending"  # score again with the resume
    db.commit()
    if old and old != str(dest):
        Path(old).unlink(missing_ok=True)
    return _cand_out(c)


@router.get("/candidates/{cid}/resume")
def download_resume(cid: int, db: DB, user: CurrentUser, download: bool = False):
    c = _cand_or_404(db, user, cid)
    allowed = R.is_recruiter(user) or db.scalar(
        select(JobApplication.id).outerjoin(Interview, Interview.application_id == JobApplication.id)
        .outerjoin(InterviewPanel, InterviewPanel.interview_id == Interview.id)
        .where(JobApplication.candidate_id == c.id, or_(JobApplication.owner_id == user.id, InterviewPanel.user_id == user.id)).limit(1))
    if not allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't open this resume")
    if not c.resume_path or not Path(c.resume_path).exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No resume uploaded")
    inline = c.resume_type == "application/pdf" and not download
    return FileResponse(c.resume_path, media_type=c.resume_type or "application/octet-stream", filename=c.resume_name,
                        content_disposition_type="inline" if inline else "attachment",
                        headers={"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"})


# ================================================================ applications (the board)
def _add_to_job(db: Session, user: User, c: Candidate, job: JobOpening, owner_id: int | None) -> JobApplication:
    if job.status == "closed":
        raise HTTPException(status.HTTP_409_CONFLICT, "This job is closed")
    if db.scalar(select(JobApplication.id).where(JobApplication.job_id == job.id, JobApplication.candidate_id == c.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{c.name} is already in this job's pipeline")
    if owner_id:
        _members(db, user, [owner_id])
    pos = (db.scalar(select(func.max(JobApplication.position)).where(JobApplication.job_id == job.id, JobApplication.stage == "new")) or 0) + 1
    a = JobApplication(org_id=user.org_id, job_id=job.id, candidate_id=c.id, owner_id=owner_id, position=pos,
                       ai_status="pending" if job.ai_auto is not False else None)
    db.add(a)
    db.flush()
    _log(db, a, user, "created", f"Added to {job.title} ({job_code(job)})")
    return a


def _app_or_404(db: Session, user: User, aid: int) -> tuple[JobApplication, str]:
    a = db.get(JobApplication, aid)
    if not a or a.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Application not found")
    level = R.access(db, user, a)
    if not level:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Application not found")
    return a, level


class ApplicationIn(BaseModel):
    candidate_id: int
    job_id: int
    owner_id: int | None = None


@router.post("/applications", status_code=201)
def add_application(body: ApplicationIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    a = _add_to_job(db, user, _cand_or_404(db, user, body.candidate_id), _job_or_404(db, user, body.job_id), body.owner_id)
    db.commit()
    return {"id": a.id}


def _scorecard_avg(panel: list[InterviewPanel]) -> float | None:
    r = [p.rating for p in panel if p.submitted_at and p.rating]
    return round(sum(r) / len(r), 1) if r else None


@router.get("/applications")
def board(db: DB, user: CurrentUser, job_id: int | None = None, owner_id: int | None = None, include_closed: bool = True):
    q = (select(JobApplication).where(JobApplication.org_id == user.org_id)
         .options(selectinload(JobApplication.candidate), selectinload(JobApplication.job),
                  selectinload(JobApplication.interviews).selectinload(Interview.panel)))
    if not R.is_recruiter(user):
        q = q.where(JobApplication.owner_id == user.id)
    if job_id:
        q = q.where(JobApplication.job_id == job_id)
    if owner_id:
        q = q.where(JobApplication.owner_id == owner_id)
    if not include_closed:
        q = q.where(JobApplication.stage.in_(OPEN_STAGES))
    apps = db.scalars(q.order_by(JobApplication.position, JobApplication.id).limit(2000)).all()
    names = _names(db, [a.owner_id for a in apps])
    now = utcnow()
    out = []
    for a in apps:
        upcoming = next((iv for iv in a.interviews if iv.status == "scheduled" and _aware(iv.starts_at) > now - timedelta(hours=2)), None)
        waiting = [iv for iv in a.interviews if iv.status == "scheduled" and _aware(iv.starts_at) + timedelta(minutes=iv.duration_min) < now]
        last_done = next((iv for iv in reversed(a.interviews) if iv.status == "completed"), None)
        scores = [p for iv in a.interviews for p in iv.panel]
        out.append({
            "id": a.id, "stage": a.stage, "position": a.position, "job_id": a.job_id, "job": a.job.title, "candidate_id": a.candidate_id,
            "name": a.candidate.name, "title": a.candidate.current_title, "company": a.candidate.current_company,
            "experience_years": a.candidate.experience_years, "source": a.candidate.source, "has_resume": bool(a.candidate.resume_path),
            "owner_id": a.owner_id, "owner_name": names.get(a.owner_id), "rating": a.rating, "score": _scorecard_avg(scores),
            "days_in_stage": max(0, (now - _aware(a.stage_changed_at)).days),
            "next_interview": {"id": upcoming.id, "name": upcoming.name, "starts_at": _iso(upcoming.starts_at)} if upcoming else None,
            "awaiting_feedback": len(waiting) > 0, "last_result": last_done.result if last_done else None,
            "next_call_at": _iso(a.next_call_at), "last_call_outcome": a.last_call_outcome,
            "ai_score": a.ai_score, "ai_verdict": a.ai_verdict, "ai_status": a.ai_status,
            "screen_score": a.screen_score, "screen_done": a.screen_done_at is not None, "screen_sent": a.screen_sent_at is not None,
        })
    return out


def _interview_out(iv: Interview, user: User, level: str, names: dict[int, str], org: Organization) -> dict:
    mine = next((p for p in iv.panel if p.user_id == user.id), None)
    # Blind until you submit: a panelist (even a recruiter on the panel) sees the others only after sending their own.
    reveal = iv.status != "scheduled" or (mine.submitted_at is not None if mine else level == "recruiter")
    panel = []
    for p in iv.panel:
        show = reveal or p.user_id == user.id
        panel.append({"user_id": p.user_id, "name": names.get(p.user_id), "submitted": bool(p.submitted_at),
                      "result": p.result if show else None, "rating": p.rating if show else None, "scores": p.scores if show else None,
                      "feedback": p.feedback if show else None, "submitted_at": _iso(p.submitted_at)})
    return {
        "id": iv.id, "name": iv.name, "mode": iv.mode, "starts_at": _iso(iv.starts_at), "duration_min": iv.duration_min, "location": iv.location,
        "status": iv.status, "result": iv.result, "panel": panel, "mine": bool(mine), "my_submitted": bool(mine and mine.submitted_at),
        "when": R.when_text(iv, org),
    }


def _next_step(a: JobApplication, job: JobOpening, now: datetime, names: dict[int, str]) -> dict | None:
    """One clear suggestion for what to do next, so nobody has to remember the process."""
    if a.stage in CLOSED_STAGES:
        return None
    plan = job.rounds or []
    live = [iv for iv in a.interviews if iv.status != "cancelled"]
    done_names = {iv.name.strip().lower() for iv in live if iv.status == "completed" and iv.result == "pass"}
    upcoming = [iv for iv in live if iv.status == "scheduled"]
    for iv in upcoming:
        end = _aware(iv.starts_at) + timedelta(minutes=iv.duration_min)
        if end < now:
            missing = [names.get(p.user_id, "?") for p in iv.panel if not p.submitted_at]
            return {"kind": "feedback", "text": f"Waiting for scorecards from {', '.join(missing)}", "interview_id": iv.id}
        return {"kind": "wait", "text": f"{iv.name} is coming up", "interview_id": iv.id, "at": _iso(iv.starts_at)}
    last = next((iv for iv in reversed(live) if iv.status in ("completed", "no_show")), None)
    if last and last.status == "no_show":
        return {"kind": "reschedule", "text": f"Candidate missed the {last.name}. Book it again or reject."}
    if last and last.result == "fail":
        return {"kind": "reject", "text": f"Didn't clear the {last.name}", "reason": "Didn't clear the interview"}
    if last and last.result == "hold":
        return {"kind": "decide", "text": f"Panel is on the fence after the {last.name}. Book another round or decide."}
    remaining = [r for r in plan if r.get("name", "").strip().lower() not in done_names]
    if a.stage == "offered":
        return {"kind": "hire", "text": "Offer is out. Mark hired once they accept."}
    if remaining:
        r = remaining[0]
        verb = "Book" if not live else "Passed. Book"
        return {"kind": "schedule", "text": f"{verb} the {r['name']}", "round": r}
    if last and last.result == "pass":
        return {"kind": "offer", "text": "Cleared every round. Move to Offered."}
    if a.stage in EARLY:
        return {"kind": "schedule", "text": "Book the first interview", "round": None}
    return None


@router.get("/applications/{aid}")
def application_detail(aid: int, db: DB, user: CurrentUser):
    a, level = _app_or_404(db, user, aid)
    job, c = a.job, a.candidate
    acts = db.scalars(select(RecruitActivity).where(RecruitActivity.application_id == a.id).order_by(RecruitActivity.created_at.desc()).limit(200)).all()
    names = _names(db, [a.owner_id, *[x.user_id for x in acts], *[p.user_id for iv in a.interviews for p in iv.panel]])
    hidden = level == "panel"
    return {
        "id": a.id, "stage": a.stage, "access": level, "rating": a.rating, "reject_reason": a.reject_reason, "owner_id": a.owner_id,
        "owner_name": names.get(a.owner_id), "next_call_at": _iso(a.next_call_at), "last_call_at": _iso(a.last_call_at),
        "last_call_outcome": a.last_call_outcome, "stage_changed_at": _iso(a.stage_changed_at), "created_at": _iso(a.created_at),
        "candidate": _cand_out(c, salary=not hidden, contact=not hidden),
        "job": {"id": job.id, "code": job_code(job), "title": job.title, "status": job.status, "rounds": job.rounds or [], "openings": job.openings},
        "interviews": [_interview_out(iv, user, level, names, user.org) for iv in a.interviews],
        "activities": [] if hidden else [{"id": x.id, "type": x.type, "text": x.text, "outcome": x.outcome, "user": names.get(x.user_id),
                                          "created_at": _iso(x.created_at)} for x in acts],
        "next_step": None if hidden else _next_step(a, job, utcnow(), names),
        "site": (db.get(CareerSite, a.site_id).name if a.site_id and db.get(CareerSite, a.site_id) else None),
        "booking": None if hidden else {"active": bool(a.booking_key), "sent_at": _iso(a.booking_sent_at),
                                        "available": bool(job.booking_panel_ids), "url": booking_url(a) if a.booking_key else None},
        "other_jobs": [] if hidden else [{"id": o.id, "job": o.job.title, "stage": o.stage} for o in db.scalars(
            select(JobApplication).where(JobApplication.candidate_id == c.id, JobApplication.id != a.id)).all()],
        "ai": None if hidden else {"status": a.ai_status, "score": a.ai_score, "verdict": a.ai_verdict, "scored_at": _iso(a.ai_scored_at),
                                   **{k: (a.ai_summary or {}).get(k) for k in ("reason", "strengths", "gaps", "matched_skills", "missing_skills", "engine")}},
        "screening": None if hidden else {"sent_at": _iso(a.screen_sent_at), "done_at": _iso(a.screen_done_at), "score": a.screen_score,
                                          "answers": a.screen_answers or [], "summary": (a.screen_summary or {}).get("summary"),
                                          "flags": (a.screen_summary or {}).get("flags") or []},
    }


class AppPatch(BaseModel):
    owner_id: int | None = None
    rating: int | None = Field(None, ge=1, le=5)
    clear_owner: bool = False


@router.patch("/applications/{aid}")
def patch_application(aid: int, body: AppPatch, db: DB, user: CurrentUser):
    a, level = _app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't change this application")
    if (body.owner_id or body.clear_owner) and level != "recruiter":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only recruiters can reassign")
    if body.owner_id:
        u = _members(db, user, [body.owner_id])[0]
        if a.owner_id != u.id:
            a.owner_id = u.id
            _log(db, a, user, "note", f"Assigned to {u.name}")
    elif body.clear_owner:
        a.owner_id = None
    if body.rating is not None:
        a.rating = body.rating
    a.updated_at = utcnow()
    db.commit()
    return {"ok": True}


class StageIn(BaseModel):
    stage: Literal["new", "screening", "shortlisted", "interview", "offered", "hired", "rejected", "withdrawn"]
    reason: str | None = Field(None, max_length=300)
    position: float | None = None  # where in the column (board drag)


def move_stage(db: Session, user: User, a: JobApplication, level: str, stage: str, reason: str | None = None, position: float | None = None) -> None:
    if level == "caller" and (stage not in CALLER_TARGETS or a.stage not in CALLER_TARGETS):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Callers can move candidates between New, Screening, Shortlisted and Rejected. "
                                                       "Ask a recruiter for the later stages.")
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't move this candidate")
    if stage == "rejected" and not (reason or "").strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick a reason for rejecting")
    if stage == "hired" and a.stage != "hired":
        hired = db.scalar(select(func.count()).select_from(JobApplication).where(JobApplication.job_id == a.job_id, JobApplication.stage == "hired"))
        if hired >= a.job.openings:
            raise HTTPException(status.HTTP_409_CONFLICT, f"All {a.job.openings} opening(s) for this job are filled. Raise the openings first.")
    if position is None:
        position = (db.scalar(select(func.max(JobApplication.position)).where(JobApplication.job_id == a.job_id, JobApplication.stage == stage)) or 0) + 1
    a.position = position
    if stage != a.stage:
        old = a.stage
        a.stage, a.stage_changed_at = stage, utcnow()
        a.reject_reason = reason.strip() if stage == "rejected" and reason else (a.reject_reason if stage == "rejected" else None)
        if stage in CLOSED_STAGES:
            a.next_call_at = None
        txt = f"{STAGE_LABEL[old]} → {STAGE_LABEL[stage]}" + (f": {reason.strip()}" if reason and reason.strip() else "")
        _log(db, a, user, "stage", txt, outcome=stage)
    a.updated_at = utcnow()


@router.post("/applications/{aid}/stage")
def change_stage(aid: int, body: StageIn, db: DB, user: CurrentUser):
    a, level = _app_or_404(db, user, aid)
    move_stage(db, user, a, level, body.stage, body.reason, body.position)
    db.commit()
    return {"ok": True, "stage": a.stage}


class NoteIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


@router.post("/applications/{aid}/notes", status_code=201)
def add_note(aid: int, body: NoteIn, db: DB, user: CurrentUser):
    a, level = _app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't add notes here")
    _log(db, a, user, "note", body.text.strip())
    db.commit()
    return {"ok": True}


class CallIn(BaseModel):
    outcome: Literal["interested", "call_back", "not_interested", "no_answer", "busy", "switched_off", "wrong_number"]
    note: str | None = Field(None, max_length=2000)
    next_call_at: datetime | None = None


@router.post("/applications/{aid}/calls", status_code=201)
def log_call(aid: int, body: CallIn, db: DB, user: CurrentUser):
    """Log a screening call. Rules: not interested → rejected; first real conversation moves New → Screening;
    no answer / busy / switched off → try again in 2 hours; call back needs a time."""
    a, level = _app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't log calls here")
    if a.stage in CLOSED_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    now = utcnow()
    nxt = _aware(body.next_call_at)
    if body.outcome == "call_back" and (not nxt or nxt <= now):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick when to call back")
    if body.outcome in ("no_answer", "busy", "switched_off") and not nxt:
        nxt = now + timedelta(hours=2)
    a.last_call_at, a.last_call_outcome = now, body.outcome
    a.next_call_at = nxt if nxt and nxt > now else None
    text = OUTCOME_LABEL[body.outcome] + (f": {body.note.strip()}" if body.note and body.note.strip() else "")
    _log(db, a, user, "call", text, outcome=body.outcome)
    if body.outcome == "not_interested":
        move_stage(db, user, a, "recruiter", "rejected", "Candidate not interested")
    elif body.outcome in CONNECTED and a.stage == "new":
        move_stage(db, user, a, "recruiter", "screening")
    db.commit()
    return {"stage": a.stage, "next_call_at": _iso(a.next_call_at)}


@router.delete("/applications/{aid}", status_code=204)
def delete_application(aid: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    a, _ = _app_or_404(db, user, aid)
    if a.stage == "hired":
        raise HTTPException(status.HTTP_409_CONFLICT, "Hired applications are kept")
    db.delete(a)
    db.commit()


# ================================================================ self-booking link
def app_base() -> str:
    return get_settings().public_app_url.strip().rstrip("/")


def booking_url(a: JobApplication, base: str | None = None) -> str:
    return f"{(base or app_base()).rstrip('/')}/book/{a.booking_key}"


def booking_round(job: JobOpening) -> dict:
    """The interview a candidate books for themselves: the job's first round, or a short screening call."""
    r = (job.rounds or [None])[0] or {}
    return {"name": r.get("name") or "Screening call", "mode": r.get("mode") or "phone", "duration_min": int(r.get("duration_min") or 30)}


def ensure_booking_key(a: JobApplication) -> str:
    if not a.booking_key:
        import secrets

        a.booking_key = secrets.token_urlsafe(24)
    return a.booking_key


def email_booking_link(db: Session, org: Organization, user: User | None, a: JobApplication, url: str, key: str) -> dict:
    """Email the candidate a template (application_received / interview_booking) with their booking link."""
    c = a.candidate
    if not c.email:
        return {"ok": False, "error": "Candidate has no email address"}
    if not smtp_config(org):
        return {"ok": False, "error": "Email isn't set up, so the link wasn't emailed. Copy it and send it on WhatsApp."}
    t = get_template(db, org.id, key)
    if not t or not t.get("enabled", True):
        return {"ok": False, "error": "That email template is switched off"}
    owner = db.get(User, a.owner_id) if a.owner_id else user
    ctx = build_context(db, org, None, owner, extra={
        "candidate": {"name": c.name, "first_name": c.name.split(" ")[0], "email": c.email or "", "phone": c.phone or ""},
        "job": {"title": a.job.title}, "booking": {"url": url},
    })
    try:
        send_email(db, org, to=c.email, subject=t["subject"], body=t["body"], ctx=ctx, sender=user, template_key=key,
                   related=("application", a.id))
    except EmailError as e:
        return {"ok": False, "error": str(e)}
    _log(db, a, user, "email", f"{t['name']} emailed to {c.email}")
    return {"ok": True}


class BookingLinkIn(BaseModel):
    email: bool = True


@router.post("/applications/{aid}/booking-link")
def booking_link(aid: int, body: BookingLinkIn, request: Request, db: DB, user: CurrentUser):
    """A link where the candidate picks their own interview time from the panel's free slots."""
    a, level = _app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't do this for this candidate")
    if a.stage in CLOSED_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    if not a.job.booking_panel_ids:
        raise HTTPException(status.HTTP_409_CONFLICT, "First choose who interviews self-booked candidates: edit the job → Self-booking.")
    ensure_booking_key(a)
    base = app_base() or (request.headers.get("origin") or "").rstrip("/") or str(request.base_url).rstrip("/")
    url = booking_url(a, base)
    first = a.booking_sent_at is None
    a.booking_sent_at = utcnow()
    if first:
        _log(db, a, user, "note", "Self-booking link created")
    mail = email_booking_link(db, user.org, user, a, url, "interview_booking") if body.email else None
    db.commit()
    return {"url": url, "email": mail}


# ================================================================ interviews
class SlotsIn(BaseModel):
    interviewer_ids: list[int] = Field(min_length=1, max_length=10)
    duration_min: int = Field(45, ge=10, le=480)
    application_id: int | None = None
    start_day: date | None = None
    days: int = Field(5, ge=1, le=15)
    exclude_interview: int | None = None


@router.post("/slots")
def slots(body: SlotsIn, db: DB, user: CurrentUser):
    users = _members(db, user, body.interviewer_ids)
    cand = None
    if body.application_id:
        a, _ = _app_or_404(db, user, body.application_id)
        cand = a.candidate_id
    return R.find_slots(db, user.org, users, body.duration_min, start_day=body.start_day, days=body.days, candidate_id=cand,
                        exclude_interview=body.exclude_interview)


class InterviewIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    mode: Literal["in_person", "video", "phone"] = "video"
    starts_at: datetime
    duration_min: int = Field(45, ge=10, le=480)
    interviewer_ids: list[int] = Field(min_length=1, max_length=10)
    location: str | None = Field(None, max_length=500)
    email_candidate: bool | None = None
    email_panel: bool | None = None
    force: bool = False  # book even if someone is busy


def _notify(db: Session, org: Organization, user: User | None, iv: Interview, a: JobApplication, kind: str, *, candidate: bool, panel: bool) -> list[dict]:
    """Email the candidate and/or the panel with a calendar invite. Never fails the booking; reports what happened."""
    if not candidate and not panel:
        return []
    if not smtp_config(org):
        return [{"to": "", "ok": False, "error": "Email isn't set up, so nobody was emailed. Connect a mailbox in Email → Settings."}]
    c, job = a.candidate, a.job
    members = db.scalars(select(User).where(User.id.in_([p.user_id for p in iv.panel]))).all()
    owner = db.get(User, a.owner_id) if a.owner_id else user
    ctx = build_context(db, org, None, owner, extra={
        "candidate": {"name": c.name, "first_name": c.name.split(" ")[0], "email": c.email or "", "phone": c.phone or ""},
        "job": {"title": job.title},
        "interview": {"round": iv.name, "when": R.when_text(iv, org), "mode": R.MODE_LABEL.get(iv.mode, iv.mode),
                      "where": iv.location or ("We'll call you" if iv.mode == "phone" else "To be shared"),
                      "panel": ", ".join(m.name for m in members)},
    })
    cancel = kind == "cancelled"
    title = f"Interview: {c.name} – {job.title} ({iv.name})"
    cfg = smtp_config(org)
    attendees = [(c.name, c.email or "")] + [(m.name, m.email) for m in members]
    invite = Attachment("interview.ics", R.ics(iv, org, title, f"{job.title} · {iv.name}", organizer=cfg.from_email, attendees=attendees,
                                               cancel=cancel), "text/calendar")
    results = []
    jobs: list[tuple[str, str]] = []
    if candidate and c.email:
        jobs.append((c.email, {"invite": "interview_invite", "rescheduled": "interview_rescheduled", "cancelled": "interview_cancelled"}[kind]))
    elif candidate:
        results.append({"to": c.name, "ok": False, "error": "Candidate has no email address"})
    if panel:
        for m in members:
            jobs.append((m.email, "interview_panel"))
    for to, key in jobs:
        t = get_template(db, org.id, key)
        if not t or not t.get("enabled", True):
            continue
        subject = ("Cancelled: " if cancel and key == "interview_panel" else "Updated: " if kind == "rescheduled" and key == "interview_panel" else "") + t["subject"]
        try:
            send_email(db, org, to=to, subject=subject, body=t["body"], ctx=ctx, attachments=[invite], sender=user, template_key=key,
                       related=("interview", iv.id))
            results.append({"to": to, "ok": True})
        except EmailError as e:
            results.append({"to": to, "ok": False, "error": str(e)})
    sent = [r["to"] for r in results if r["ok"]]
    if sent:
        _log(db, a, user, "email", f"{'Cancellation' if cancel else 'Invite'} for {iv.name} emailed to {', '.join(sent)}")
    return results


def _check_time(db: Session, user: User, a: JobApplication, body: InterviewIn, users: list[User], exclude: int | None = None) -> None:
    start = _aware(body.starts_at)
    if start < utcnow() - timedelta(hours=1):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "That time is in the past")
    if start > utcnow() + timedelta(days=366):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick a time within the next year")
    if not body.force:
        hits = R.clashes(db, user.org, users, start, body.duration_min, exclude_interview=exclude, candidate_id=a.candidate_id)
        if hits:
            raise HTTPException(status.HTTP_409_CONFLICT, {"code": "clash", "message": "Some people can't make this time", "clashes": hits})


@router.post("/applications/{aid}/interviews", status_code=201)
def schedule(aid: int, body: InterviewIn, db: DB, user: CurrentUser):
    a, level = _app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't book interviews for this candidate")
    if a.stage in CLOSED_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    users = _members(db, user, body.interviewer_ids)
    _check_time(db, user, a, body, users)
    iv = Interview(org_id=user.org_id, application_id=a.id, name=body.name.strip(), mode=body.mode, starts_at=_aware(body.starts_at),
                   duration_min=body.duration_min, location=(body.location or "").strip() or None, created_by_id=user.id)
    iv.panel = [InterviewPanel(user_id=u.id) for u in users]
    db.add(iv)
    db.flush()
    _log(db, a, user, "interview", f"{iv.name} booked for {R.when_text(iv, user.org)} with {', '.join(u.name for u in users)}", outcome="scheduled")
    if a.stage in EARLY:
        move_stage(db, user, a, "recruiter", "interview")
    s = R.settings_for(user.org)
    emails = _notify(db, user.org, user, iv, a, "invite", candidate=s.email_candidate if body.email_candidate is None else body.email_candidate,
                     panel=s.email_panel if body.email_panel is None else body.email_panel)
    db.commit()
    return {"id": iv.id, "stage": a.stage, "emails": emails}


def _iv_or_404(db: Session, user: User, iid: int) -> tuple[Interview, JobApplication, str]:
    iv = db.get(Interview, iid)
    if not iv or iv.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Interview not found")
    a, level = _app_or_404(db, user, iv.application_id)
    return iv, a, level


@router.put("/interviews/{iid}")
def reschedule(iid: int, body: InterviewIn, db: DB, user: CurrentUser):
    iv, a, level = _iv_or_404(db, user, iid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't change this interview")
    if iv.status != "scheduled":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only upcoming interviews can be changed")
    users = _members(db, user, body.interviewer_ids)
    _check_time(db, user, a, body, users, exclude=iv.id)
    moved = _aware(iv.starts_at) != _aware(body.starts_at) or iv.duration_min != body.duration_min
    iv.name, iv.mode, iv.starts_at, iv.duration_min = body.name.strip(), body.mode, _aware(body.starts_at), body.duration_min
    iv.location = (body.location or "").strip() or None
    keep = {p.user_id: p for p in iv.panel}
    iv.panel = [keep.get(u.id) or InterviewPanel(user_id=u.id) for u in users]
    iv.sequence += 1
    iv.updated_at = utcnow()
    db.flush()
    _log(db, a, user, "interview", f"{iv.name} {'moved to ' + R.when_text(iv, user.org) if moved else 'updated'}", outcome="rescheduled")
    s = R.settings_for(user.org)
    want_c = s.email_candidate if body.email_candidate is None else body.email_candidate
    emails = _notify(db, user.org, user, iv, a, "rescheduled", candidate=want_c and moved,
                     panel=s.email_panel if body.email_panel is None else body.email_panel)
    db.commit()
    return {"id": iv.id, "emails": emails}


class CancelIn(BaseModel):
    reason: str | None = Field(None, max_length=300)
    email_candidate: bool = True
    email_panel: bool = True
    no_show: bool = False


@router.post("/interviews/{iid}/cancel")
def cancel(iid: int, body: CancelIn, db: DB, user: CurrentUser):
    iv, a, level = _iv_or_404(db, user, iid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't change this interview")
    if iv.status != "scheduled":
        raise HTTPException(status.HTTP_409_CONFLICT, "This interview isn't upcoming")
    emails: list[dict] = []
    if body.no_show:
        if _aware(iv.starts_at) > utcnow():
            raise HTTPException(status.HTTP_409_CONFLICT, "It hasn't started yet")
        iv.status = "no_show"
        _log(db, a, user, "interview", f"Candidate didn't turn up for the {iv.name}", outcome="no_show")
    else:
        iv.status = "cancelled"
        iv.sequence += 1
        _log(db, a, user, "interview", f"{iv.name} cancelled" + (f": {body.reason.strip()}" if body.reason and body.reason.strip() else ""),
             outcome="cancelled")
        emails = _notify(db, user.org, user, iv, a, "cancelled", candidate=body.email_candidate, panel=body.email_panel)
    iv.updated_at = utcnow()
    db.commit()
    return {"ok": True, "emails": emails}


class ScorecardIn(BaseModel):
    result: Literal["pass", "hold", "fail"]
    rating: int = Field(ge=1, le=5)
    scores: dict[str, int] = Field(default_factory=dict)
    feedback: str = Field(min_length=10, max_length=5000)

    @field_validator("scores")
    @classmethod
    def _scores(cls, v):
        if any(not (1 <= s <= 5) for s in v.values()):
            raise ValueError("Scores are 1 to 5")
        return {k[:40]: s for k, s in list(v.items())[:8]}


def _settle(db: Session, user: User, iv: Interview, a: JobApplication) -> None:
    """Every scorecard is in: the round is complete. Any fail → fail, else any hold → hold, else pass."""
    if any(not p.submitted_at for p in iv.panel):
        return
    rs = {p.result for p in iv.panel}
    iv.result = "fail" if "fail" in rs else "hold" if "hold" in rs else "pass"
    iv.status = "completed"
    avg = _scorecard_avg(iv.panel)
    _log(db, a, user, "interview", f"{iv.name}: {iv.result.upper()}" + (f" · {avg}/5" if avg else ""), outcome=iv.result)


@router.post("/interviews/{iid}/scorecard")
def scorecard(iid: int, body: ScorecardIn, db: DB, user: CurrentUser):
    iv, a, level = _iv_or_404(db, user, iid)
    mine = next((p for p in iv.panel if p.user_id == user.id), None)
    if not mine:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the interviewers can fill this scorecard")
    if iv.status in ("cancelled", "no_show"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This interview didn't happen")
    if iv.status == "completed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Every scorecard is in and the round is closed")
    if _aware(iv.starts_at) > utcnow():
        raise HTTPException(status.HTTP_409_CONFLICT, "You can fill the scorecard once the interview starts")
    first = mine.submitted_at is None
    mine.result, mine.rating, mine.scores, mine.feedback = body.result, body.rating, body.scores, body.feedback.strip()
    mine.submitted_at = utcnow()
    if first:
        _log(db, a, user, "interview", f"Scorecard for {iv.name}: {body.result.upper()} · {body.rating}/5", outcome="scorecard")
    _settle(db, user, iv, a)
    db.commit()
    return {"status": iv.status, "result": iv.result}


class CompleteIn(BaseModel):
    result: Literal["pass", "hold", "fail"]
    note: str | None = Field(None, max_length=1000)


@router.post("/interviews/{iid}/complete")
def complete(iid: int, body: CompleteIn, db: DB, user: CurrentUser):
    """Recruiter closes a round whose scorecards never came in."""
    iv, a, level = _iv_or_404(db, user, iid)
    if level != "recruiter":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only recruiters can close a round")
    if iv.status != "scheduled" or _aware(iv.starts_at) > utcnow():
        raise HTTPException(status.HTTP_409_CONFLICT, "Only a round that has started can be closed")
    iv.status, iv.result = "completed", body.result
    missing = [p for p in iv.panel if not p.submitted_at]
    _log(db, a, user, "interview", f"{iv.name}: {body.result.upper()} (closed by recruiter"
         + (f", {len(missing)} scorecard(s) missing" if missing else "") + ")" + (f": {body.note.strip()}" if body.note else ""), outcome=body.result)
    db.commit()
    return {"status": iv.status, "result": iv.result}


@router.get("/interviews")
def list_interviews(db: DB, user: CurrentUser, start: date | None = None, end: date | None = None, mine: bool = False,
                    status_: str | None = Query(None, alias="status")):
    tz = org_tz(user.org.timezone)
    today = datetime.now(tz).date()
    start = start or today - timedelta(days=today.weekday())
    end = end or start + timedelta(days=13)
    lo = datetime.combine(start, datetime.min.time(), tz)
    hi = datetime.combine(end + timedelta(days=1), datetime.min.time(), tz)
    q = (select(Interview).join(JobApplication, JobApplication.id == Interview.application_id)
         .where(Interview.org_id == user.org_id, Interview.starts_at >= lo, Interview.starts_at < hi)
         .options(selectinload(Interview.panel), selectinload(Interview.application).selectinload(JobApplication.candidate),
                  selectinload(Interview.application).selectinload(JobApplication.job)))
    if status_:
        q = q.where(Interview.status == status_)
    recruiter = R.is_recruiter(user)
    if mine or not recruiter:
        panel_ids = select(InterviewPanel.interview_id).where(InterviewPanel.user_id == user.id)
        q = q.where(or_(Interview.id.in_(panel_ids), JobApplication.owner_id == user.id) if not mine else Interview.id.in_(panel_ids))
    rows = db.scalars(q.order_by(Interview.starts_at)).all()
    names = _names(db, [p.user_id for iv in rows for p in iv.panel])
    out = []
    for iv in rows:
        a = iv.application
        level = "recruiter" if recruiter else ("caller" if a.owner_id == user.id else "panel")
        out.append({**_interview_out(iv, user, level, names, user.org), "application_id": a.id, "candidate": a.candidate.name,
                    "job": a.job.title, "stage": a.stage})
    return {"start": start.isoformat(), "end": end.isoformat(), "items": out}


# ================================================================ summary
@router.get("/summary")
def summary(db: DB, user: CurrentUser):
    tz = org_tz(user.org.timezone)
    now = utcnow()
    today = datetime.now(tz).date()
    lo = datetime.combine(today, datetime.min.time(), tz)
    hi = lo + timedelta(days=1)
    recruiter = R.is_recruiter(user)
    my_cards = db.execute(select(Interview, InterviewPanel).join(InterviewPanel, InterviewPanel.interview_id == Interview.id)
                          .where(InterviewPanel.user_id == user.id, Interview.status == "scheduled", InterviewPanel.submitted_at.is_(None),
                                 Interview.starts_at <= now)).all()
    my_today = db.scalar(select(func.count()).select_from(Interview).join(InterviewPanel, InterviewPanel.interview_id == Interview.id)
                         .where(InterviewPanel.user_id == user.id, Interview.status == "scheduled", Interview.starts_at >= lo, Interview.starts_at < hi))
    out = {"is_recruiter": recruiter, "my_scorecards_due": len(my_cards), "my_interviews_today": my_today or 0}
    base = select(func.count()).select_from(JobApplication).where(JobApplication.org_id == user.org_id)
    if not recruiter:
        base = base.where(JobApplication.owner_id == user.id)
    out["active"] = db.scalar(base.where(JobApplication.stage.in_(OPEN_STAGES))) or 0
    out["calls_due"] = db.scalar(base.where(JobApplication.stage.in_(OPEN_STAGES), JobApplication.next_call_at <= now)) or 0
    out["stuck"] = db.scalar(base.where(JobApplication.stage.in_(EARLY), JobApplication.stage_changed_at < now - timedelta(days=7))) or 0
    if recruiter:
        out["open_jobs"] = db.scalar(select(func.count()).select_from(JobOpening).where(JobOpening.org_id == user.org_id, JobOpening.status == "open")) or 0
        out["interviews_today"] = db.scalar(select(func.count()).select_from(Interview).where(
            Interview.org_id == user.org_id, Interview.status == "scheduled", Interview.starts_at >= lo, Interview.starts_at < hi)) or 0
        out["awaiting_feedback"] = db.scalar(select(func.count()).select_from(Interview).where(
            Interview.org_id == user.org_id, Interview.status == "scheduled", Interview.starts_at < now - timedelta(minutes=30))) or 0
        out["hired_this_month"] = db.scalar(select(func.count()).select_from(JobApplication).where(
            JobApplication.org_id == user.org_id, JobApplication.stage == "hired",
            JobApplication.stage_changed_at >= datetime.combine(today.replace(day=1), datetime.min.time(), tz))) or 0
    return out
