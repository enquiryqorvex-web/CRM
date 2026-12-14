"""Customer Relationship Health Passport: a 0-100 score per customer from things that actually happened.

Metrics (each 0-100, each can be switched off or re-weighted per company):
- followups: follow-up tasks done on time (late = half credit, missed = none)
- response:  the customer picks up our calls / replies on WhatsApp
- payments:  invoices paid by the due date (late or overdue lose points by days)
- support:   their tickets resolved within the promised time, plus their star rating

A metric with no data is left out, never counted as zero, so a quiet customer isn't marked unhappy. No metric
looks at "days since last contact" for the same reason. If nothing has data, the score is None (not enough data).
Bands: 80-100 healthy, 50-79 needs attention, 0-49 at risk (thresholds configurable). Rules + SQL only.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.database import utcnow
from app.invoice_models import Invoice
from app.models import Activity, ActivityType, HealthSnapshot, Lead, Organization, Task
from app.ticket_models import Ticket
from app.wa_models import WaConversation, WaMessage

METRICS = ("followups", "response", "payments", "support")
LABEL = {"followups": "Follow-ups kept", "response": "Customer responds", "payments": "Pays on time", "support": "Issues resolved"}


class MetricCfg(BaseModel):
    enabled: bool = True
    weight: int = Field(25, ge=0, le=100)


def _m(w: int) -> MetricCfg:
    return MetricCfg(weight=w)


class HealthSettings(BaseModel):
    window_days: int = Field(90, ge=14, le=365)  # follow-ups, response, support look back this far
    payment_days: int = Field(365, ge=30, le=1095)  # invoices look back this far
    healthy_from: int = Field(80, ge=1, le=100)
    attention_from: int = Field(50, ge=0, le=99)
    metrics: dict[str, MetricCfg] = Field(default_factory=lambda: {"followups": _m(30), "response": _m(30), "payments": _m(25), "support": _m(15)})


def settings_for(org: Organization) -> HealthSettings:
    s = HealthSettings(**(org.health_settings or {}))
    for k, w in (("followups", 30), ("response", 30), ("payments", 25), ("support", 15)):
        s.metrics.setdefault(k, _m(w))
    s.metrics = {k: s.metrics[k] for k in METRICS}
    if s.attention_from >= s.healthy_from:
        s.attention_from = max(0, s.healthy_from - 1)
    return s


def band(score: int | None, s: HealthSettings) -> str:
    if score is None:
        return "no_data"
    return "healthy" if score >= s.healthy_from else "attention" if score >= s.attention_from else "at_risk"


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


# ---------------------------------------------------------------- the four metrics, for many leads at once
def _followups(db, ids, since, now) -> dict[int, dict]:
    rows = db.scalars(select(Task).where(Task.lead_id.in_(ids), Task.due_at >= since, Task.due_at <= now)).all()
    by: dict[int, list[Task]] = defaultdict(list)
    for t in rows:
        by[t.lead_id].append(t)
    out = {}
    for lid, ts in by.items():
        on_time = sum(1 for t in ts if t.done and t.done_at and _aware(t.done_at) <= _aware(t.due_at) + timedelta(days=1))
        late = sum(1 for t in ts if t.done) - on_time
        missed = len(ts) - on_time - late
        score = round(100 * (on_time + 0.5 * late) / len(ts))
        note = (f"{missed} of {_plural(len(ts), 'follow-up')} missed" if missed else f"{on_time} of {_plural(len(ts), 'follow-up')} on time") + (f", {late} done late" if late else "")
        out[lid] = {"score": score, "note": note, "bad": missed > 0}
    return out


def _response(db, ids, since) -> dict[int, dict]:
    calls: dict[int, list[str]] = defaultdict(list)
    for lid, outcome in db.execute(select(Activity.lead_id, Activity.outcome).where(
            Activity.lead_id.in_(ids), Activity.type == ActivityType.call, Activity.created_at >= since, Activity.user_id.is_not(None))):
        if outcome in ("connected", "callback", "no_answer", "busy"):
            calls[lid].append(outcome)
    wa_in: dict[int, set] = defaultdict(set)
    wa_out: dict[int, set] = defaultdict(set)
    for lid, direction, at in db.execute(select(WaConversation.lead_id, WaMessage.direction, WaMessage.created_at)
                                         .join(WaConversation, WaConversation.id == WaMessage.conversation_id)
                                         .where(WaConversation.lead_id.in_(ids), WaMessage.created_at >= since,
                                                WaMessage.sender != "campaign")):  # a broadcast nobody answers says nothing
        (wa_in if direction == "in" else wa_out)[lid].add(_aware(at).date())
    out = {}
    for lid in set(calls) | set(wa_in) | set(wa_out):
        cs = calls.get(lid, [])
        picked = sum(1 for c in cs if c in ("connected", "callback"))
        din, dout = len(wa_in.get(lid, ())), len(wa_out.get(lid, ()))
        attempts = len(cs) + max(dout, din)
        if not attempts:
            continue
        score = min(100, round(100 * (picked + din) / attempts))
        bits = []
        if cs:
            bits.append(f"picked up {picked} of {_plural(len(cs), 'call')}")
        if din or dout:
            bits.append(f"replied on WhatsApp on {_plural(din, 'day')}" if din else f"no WhatsApp reply to {_plural(dout, 'message day')}")
        out[lid] = {"score": score, "note": "Customer " + ", ".join(bits), "bad": score < 50}
    return out


def _payments(db, ids, since_day: date, today: date) -> dict[int, dict]:
    invs = db.scalars(select(Invoice).options(selectinload(Invoice.payments)).where(Invoice.lead_id.in_(ids), Invoice.status.not_in(("draft", "cancelled", "converted")),
                                            Invoice.issue_date >= since_day)).all()
    by: dict[int, list[tuple[int, str]]] = defaultdict(list)
    for inv in invs:
        due = inv.due_date or inv.issue_date
        total, paid = float(inv.total or 0), float(inv.paid or 0)
        received = [p.paid_on for p in inv.payments if p.kind == "received"]
        if total > 0 and paid >= total - 0.5:
            late = max(0, ((max(received) if received else due) - due).days)
            s = 100 if late <= 3 else max(30, 100 - 2 * late)
            by[inv.lead_id].append((s, f"{inv.number} paid {'on time' if late <= 3 else f'{late} days late'}"))
        elif today > due:
            over = (today - due).days
            by[inv.lead_id].append((max(0, 60 - 3 * over) if paid else max(0, 40 - 3 * over), f"{inv.number} overdue {_plural(over, 'day')}"))
        # not yet due: says nothing either way
    out = {}
    for lid, xs in by.items():
        worst = min(xs)
        out[lid] = {"score": round(sum(s for s, _ in xs) / len(xs)), "note": worst[1] if worst[0] < 100 else f"{_plural(len(xs), 'invoice')} paid on time",
                    "bad": worst[0] < 50}
    return out


def _support(db, ids, since, now) -> dict[int, dict]:
    ts = db.scalars(select(Ticket).where(Ticket.lead_id.in_(ids), Ticket.created_at >= since)).all()
    by: dict[int, list[Ticket]] = defaultdict(list)
    for t in ts:
        by[t.lead_id].append(t)
    out = {}
    for lid, items in by.items():
        scores, open_late = [], 0
        for t in items:
            if t.resolved_at:
                scores.append(100 if _aware(t.resolved_at) <= _aware(t.due_at) else 60)
            elif now > _aware(t.due_at):
                scores.append(0)
                open_late += 1
        ratings = [t.rating for t in items if t.rating]
        if not scores and not ratings:
            continue
        res = sum(scores) / len(scores) if scores else None
        rate = 20 * sum(ratings) / len(ratings) if ratings else None
        score = round(res if rate is None else rate if res is None else 0.7 * res + 0.3 * rate)
        note = (f"{_plural(open_late, 'ticket')} past due" if open_late else f"{_plural(len(scores), 'ticket')} handled") + \
            (f", rated {sum(ratings) / len(ratings):.1f}★" if ratings else "")
        out[lid] = {"score": score, "note": note, "bad": open_late > 0 or (rate is not None and rate < 60)}
    return out


def compute(db: Session, org: Organization, leads: list[Lead], now: datetime | None = None) -> dict[int, dict]:
    """{lead_id: {score, band, parts: {metric: score|None}, notes: {metric: text}, reasons: [worst first]}}"""
    now = now or utcnow()
    s = settings_for(org)
    ids = [lead.id for lead in leads]
    if not ids:
        return {}
    since = now - timedelta(days=s.window_days)
    today = now.date()
    data = {
        "followups": _followups(db, ids, since, now) if s.metrics["followups"].enabled else {},
        "response": _response(db, ids, since) if s.metrics["response"].enabled else {},
        "payments": _payments(db, ids, today - timedelta(days=s.payment_days), today) if s.metrics["payments"].enabled else {},
        "support": _support(db, ids, since, now) if s.metrics["support"].enabled else {},
    }
    out = {}
    for lid in ids:
        parts, notes, total, weight, bad = {}, {}, 0.0, 0, []
        for k in METRICS:
            cfg = s.metrics[k]
            d = data[k].get(lid)
            parts[k] = d["score"] if d else None
            if d:
                notes[k] = d["note"]
                if cfg.enabled and cfg.weight:
                    total += d["score"] * cfg.weight
                    weight += cfg.weight
                if d["bad"]:
                    bad.append((d["score"], d["note"]))
        score = round(total / weight) if weight else None
        out[lid] = {"score": score, "band": band(score, s), "parts": parts, "notes": notes,
                    "reasons": [n for _, n in sorted(bad)], "measured": sum(1 for v in parts.values() if v is not None)}
    return out


# ---------------------------------------------------------------- history
def record(db: Session, org: Organization, results: dict[int, dict], day: date) -> int:
    """Today's snapshot for each lead that doesn't have one yet. Returns how many were written."""
    if not results:
        return 0
    have = set(db.scalars(select(HealthSnapshot.lead_id).where(HealthSnapshot.org_id == org.id, HealthSnapshot.day == day,
                                                             HealthSnapshot.lead_id.in_(list(results)))))
    n = 0
    for lid, r in results.items():
        if lid in have:
            continue
        try:
            with db.begin_nested():
                db.add(HealthSnapshot(org_id=org.id, lead_id=lid, day=day, score=r["score"], parts=r["parts"]))
            n += 1
        except IntegrityError:
            pass
    return n


def tracked_leads(db: Session, org: Organization) -> list[Lead]:
    """Who gets a passport: everyone not lost (customers and open deals)."""
    return db.scalars(select(Lead).where(Lead.org_id == org.id, Lead.stage != "lost").limit(5000)).all()


_last_day: dict[int, date] = {}


def tick(db: Session, org: Organization, now: datetime) -> None:
    """From the background loop: once a day per company, snapshot every passport."""
    day = now.date()
    if _last_day.get(org.id) == day:
        return
    record(db, org, compute(db, org, tracked_leads(db, org), now), day)
    _last_day[org.id] = day
