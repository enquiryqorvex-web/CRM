"""Careers websites: the company saves its website(s) here, puts the careers link / embed code on them, and every
application from there lands in Hiring (tagged with the site). Applicants can then pick their own interview time.

Public, no login:
- GET  /api/public/careers/{key}                    open jobs for that site
- POST /api/public/careers/{key}/jobs/{id}/apply    application form (resume optional)
- GET  /api/public/careers/book/{token}             free interview slots for one applicant
- POST /api/public/careers/book/{token}             book (or move) their interview

Safety: honeypot field + per-IP rate limit on the public forms; the site key only lists jobs marked public; the booking
token is random and only given to the person who applied (or sent by a recruiter); booking re-checks the panel's
calendar (leave, holidays, other interviews) at the moment of booking.
"""

from __future__ import annotations

import secrets
import threading
import time
import uuid
from collections import defaultdict, deque
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import case, func, select

from app import recruit as R
from app.api import recruit as H
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser
from app.models import Organization, User
from app.recruit_models import EMPLOYMENT_TYPES, OPEN_STAGES, Candidate, CareerSite, Interview, InterviewPanel, JobApplication, JobOpening

router = APIRouter(prefix="/api/hiring/sites", tags=["hiring"])
public_router = APIRouter(prefix="/api/public/careers", tags=["careers"])

TYPE_LABEL = {"full_time": "Full-time", "part_time": "Part-time", "contract": "Contract", "internship": "Internship"}
MODE_LABEL = {"onsite": "On-site", "hybrid": "Hybrid", "remote": "Remote"}
assert set(TYPE_LABEL) == set(EMPLOYMENT_TYPES)


# ================================================================ rate limit (per IP, in memory)
_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()


def _limit(request: Request, bucket: str, n: int, per_s: int) -> None:
    ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "?")
    k, now = f"{bucket}:{ip}", time.monotonic()
    with _hits_lock:
        q = _hits[k]
        while q and q[0] < now - per_s:
            q.popleft()
        if len(q) >= n:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many tries. Please wait a few minutes and try again.")
        q.append(now)


def _app_base(request: Request) -> str:
    return H.app_base() or (request.headers.get("origin") or "").rstrip("/") or str(request.base_url).rstrip("/")


# ================================================================ recruiter: manage websites
class SiteIn(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    url: str | None = Field(None, max_length=300)
    enabled: bool = True
    owner_id: int | None = None

    @field_validator("url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        if not v:
            return None
        if not v.startswith(("http://", "https://")):
            v = "https://" + v
        if " " in v or "." not in v.split("/")[2]:
            raise ValueError("Enter the website address, e.g. https://yourcompany.com/careers")
        return v


def _site_or_404(db, user: User, sid: int) -> CareerSite:
    s = db.get(CareerSite, sid)
    if not s or s.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Website not found")
    return s


def _site_out(db, s: CareerSite, counts: dict) -> dict:
    total, recent, last = counts.get(s.id, (0, 0, None))
    owner = db.get(User, s.owner_id) if s.owner_id else None
    return {"id": s.id, "name": s.name, "url": s.url, "key": s.key, "enabled": s.enabled, "owner_id": s.owner_id,
            "owner_name": owner.name if owner else None, "applications": total, "last_30_days": recent,
            "last_application_at": H._iso(last), "created_at": H._iso(s.created_at)}


def _counts(db, org_id: int) -> dict:
    since = utcnow() - timedelta(days=30)
    rows = db.execute(select(JobApplication.site_id, func.count(), func.sum(case((JobApplication.created_at >= since, 1), else_=0)),
                             func.max(JobApplication.created_at))
                      .where(JobApplication.org_id == org_id, JobApplication.site_id.is_not(None)).group_by(JobApplication.site_id))
    return {sid: (n, int(r or 0), last) for sid, n, r, last in rows}


@router.get("")
def list_sites(db: DB, user: CurrentUser):
    R.require_recruiter(user)
    sites = db.scalars(select(CareerSite).where(CareerSite.org_id == user.org_id).order_by(CareerSite.created_at)).all()
    counts = _counts(db, user.org_id)
    public_jobs = db.scalar(select(func.count()).select_from(JobOpening).where(
        JobOpening.org_id == user.org_id, JobOpening.status == "open", JobOpening.is_public.is_(True))) or 0
    return {"sites": [_site_out(db, s, counts) for s in sites], "public_jobs": public_jobs, "app_url": H.app_base()}


@router.post("", status_code=201)
def create_site(body: SiteIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    if body.owner_id:
        H._members(db, user, [body.owner_id])
    s = CareerSite(org_id=user.org_id, key=secrets.token_urlsafe(12), created_by_id=user.id, **body.model_dump())
    db.add(s)
    db.commit()
    return _site_out(db, s, {})


@router.put("/{sid}")
def update_site(sid: int, body: SiteIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    s = _site_or_404(db, user, sid)
    if body.owner_id:
        H._members(db, user, [body.owner_id])
    for k, v in body.model_dump().items():
        setattr(s, k, v)
    db.commit()
    return _site_out(db, s, _counts(db, user.org_id))


@router.post("/{sid}/new-key")
def new_key(sid: int, db: DB, user: CurrentUser):
    """New link/embed code (e.g. the old one got copied somewhere it shouldn't be). The old one stops working."""
    R.require_recruiter(user)
    s = _site_or_404(db, user, sid)
    s.key = secrets.token_urlsafe(12)
    db.commit()
    return _site_out(db, s, _counts(db, user.org_id))


@router.delete("/{sid}", status_code=204)
def delete_site(sid: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    s = _site_or_404(db, user, sid)
    if db.scalar(select(JobApplication.id).where(JobApplication.site_id == s.id).limit(1)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Applications came from this website. Switch it off instead, so you keep where they came from.")
    db.delete(s)
    db.commit()


# ================================================================ public: jobs + apply
def _site_by_key(db, key: str) -> tuple[CareerSite, Organization]:
    s = db.scalar(select(CareerSite).where(CareerSite.key == key))
    if not s or not s.enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This careers page isn't available")
    return s, db.get(Organization, s.org_id)


def _listed(db, org_id: int, job_id: int | None = None):
    today = date.today()
    q = select(JobOpening).where(JobOpening.org_id == org_id, JobOpening.status == "open", JobOpening.is_public.is_(True))
    if job_id is not None:
        q = q.where(JobOpening.id == job_id)
    return [j for j in db.scalars(q.order_by(JobOpening.created_at.desc())) if not j.closing_date or j.closing_date >= today]


def _exp(j: JobOpening) -> str | None:
    lo, hi = j.exp_min, j.exp_max
    f = lambda x: f"{x:g}"  # noqa: E731
    if lo is None and hi is None:
        return None
    if lo is not None and hi is not None:
        return "Freshers welcome" if hi == 0 else f"{f(lo)}–{f(hi)} years"
    return f"{f(lo)}+ years" if lo is not None else f"Up to {f(hi)} years"


def _public_job(j: JobOpening, full: bool) -> dict:
    out = {"id": j.id, "code": H.job_code(j), "title": j.title, "location": j.location, "type": TYPE_LABEL.get(j.employment_type),
           "work_mode": MODE_LABEL.get(j.work_mode), "experience": _exp(j), "openings": j.openings, "skills": j.skills or [],
           "closing_date": j.closing_date.isoformat() if j.closing_date else None, "posted_at": H._iso(j.created_at),
           "self_book": bool(j.self_book and j.booking_panel_ids)}
    if full:
        out["description"] = j.description or ""
    return out


@public_router.get("/{key}")
def careers(key: str, db: DB):
    s, org = _site_by_key(db, key)
    return {"company": org.name, "site": s.name, "jobs": [_public_job(j, False) for j in _listed(db, org.id)]}


@public_router.get("/{key}/jobs/{job_id}")
def career_job(key: str, job_id: int, db: DB):
    s, org = _site_by_key(db, key)
    jobs = _listed(db, org.id, job_id)
    if not jobs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This job is no longer open")
    return {"company": org.name, "site": s.name, "job": _public_job(jobs[0], True)}


@public_router.post("/{key}/jobs/{job_id}/apply", status_code=201)
async def apply(
    key: str, job_id: int, request: Request, db: DB,
    name: str = Form(..., min_length=2, max_length=150),
    email: str = Form(..., max_length=255),
    phone: str = Form(..., max_length=30),
    location: str | None = Form(None, max_length=120),
    experience_years: float | None = Form(None, ge=0, le=60),
    current_company: str | None = Form(None, max_length=150),
    notice_days: int | None = Form(None, ge=0, le=365),
    linkedin_url: str | None = Form(None, max_length=300),
    note: str | None = Form(None, max_length=3000),
    company_website: str | None = Form(None),  # honeypot: people never see it, bots fill it
    resume: UploadFile | None = File(None),
):
    _limit(request, "apply", 20, 600)  # roomy enough for a campus drive on one Wi-Fi
    s, org = _site_by_key(db, key)
    jobs = _listed(db, org.id, job_id)
    if not jobs:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This job is no longer open")
    job = jobs[0]
    if company_website:
        return {"ok": True, "status": "received", "booking_token": None}  # bot: pretend it worked
    em, ph = R.norm_email(email), R.norm_phone(phone)
    if not em or "@" not in em or "." not in em.split("@")[-1] or " " in em:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Please check your email address")
    if not ph or len(ph) < 8:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Please check your phone number")
    data = None
    if resume is not None and resume.filename:
        fname = Path((resume.filename or "").replace("\\", "/")).name.strip()[:200]
        ext = Path(fname).suffix.lower()
        if ext not in H.RESUME_TYPES:
            raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Your resume must be a PDF or Word file")
        data = await resume.read(H.RESUME_MB * 1024 * 1024 + 1)
        if len(data) > H.RESUME_MB * 1024 * 1024:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"Your resume can be up to {H.RESUME_MB} MB")
        if not data or not H._sniff_ok(ext, data[:8]):
            raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "That file doesn't look like a real PDF or Word document")

    # Same person again (by email, then phone): reuse their record and only fill what's missing.
    found = H._dupes(db, org.id, em, ph)
    c = next((x for x in found if x.email == em), None) or (found[0] if found else None)
    clean = lambda v: (v or "").strip() or None  # noqa: E731
    if c is None:
        c = Candidate(org_id=org.id, name=name.strip(), email=em, phone=ph, location=clean(location), current_company=clean(current_company),
                      experience_years=experience_years, notice_days=notice_days, linkedin_url=clean(linkedin_url), source="careers_page",
                      source_detail=s.name[:150], skills=[])
        db.add(c)
        db.flush()
    else:
        for k, v in (("email", em), ("phone", ph), ("location", clean(location)), ("current_company", clean(current_company)),
                     ("experience_years", experience_years), ("notice_days", notice_days), ("linkedin_url", clean(linkedin_url))):
            if getattr(c, k) in (None, "") and v not in (None, ""):
                setattr(c, k, v)
        c.updated_at = utcnow()
    if db.scalar(select(JobApplication.id).where(JobApplication.job_id == job.id, JobApplication.candidate_id == c.id)):
        db.commit()
        return {"ok": True, "status": "already", "booking_token": None}
    if data is not None and not c.resume_path:
        folder = Path(get_settings().upload_dir) / "resumes" / str(org.id)
        folder.mkdir(parents=True, exist_ok=True)
        dest = folder / f"{uuid.uuid4().hex}{ext}"
        dest.write_bytes(data)
        c.resume_path, c.resume_name, c.resume_type = str(dest), fname, H.RESUME_TYPES[ext]
        from app.recruit_ai import extract_text

        c.resume_text = extract_text(data, ext) or None

    owner_id = s.owner_id if s.owner_id and db.scalar(select(User.id).where(User.id == s.owner_id, User.is_active.is_(True))) else None
    pos = (db.scalar(select(func.max(JobApplication.position)).where(JobApplication.job_id == job.id, JobApplication.stage == "new")) or 0) + 1
    a = JobApplication(org_id=org.id, job_id=job.id, candidate_id=c.id, owner_id=owner_id, position=pos, site_id=s.id,
                       ai_status="pending" if job.ai_auto is not False else None)  # AI scores it in the background
    db.add(a)
    db.flush()
    H._log(db, a, None, "created", f"Applied for {job.title} on {s.name}")
    if note and note.strip():
        H._log(db, a, None, "note", f"Message from the applicant: {note.strip()}")

    token = None
    if job.self_book and job.booking_panel_ids:
        token = H.ensure_booking_key(a)
        a.booking_sent_at = utcnow()
        H.email_booking_link(db, org, None, a, H.booking_url(a, _app_base(request)), "interview_booking")
    else:
        H.email_booking_link(db, org, None, a, "", "application_received")
    db.commit()
    return {"ok": True, "status": "applied", "booking_token": token}


# ================================================================ public: pick your interview time
def _by_token(db, token: str) -> tuple[JobApplication, Organization]:
    a = db.scalar(select(JobApplication).where(JobApplication.booking_key == token)) if token and len(token) >= 20 else None
    if not a:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This link isn't valid. Please contact the company.")
    return a, db.get(Organization, a.org_id)


def _self_booked(a: JobApplication) -> Interview | None:
    """The interview this applicant booked themselves (still on), if any."""
    return next((iv for iv in reversed(a.interviews) if iv.created_by_id is None and iv.status == "scheduled"), None)


def _panel(db, a: JobApplication) -> list[User]:
    ids = a.job.booking_panel_ids or []
    users = db.scalars(select(User).where(User.id.in_(ids), User.org_id == a.org_id, User.is_active.is_(True))).all() if ids else []
    return users


CHANGE_CUTOFF = timedelta(hours=2)


@public_router.get("/book/{token}")
def booking_page(token: str, db: DB, start_day: date | None = None):
    a, org = _by_token(db, token)
    job, c = a.job, a.candidate
    rnd = H.booking_round(job)
    base = {"company": org.name, "first_name": c.name.split(" ")[0], "job": job.title, "round": rnd,
            "mode_label": R.MODE_LABEL.get(rnd["mode"], rnd["mode"]), "timezone": org.timezone}
    if a.stage not in OPEN_STAGES:
        return {**base, "closed": True, "booked": None, "days": []}
    mine = _self_booked(a)
    booked = None
    if mine:
        booked = {"starts_at": H._iso(mine.starts_at), "when": R.when_text(mine, org), "mode": R.MODE_LABEL.get(mine.mode, mine.mode),
                  "location": mine.location, "can_change": H._aware(mine.starts_at) - utcnow() > CHANGE_CUTOFF}
    other = next((iv for iv in a.interviews if iv.status == "scheduled" and iv.created_by_id is not None), None)
    if other and not mine:
        # the recruiter already booked one for them: show it, no picking
        booked = {"starts_at": H._iso(other.starts_at), "when": R.when_text(other, org), "mode": R.MODE_LABEL.get(other.mode, other.mode),
                  "location": other.location, "can_change": False}
    panel = _panel(db, a)
    days = []
    if panel and (not booked or booked["can_change"]):
        found = R.find_slots(db, org, panel, rnd["duration_min"], start_day=start_day, days=6, candidate_id=a.candidate_id,
                             exclude_interview=mine.id if mine else None, per_day=24)
        days = [{"date": d["date"], "label": d["label"], "slots": d["slots"]} for d in found["days"]]
    return {**base, "closed": False, "booked": booked, "days": days, "no_panel": not panel}


class BookIn(BaseModel):
    starts_at: datetime


@public_router.post("/book/{token}")
def book(token: str, body: BookIn, request: Request, db: DB):
    _limit(request, "book", 10, 600)
    a, org = _by_token(db, token)
    if a.stage not in OPEN_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    job = a.job
    rnd = H.booking_round(job)
    panel = _panel(db, a)
    if not panel:
        raise HTTPException(status.HTTP_409_CONFLICT, "Booking isn't available right now. The company will contact you.")
    start = H._aware(body.starts_at).astimezone(UTC).replace(second=0, microsecond=0)
    now = utcnow()
    if start < now + timedelta(minutes=30) or start > now + timedelta(days=45):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Please pick one of the times shown")
    mine = _self_booked(a)
    if not mine and any(iv.status == "scheduled" for iv in a.interviews):
        raise HTTPException(status.HTTP_409_CONFLICT, "You already have an interview booked")
    if mine and H._aware(mine.starts_at) - now <= CHANGE_CUTOFF:
        raise HTTPException(status.HTTP_409_CONFLICT, "Your interview is too soon to change here. Please contact the company.")
    hits = R.clashes(db, org, panel, start, rnd["duration_min"], exclude_interview=mine.id if mine else None, candidate_id=a.candidate_id)
    if hits:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "taken", "message": "Sorry, that time was just taken. Please pick another."})
    if mine:
        old = R.when_text(mine, org)
        mine.starts_at, mine.sequence, mine.updated_at = start, mine.sequence + 1, now
        db.flush()
        H._log(db, a, None, "interview", f"Candidate moved their {mine.name} from {old} to {R.when_text(mine, org)}", outcome="rescheduled")
        kind, iv = "rescheduled", mine
    else:
        iv = Interview(org_id=org.id, application_id=a.id, name=rnd["name"], mode=rnd["mode"], starts_at=start, duration_min=rnd["duration_min"],
                       created_by_id=None)
        iv.panel = [InterviewPanel(user_id=u.id) for u in panel]
        db.add(iv)
        db.flush()
        H._log(db, a, None, "interview", f"Candidate booked the {iv.name} for {R.when_text(iv, org)} with {', '.join(u.name for u in panel)}",
               outcome="scheduled")
        if a.stage in H.EARLY:
            H.move_stage(db, None, a, "recruiter", "interview")
        kind = "invite"
    s = R.settings_for(org)
    H._notify(db, org, None, iv, a, kind, candidate=True, panel=s.email_panel)
    db.commit()
    return {"ok": True, "when": R.when_text(iv, org), "mode": R.MODE_LABEL.get(iv.mode, iv.mode), "location": iv.location}
