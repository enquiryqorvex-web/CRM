"""AI Recruitment API: resume scores, bulk resume import, screening links, the AI dashboard and agency clients.
The logic lives in app/recruit_ai.py; the hiring basics (jobs, board, interviews) in app/api/recruit.py."""

from __future__ import annotations

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from app import recruit as R
from app import recruit_ai as AI
from app.ai.billing import NoCredits
from app.ai.llm import AIError, get_llm
from app.api import recruit as H
from app.api.careers import _limit
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser
from app.models import AiUsage, Organization
from app.recruit_models import CLOSED_STAGES, OPEN_STAGES, Candidate, Interview, JobApplication, JobOpening, RecruitActivity, RecruitClient

router = APIRouter(prefix="/api/hiring", tags=["ai-recruitment"])
public_router = APIRouter(prefix="/api/public/screen", tags=["careers"])

IMPORT_MAX_FILES = 30
IMPORT_MAX_MB = 60
AI_ACTIONS = ("resume_score", "resume_import", "screening_ai", "screen_questions")


def _base(request: Request) -> str:
    return H.app_base() or (request.headers.get("origin") or "").rstrip("/") or str(request.base_url).rstrip("/")


def _ai_out(a: JobApplication) -> dict:
    s = a.ai_summary or {}
    return {"status": a.ai_status, "score": a.ai_score, "verdict": a.ai_verdict, "scored_at": H._iso(a.ai_scored_at),
            **{k: s.get(k) for k in ("reason", "strengths", "gaps", "matched_skills", "missing_skills", "engine")}}


# ================================================================ resume score
@router.post("/applications/{aid}/ai-score")
def ai_score(aid: int, db: DB, user: CurrentUser):
    a, level = H._app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't score this candidate")
    try:
        AI.score_application(db, a, user)
    except NoCredits as e:
        raise HTTPException(status.HTTP_402_PAYMENT_REQUIRED, e.message) from e
    except AIError as e:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, e.message) from e
    db.commit()
    return _ai_out(a)


class ScoreAllIn(BaseModel):
    rescore: bool = False  # also redo the ones already scored


@router.post("/jobs/{job_id}/ai-score")
def ai_score_job(job_id: int, body: ScoreAllIn, background: BackgroundTasks, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    job = H._job_or_404(db, user, job_id)
    q = select(JobApplication).where(JobApplication.job_id == job.id, JobApplication.stage.in_(OPEN_STAGES))
    if not body.rescore:
        q = q.where((JobApplication.ai_status.is_(None)) | (JobApplication.ai_status.in_(("failed", "skipped"))))
    n = 0
    for a in db.scalars(q):
        if a.ai_status != "pending":
            a.ai_status = "pending"
            n += 1
    db.commit()
    background.add_task(AI.process_pending, user.org_id, 100)
    return {"queued": n}


# ================================================================ bulk resume import
@router.post("/jobs/{job_id}/import")
async def bulk_import(job_id: int, background: BackgroundTasks, db: DB, user: CurrentUser, files: list[UploadFile] = File(...),
                      owner_id: int | None = Form(None), source: str = Form("job_portal")):
    """Many resumes (PDF / Word, or a ZIP of them) into one job: read, match duplicates, add to the pipeline, score."""
    R.require_recruiter(user)
    job = H._job_or_404(db, user, job_id)
    if job.status == "closed":
        raise HTTPException(status.HTTP_409_CONFLICT, "This job is closed")
    if owner_id:
        H._members(db, user, [owner_id])
    if source not in H.SOURCES:
        source = "other"
    raw: list[tuple[str, bytes]] = []
    total = 0
    for f in files[: IMPORT_MAX_FILES + 5]:
        data = await f.read(IMPORT_MAX_MB * 1024 * 1024 + 1)
        total += len(data)
        if total > IMPORT_MAX_MB * 1024 * 1024:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, f"Upload up to {IMPORT_MAX_MB} MB at a time")
        raw.append((f.filename or "resume", data))
    items, results = AI.unpack_uploads(raw, IMPORT_MAX_FILES, IMPORT_MAX_MB)
    if not items and not results:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Pick at least one resume")
    texts = [AI.extract_text(data, Path(name).suffix) for name, data in items]

    def parse(i: int):
        try:
            return AI.parse_resume(user.org_id, job, texts[i], items[i][0], user.id)
        except NoCredits as e:
            return {"error": e.message}
        except AIError as e:
            return {"error": e.message, "fallback": True}

    with ThreadPoolExecutor(max_workers=4) as pool:
        parsed = list(pool.map(parse, range(len(items))))

    folder = Path(get_settings().upload_dir) / "resumes" / str(user.org_id)
    folder.mkdir(parents=True, exist_ok=True)
    for (name, data), text, p in zip(items, texts, parsed, strict=True):
        if "error" in p and not p.get("fallback"):
            results.append({"file": name, "status": "failed", "error": p["error"]})
            continue
        f = p.get("fields") or AI.basic_parse(text, name)
        email, phone = R.norm_email(f.get("email")), R.norm_phone(f.get("phone"))
        if email and ("@" not in email or "." not in email.split("@")[-1] or " " in email):
            email = None
        if phone and len(phone) < 8:
            phone = None
        if not email and not phone:
            results.append({"file": name, "status": "failed", "name": f.get("name") or None,
                            "error": "No email or phone number found in this resume" + ("" if text else " (it may be a scanned image)")})
            continue
        dupes = H._dupes(db, user.org_id, email, phone)
        c = next((x for x in dupes if email and x.email == email), None) or (dupes[0] if dupes else None)
        existing = c is not None
        ext = Path(name).suffix.lower()
        if c is None:
            c = Candidate(org_id=user.org_id, created_by_id=user.id, name=(f.get("name") or "Unknown")[:150], email=email, phone=phone,
                          location=(f.get("location") or None) and f["location"][:120], current_company=(f.get("current_company") or None) and f["current_company"][:150],
                          current_title=(f.get("current_title") or None) and f["current_title"][:150], experience_years=f.get("experience_years"),
                          skills=H.clean_tags(f.get("skills") or [])[:30], source=source, source_detail="Bulk resume import")
            db.add(c)
            db.flush()
        else:
            for k in ("location", "current_company", "current_title", "experience_years"):
                if getattr(c, k) in (None, "") and f.get(k) not in (None, ""):
                    setattr(c, k, f[k])
            if not c.skills and f.get("skills"):
                c.skills = H.clean_tags(f["skills"])[:30]
        if not c.resume_path:
            dest = folder / f"{uuid.uuid4().hex}{ext}"
            dest.write_bytes(data)
            c.resume_path, c.resume_name, c.resume_type = str(dest), name, H.RESUME_TYPES[ext]
            c.resume_text = text or None
        if db.scalar(select(JobApplication.id).where(JobApplication.job_id == job.id, JobApplication.candidate_id == c.id)):
            db.commit()
            results.append({"file": name, "status": "already", "name": c.name, "candidate_id": c.id})
            continue
        a = H._add_to_job(db, user, c, job, owner_id)
        H._log(db, a, user, "note", f"Imported from resume file {name}", outcome="import")
        if p.get("score"):
            AI._apply_score(a, p["score"])
            H._log(db, a, user, "note", f"AI score {a.ai_score}/100 · {AI.VERDICT_LABEL[a.ai_verdict]}: {p['score']['reason']}", outcome="ai_score")
        db.commit()
        results.append({"file": name, "status": "existing" if existing else "created", "name": c.name, "application_id": a.id,
                        "score": a.ai_score, "verdict": a.ai_verdict})
    background.add_task(AI.process_pending, user.org_id, 100)
    count = lambda k: sum(1 for r in results if r["status"] == k)  # noqa: E731
    return {"results": results, "created": count("created"), "existing": count("existing"), "already": count("already"), "failed": count("failed")}


# ================================================================ screening
class QuestionsOut(BaseModel):
    questions: list[str]


@router.post("/jobs/{job_id}/ai-questions")
def suggest_questions(job_id: int, db: DB, user: CurrentUser):
    """Five screening questions written from the job description (on top of the built-in salary / notice / city ones)."""
    R.require_recruiter(user)
    job = H._job_or_404(db, user, job_id)
    if get_llm() is None:
        qs = [f"Tell us about your hands-on experience with {s}." for s in (job.skills or [])[:4]]
        qs.append(f"Why are you interested in the {job.title} role?")
        return {"questions": qs[:5], "engine": "basic"}
    from app.ai.service import run_ai

    prompt = (f"<data>\n{AI.job_brief(job)}\n</data>\n\nWrite 5 short screening questions for applicants to this job. "
              "Do NOT ask about salary, notice period, current city or total experience (we already ask those). "
              "No personal questions (age, family, religion, health). Each question under 20 words.")
    r, _ = run_ai(AI.SYSTEM, prompt, AI.QuestionSet, user=user, action="screen_questions", ref=f"job:{job.id}")
    return {"questions": [q.strip()[:300] for q in r.questions if q.strip() and not AI._BIAS.search(q)][:6], "engine": "ai"}


class ScreenLinkIn(BaseModel):
    email: bool = True


@router.post("/applications/{aid}/screening-link")
def screening_link(aid: int, body: ScreenLinkIn, request: Request, db: DB, user: CurrentUser):
    a, level = H._app_or_404(db, user, aid)
    if level not in ("recruiter", "caller"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't do this for this candidate")
    if a.stage in CLOSED_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    first = not a.screen_key
    AI.ensure_screen_key(a)
    url = AI.screen_url(a, _base(request))
    a.screen_sent_at = utcnow()
    if first:
        H._log(db, a, user, "note", "Screening questions link created", outcome="screening_sent")
    mail = AI.email_candidate(db, user.org, a, "screening_invite", user=user, extra={"screening": {"url": url}}, outcome="screening_sent") if body.email else None
    c = a.candidate
    msg = f"Hi {c.name.split(' ')[0]}, thanks for applying for {a.job.title} at {user.org.name}. Please answer a few quick questions (2 min): {url}"
    wa = f"https://wa.me/{'91' + c.phone if c.phone and len(c.phone) == 10 else (c.phone or '')}?text={quote(msg)}" if c.phone else None
    db.commit()
    return {"url": url, "email": mail, "whatsapp": wa, "message": msg}


def _by_screen_key(db, key: str) -> JobApplication:
    a = db.scalar(select(JobApplication).where(JobApplication.screen_key == key)) if key and len(key) >= 20 else None
    if not a:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This link isn't valid any more")
    return a


@public_router.get("/{key}")
def screen_page(key: str, request: Request, db: DB):
    _limit(request, "screen", 60, 600)
    a = _by_screen_key(db, key)
    org = db.get(Organization, a.org_id)
    return {"company": org.name, "job": a.job.title, "location": a.job.location, "first_name": a.candidate.name.split(" ")[0],
            "questions": AI.questions_for(a.job), "done": a.screen_done_at is not None, "closed": a.stage in CLOSED_STAGES}


class ScreenIn(BaseModel):
    answers: dict[str, str] = Field(default_factory=dict)
    website: str | None = None  # honeypot

    @field_validator("answers")
    @classmethod
    def _size(cls, v):
        if len(v) > 20:
            raise ValueError("Too many answers")
        return {k[:20]: (x or "")[:1000] for k, x in v.items()}


@public_router.post("/{key}")
def screen_submit(key: str, body: ScreenIn, request: Request, db: DB):
    _limit(request, "screen_post", 10, 600)
    a = _by_screen_key(db, key)
    if body.website:
        return {"ok": True}
    if a.stage in CLOSED_STAGES:
        raise HTTPException(status.HTTP_409_CONFLICT, "This application is closed")
    if a.screen_done_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "You've already answered. Thank you!")
    qs = AI.questions_for(a.job)
    missing = [q["text"] for q in qs if q["id"] in ("expected_ctc", "notice_days", "experience") and not (body.answers.get(q["id"]) or "").strip()]
    if missing:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Please answer: {missing[0]}")
    AI.save_screening(db, a, body.answers)
    db.commit()
    return {"ok": True}


# ================================================================ AI dashboard
@router.get("/ai/dashboard")
def dashboard(db: DB, user: CurrentUser, days: int = 30):
    R.require_recruiter(user)
    days = max(1, min(days, 365))
    org_id = user.org_id
    now = utcnow()
    lo = now - timedelta(days=days)
    s = R.settings_for(user.org)
    base = select(func.count()).select_from(JobApplication).where(JobApplication.org_id == org_id)

    def acts(outcome: str) -> int:
        return db.scalar(select(func.count()).select_from(RecruitActivity).where(
            RecruitActivity.org_id == org_id, RecruitActivity.outcome == outcome, RecruitActivity.created_at >= lo)) or 0

    scored = acts("ai_score")
    screened = db.scalar(base.where(JobApplication.screen_done_at >= lo)) or 0
    reminders, noshow, imported = acts("reminder"), acts("noshow"), acts("import")
    minutes = scored * s.minutes_per_resume + screened * s.minutes_per_screen_call + reminders * 3 + noshow * 5 + imported * 3
    open_apps = db.execute(select(JobApplication.ai_score).where(JobApplication.org_id == org_id, JobApplication.stage.in_(OPEN_STAGES))).scalars().all()
    buckets = {"strong": 0, "good": 0, "maybe": 0, "weak": 0, "unscored": 0}
    for sc in open_apps:
        buckets["unscored" if sc is None else "strong" if sc >= 80 else "good" if sc >= 60 else "maybe" if sc >= 40 else "weak"] += 1
    top = db.execute(select(JobApplication, Candidate.name, JobOpening.title).join(Candidate, Candidate.id == JobApplication.candidate_id)
                     .join(JobOpening, JobOpening.id == JobApplication.job_id)
                     .where(JobApplication.org_id == org_id, JobApplication.stage.in_(("new", "screening", "shortlisted")), JobApplication.ai_score.is_not(None))
                     .order_by(JobApplication.ai_score.desc(), JobApplication.id).limit(8)).all()
    spend = db.scalar(select(func.coalesce(func.sum(AiUsage.charged), 0)).where(
        AiUsage.org_id == org_id, AiUsage.action.in_(AI_ACTIONS), AiUsage.created_at >= lo)) or 0
    upcoming = db.scalar(select(func.count()).select_from(Interview).where(
        Interview.org_id == org_id, Interview.status == "scheduled", Interview.starts_at > now, Interview.starts_at <= now + timedelta(hours=24))) or 0
    return {
        "days": days, "ai_ready": get_llm() is not None,
        "resumes_scored": scored, "screenings_done": screened, "reminders_sent": reminders, "noshow_followups": noshow, "imported": imported,
        "hours_saved": round(minutes / 60, 1), "ai_spend": round(float(spend), 2),
        "waiting_for_ai": db.scalar(base.where(JobApplication.ai_status == "pending", JobApplication.stage.in_(OPEN_STAGES))) or 0,
        "screening_waiting": db.scalar(base.where(JobApplication.screen_sent_at.is_not(None), JobApplication.screen_done_at.is_(None),
                                                  JobApplication.stage.in_(OPEN_STAGES))) or 0,
        "interviews_next_24h": upcoming, "buckets": buckets,
        "top": [{"id": a.id, "name": n, "job": t, "score": a.ai_score, "verdict": a.ai_verdict, "stage": a.stage,
                 "screen_score": a.screen_score} for a, n, t in top],
        "settings": {"minutes_per_resume": s.minutes_per_resume, "minutes_per_screen_call": s.minutes_per_screen_call,
                     "ai_reminders": s.ai_reminders, "ai_noshow_followup": s.ai_noshow_followup},
    }


# ================================================================ agency mode: clients
class ClientIn(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    contact_name: str | None = Field(None, max_length=150)
    email: str | None = Field(None, max_length=255)
    phone: str | None = Field(None, max_length=30)
    fee_percent: float | None = Field(None, ge=0, le=100)
    notes: str | None = Field(None, max_length=3000)
    active: bool = True

    @field_validator("email")
    @classmethod
    def _email(cls, v):
        v = R.norm_email(v)
        if v and ("@" not in v or "." not in v.split("@")[-1]):
            raise ValueError("Check the email address")
        return v

    @field_validator("phone")
    @classmethod
    def _phone(cls, v):
        return R.norm_phone(v)


def _client_or_404(db, user, cid: int) -> RecruitClient:
    cl = db.get(RecruitClient, cid)
    if not cl or cl.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Client not found")
    return cl


@router.get("/clients")
def list_clients(db: DB, user: CurrentUser):
    R.require_recruiter(user)
    rows = db.scalars(select(RecruitClient).where(RecruitClient.org_id == user.org_id).order_by(RecruitClient.active.desc(), RecruitClient.name)).all()
    jobs: dict[int, dict] = {}
    for cid, st, n in db.execute(select(JobOpening.client_id, JobOpening.status, func.count()).where(
            JobOpening.org_id == user.org_id, JobOpening.client_id.is_not(None)).group_by(JobOpening.client_id, JobOpening.status)):
        d = jobs.setdefault(cid, {"jobs": 0, "open_jobs": 0})
        d["jobs"] += n
        d["open_jobs"] += n if st == "open" else 0
    placed: dict[int, dict] = {}
    for cid, ctc in db.execute(select(JobOpening.client_id, Candidate.expected_ctc).join(JobApplication, JobApplication.job_id == JobOpening.id)
                               .join(Candidate, Candidate.id == JobApplication.candidate_id)
                               .where(JobOpening.org_id == user.org_id, JobOpening.client_id.is_not(None), JobApplication.stage == "hired")):
        d = placed.setdefault(cid, {"placements": 0, "ctc": 0.0})
        d["placements"] += 1
        d["ctc"] += ctc or 0
    active = dict(db.execute(select(JobOpening.client_id, func.count()).join(JobApplication, JobApplication.job_id == JobOpening.id)
                             .where(JobOpening.org_id == user.org_id, JobOpening.client_id.is_not(None), JobApplication.stage.in_(OPEN_STAGES))
                             .group_by(JobOpening.client_id)).all())
    out = []
    for cl in rows:
        p = placed.get(cl.id, {"placements": 0, "ctc": 0.0})
        out.append({"id": cl.id, "name": cl.name, "contact_name": cl.contact_name, "email": cl.email, "phone": cl.phone, "fee_percent": cl.fee_percent,
                    "notes": cl.notes, "active": cl.active, **jobs.get(cl.id, {"jobs": 0, "open_jobs": 0}), "in_pipeline": active.get(cl.id, 0),
                    "placements": p["placements"], "fees": round(p["ctc"] * (cl.fee_percent or 0) / 100) if cl.fee_percent else None})
    return out


@router.post("/clients", status_code=201)
def create_client(body: ClientIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    cl = RecruitClient(org_id=user.org_id, **body.model_dump())
    db.add(cl)
    db.commit()
    return {"id": cl.id}


@router.put("/clients/{cid}")
def update_client(cid: int, body: ClientIn, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    cl = _client_or_404(db, user, cid)
    for k, v in body.model_dump().items():
        setattr(cl, k, v)
    db.commit()
    return {"id": cl.id}


@router.delete("/clients/{cid}", status_code=204)
def delete_client(cid: int, db: DB, user: CurrentUser):
    R.require_recruiter(user)
    cl = _client_or_404(db, user, cid)
    if db.scalar(select(func.count()).select_from(JobOpening).where(JobOpening.client_id == cl.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, "This client has jobs. Mark it inactive instead.")
    db.delete(cl)
    db.commit()
