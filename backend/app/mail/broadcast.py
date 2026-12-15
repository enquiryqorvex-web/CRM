"""Email broadcasts: one message, personalised for each lead (or a pasted list), sent in the background.

Safety built in:
- Every email carries an unsubscribe link (and the one-click List-Unsubscribe header Gmail / Yahoo ask for).
  Unsubscribed addresses go on the company's suppression list and are skipped in every later broadcast.
- Sending is paced (EMAIL_BROADCAST_PER_MINUTE) and capped per rolling 24 hours (the company's daily limit, sized
  for Gmail's quota). When the cap is reached the broadcast waits and carries on by itself when room frees up.
- Recipients are frozen at launch, so a broadcast never emails the same address twice, even after a restart.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal, utcnow
from app.mail.service import EMAIL_RE, EmailError, build_context, send_email, smtp_config
from app.mail_models import EmailCampaign, EmailRecipient, EmailSuppression
from app.models import Lead, Organization, User

log = logging.getLogger("qorvex.broadcast")

DEFAULT_LIMIT = {"google": 400, "smtp": 300}  # leaves room under Gmail's ~500/day for everyday email
MAX_LIMIT = 10000
MAX_RECIPIENTS = 20000
WINDOW = timedelta(hours=24)


def norm(email: str | None) -> str:
    return (email or "").strip().lower()


# ---------------------------------------------------------------- limits
def provider(org: Organization) -> str:
    return "google" if (org.email_settings or {}).get("provider") == "google" else "smtp"


def daily_limit(org: Organization) -> int:
    s = org.email_settings or {}
    v = s.get("broadcast_daily_limit")
    return int(v) if isinstance(v, int) and v > 0 else DEFAULT_LIMIT[provider(org)]


def sent_window(db: Session, org_id: int, now: datetime | None = None) -> tuple[int, datetime | None]:
    """Broadcast emails sent in the last 24 hours, and when the oldest of them leaves the window."""
    since = (now or utcnow()) - WINDOW
    q = (select(func.count(), func.min(EmailRecipient.sent_at)).join(EmailCampaign, EmailCampaign.id == EmailRecipient.campaign_id)
         .where(EmailCampaign.org_id == org_id, EmailRecipient.status == "sent", EmailRecipient.sent_at > since))
    n, oldest = db.execute(q).one()
    return int(n or 0), (oldest + WINDOW if oldest else None)


# ---------------------------------------------------------------- audience
@dataclass
class Target:
    email: str
    name: str | None
    lead: Lead | None = None
    extra: dict = field(default_factory=dict)


def audience_leads(db: Session, org_id: int, aud: dict):
    q = select(Lead).where(Lead.org_id == org_id)
    if aud.get("lead_ids"):
        q = q.where(Lead.id.in_(aud["lead_ids"]))
    if aud.get("stages"):
        q = q.where(Lead.stage.in_(aud["stages"]))
    if aud.get("sources"):
        q = q.where(Lead.source.in_(aud["sources"]))
    if aud.get("owner_ids"):
        q = q.where(Lead.owner_id.in_(aud["owner_ids"]))
    if aud.get("cities"):
        q = q.where(or_(*[Lead.city.ilike(c) for c in aud["cities"]]))
    return db.scalars(q.order_by(Lead.id)).all()


def summarize(db: Session, org_id: int, aud: dict) -> dict:
    """Who would get this broadcast, and who is left out and why."""
    raw: list[Target] = []
    no_email = 0
    if aud.get("mode") == "contacts":
        rows = aud.get("contacts") or []
        emails = {norm(r.get("email")) for r in rows if norm(r.get("email"))}
        known: dict[str, Lead] = {}
        if emails:
            for lead in db.scalars(select(Lead).where(Lead.org_id == org_id, func.lower(Lead.email).in_(emails))):
                known.setdefault(norm(lead.email), lead)
        for r in rows:
            e = norm(r.get("email"))
            if not e:
                no_email += 1
                continue
            lead = known.get(e)
            name = (r.get("name") or "").strip() or (lead.name if lead else None)
            raw.append(Target(e, name, lead, {k: str(v) for k, v in (r.get("extra") or {}).items()}))
    else:
        for lead in audience_leads(db, org_id, aud):
            e = norm(lead.email)
            if not e:
                no_email += 1
                continue
            raw.append(Target(e, lead.name, lead))

    suppressed_set = set(db.scalars(select(EmailSuppression.email).where(EmailSuppression.org_id == org_id)))
    seen: set[str] = set()
    ok: list[Target] = []
    invalid = duplicate = suppressed = 0
    for t in raw:
        if not EMAIL_RE.match(t.email):
            invalid += 1
        elif t.email in seen:
            duplicate += 1
        elif t.email in suppressed_set:
            suppressed += 1
        else:
            seen.add(t.email)
            ok.append(t)
    return {"targets": ok, "count": len(ok), "no_email": no_email, "invalid": invalid, "duplicate": duplicate, "suppressed": suppressed}


def context_for(db: Session, org: Organization, t: Target, sender: User | None) -> dict:
    ctx = build_context(db, org, t.lead, sender)
    if not t.lead:
        name = t.name or ""
        ctx["lead"] = {"name": name, "first_name": name.split(" ")[0] if name else "", "email": t.email, "phone": "", "company": "",
                       "city": "", "requirement": "", "budget": "", "custom": {}}
    if t.extra:
        ctx["lead"] = {**ctx["lead"], **{k: v for k, v in t.extra.items() if re.fullmatch(r"[a-z_][a-z0-9_]*", k)}}
        ctx["lead"]["custom"] = {**(ctx["lead"].get("custom") or {}), **t.extra}
    if not ctx["lead"].get("first_name"):
        ctx["lead"]["first_name"] = "there"  # "Hi there," instead of "Hi ,"
    return ctx


# ---------------------------------------------------------------- signed links
def _sig(kind: str, rid: int) -> str:
    key = get_settings().jwt_secret.encode()
    return hmac.new(key, f"email-{kind}:{rid}".encode(), hashlib.sha256).hexdigest()[:24]


def make_token(kind: str, rid: int) -> str:
    return f"{rid}-{_sig(kind, rid)}"


def read_token(kind: str, token: str) -> int | None:
    m = re.fullmatch(r"(\d{1,12})-([0-9a-f]{24})", token or "")
    if not m or not hmac.compare_digest(m.group(2), _sig(kind, int(m.group(1)))):
        return None
    return int(m.group(1))


def links(camp: EmailCampaign, rid: int) -> tuple[str, str | None]:
    base = (camp.base_url or get_settings().public_api_url or "").rstrip("/")
    unsub = f"{base}/api/public/email/unsubscribe/{make_token('u', rid)}"
    pixel = f"{base}/api/public/email/open/{make_token('o', rid)}.gif" if camp.track_opens else None
    return unsub, pixel


def suppress(db: Session, org_id: int, email: str, reason: str, campaign_id: int | None = None, user_id: int | None = None) -> bool:
    email = norm(email)
    if db.scalar(select(EmailSuppression.id).where(EmailSuppression.org_id == org_id, EmailSuppression.email == email)):
        return False
    db.add(EmailSuppression(org_id=org_id, email=email, reason=reason, campaign_id=campaign_id, created_by_id=user_id))
    return True


# ---------------------------------------------------------------- launch & send
def launch(db: Session, camp: EmailCampaign, when: datetime | None, base_url: str) -> int:
    s = summarize(db, camp.org_id, camp.audience or {})
    for t in s["targets"]:
        db.add(EmailRecipient(campaign_id=camp.id, lead_id=t.lead.id if t.lead else None, email=t.email, name=t.name, extra=t.extra or None))
    camp.base_url = base_url.rstrip("/")
    camp.scheduled_at = when
    camp.status = "scheduled" if when and when > utcnow() else "running"
    camp.started_at = utcnow() if camp.status == "running" else None
    camp.note = camp.waiting_until = None
    camp.updated_at = utcnow()
    db.commit()
    return s["count"]


_lock = threading.Lock()
# Problems that would make every following email fail too: stop and wait instead of burning through the list.
_STOPPERS = ("isn't set up", "connect google again", "sending limit", "refused the username", "refused the sign-in", "isn't set up on this server")


def process_campaign(campaign_id: int, *, sleep: bool = True, max_seconds: float = 600) -> None:
    """Send pending emails for one running broadcast, paced and capped. Safe to call repeatedly."""
    if not _lock.acquire(blocking=False):
        return  # another pass is already sending
    try:
        _process(campaign_id, sleep=sleep, max_seconds=max_seconds)
    finally:
        _lock.release()


def _pause(db: Session, camp: EmailCampaign, until: datetime, note: str) -> None:
    camp.waiting_until, camp.note = until, note
    db.commit()


def _process(campaign_id: int, *, sleep: bool, max_seconds: float) -> None:
    started = time.monotonic()
    with SessionLocal() as db:
        camp = db.get(EmailCampaign, campaign_id)
        if not camp or camp.status != "running":
            return
        org = db.get(Organization, camp.org_id)
        sender = db.get(User, camp.created_by_id) if camp.created_by_id else None
        gap = 60 / max(1, get_settings().email_broadcast_per_minute) if sleep else 0
        failures_in_row = 0
        while True:
            db.refresh(camp)
            if camp.status != "running":
                return  # cancelled mid-way
            if camp.waiting_until and camp.waiting_until > utcnow():
                return
            r = db.scalar(select(EmailRecipient).where(EmailRecipient.campaign_id == camp.id, EmailRecipient.status == "pending")
                          .order_by(EmailRecipient.id).limit(1))
            if not r:
                camp.status, camp.finished_at, camp.note, camp.waiting_until = "done", utcnow(), None, None
                db.commit()
                return
            if not smtp_config(org):
                return _pause(db, camp, utcnow() + timedelta(minutes=15), "Email isn't connected. It will carry on once a mailbox is connected.")
            n, frees_at = sent_window(db, org.id)
            limit = daily_limit(org)
            if n >= limit:
                return _pause(db, camp, frees_at or utcnow() + timedelta(hours=1),
                              f"Daily limit of {limit} broadcast emails reached. It carries on by itself as the 24-hour window frees up.")
            if time.monotonic() - started > max_seconds:
                return  # let other broadcasts have a turn; the worker comes back
            if db.scalar(select(EmailSuppression.id).where(EmailSuppression.org_id == org.id, EmailSuppression.email == r.email)):
                r.status, r.error = "skipped", "Unsubscribed"
                db.commit()
                continue
            lead = db.get(Lead, r.lead_id) if r.lead_id else None
            unsub, pixel = links(camp, r.id)
            try:
                send_email(db, org, to=r.email, subject=camp.subject, body=camp.body,
                           ctx=context_for(db, org, Target(r.email, r.name, lead, r.extra or {}), sender),
                           lead=lead, sender=sender, template_key=camp.template_key or "broadcast", related=("broadcast", camp.id),
                           unsubscribe_url=unsub, unsubscribe_post=True, pixel_url=pixel,
                           activity_text=f"Broadcast “{camp.name}” emailed to {r.email}")
                r.status, r.sent_at, r.error = "sent", utcnow(), None
                failures_in_row = 0
                camp.note = None
            except EmailError as e:
                msg = str(e)
                if any(k in msg.lower() for k in _STOPPERS):
                    db.rollback()
                    db.refresh(camp)
                    wait = timedelta(hours=1) if "limit" in msg.lower() else timedelta(minutes=15)
                    return _pause(db, camp, utcnow() + wait, f"Paused: {msg[:250]}")
                r.status, r.error, r.sent_at = "failed", msg[:300], utcnow()
                failures_in_row += 1
            db.commit()
            if failures_in_row >= 5:
                return _pause(db, camp, utcnow() + timedelta(minutes=15), f"5 emails in a row failed. Last error: {r.error}")
            if gap:
                time.sleep(gap)


def process_due() -> None:
    """Start scheduled broadcasts that are due, and continue running ones (after a pause or a restart)."""
    with SessionLocal() as db:
        now = utcnow()
        for c in db.scalars(select(EmailCampaign).where(EmailCampaign.status == "scheduled", EmailCampaign.scheduled_at <= now)):
            c.status, c.started_at = "running", now
        db.commit()
        ids = list(db.scalars(select(EmailCampaign.id).where(EmailCampaign.status == "running").order_by(EmailCampaign.id)))
    for cid in ids:
        try:
            process_campaign(cid)
        except Exception:  # keep the worker alive
            log.exception("email broadcast %s failed", cid)


def start_worker(stop: threading.Event) -> threading.Thread:
    def loop():
        while not stop.wait(get_settings().email_worker_idle_seconds):
            try:
                process_due()
            except Exception:
                log.exception("email broadcast worker")

    t = threading.Thread(target=loop, name="email-broadcasts", daemon=True)
    t.start()
    return t


def stats(db: Session, camp_ids: list[int]) -> dict[int, dict]:
    out = {cid: {"total": 0, "pending": 0, "sent": 0, "failed": 0, "skipped": 0, "opened": 0, "unsubscribed": 0} for cid in camp_ids}
    if not camp_ids:
        return out
    for cid, st, n in db.execute(select(EmailRecipient.campaign_id, EmailRecipient.status, func.count())
                                 .where(EmailRecipient.campaign_id.in_(camp_ids)).group_by(EmailRecipient.campaign_id, EmailRecipient.status)):
        out[cid][st] = n
        out[cid]["total"] += n
    for cid, o, u in db.execute(select(EmailRecipient.campaign_id, func.count(EmailRecipient.opened_at), func.count(EmailRecipient.unsubscribed_at))
                                .where(EmailRecipient.campaign_id.in_(camp_ids)).group_by(EmailRecipient.campaign_id)):
        out[cid]["opened"], out[cid]["unsubscribed"] = o, u
    return out
