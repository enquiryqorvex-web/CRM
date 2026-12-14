"""Lost Deal Intelligence and the Daily Report.

All numbers are computed here from the database. The AI only receives aggregated numbers
(no customer names or phone numbers) and turns them into findings and actions.
"""

import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from fastapi import APIRouter, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai.schemas import DailySummary, LostDealInsights
from app.ai.service import COMMON_RULES, latest_report, report_out, run_ai, save_report
from app.core.database import utcnow
from app.deps import DB, CurrentUser, is_manager, scoped_leads
from app.models import Activity, ActivityType, CallAnalysis, CallOutcome, Lead, Organization, Role, Stage, Task, User
from app.services import lead_out, org_tz

router = APIRouter(prefix="/api/reports", tags=["reports"])

WINBACK_REASONS = {"Price too high", "Postponed purchase", "No requirement now", "Loan not approved"}
LOST_RE = re.compile(r"Stage: (.+?) → Lost")


def _scope(user: User) -> str:
    return "team" if is_manager(user) else f"u{user.id}"


# ================================================================ Lost Deal AI
def _lost_data(db: Session, user: User, days: int) -> dict:
    tz = org_tz(db.get(Organization, user.org_id).timezone)
    now = utcnow()
    since = now - timedelta(days=days)
    lost_leads = {l.id: l for l in db.scalars(scoped_leads(user).where(Lead.stage == Stage.lost))}
    # When (and from which stage) each lead was lost: its latest "→ Lost" stage change.
    lost_at: dict[int, tuple[datetime, str]] = {}
    if lost_leads:
        acts = db.scalars(
            select(Activity)
            .where(Activity.lead_id.in_(lost_leads), Activity.type == ActivityType.stage_change, Activity.content.like("%→ Lost%"))
            .order_by(Activity.created_at)
        )
        for a in acts:
            m = LOST_RE.search(a.content or "")
            lost_at[a.lead_id] = (a.created_at, m.group(1) if m else "Unknown")
    for lid, l in lost_leads.items():  # lost without a logged stage change (e.g. imported)
        lost_at.setdefault(lid, (l.updated_at, "Unknown"))

    in_period = [l for lid, l in lost_leads.items() if lost_at[lid][0] >= since]
    won_ids = set(
        db.scalars(
            select(Activity.lead_id).where(
                Activity.org_id == user.org_id,
                Activity.type == ActivityType.stage_change,
                Activity.content.like("%→ Won%"),
                Activity.created_at >= since,
            )
        )
    )
    visible_won = set(db.scalars(scoped_leads(user).with_only_columns(Lead.id).where(Lead.id.in_(won_ids)))) if won_ids else set()

    def group(key):
        agg: dict[str, dict] = defaultdict(lambda: {"count": 0, "value": 0.0})
        for l in in_period:
            k = key(l) or "Not specified"
            agg[k]["count"] += 1
            agg[k]["value"] += l.deal_value or 0
        return sorted(({"label": k, **v} for k, v in agg.items()), key=lambda x: (-x["count"], -x["value"]))

    owners = {u.id: u.name for u in db.scalars(select(User).where(User.org_id == user.org_id))}

    # Monthly trend (last 6 months, org timezone), independent of the selected period.
    months: list[str] = []
    cur = now.astimezone(tz).replace(day=1)
    for _ in range(6):
        months.append(cur.strftime("%Y-%m"))
        cur = (cur - timedelta(days=1)).replace(day=1)
    months.reverse()
    trend = {m: {"month": m, "count": 0, "value": 0.0} for m in months}
    for lid, l in lost_leads.items():
        m = lost_at[lid][0].astimezone(tz).strftime("%Y-%m")
        if m in trend:
            trend[m]["count"] += 1
            trend[m]["value"] += l.deal_value or 0

    # Competitors / objections heard in AI-analysed calls of these lost leads.
    competitors: Counter = Counter()
    objections: list[str] = []
    if in_period:
        for c in db.scalars(select(CallAnalysis).where(CallAnalysis.lead_id.in_([l.id for l in in_period]), CallAnalysis.insights.is_not(None))):
            ins = c.insights or {}
            competitors.update(x.strip().title() for x in ins.get("competitors", []) if x.strip())
            objections += [o.get("objection", "") for o in ins.get("objections", []) if o.get("objection")]

    winback = sorted(
        (l for lid, l in lost_leads.items() if l.lost_reason in WINBACK_REASONS and now - lost_at[lid][0] >= timedelta(days=30)),
        key=lambda l: -(l.deal_value or 0),
    )[:15]

    lost_value = sum(l.deal_value or 0 for l in in_period)
    return {
        "days": days,
        "lost_count": len(in_period),
        "lost_value": lost_value,
        "won_count": len(visible_won),
        "loss_rate": round(100 * len(in_period) / (len(in_period) + len(visible_won)), 1) if (in_period or visible_won) else 0.0,
        "avg_lost_value": round(lost_value / len(in_period)) if in_period else 0,
        "by_reason": group(lambda l: l.lost_reason),
        "by_source": group(lambda l: l.source),
        "by_stage": group(lambda l: lost_at[l.id][1]),
        "by_owner": group(lambda l: owners.get(l.owner_id, "Unassigned")) if is_manager(user) else [],
        "trend": list(trend.values()),
        "competitors": [{"label": k, "count": v} for k, v in competitors.most_common(8)],
        "objection_samples": objections[:12],
        "winback": [
            lead_out(l).model_dump(mode="json") | {"lost_days_ago": (now - lost_at[l.id][0]).days} for l in winback
        ],
    }


@router.get("/lost-deals")
def lost_deals(db: DB, user: CurrentUser, days: int = Query(90, ge=7, le=730)):
    data = _lost_data(db, user, days)
    data["insights"] = report_out(latest_report(db, user, "lost_deals", f"{days}d:{_scope(user)}"))
    return data


LOST_SYSTEM = f"""You are Qorvex Lost Deal Intelligence, a revenue analyst for an Indian sales team.
You get aggregated statistics about deals the team LOST in a period. Find the real patterns behind the
losses and recommend specific, practical actions the owner, manager, sales team or marketing can take.

{COMMON_RULES}
- Cite the numbers you rely on (counts, %, rupee values). Do not repeat the raw tables back.
- Prefer actions the team can start this week. Be specific (which source, which stage, which reason)."""


@router.post("/lost-deals/insights")
def lost_deal_insights(db: DB, user: CurrentUser, days: int = Query(90, ge=7, le=730)):
    data = _lost_data(db, user, days)
    if data["lost_count"] < 3:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Need at least 3 lost deals in this period for a meaningful analysis.")
    org = db.get(Organization, user.org_id)
    stats = {k: v for k, v in data.items() if k != "winback"}  # no customer names/phones to the AI
    prompt = (
        f"<data>\nCompany industry: {org.industry or 'unknown'}\nScope: {'whole team' if is_manager(user) else 'one sales rep'}\n"
        f"Statistics (JSON, money in INR):\n{json.dumps(stats, default=str)}\n</data>\n\nReturn the lost deal insights JSON."
    )
    result, model = run_ai(LOST_SYSTEM, prompt, LostDealInsights, user=user, action="lost_deal")
    rep = save_report(db, user, "lost_deals", f"{days}d:{_scope(user)}", result.model_dump(mode="json"), model)
    return report_out(rep)


# ================================================================ Daily report
def _day_bounds(day: date, tz) -> tuple[datetime, datetime]:
    start = datetime(day.year, day.month, day.day, tzinfo=tz)
    return start, start + timedelta(days=1)


def _daily_data(db: Session, user: User, day: date, user_id: int | None) -> dict:
    org = db.get(Organization, user.org_id)
    tz = org_tz(org.timezone)
    today = utcnow().astimezone(tz).date()
    if day > today:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The report date can't be in the future")
    start, end = _day_bounds(day, tz)
    now = utcnow()

    if not is_manager(user):
        user_id = user.id
    people_q = select(User).where(User.org_id == user.org_id, User.is_active.is_(True))
    if user_id is not None:
        people_q = people_q.where(User.id == user_id)
    else:
        people_q = people_q.where(User.role == Role.rep)
    people = db.scalars(people_q.order_by(User.name)).all()
    if user_id is not None and not people:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
    ids = [p.id for p in people]

    acts = db.scalars(
        select(Activity).where(Activity.org_id == user.org_id, Activity.user_id.in_(ids), Activity.created_at >= start, Activity.created_at < end)
    ).all()
    lead_ids = {a.lead_id for a in acts}
    values = {l.id: l.deal_value or 0 for l in db.scalars(select(Lead).where(Lead.id.in_(lead_ids)))} if lead_ids else {}
    new_leads = db.scalars(select(Lead).where(Lead.org_id == user.org_id, Lead.owner_id.in_(ids), Lead.created_at >= start, Lead.created_at < end)).all()
    done_tasks = db.scalars(select(Task).where(Task.org_id == user.org_id, Task.assignee_id.in_(ids), Task.done_at >= start, Task.done_at < end)).all()
    cutoff = min(end, now)
    overdue = db.scalars(select(Task).where(Task.org_id == user.org_id, Task.assignee_id.in_(ids), Task.done.is_(False), Task.due_at < cutoff)).all()
    ai_calls = db.scalars(select(CallAnalysis).where(CallAnalysis.org_id == user.org_id, CallAnalysis.user_id.in_(ids), CallAnalysis.created_at >= start, CallAnalysis.created_at < end)).all()

    rows = []
    for p in people:
        mine = [a for a in acts if a.user_id == p.id]
        calls = [a for a in mine if a.type == ActivityType.call]
        won = [a for a in mine if a.type == ActivityType.stage_change and "→ Won" in (a.content or "")]
        lost = [a for a in mine if a.type == ActivityType.stage_change and "→ Lost" in (a.content or "")]
        scored = [c.insights["scorecard"]["score"] for c in ai_calls if c.user_id == p.id and c.insights]
        rows.append({
            "user_id": p.id,
            "name": p.name,
            "calls": len(calls),
            "connected": sum(1 for a in calls if a.outcome == CallOutcome.connected),
            "talk_min": round(sum(a.duration_sec or 0 for a in calls) / 60),
            "whatsapp": sum(1 for a in mine if a.type == ActivityType.whatsapp),
            "new_leads": sum(1 for l in new_leads if l.owner_id == p.id),
            "stage_moves": sum(1 for a in mine if a.type == ActivityType.stage_change),
            "won": len(won),
            "won_value": sum(values.get(a.lead_id, 0) for a in won),
            "lost": len(lost),
            "followups_done": sum(1 for t in done_tasks if t.assignee_id == p.id),
            "followups_overdue": sum(1 for t in overdue if t.assignee_id == p.id),
            "ai_calls": sum(1 for c in ai_calls if c.user_id == p.id),
            "avg_call_score": round(sum(scored) / len(scored)) if scored else None,
        })
    total = {k: sum(r[k] for r in rows) for k in ("calls", "connected", "talk_min", "whatsapp", "new_leads", "stage_moves", "won", "won_value", "lost", "followups_done", "followups_overdue", "ai_calls")}
    all_scores = [c.insights["scorecard"]["score"] for c in ai_calls if c.insights]
    total["avg_call_score"] = round(sum(all_scores) / len(all_scores)) if all_scores else None
    total["connect_rate"] = round(100 * total["connected"] / total["calls"]) if total["calls"] else 0
    rows.sort(key=lambda r: (-r["won_value"], -r["calls"]))
    scope = "team" if user_id is None else f"u{user_id}"
    return {"date": day.isoformat(), "is_today": day == today, "scope": scope, "org": org.name, "people": rows, "total": total}


@router.get("/daily")
def daily_report(db: DB, user: CurrentUser, day: date | None = Query(None, alias="date"), user_id: int | None = None):
    tz = org_tz(db.get(Organization, user.org_id).timezone)
    day = day or utcnow().astimezone(tz).date()
    data = _daily_data(db, user, day, user_id)
    data["summary"] = report_out(latest_report(db, user, "daily", f"{data['date']}:{data['scope']}"))
    return data


DAILY_SYSTEM = f"""You are Qorvex Daily Report, writing the end-of-day sales summary a sales manager in India reads on WhatsApp.
You get one day's activity numbers for a team (or one rep). Be direct, warm and practical.

{COMMON_RULES}
- Cite numbers. Judge against common telecaller norms (e.g. 40-80 calls/day, connect rate around 40-60%) only as a rough guide.
- If the day is still in progress (is_today = true), say so and don't over-judge low numbers."""


@router.post("/daily/summary")
def daily_summary(db: DB, user: CurrentUser, day: date | None = Query(None, alias="date"), user_id: int | None = None):
    tz = org_tz(db.get(Organization, user.org_id).timezone)
    day = day or utcnow().astimezone(tz).date()
    data = _daily_data(db, user, day, user_id)
    if data["total"]["calls"] == 0 and data["total"]["stage_moves"] == 0 and data["total"]["new_leads"] == 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "No activity on this day to summarise.")
    payload = {k: v for k, v in data.items() if k != "org"}
    prompt = f"<data>\n{json.dumps(payload, default=str)}\n</data>\n\nReturn the daily summary JSON."
    result, model = run_ai(DAILY_SYSTEM, prompt, DailySummary, user=user, action="daily_report")
    if data["scope"] != "team":
        result.shoutout = None
    rep = save_report(db, user, "daily", f"{data['date']}:{data['scope']}", result.model_dump(mode="json"), model)
    return report_out(rep)
