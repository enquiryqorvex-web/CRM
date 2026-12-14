"""Response-time SLA: settings, dashboard numbers, breach list. The sweep itself lives in app/sla/response.py."""

from __future__ import annotations

from datetime import UTC, timedelta

from fastapi import APIRouter
from sqlalchemy import select

from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, is_manager
from app.models import Lead, User
from app.sla import response as R
from app.sla_models import SlaBreach

router = APIRouter(prefix="/api/sla", tags=["sla"])


class SettingsIn(R.SlaSettings):
    pass


@router.get("/settings")
def get_settings_(user: CurrentUser):
    s = R.settings_for(user.org)
    s.pop("enabled_since", None)
    return {**s, "stages": R.OPEN_STAGES}


@router.put("/settings")
def save_settings(body: SettingsIn, db: DB, user: Manager):
    old = R.settings_for(user.org)
    data = body.model_dump(mode="json")
    if "silent_days" not in body.model_fields_set:  # the SLA page does not edit it; keep the Silent Leads value
        data["silent_days"] = old["silent_days"]
    data["stage_hours"] = {k: max(0.0, min(float(v), 24 * 90)) for k, v in data["stage_hours"].items() if k in R.OPEN_STAGES}
    # Turning it on starts the clock now: old leads aren't suddenly all "late".
    if data["enabled"] and (not old["enabled"] or not old["enabled_since"]):
        data["enabled_since"] = utcnow().isoformat()
    else:
        data["enabled_since"] = old["enabled_since"].isoformat() if old["enabled_since"] else None
    user.org.sla_settings = data
    db.commit()
    return get_settings_(user)


@router.post("/run")
def run_now(db: DB, user: Manager):
    opened = R.sweep_org(db, user.org)
    db.flush()
    R.alert(db, user.org, opened)
    db.commit()
    return {"opened": len(opened)}


def _scope(user: User):
    q = select(SlaBreach).where(SlaBreach.org_id == user.org_id)
    return q if is_manager(user) else q.where(SlaBreach.owner_id == user.id)


def breach_out(b: SlaBreach, lead: Lead | None, names: dict[int, str], now) -> dict:
    end = b.resolved_at or now
    return {
        "id": b.id, "kind": b.kind, "label": R.KIND_LABEL[b.kind], "stage": b.stage, "lead_id": b.lead_id,
        "lead_name": lead.name if lead else None, "lead_stage": lead.stage if lead else None, "owner_id": b.owner_id,
        "owner_name": names.get(b.owner_id) if b.owner_id else None, "due_at": b.due_at, "breached_at": b.breached_at,
        "resolved_at": b.resolved_at, "late_min": b.late_min if b.resolved_at else int((end - b.due_at).total_seconds() // 60),
    }


@router.get("/breaches")
def breaches(db: DB, user: CurrentUser, state: str = "open", kind: str | None = None, owner_id: int | None = None, days: int = 30):
    q = _scope(user)
    q = q.where(SlaBreach.resolved_at.is_(None)) if state == "open" else q.where(SlaBreach.resolved_at.is_not(None),
                                                                                    SlaBreach.resolved_at >= utcnow() - timedelta(days=max(1, min(days, 365))))
    if kind:
        q = q.where(SlaBreach.kind == kind)
    if owner_id is not None:
        q = q.where(SlaBreach.owner_id == owner_id)
    rows = db.scalars(q.order_by(SlaBreach.due_at.asc() if state == "open" else SlaBreach.resolved_at.desc()).limit(500)).all()
    leads = {lead.id: lead for lead in db.scalars(select(Lead).where(Lead.id.in_({b.lead_id for b in rows})))} if rows else {}
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    now = utcnow()
    return [breach_out(b, leads.get(b.lead_id), names, now) for b in rows]


@router.get("/lead/{lead_id}")
def lead_breaches(lead_id: int, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    rows = db.scalars(select(SlaBreach).where(SlaBreach.lead_id == lead.id, SlaBreach.resolved_at.is_(None))).all()
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == user.org_id)).all())
    now = utcnow()
    return [breach_out(b, lead, names, now) for b in rows]


@router.get("/summary")
def summary(db: DB, user: CurrentUser, days: int = 30):
    days = max(1, min(days, 365))
    org = user.org
    s = R.settings_for(org)
    now = utcnow()
    start = now - timedelta(days=days)
    leads_q = select(Lead).where(Lead.org_id == org.id, Lead.created_at >= start)
    if s["enabled_since"]:
        es = s["enabled_since"] if s["enabled_since"].tzinfo else s["enabled_since"].replace(tzinfo=UTC)
        leads_q = leads_q.where(Lead.created_at >= es)
    if not is_manager(user):
        leads_q = leads_q.where(Lead.owner_id == user.id)
    leads = db.scalars(leads_q).all()
    open_rows = db.scalars(_scope(user).where(SlaBreach.resolved_at.is_(None))).all()
    names = dict(db.execute(select(User.id, User.name).where(User.org_id == org.id, User.is_active.is_(True))).all())
    working = s["working_hours_only"]
    cal = R.calendar(org) if working else None

    per: dict[int | None, dict] = {}

    def row(uid):
        return per.setdefault(uid, {"owner_id": uid, "name": names.get(uid, "Unassigned") if uid else "Unassigned", "leads": 0, "responded": 0,
                                    "on_time": 0, "total_min": 0, "open_breaches": 0})

    for lead in leads:
        r = row(lead.owner_id)
        r["leads"] += 1
        if lead.first_response_at:
            created = lead.created_at if lead.created_at.tzinfo else lead.created_at.replace(tzinfo=UTC)
            mins = R.minutes_between(created, lead.first_response_at, org, working, cal)
            r["responded"] += 1
            r["total_min"] += mins
            if not s["first_response_min"] or mins <= s["first_response_min"]:
                r["on_time"] += 1
    for b in open_rows:
        row(b.owner_id)["open_breaches"] += 1
    reps = []
    for r in per.values():
        r["avg_min"] = round(r["total_min"] / r["responded"]) if r["responded"] else None
        r["on_time_pct"] = round(100 * r["on_time"] / r["responded"]) if r["responded"] else None
        r.pop("total_min")
        reps.append(r)
    reps.sort(key=lambda r: (-r["open_breaches"], r["name"]))
    responded = sum(r["responded"] for r in reps)
    on_time = sum(r["on_time"] for r in reps)
    total_min = sum((r["avg_min"] or 0) * r["responded"] for r in reps)
    by_kind = {k: 0 for k in R.KIND_LABEL}
    for b in open_rows:
        by_kind[b.kind] += 1
    return {
        "enabled": s["enabled"], "days": days, "open": len(open_rows), "open_by_kind": by_kind,
        "leads": len(leads), "responded": responded, "waiting": len(leads) - responded,
        "avg_first_response_min": round(total_min / responded) if responded else None,
        "on_time_pct": round(100 * on_time / responded) if responded else None, "target_min": s["first_response_min"],
        "reps": reps,
    }


@router.get("/badge")
def badge(db: DB, user: CurrentUser):
    from sqlalchemy import func

    n = db.scalar(select(func.count()).select_from(_scope(user).where(SlaBreach.resolved_at.is_(None)).subquery()))
    return {"open": n or 0}
