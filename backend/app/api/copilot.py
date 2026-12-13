"""Sales Copilot: instant, honest replies to customer objections and questions during a call."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.ai.schemas import CopilotAnswer
from app.ai.service import COMMON_RULES, run_ai
from app.deps import DB, CurrentUser, get_lead_or_404
from app.models import CallAnalysis, Organization
from app.lead_fields import lead_details

router = APIRouter(prefix="/api", tags=["copilot"])

LANGUAGE_RULE = {
    "tanglish": "Tanglish: Tamil words written in Roman (English) letters, naturally mixed with English, the way people speak in Chennai. Polite: use 'sir'/'madam', 'neenga', 'unga'.",
    "tamil": "Tamil in Tamil script, polite spoken style.",
    "english": "Simple, polite Indian English.",
    "hindi": "Hinglish: Hindi in Roman letters mixed with English, polite ('aap').",
}

SYSTEM = f"""You are Qorvex Sales Copilot, a senior sales coach sitting beside an Indian sales executive during a live call.
The executive types what the customer just said (an objection, question or hesitation). Give lines they can SAY right now.

{COMMON_RULES}
- Spoken, short, natural: 1-3 sentences per script. No emojis, no bullet points inside scripts.
- Be honest and ethical: never invent discounts, offers, prices, approvals or facts; never pressure or create false urgency
  (no "book now or you'll miss the best price", no "prices will go up", no "only few units left" unless given in the data).
  If a fact is needed (exact price, loan approval), suggest checking and getting back with a specific time.
- Acknowledge the concern first, then move the conversation forward to a concrete next step.
- Return exactly 3 responses with styles: empathise, value, question."""


class CopilotIn(BaseModel):
    message: str = Field(min_length=2, max_length=1000)
    lead_id: int | None = None
    language: Literal["tanglish", "tamil", "english", "hindi"] = "tanglish"


@router.post("/copilot", response_model=CopilotAnswer)
def copilot(body: CopilotIn, db: DB, user: CurrentUser):
    org = db.get(Organization, user.org_id)
    ctx = [f"Selling company: {org.name if org else 'unknown'} (industry: {org.industry if org and org.industry else 'unknown'})"]
    if body.lead_id:
        lead = get_lead_or_404(db, user, body.lead_id)
        ctx += [
            f"Customer: {lead.name} | stage: {lead.stage} | city: {lead.city or 'unknown'}",
            f"Requirement: {lead.requirement or 'unknown'} | budget: {lead.budget or 'unknown'}",
        ]
        if lead.custom_fields:
            ctx.append(lead_details(lead))
        last = db.scalar(
            select(CallAnalysis).where(CallAnalysis.lead_id == lead.id, CallAnalysis.insights.is_not(None))
            .order_by(CallAnalysis.created_at.desc()).limit(1)
        )
        if last and last.insights:
            ctx.append(f"Last call summary: {last.insights.get('summary', '')}")
    prompt = (
        "<data>\n" + "\n".join(ctx) + f"\nCustomer just said: {body.message.strip()}\n</data>\n\n"
        f"Language for scripts and follow_up_question: {LANGUAGE_RULE[body.language]}\n"
        "Other fields in English. Return the JSON."
    )
    answer, _ = run_ai(SYSTEM, prompt, CopilotAnswer, user=user, action="copilot")
    order = {"empathise": 0, "value": 1, "question": 2}
    answer.responses = sorted(answer.responses, key=lambda r: order[r.style])[:3]
    answer.avoid = answer.avoid[:3]
    return answer
