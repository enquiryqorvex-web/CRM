"""Hiring rules: who may do what, the Smart Slot Finder, clash checks, calendar invites and candidate/interviewer emails.

Smart Slot Finder: for the chosen interviewers it walks the next working days in the company's time zone and offers
start times inside working hours where every interviewer is free. "Busy" means: a weekly off or holiday that applies to
them, a leave (approved or still pending; work-from-home doesn't count), a permission window, or another scheduled
interview (with a buffer either side). The candidate's own other interviews are avoided too.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import hr as HR
from app.core.database import utcnow
from app.models import LeaveRequest, LeaveStatus, Organization, Role, User
from app.recruit_models import Interview, InterviewPanel, JobApplication
from app.services import org_tz

log = logging.getLogger("qorvex.recruit")

DEFAULT_CRITERIA = ["Skills for the role", "Communication", "Problem solving", "Attitude & team fit"]


class RecruitSettings(BaseModel):
    recruiter_ids: list[int] = Field(default_factory=list)  # besides managers/admins
    criteria: list[str] = Field(default_factory=lambda: list(DEFAULT_CRITERIA), max_length=8)
    slot_step_min: int = Field(30, ge=15, le=120)
    buffer_min: int = Field(15, ge=0, le=60)  # gap kept free before/after an interviewer's other interviews
    email_candidate: bool = True  # send invites/updates to the candidate by default
    email_panel: bool = True
    # AI Recruitment
    ai_reminders: bool = True  # email candidates 24 h and 2 h before their interview
    ai_noshow_followup: bool = True  # missed interview: email a pick-a-new-time link (once)
    agency_mode: bool = False  # hiring for client companies (staffing / placement agency)
    minutes_per_resume: int = Field(6, ge=1, le=60)  # for the "time saved" estimate
    minutes_per_screen_call: int = Field(10, ge=1, le=60)


def settings_for(org: Organization) -> RecruitSettings:
    raw = dict(org.recruit_settings or {})
    s = RecruitSettings(**raw)
    s.criteria = [c.strip()[:40] for c in s.criteria if c and c.strip()] or list(DEFAULT_CRITERIA)
    return s


# ---------------------------------------------------------------- permissions
def is_recruiter(user: User) -> bool:
    return user.role in (Role.admin, Role.manager) or user.id in settings_for(user.org).recruiter_ids


def require_recruiter(user: User) -> None:
    if not is_recruiter(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only recruiters can do this")


def on_panel(db: Session, user: User, app: JobApplication) -> bool:
    return db.scalar(select(InterviewPanel.id).join(Interview, Interview.id == InterviewPanel.interview_id)
                     .where(Interview.application_id == app.id, InterviewPanel.user_id == user.id).limit(1)) is not None


def access(db: Session, user: User, app: JobApplication) -> str:
    """'recruiter' (everything), 'caller' (owns it: calls, notes, early stages), 'panel' (sees it, scorecards) or ''."""
    if app.org_id != user.org_id:
        return ""
    if is_recruiter(user):
        return "recruiter"
    if app.owner_id == user.id:
        return "caller"
    return "panel" if on_panel(db, user, app) else ""


# ---------------------------------------------------------------- phone / email
def norm_phone(raw: str | None) -> str | None:
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return None
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits[-15:]


def norm_email(raw: str | None) -> str | None:
    e = (raw or "").strip().lower()
    return e or None


# ---------------------------------------------------------------- busy time
@dataclass
class Busy:
    start: datetime
    end: datetime
    reason: str


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def busy_map(db: Session, org: Organization, users: list[User], day_from: date, day_to: date, *, exclude_interview: int | None = None,
             candidate_id: int | None = None) -> dict[int, list[Busy]]:
    """Busy windows per user id (and per candidate under key -1) between two local dates, inclusive."""
    tz = org_tz(org.timezone)
    hs = HR.settings_for(org)
    buf = timedelta(minutes=settings_for(org).buffer_min)
    lo = datetime.combine(day_from, datetime.min.time(), tz)
    hi = datetime.combine(day_to + timedelta(days=1), datetime.min.time(), tz)
    out: dict[int, list[Busy]] = {u.id: [] for u in users}

    def whole_day(uid: int, d: date, why: str):
        out[uid].append(Busy(datetime.combine(d, datetime.min.time(), tz), datetime.combine(d + timedelta(days=1), datetime.min.time(), tz), why))

    for u in users:
        hol = HR.holiday_map(hs, u)
        d = day_from
        while d <= day_to:
            if d in hol:
                whole_day(u.id, d, f"Holiday: {hol[d]}")
            elif d.weekday() in (hs.get("weekly_off") or []):
                whole_day(u.id, d, "Weekly off")
            d += timedelta(days=1)

    ids = [u.id for u in users]
    if ids:
        for lv in db.scalars(select(LeaveRequest).where(
                LeaveRequest.user_id.in_(ids), LeaveRequest.status.in_((LeaveStatus.approved, LeaveStatus.pending)),
                LeaveRequest.start_date <= day_to, LeaveRequest.end_date >= day_from, LeaveRequest.leave_type != "wfh")):
            pending = " (pending)" if lv.status == LeaveStatus.pending else ""
            if lv.leave_type == "permission" and lv.from_time and lv.to_time:
                out[lv.user_id].append(Busy(HR.local_at(lv.start_date, lv.from_time, tz), HR.local_at(lv.start_date, lv.to_time, tz),
                                            f"Permission {lv.from_time}–{lv.to_time}{pending}"))
                continue
            d = max(lv.start_date, day_from)
            while d <= min(lv.end_date, day_to):
                whole_day(lv.user_id, d, f"{'Half-day leave' if lv.half_day else 'On leave'}{pending}")
                d += timedelta(days=1)

        q = (select(InterviewPanel.user_id, Interview).join(Interview, Interview.id == InterviewPanel.interview_id)
             .where(InterviewPanel.user_id.in_(ids), Interview.status == "scheduled", Interview.starts_at < hi + buf,
                    Interview.starts_at > lo - timedelta(hours=10)))
        if exclude_interview:
            q = q.where(Interview.id != exclude_interview)
        for uid, iv in db.execute(q):
            s = _aware(iv.starts_at)
            out[uid].append(Busy(s - buf, s + timedelta(minutes=iv.duration_min) + buf, f"Another interview at {s.astimezone(tz):%I:%M %p}"))

    if candidate_id:
        out[-1] = []
        q = (select(Interview).join(JobApplication, JobApplication.id == Interview.application_id)
             .where(JobApplication.candidate_id == candidate_id, Interview.status == "scheduled", Interview.starts_at < hi,
                    Interview.starts_at > lo - timedelta(hours=10)))
        if exclude_interview:
            q = q.where(Interview.id != exclude_interview)
        for iv in db.scalars(q):
            s = _aware(iv.starts_at)
            out[-1].append(Busy(s, s + timedelta(minutes=iv.duration_min), "Candidate has another interview"))
    return out


def clashes(db: Session, org: Organization, users: list[User], start: datetime, minutes: int, *, exclude_interview: int | None = None,
            candidate_id: int | None = None) -> list[dict]:
    """Who can't make [start, start+minutes) and why. Also flags times outside working hours."""
    tz = org_tz(org.timezone)
    start = _aware(start)
    end = start + timedelta(minutes=minutes)
    d0, d1 = start.astimezone(tz).date(), end.astimezone(tz).date()
    bm = busy_map(db, org, users, d0, d1, exclude_interview=exclude_interview, candidate_id=candidate_id)
    names = {u.id: u.name for u in users}
    names[-1] = "Candidate"
    out = []
    for uid, items in bm.items():
        hit = next((b for b in items if b.start < end and b.end > start), None)
        if hit:
            out.append({"user_id": None if uid == -1 else uid, "name": names[uid], "reason": hit.reason})
    hs = HR.settings_for(org)
    ls = start.astimezone(tz)
    ws, we = HR.local_at(ls.date(), hs["work_start"], tz), HR.local_at(ls.date(), hs["work_end"], tz)
    if not out and (start < ws or end > we):
        out.append({"user_id": None, "name": "Working hours", "reason": f"Outside working hours ({hs['work_start']}–{hs['work_end']})"})
    return out


def find_slots(db: Session, org: Organization, users: list[User], minutes: int, *, start_day: date | None = None, days: int = 5,
               candidate_id: int | None = None, exclude_interview: int | None = None, per_day: int = 8, now: datetime | None = None) -> dict:
    """Free start times over the next `days` company working days where every interviewer (and the candidate) is free."""
    tz = org_tz(org.timezone)
    hs = HR.settings_for(org)
    rs = settings_for(org)
    now = (now or utcnow()).astimezone(tz)
    earliest = now + timedelta(minutes=30)
    d = max(start_day or now.date(), now.date())
    org_hol = HR.holiday_map(hs)
    span: list[date] = []
    while len(span) < days and (d - now.date()).days < 45:
        if HR.is_working_day(d, hs, org_hol):
            span.append(d)
        d += timedelta(days=1)
    if not span:
        return {"days": [], "timezone": str(tz), "busy": []}
    bm = busy_map(db, org, users, span[0], span[-1], exclude_interview=exclude_interview, candidate_id=candidate_id)
    every = [b for items in bm.values() for b in items]
    step, dur = timedelta(minutes=rs.slot_step_min), timedelta(minutes=minutes)
    out_days = []
    for day in span:
        t, end_of_day = HR.local_at(day, hs["work_start"], tz), HR.local_at(day, hs["work_end"], tz)
        slots, total = [], 0
        while t + dur <= end_of_day:
            if t >= earliest and not any(b.start < t + dur and b.end > t for b in every):
                total += 1
                if len(slots) < per_day:
                    slots.append({"start": t.astimezone(UTC).isoformat(), "label": f"{t:%I:%M %p}".lstrip("0")})
            t += step
        blocked = sorted({f"{next(u.name for u in users if u.id == uid)}: {b.reason}" for uid, items in bm.items() if uid != -1
                          for b in items if b.end - b.start >= timedelta(hours=20) and b.start.astimezone(tz).date() == day})
        out_days.append({"date": day.isoformat(), "label": f"{day:%a, %d %b}", "slots": slots, "more": total - len(slots), "blocked": blocked})
    return {"days": out_days, "timezone": str(tz), "work_start": hs["work_start"], "work_end": hs["work_end"]}


# ---------------------------------------------------------------- calendar invite
def _ics_text(v: str) -> str:
    return (v or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r", "").replace("\n", "\\n")


def ics(iv: Interview, org: Organization, title: str, description: str, *, organizer: str, attendees: list[tuple[str, str]],
        cancel: bool = False) -> bytes:
    """An iCalendar invite (REQUEST) or cancellation (CANCEL). Same UID for every update so calendars replace it."""
    fmt = "%Y%m%dT%H%M%SZ"
    s = _aware(iv.starts_at).astimezone(UTC)
    e = s + timedelta(minutes=iv.duration_min)
    lines = [
        "BEGIN:VCALENDAR", "PRODID:-//Qorvex//Hiring//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", f"METHOD:{'CANCEL' if cancel else 'REQUEST'}",
        "BEGIN:VEVENT", f"UID:interview-{iv.id}-{org.id}@qorvex", f"SEQUENCE:{iv.sequence}", f"DTSTAMP:{utcnow().astimezone(UTC):{fmt}}",
        f"DTSTART:{s:{fmt}}", f"DTEND:{e:{fmt}}", f"SUMMARY:{_ics_text(title)}", f"DESCRIPTION:{_ics_text(description)}",
        f"LOCATION:{_ics_text(iv.location or '')}", f"ORGANIZER;CN={_ics_text(org.name)}:mailto:{organizer}",
    ]
    lines += [f"ATTENDEE;CN={_ics_text(n)};ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:{m}" for n, m in attendees if m]
    lines += [f"STATUS:{'CANCELLED' if cancel else 'CONFIRMED'}", "END:VEVENT", "END:VCALENDAR"]
    return ("\r\n".join(lines) + "\r\n").encode()


MODE_LABEL = {"in_person": "In person", "video": "Video call", "phone": "Phone call"}


def when_text(iv: Interview, org: Organization) -> str:
    t = _aware(iv.starts_at).astimezone(org_tz(org.timezone))
    return f"{t:%A, %d %B %Y at %I:%M %p} ({iv.duration_min} min)"
