"""Sales planning: the numbers behind the What-If Sales Simulator.

Revenue = leads per month x conversion rate x average deal value. The baseline is measured from the company's
own data over the last N months, so the "current" scenario matches what actually happened:
- leads per month   = leads created in the window / months
- conversion rate   = leads won in the window / leads created in the window
- average deal      = total value of those wins / number of wins
(so leads x conversion x average = won value per month, exactly). Rules + SQL only.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, is_manager, scoped_leads
from app.models import Activity, ActivityType, ForecastSnapshot, Lead, Stage, User
from app.services import org_tz

router = APIRouter(prefix="/api/planning", tags=["planning"])


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def won_dates(db, org_id: int, leads: list[Lead]) -> dict[int, datetime]:
    """When each won lead was won: its latest '→ Won' stage change, else its last update (imports)."""
    ids = [lead.id for lead in leads]
    out: dict[int, datetime] = {}
    if ids:
        for lid, at in db.execute(
            select(Activity.lead_id, Activity.created_at)
            .where(Activity.org_id == org_id, Activity.lead_id.in_(ids), Activity.type == ActivityType.stage_change,
                   Activity.content.like("%→ Won%"))
            .order_by(Activity.created_at)
        ):
            out[lid] = _aware(at)
    for lead in leads:
        out.setdefault(lead.id, _aware(lead.updated_at or lead.created_at))
    return out


def _metrics(created: int, won: list[Lead], months: int) -> dict:
    value = sum(lead.deal_value or 0 for lead in won)
    return {
        "leads": created, "won": len(won), "won_value": value,
        "leads_per_month": round(created / months, 1),
        "conversion_rate": round(100 * len(won) / created, 2) if created else 0.0,
        "avg_deal_value": round(value / len(won)) if won else 0,
        "revenue_per_month": round(value / months),
    }


@router.get("/simulator/baseline")
def simulator_baseline(db: DB, user: CurrentUser, months: int = Query(3, ge=1, le=12), owner_id: int | None = None):
    now = utcnow()
    since = now - timedelta(days=30 * months)
    q = scoped_leads(user)
    if owner_id is not None and is_manager(user):
        q = q.where(Lead.owner_id == owner_id)
    leads = db.scalars(q).all()
    won_all = [lead for lead in leads if lead.stage == Stage.won]
    won_at = won_dates(db, user.org_id, won_all)
    created_in = [lead for lead in leads if _aware(lead.created_at) >= since]
    won_in = [lead for lead in won_all if won_at[lead.id] >= since]
    base = _metrics(len(created_in), won_in, months)

    # last 6 calendar months (org timezone) for context
    tz = org_tz(user.org.timezone)
    keys: list[str] = []
    cur = now.astimezone(tz).replace(day=1)
    for _ in range(6):
        keys.append(cur.strftime("%Y-%m"))
        cur = (cur - timedelta(days=1)).replace(day=1)
    keys.reverse()
    hist = {k: {"month": k, "leads": 0, "won": 0, "revenue": 0.0} for k in keys}
    for lead in leads:
        k = _aware(lead.created_at).astimezone(tz).strftime("%Y-%m")
        if k in hist:
            hist[k]["leads"] += 1
    for lead in won_all:
        k = won_at[lead.id].astimezone(tz).strftime("%Y-%m")
        if k in hist:
            hist[k]["won"] += 1
            hist[k]["revenue"] += lead.deal_value or 0

    by_owner = []
    if is_manager(user) and owner_id is None:
        names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
        created_by: dict[int | None, int] = defaultdict(int)
        won_by: dict[int | None, list[Lead]] = defaultdict(list)
        for lead in created_in:
            created_by[lead.owner_id] += 1
        for lead in won_in:
            won_by[lead.owner_id].append(lead)
        for oid in set(created_by) | set(won_by):
            by_owner.append({"owner_id": oid, "owner_name": names.get(oid, "Unassigned") if oid else "Unassigned",
                             **_metrics(created_by[oid], won_by[oid], months)})
        by_owner.sort(key=lambda o: -o["revenue_per_month"])

    open_leads = [lead for lead in leads if lead.stage not in (Stage.won, Stage.lost)]
    return {
        "months": months, "since": since, **base,
        "open_pipeline": {"count": len(open_leads), "value": sum(lead.deal_value or 0 for lead in open_leads)},
        "history": list(hist.values()), "by_owner": by_owner,
    }


# ================================================================ Predictable Revenue Calculator
# Expected revenue = sum of (deal value x chance of winning at its stage), placed in the month/quarter it should close.
# Close date: the lead's own "expected close" if set, else created + the company's typical days-to-win (never in the past).
DEFAULT_PROBS = {"new": 10, "contacted": 20, "interested": 40, "demo": 60, "negotiation": 80}
OPEN = list(DEFAULT_PROBS)
LABEL_TO_STAGE = {"new": "new", "contacted": "contacted", "interested": "interested", "site visit / demo": "demo",
                  "demo": "demo", "negotiation": "negotiation", "won": "won", "lost": "lost"}
STAGE_RE = re.compile(r"Stage: (.+?) → (.+?)(?: \(|$)")


def probs_for(org) -> dict[str, float]:
    saved = (org.forecast_settings or {}).get("probs") or {}
    return {k: float(saved.get(k, v)) for k, v in DEFAULT_PROBS.items()}


def history_rates(db, org_id: int, since: datetime) -> dict[str, dict]:
    """Of the leads that reached each stage and have since been closed, how many were won."""
    closed = db.scalars(select(Lead).where(Lead.org_id == org_id, Lead.stage.in_([Stage.won, Stage.lost]), Lead.updated_at >= since)).all()
    if not closed:
        return {s: {"rate": None, "sample": 0} for s in OPEN}
    reached: dict[int, set[str]] = {lead.id: {"new"} for lead in closed}
    for lid, content in db.execute(select(Activity.lead_id, Activity.content).where(
            Activity.org_id == org_id, Activity.lead_id.in_(list(reached)), Activity.type == ActivityType.stage_change)):
        if m := STAGE_RE.search(content or ""):
            for part in m.groups():
                if st := LABEL_TO_STAGE.get(part.strip().lower()):
                    reached[lid].add(st)
    won = {lead.id for lead in closed if lead.stage == Stage.won}
    out = {}
    for s in OPEN:
        ids = [lid for lid, st in reached.items() if s in st]
        out[s] = {"rate": round(100 * sum(1 for i in ids if i in won) / len(ids)) if len(ids) >= 5 else None, "sample": len(ids)}
    return out


def cycle_days(db, org_id: int) -> int:
    won = db.scalars(select(Lead).where(Lead.org_id == org_id, Lead.stage == Stage.won)).all()
    at = won_dates(db, org_id, won)
    days = sorted(max(0, (at[lead.id] - _aware(lead.created_at)).days) for lead in won)
    return max(1, days[len(days) // 2]) if len(days) >= 3 else 30


def period_key(d: date, kind: str) -> str:
    return f"{d.year}-{d.month:02d}" if kind == "month" else f"{d.year}-Q{(d.month - 1) // 3 + 1}"


def period_label(key: str, kind: str) -> str:
    if kind == "month":
        y, m = key.split("-")
        return date(int(y), int(m), 1).strftime("%b %Y")
    y, q = key.split("-")
    return f"{q} {y}"


def shift(key: str, kind: str, n: int) -> str:
    if kind == "month":
        y, m = map(int, key.split("-"))
        i = y * 12 + (m - 1) + n
        return f"{i // 12}-{i % 12 + 1:02d}"
    y, q = key.split("-Q")
    i = int(y) * 4 + int(q) - 1 + n
    return f"{i // 4}-Q{i % 4 + 1}"


def close_date(lead: Lead, today: date, cycle: int) -> tuple[date, bool]:
    """(date, estimated?)"""
    if lead.expected_close_on:
        return max(lead.expected_close_on, today), False
    return max(_aware(lead.created_at).date() + timedelta(days=cycle), today), True


def _forecast_rows(leads: list[Lead], probs: dict, today: date, cycle: int, kind: str) -> list[dict]:
    rows = []
    for lead in leads:
        if lead.stage not in probs:
            continue
        when, est = close_date(lead, today, cycle)
        v = lead.deal_value or 0
        rows.append({"lead": lead, "value": v, "prob": probs[lead.stage], "weighted": v * probs[lead.stage] / 100,
                     "close_on": when, "estimated": est, "overdue": bool(lead.expected_close_on and lead.expected_close_on < today),
                     "period": period_key(when, kind)})
    return rows


def ensure_snapshot(db, org, kind: str, today: date) -> None:
    """Record this period's forecast the first time anyone looks in it (whole company, every owner)."""
    key = period_key(today, kind)
    if db.scalar(select(ForecastSnapshot.id).where(ForecastSnapshot.org_id == org.id, ForecastSnapshot.kind == kind, ForecastSnapshot.period == key)):
        return
    leads = db.scalars(select(Lead).where(Lead.org_id == org.id, Lead.stage.in_(OPEN))).all()
    rows = [r for r in _forecast_rows(leads, probs_for(org), today, cycle_days(db, org.id), kind) if r["period"] == key]
    owners: dict[str, float] = defaultdict(float)
    for r in rows:
        owners[str(r["lead"].owner_id or "none")] += r["weighted"]
    db.add(ForecastSnapshot(org_id=org.id, kind=kind, period=key, team=round(sum(r["weighted"] for r in rows)), owners={k: round(v) for k, v in owners.items()}))
    try:
        db.commit()
    except IntegrityError:  # two people opened it at the same moment
        db.rollback()


@router.get("/forecast")
def forecast(db: DB, user: CurrentUser, period: str = Query("month", pattern="^(month|quarter)$"),
             periods: int = Query(3, ge=1, le=6), owner_id: int | None = None):
    org = user.org
    tz = org_tz(org.timezone)
    now = utcnow()
    today = now.astimezone(tz).date()
    ensure_snapshot(db, org, period, today)
    probs = probs_for(org)
    cycle = cycle_days(db, org.id)

    q = scoped_leads(user)
    who = owner_id if (owner_id is not None and is_manager(user)) else (None if is_manager(user) else user.id)
    if owner_id is not None and is_manager(user):
        q = q.where(Lead.owner_id == owner_id)
    leads = db.scalars(q).all()
    open_leads = [lead for lead in leads if lead.stage in OPEN]
    rows = _forecast_rows(open_leads, probs, today, cycle, period)
    won = [lead for lead in leads if lead.stage == Stage.won]
    won_at = won_dates(db, org.id, won)
    actual: dict[str, float] = defaultdict(float)
    for lead in won:
        actual[period_key(won_at[lead.id].astimezone(tz).date(), period)] += lead.deal_value or 0

    cur = period_key(today, period)
    ahead = []
    for i in range(periods):
        k = shift(cur, period, i)
        rs = [r for r in rows if r["period"] == k]
        ahead.append({"key": k, "label": period_label(k, period), "current": i == 0, "count": len(rs),
                      "expected": round(sum(r["weighted"] for r in rs)), "pipeline": round(sum(r["value"] for r in rs)),
                      "won": round(actual.get(k, 0)) if i == 0 else 0})
    later = [r for r in rows if r["period"] > shift(cur, period, periods - 1)]
    snaps = {s.period: s for s in db.scalars(select(ForecastSnapshot).where(
        ForecastSnapshot.org_id == org.id, ForecastSnapshot.kind == period, ForecastSnapshot.period >= shift(cur, period, -6)))}

    def snap_value(s: ForecastSnapshot | None):
        if s is None:
            return None
        return s.team if who is None else (s.owners or {}).get(str(who), 0)

    past = []
    for i in range(6, -1, -1):
        k = shift(cur, period, -i)
        past.append({"key": k, "label": period_label(k, period), "current": i == 0, "forecast": snap_value(snaps.get(k)), "actual": round(actual.get(k, 0))})

    by_stage = []
    for s in OPEN:
        rs = [r for r in rows if r["lead"].stage == s]
        by_stage.append({"stage": s, "count": len(rs), "value": round(sum(r["value"] for r in rs)), "prob": probs[s],
                         "weighted": round(sum(r["weighted"] for r in rs))})

    by_owner = []
    if is_manager(user) and owner_id is None:
        names = dict(db.execute(select(User.id, User.name).where(User.org_id == org.id)).all())
        groups: dict[int | None, list[dict]] = defaultdict(list)
        for r in rows:
            groups[r["lead"].owner_id].append(r)
        won_cur: dict[int | None, float] = defaultdict(float)
        for lead in won:
            if period_key(won_at[lead.id].astimezone(tz).date(), period) == cur:
                won_cur[lead.owner_id] += lead.deal_value or 0
        for oid in set(groups) | set(won_cur):
            rs = groups.get(oid, [])
            by_owner.append({"owner_id": oid, "owner_name": names.get(oid, "Unassigned") if oid else "Unassigned", "count": len(rs),
                             "pipeline": round(sum(r["value"] for r in rs)), "weighted": round(sum(r["weighted"] for r in rs)),
                             "expected_now": round(sum(r["weighted"] for r in rs if r["period"] == cur)), "won_now": round(won_cur.get(oid, 0))})
        by_owner.sort(key=lambda o: -o["weighted"])

    names_all = {u.id: u.name for u in db.scalars(select(User).where(User.org_id == org.id))}
    top = sorted(rows, key=lambda r: -r["weighted"])[:12]
    total_value = sum(r["value"] for r in rows)
    return {
        "period": period, "probs": probs, "cycle_days": cycle, "today": today,
        "pipeline": {"count": len(rows), "value": round(total_value), "weighted": round(sum(r["weighted"] for r in rows))},
        "dated_share": round(100 * sum(r["value"] for r in rows if not r["estimated"]) / total_value) if total_value else 0,
        "ahead": ahead, "later": {"count": len(later), "expected": round(sum(r["weighted"] for r in later))},
        "past": past, "by_stage": by_stage, "by_owner": by_owner,
        "top": [{"lead_id": r["lead"].id, "name": r["lead"].name, "stage": r["lead"].stage,
                 "owner_name": names_all.get(r["lead"].owner_id) if r["lead"].owner_id else None, "value": round(r["value"]),
                 "prob": r["prob"], "weighted": round(r["weighted"]), "close_on": r["close_on"], "estimated": r["estimated"],
                 "overdue": r["overdue"]} for r in top],
    }


@router.get("/forecast/settings")
def forecast_settings(db: DB, user: CurrentUser):
    return {"probs": probs_for(user.org), "defaults": DEFAULT_PROBS,
            "history": history_rates(db, user.org_id, utcnow() - timedelta(days=365)), "cycle_days": cycle_days(db, user.org_id)}


class ProbsIn(BaseModel):
    probs: dict[str, float]


@router.put("/forecast/settings")
def save_forecast_settings(body: ProbsIn, db: DB, user: Manager):
    probs = {k: max(0.0, min(100.0, float(v))) for k, v in body.probs.items() if k in DEFAULT_PROBS}
    user.org.forecast_settings = {**(user.org.forecast_settings or {}), "probs": {**probs_for(user.org), **probs}}
    db.commit()
    return forecast_settings(db, user)
