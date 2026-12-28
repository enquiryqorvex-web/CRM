"""Call queue (who to call now) and dashboard analytics.

Aggregation is done in Python over org-scoped rows so it behaves the same on SQLite and Postgres.
Fine for SMB volumes (tens of thousands of rows); move to SQL GROUP BY / materialised views when an org grows.
"""

from collections import Counter, defaultdict
from datetime import timedelta

from fastapi import APIRouter, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import selectinload

from app.core.database import utcnow
from app.deps import DB, CurrentUser, is_manager, scoped_leads
from app.models import OPEN_STAGES, Activity, ActivityType, CallAnalysis, CallOutcome, CallStatus, Lead, Role, Stage, Task, User
from app.schemas import AtRiskItem, QueueItem
from app.services import day_bounds, lead_out, org_tz

router = APIRouter(prefix="/api", tags=["insights"])


def _ago(delta: timedelta) -> str:
    mins = int(delta.total_seconds() // 60)
    if mins < 60:
        return f"{mins}m"
    if mins < 60 * 24:
        return f"{mins // 60}h"
    return f"{mins // (60 * 24)}d"


@router.get("/queue", response_model=list[QueueItem])
def call_queue(db: DB, user: CurrentUser, limit: int = Query(50, le=200)):
    """Today's call queue for the current user: overdue follow-ups, due today, then fresh untouched leads."""
    now = utcnow()
    _, end = day_bounds(org_tz(user.org.timezone), now)
    q = (
        select(Lead)
        .where(Lead.org_id == user.org_id, Lead.owner_id == user.id, Lead.stage.in_(OPEN_STAGES))
        .where(or_(Lead.next_followup_at < end, (Lead.stage == Stage.new) & Lead.last_contacted_at.is_(None)))
        .options(selectinload(Lead.owner))
    )
    items: list[QueueItem] = []
    for lead in db.scalars(q):
        if lead.next_followup_at and lead.next_followup_at < now:
            items.append(QueueItem(lead=lead_out(lead), urgency="overdue", reason=f"Follow-up overdue by {_ago(now - lead.next_followup_at)}"))
        elif lead.next_followup_at and lead.next_followup_at < end:
            items.append(QueueItem(lead=lead_out(lead), urgency="today", reason="Follow-up due today"))
        else:
            items.append(QueueItem(lead=lead_out(lead), urgency="new", reason=f"New lead · waiting {_ago(now - lead.created_at)}"))
    rank = {"overdue": 0, "today": 1, "new": 2}
    items.sort(key=lambda i: (rank[i.urgency], -i.lead.score, i.lead.next_followup_at or i.lead.created_at))
    return items[:limit]


# Stages where a lead has shown interest: losing touch here costs the most.
WARM = (Stage.interested, Stage.demo, Stage.negotiation)
QUIET_DAYS = 5
NOT_REACHABLE_TRIES = 3


@router.get("/queue/at-risk", response_model=list[AtRiskItem])
def at_risk(db: DB, user: CurrentUser, limit: int = Query(200, le=500)):
    """"Don't lose" list: open leads quietly slipping away, one entry per lead with its most serious reason.
    Reps see their own leads, managers the whole team's.

    missed         follow-up date passed more than a day ago and nobody called
    not_reachable  the last 3 calls were not answered / busy
    bad_call       the last AI-reviewed call sounded cold, negative or not interested, but the lead is still open
    quiet          interested / site visit / negotiation, no contact for 5+ days
    no_next_step   contacted at least once but no follow-up date is set, so nobody will be reminded
    """
    now = utcnow()
    leads = db.scalars(scoped_leads(user).where(Lead.stage.in_(OPEN_STAGES)).options(selectinload(Lead.owner))).all()
    if not leads:
        return []
    ids = [l.id for l in leads]

    # Last few call outcomes per lead (newest first)
    tries: dict[int, list[str | None]] = defaultdict(list)
    for lead_id, outcome in db.execute(
        select(Activity.lead_id, Activity.outcome)
        .where(Activity.org_id == user.org_id, Activity.type == ActivityType.call, Activity.lead_id.in_(ids))
        .order_by(Activity.created_at.desc())
    ):
        if len(tries[lead_id]) < NOT_REACHABLE_TRIES:
            tries[lead_id].append(outcome)

    # Latest finished AI call review per lead
    review: dict[int, dict] = {}
    for c in db.scalars(
        select(CallAnalysis)
        .where(CallAnalysis.org_id == user.org_id, CallAnalysis.lead_id.in_(ids), CallAnalysis.status.in_((CallStatus.ready, CallStatus.applied)))
        .order_by(CallAnalysis.created_at.desc())
    ):
        review.setdefault(c.lead_id, c.insights or {})

    items: list[AtRiskItem] = []
    for lead in leads:
        warm = lead.stage in WARM
        value_boost = min(10, int(lead.deal_value // 1_000_000))  # bigger deals float up a little
        found: list[tuple[int, str, str]] = []
        if lead.next_followup_at and now - lead.next_followup_at > timedelta(days=1):
            found.append((70 + (15 if warm else 0), "missed", f"Follow-up missed by {_ago(now - lead.next_followup_at)}"))
        t = tries.get(lead.id, [])
        if len(t) >= NOT_REACHABLE_TRIES and all(o in (CallOutcome.no_answer, CallOutcome.busy) for o in t):
            found.append((60, "not_reachable", f"Didn't pick up the last {len(t)} calls. Try WhatsApp or another time"))
        r = review.get(lead.id)
        if r and (r.get("interest_level") in ("cold", "not_interested") or r.get("sentiment") == "negative"):
            mood = "not interested" if r.get("interest_level") == "not_interested" else "cold" if r.get("interest_level") == "cold" else "unhappy"
            found.append((65 + (10 if warm else 0), "bad_call", f"Last call sounded {mood}. Call back with a fresh reason"))
        if warm and (lead.last_contacted_at is None or now - lead.last_contacted_at > timedelta(days=QUIET_DAYS)):
            since = f"{_ago(now - lead.last_contacted_at)}" if lead.last_contacted_at else "ever"
            found.append((75, "quiet", f"Interested, but no contact in {since}" if lead.last_contacted_at else "Interested, but never contacted"))
        if lead.next_followup_at is None and lead.last_contacted_at is not None:
            found.append((50 + (20 if warm else 0), "no_next_step", "No follow-up date set, so nobody will be reminded"))
        if not found:
            continue
        sev, kind, reason = max(found)
        items.append(AtRiskItem(lead=lead_out(lead), kind=kind, reason=reason, severity=min(100, sev + value_boost)))
    items.sort(key=lambda i: (-i.severity, -i.lead.deal_value))
    return items[:limit]


@router.get("/dashboard")
def dashboard(db: DB, user: CurrentUser, days: int = Query(14, ge=7, le=90)):
    tz = org_tz(user.org.timezone)
    now = utcnow()
    today_start, today_end = day_bounds(tz, now)
    week_start = today_start - timedelta(days=6)
    month_start = today_start.replace(day=1)
    trend_start = today_start - timedelta(days=days - 1)
    manager = is_manager(user)

    leads = db.scalars(scoped_leads(user)).all()
    act_q = select(Activity).where(Activity.org_id == user.org_id, Activity.created_at >= min(trend_start, month_start))
    if not manager:
        act_q = act_q.where(Activity.user_id == user.id)
    activities = db.scalars(act_q).all()
    calls = [a for a in activities if a.type == ActivityType.call]

    task_q = select(Task).where(Task.org_id == user.org_id, Task.done.is_(False))
    if not manager:
        task_q = task_q.where(Task.assignee_id == user.id)
    open_tasks = db.scalars(task_q).all()

    # ---- KPIs
    open_leads = [l for l in leads if l.stage in OPEN_STAGES]
    won = [l for l in leads if l.stage == Stage.won]
    lost = [l for l in leads if l.stage == Stage.lost]
    calls_today = [c for c in calls if c.created_at >= today_start]
    stage_changes_month = [
        a for a in activities if a.type == ActivityType.stage_change and a.created_at >= month_start and "→ Won" in (a.content or "")
    ]
    won_month_ids = {a.lead_id for a in stage_changes_month}
    cold = [
        l for l in open_leads
        if l.stage in (Stage.interested, Stage.demo, Stage.negotiation)
        and (l.last_contacted_at is None or now - l.last_contacted_at > timedelta(days=5))
    ]
    kpis = {
        "total_leads": len(leads),
        "open_leads": len(open_leads),
        "new_this_week": sum(1 for l in leads if l.created_at >= week_start),
        "calls_today": len(calls_today),
        "connected_today": sum(1 for c in calls_today if c.outcome == CallOutcome.connected),
        "talk_time_today_min": round(sum(c.duration_sec or 0 for c in calls_today) / 60),
        "followups_today": sum(1 for t in open_tasks if now <= t.due_at < today_end),
        "followups_overdue": sum(1 for t in open_tasks if t.due_at < now),
        "pipeline_value": sum(l.deal_value for l in open_leads),
        "won_value_month": sum(l.deal_value for l in won if l.id in won_month_ids),
        "won_count_month": len(won_month_ids),
        "conversion_rate": round(100 * len(won) / (len(won) + len(lost)), 1) if (won or lost) else 0.0,
        "going_cold": len(cold),
    }

    # ---- Funnel
    stage_counts = Counter(l.stage for l in leads)
    stage_values = defaultdict(float)
    for l in leads:
        stage_values[l.stage] += l.deal_value
    funnel = [{"stage": s.value, "count": stage_counts.get(s, 0), "value": stage_values.get(s, 0)} for s in Stage]

    # ---- Calls trend (local dates)
    by_day: dict[str, dict[str, int]] = {}
    for i in range(days):
        d = (trend_start + timedelta(days=i)).date().isoformat()
        by_day[d] = {"calls": 0, "connected": 0}
    for c in calls:
        d = c.created_at.astimezone(tz).date().isoformat()
        if d in by_day:
            by_day[d]["calls"] += 1
            by_day[d]["connected"] += c.outcome == CallOutcome.connected
    calls_trend = [{"date": d, **v} for d, v in by_day.items()]

    # ---- Sources
    src: dict[str, dict[str, float]] = defaultdict(lambda: {"leads": 0, "won": 0, "won_value": 0.0})
    for l in leads:
        s = src[l.source or "Unknown"]
        s["leads"] += 1
        if l.stage == Stage.won:
            s["won"] += 1
            s["won_value"] += l.deal_value
    sources = sorted(
        [{"source": k, **v, "conversion": round(100 * v["won"] / v["leads"], 1) if v["leads"] else 0} for k, v in src.items()],
        key=lambda x: -x["leads"],
    )

    # ---- Lost reasons
    lost_reasons = [{"reason": r, "count": n} for r, n in Counter(l.lost_reason or "Not specified" for l in lost).most_common(8)]

    # ---- Team leaderboard (managers only)
    leaderboard = []
    if manager:
        reps = db.scalars(select(User).where(User.org_id == user.org_id, User.role == Role.rep, User.is_active.is_(True))).all()
        week_calls = [c for c in calls if c.created_at >= week_start]
        for r in reps:
            rc = [c for c in week_calls if c.user_id == r.id]
            r_leads = [l for l in leads if l.owner_id == r.id]
            leaderboard.append({
                "user_id": r.id,
                "name": r.name,
                "calls_week": len(rc),
                "connected_week": sum(1 for c in rc if c.outcome == CallOutcome.connected),
                "talk_time_week_min": round(sum(c.duration_sec or 0 for c in rc) / 60),
                "open_leads": sum(1 for l in r_leads if l.stage in OPEN_STAGES),
                "won_month": sum(1 for l in r_leads if l.id in won_month_ids),
                "won_value_month": sum(l.deal_value for l in r_leads if l.id in won_month_ids),
                "overdue": sum(1 for t in open_tasks if t.assignee_id == r.id and t.due_at < now),
            })
        leaderboard.sort(key=lambda x: (-x["won_value_month"], -x["calls_week"]))

    hot = sorted(open_leads, key=lambda l: -l.score)[:6]
    return {
        "kpis": kpis,
        "funnel": funnel,
        "calls_trend": calls_trend,
        "sources": sources,
        "lost_reasons": lost_reasons,
        "leaderboard": leaderboard,
        "hot_leads": [lead_out(l).model_dump(mode="json") for l in hot],
        "going_cold": [lead_out(l).model_dump(mode="json") for l in sorted(cold, key=lambda l: -l.deal_value)[:6]],
    }
