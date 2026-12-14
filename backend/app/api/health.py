"""Customer Relationship Health Passport: list, one customer's passport, and the company's scoring rules."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from app import health as H
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, scoped_leads
from app.models import HealthSnapshot, Lead

router = APIRouter(prefix="/api/relationship-health", tags=["relationship-health"])

SCOPES = {"customers": "Won customers", "open": "Open deals", "all": "Everyone"}


def _scoped(user, scope: str, owner_id: int | None):
    q = scoped_leads(user).where(Lead.stage != "lost")
    if scope == "customers":
        q = q.where(Lead.stage == "won")
    elif scope == "open":
        q = q.where(Lead.stage != "won")
    if owner_id:
        q = q.where(Lead.owner_id == owner_id)
    return q


def _trend(db, ids: list[int], today) -> dict[int, int | None]:
    """Score about 30 days ago (closest snapshot at least 7 days old) for each lead."""
    target = today - timedelta(days=30)
    best: dict[int, tuple[int, int | None]] = {}
    for lid, day, score in db.execute(select(HealthSnapshot.lead_id, HealthSnapshot.day, HealthSnapshot.score).where(
            HealthSnapshot.lead_id.in_(ids), HealthSnapshot.day <= today - timedelta(days=7), HealthSnapshot.day >= today - timedelta(days=60))):
        gap = abs((day - target).days)
        if lid not in best or gap < best[lid][0]:
            best[lid] = (gap, score)
    return {lid: v[1] for lid, v in best.items()}


def _metric_rows(s: H.HealthSettings, r: dict) -> list[dict]:
    return [{"key": k, "label": H.LABEL[k], "score": r["parts"][k], "note": r["notes"].get(k), "enabled": s.metrics[k].enabled,
             "weight": s.metrics[k].weight} for k in H.METRICS]


@router.get("")
def list_health(db: DB, user: CurrentUser, scope: str = "customers", band: str | None = None, owner_id: int | None = None):
    if scope not in SCOPES:
        raise HTTPException(422, "Unknown scope")
    org = user.org
    s = H.settings_for(org)
    now = utcnow()
    leads = db.scalars(_scoped(user, scope, owner_id).limit(2000)).all()
    res = H.compute(db, org, leads, now)
    if H.record(db, org, res, now.date()):  # history builds up even before the background tick runs
        db.commit()
    before = _trend(db, list(res), now.date())
    items, counts = [], {"healthy": 0, "attention": 0, "at_risk": 0, "no_data": 0}
    scores = []
    for lead in leads:
        r = res[lead.id]
        counts[r["band"]] += 1
        if r["score"] is not None:
            scores.append(r["score"])
        old = before.get(lead.id)
        items.append({"id": lead.id, "name": lead.name, "company": lead.company, "stage": lead.stage, "deal_value": lead.deal_value,
                      "owner_id": lead.owner_id, "owner_name": lead.owner.name if lead.owner else None,
                      "score": r["score"], "band": r["band"], "parts": r["parts"], "reason": r["reasons"][0] if r["reasons"] else None,
                      "change": None if old is None or r["score"] is None else r["score"] - old})
    if band:
        items = [i for i in items if i["band"] == band]
    order = {"at_risk": 0, "attention": 1, "healthy": 2, "no_data": 3}
    items.sort(key=lambda i: (order[i["band"]], i["score"] if i["score"] is not None else 999, i["name"].lower()))
    return {"scope": scope, "settings": s.model_dump(), "items": items,
            "summary": {**counts, "total": len(leads), "average": round(sum(scores) / len(scores)) if scores else None}}


@router.get("/leads/{lead_id}")
def passport(lead_id: int, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    org = user.org
    s = H.settings_for(org)
    now = utcnow()
    r = H.compute(db, org, [lead], now)[lead.id]
    if H.record(db, org, {lead.id: r}, now.date()):
        db.commit()
    hist = db.execute(select(HealthSnapshot.day, HealthSnapshot.score).where(
        HealthSnapshot.lead_id == lead.id, HealthSnapshot.day >= now.date() - timedelta(days=180)).order_by(HealthSnapshot.day)).all()
    old = _trend(db, [lead.id], now.date()).get(lead.id)
    return {"lead_id": lead.id, "score": r["score"], "band": r["band"], "reasons": r["reasons"], "metrics": _metric_rows(s, r),
            "change": None if old is None or r["score"] is None else r["score"] - old,
            "history": [{"day": d.isoformat(), "score": sc} for d, sc in hist],
            "healthy_from": s.healthy_from, "attention_from": s.attention_from, "window_days": s.window_days}


@router.get("/settings")
def get_settings(user: CurrentUser):
    return {"settings": H.settings_for(user.org).model_dump(), "defaults": H.HealthSettings().model_dump(), "labels": H.LABEL}


class MetricIn(BaseModel):
    enabled: bool = True
    weight: int = Field(25, ge=0, le=100)


class SettingsIn(BaseModel):
    window_days: int = Field(90, ge=14, le=365)
    payment_days: int = Field(365, ge=30, le=1095)
    healthy_from: int = Field(80, ge=1, le=100)
    attention_from: int = Field(50, ge=0, le=99)
    metrics: dict[str, MetricIn]


@router.put("/settings")
def save_settings(body: SettingsIn, db: DB, user: Manager):
    if body.attention_from >= body.healthy_from:
        raise HTTPException(422, "'Needs attention' must start below 'Healthy'")
    metrics = {k: v for k, v in body.metrics.items() if k in H.METRICS}
    if not any(m.enabled and m.weight for m in metrics.values()):
        raise HTTPException(422, "Turn on at least one metric with a weight above 0")
    s = H.HealthSettings(**{**body.model_dump(exclude={"metrics"}), "metrics": {k: v.model_dump() for k, v in metrics.items()}})
    user.org.health_settings = s.model_dump()
    db.commit()
    return {"settings": H.settings_for(user.org).model_dump()}
