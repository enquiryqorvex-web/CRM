"""Lead Research Engine: data health (duplicates, bad contacts, gaps), duplicate merge, AI lead brief."""

import re
from datetime import timedelta

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select, update

from app.ai.llm import AIError
from app.ai.schemas import LeadBrief
from app.ai.service import COMMON_RULES, latest_report, report_out, run_ai, save_report
from app.ai.web import fetch_page, website_from_email
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager, get_lead_or_404, scoped_leads
from app.models import OPEN_STAGES, Activity, ActivityType, CallAnalysis, Lead, Organization, Task
from app.services import compute_score, lead_out, normalize_phone
from app.lead_fields import lead_details

router = APIRouter(prefix="/api", tags=["lead-research"])
LIST_LIMIT = 50


# ---------------------------------------------------------------- data health
def _name_key(lead: Lead) -> str | None:
    if not lead.name or not lead.city:
        return None
    return re.sub(r"\s+", " ", lead.name.strip().lower()) + "|" + lead.city.strip().lower()


def _completeness(lead: Lead) -> int:
    checks = [
        bool(lead.phone or lead.email),
        bool(lead.city),
        bool(lead.source),
        bool(lead.requirement),
        bool(lead.budget or lead.deal_value),
        lead.owner_id is not None,
    ]
    return round(100 * sum(checks) / len(checks))


@router.get("/research/health")
def data_health(db: DB, user: CurrentUser):
    leads = db.scalars(scoped_leads(user)).all()
    now = utcnow()
    by_id = {l.id: l for l in leads}

    # Duplicate groups: union leads sharing a phone, an email, or the same name + city.
    parent = {l.id: l.id for l in leads}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    reasons: dict[frozenset, set[str]] = {}
    for key_fn, label in (
        (lambda l: l.phone, "Same phone"),
        (lambda l: l.email.lower() if l.email else None, "Same email"),
        (_name_key, "Same name & city"),
    ):
        seen: dict[str, int] = {}
        for l in leads:
            k = key_fn(l)
            if not k:
                continue
            if k in seen:
                a, b = find(seen[k]), find(l.id)
                if a != b:
                    parent[b] = a
                reasons.setdefault(frozenset((seen[k], l.id)), set()).add(label)
            else:
                seen[k] = l.id
    groups: dict[int, list[int]] = {}
    for l in leads:
        groups.setdefault(find(l.id), []).append(l.id)
    duplicates = []
    for ids in groups.values():
        if len(ids) < 2:
            continue
        labels = sorted({lab for pair, labs in reasons.items() if pair <= set(ids) for lab in labs})
        members = sorted((by_id[i] for i in ids), key=lambda l: l.created_at)
        duplicates.append({"reason": ", ".join(labels) or "Possible duplicate", "leads": [lead_out(m) for m in members]})
    duplicates.sort(key=lambda g: -len(g["leads"]))

    open_leads = [l for l in leads if l.stage in OPEN_STAGES]
    invalid = [l for l in leads if not (l.phone or l.email) or (l.phone and normalize_phone(l.phone) is None)]
    unassigned = [l for l in open_leads if l.owner_id is None]
    no_req = [l for l in open_leads if not (l.requirement or "").strip()]
    no_budget = [l for l in open_leads if not (l.budget or "").strip() and not l.deal_value]
    untouched = [
        l for l in open_leads
        if (l.last_contacted_at is None and now - l.created_at > timedelta(days=2))
        or (l.last_contacted_at is not None and now - l.last_contacted_at > timedelta(days=14))
    ]
    untouched.sort(key=lambda l: -l.deal_value)
    issue_ids = {l.id for l in invalid + unassigned + no_req + no_budget + untouched} | {m.id for g in duplicates for m in g["leads"]}

    def pack(rows):
        return {"count": len(rows), "items": [lead_out(l) for l in rows[:LIST_LIMIT]]}

    return {
        "total_leads": len(leads),
        "leads_with_issues": len(issue_ids),
        "avg_completeness": round(sum(_completeness(l) for l in leads) / len(leads)) if leads else 100,
        "duplicates": {"count": len(duplicates), "groups": duplicates[:LIST_LIMIT]},
        "invalid_contact": pack(invalid),
        "unassigned": pack(unassigned),
        "missing_requirement": pack(no_req),
        "missing_budget": pack(no_budget),
        "untouched": pack(untouched),
    }


class MergeIn(BaseModel):
    primary_id: int
    duplicate_ids: list[int] = Field(min_length=1, max_length=20)


@router.post("/research/merge")
def merge_leads(body: MergeIn, db: DB, user: Manager):
    if body.primary_id in body.duplicate_ids:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The primary lead can't also be a duplicate")
    primary = get_lead_or_404(db, user, body.primary_id)
    dups = [get_lead_or_404(db, user, i) for i in dict.fromkeys(body.duplicate_ids)]
    for d in dups:
        # Keep the best data: fill gaps on the primary, never overwrite what it already has.
        for f in ("phone", "email", "company", "city", "source", "requirement", "budget"):
            if not getattr(primary, f) and getattr(d, f):
                setattr(primary, f, getattr(d, f))
        primary.deal_value = max(primary.deal_value or 0, d.deal_value or 0)
        primary.tags = sorted(set(primary.tags or []) | set(d.tags or []))
        if d.last_contacted_at and (not primary.last_contacted_at or d.last_contacted_at > primary.last_contacted_at):
            primary.last_contacted_at = d.last_contacted_at
        for model in (Activity, Task, CallAnalysis):
            db.execute(update(model).where(model.lead_id == d.id).values(lead_id=primary.id))
        db.add(Activity(org_id=user.org_id, lead_id=primary.id, user_id=user.id, type=ActivityType.system,
                        content=f"Merged duplicate lead '{d.name}' (#{d.id}) into this lead"))
        db.flush()
        db.delete(d)
    primary.updated_at = utcnow()
    primary.score = compute_score(primary)
    db.commit()
    db.refresh(primary)
    return lead_out(primary)


# ---------------------------------------------------------------- AI lead brief
BRIEF_SYSTEM = f"""You are Qorvex Lead Research, a sharp B2B/B2C sales researcher for Indian sales teams.
Given everything the CRM knows about ONE lead (and optionally the text of their company website),
write a brief that helps a sales executive win the deal on the next call.

{COMMON_RULES}
- fit_score: judge fit between the lead and the SELLING company's industry/offer. Be conservative when data is thin.
- company: fill only from the provided website text; null when no website text is given."""


class BriefIn(BaseModel):
    website: str | None = Field(default=None, max_length=300)


def _brief_prompt(db, lead: Lead, org: Organization | None, page) -> str:
    acts = db.scalars(
        select(Activity).where(Activity.lead_id == lead.id).order_by(Activity.created_at.desc()).limit(20)
    ).all()
    calls = db.scalars(
        select(CallAnalysis).where(CallAnalysis.lead_id == lead.id, CallAnalysis.insights.is_not(None))
        .order_by(CallAnalysis.created_at.desc()).limit(3)
    ).all()
    lines = [
        f"Selling company: {org.name if org else 'unknown'} (industry: {org.industry if org and org.industry else 'unknown'})",
        f"Today: {utcnow():%d %b %Y}",
        "",
        f"Lead: {lead.name}",
        f"Stage: {lead.stage}" + (f" (lost: {lead.lost_reason})" if lead.lost_reason else ""),
        f"City: {lead.city or 'unknown'} | Source: {lead.source or 'unknown'} | Company: {lead.company or 'unknown'}",
        f"Requirement: {lead.requirement or 'unknown'}",
        lead_details(lead) or "Other lead details: none",
        f"Budget: {lead.budget or 'unknown'} | Deal value (INR): {lead.deal_value or 0:,.0f}",
        f"Created: {lead.created_at:%d %b %Y} | Last contact: {lead.last_contacted_at:%d %b %Y}" if lead.last_contacted_at
        else f"Created: {lead.created_at:%d %b %Y} | Last contact: never",
        f"Tags: {', '.join(lead.tags or []) or 'none'}",
        "",
        "Recent activity (newest first):",
    ]
    for a in acts:
        bits = [f"{a.created_at:%d %b}", a.type]
        if a.outcome:
            bits.append(a.outcome)
        if a.content:
            bits.append(a.content.replace("\n", " ")[:300])
        lines.append("- " + " | ".join(bits))
    if not acts:
        lines.append("- none")
    for c in calls:
        i = c.insights or {}
        lines.append(
            f"AI call analysis {c.created_at:%d %b}: {i.get('summary', '')} | objections: "
            + "; ".join(o.get("objection", "") for o in i.get("objections", []))
            + f" | competitors: {', '.join(i.get('competitors', [])) or 'none'}"
        )
    if page:
        lines += ["", f"Company website ({page.url}) title: {page.title or '-'}", f"Meta description: {page.description or '-'}",
                  f"Website text: {page.text}"]
    return "<data>\n" + "\n".join(lines) + "\n</data>\n\nWrite the lead brief JSON."


@router.get("/leads/{lead_id}/brief")
def get_brief(lead_id: int, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    return {"brief": report_out(latest_report(db, user, "lead_brief", str(lead.id))), "suggested_website": website_from_email(lead.email)}


@router.post("/leads/{lead_id}/brief")
def create_brief(lead_id: int, body: BriefIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    page = None
    if body.website and body.website.strip():
        try:
            page = fetch_page(body.website)
        except AIError as e:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, e.message) from e
    org = db.get(Organization, user.org_id)
    brief, model = run_ai(BRIEF_SYSTEM, _brief_prompt(db, lead, org, page), LeadBrief, user=user, action="lead_brief", ref=f"lead:{lead.id}")
    brief.fit_score = max(0, min(100, brief.fit_score))
    if page is None:
        brief.company = None
    content = brief.model_dump(mode="json") | {"website": page.url if page else None}
    rep = save_report(db, user, "lead_brief", str(lead.id), content, model)
    return {"brief": report_out(rep), "suggested_website": website_from_email(lead.email)}
