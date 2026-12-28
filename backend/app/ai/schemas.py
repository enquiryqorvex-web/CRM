"""The structured output the LLM must return for a call. Provider-agnostic.

Keep this schema simple (objects, strings, numbers, booleans, enums, lists, nullable) so any
provider's JSON-schema mode can enforce it. Every response is also validated here with Pydantic.
"""

from typing import Literal

from pydantic import BaseModel, Field

# Must match frontend/src/lib/constants.ts LOST_REASONS exactly.
LOST_REASONS = (
    "Price too high",
    "Chose competitor",
    "No requirement now",
    "Postponed purchase",
    "Location not suitable",
    "Loan not approved",
    "Not reachable",
    "Wrong number / fake lead",
)

StageName = Literal["new", "contacted", "interested", "demo", "negotiation", "won", "lost"]
OutcomeName = Literal["connected", "no_answer", "busy", "callback", "wrong_number", "not_interested"]
LostReason = Literal[
    "Price too high",
    "Chose competitor",
    "No requirement now",
    "Postponed purchase",
    "Location not suitable",
    "Loan not approved",
    "Not reachable",
    "Wrong number / fake lead",
]


class Objection(BaseModel):
    objection: str = Field(description="The customer's concern, in one short English sentence.")
    handled_well: bool = Field(description="True if the sales executive addressed it convincingly.")
    suggested_response: str = Field(description="A better reply the executive could use next time (1-2 sentences, English).")


class Scorecard(BaseModel):
    asked_requirement: bool
    asked_budget: bool
    asked_timeline: bool
    handled_objections: bool = Field(description="True if objections were handled well, or none came up.")
    set_next_step: bool = Field(description="True if a concrete next step with a time was agreed.")
    score: int = Field(description="Overall call quality from 0 to 100.")
    strengths: list[str] = Field(description="Up to 3 things the executive did well.")
    coaching_tips: list[str] = Field(description="Up to 3 specific, actionable improvements.")


class FieldUpdate(BaseModel):
    field: str = Field(description="Key of a lead field from the <lead_fields> list, exactly as written there.")
    value: str = Field(description="New value from the call. For select fields use one of the listed options; dates as YYYY-MM-DD; numbers as plain digits.")
    evidence: str = Field(description="Short quote or paraphrase of what the customer said that gives this value.")


class CallInsights(BaseModel):
    summary: str = Field(description="3-5 sentence English summary of the call.")
    call_outcome: OutcomeName
    customer_language: str = Field(description="Language(s) the customer spoke, e.g. 'Tamil + English'.")
    interest_level: Literal["hot", "warm", "cold", "not_interested"]
    sentiment: Literal["positive", "neutral", "negative"]
    requirement: str | None = Field(description="What the customer wants, in English. null if not discussed.")
    budget: str | None = Field(description="Budget as the customer said it, e.g. '60-70 lakhs'. null if not discussed.")
    budget_value_inr: float | None = Field(
        description="Budget as a single number in rupees (use the upper end of a range; 1 lakh = 100000, 1 crore = 10000000). null if not discussed."
    )
    timeline: str | None = Field(description="When the customer plans to buy/decide. null if not discussed.")
    decision_makers: str | None = Field(description="Who else decides (spouse, parents, boss). null if not mentioned.")
    competitors: list[str] = Field(description="Competitor companies/projects/products mentioned. Empty if none.")
    objections: list[Objection]
    customer_questions: list[str] = Field(description="Questions the customer asked that need follow-up.")
    next_action: str = Field(description="The single most important next action for the sales executive.")
    followup_at: str | None = Field(
        description="Agreed or recommended follow-up as local time 'YYYY-MM-DDTHH:MM' (24h). Must be in the future. null if the deal is won/lost or no follow-up makes sense."
    )
    followup_reason: str | None
    suggested_stage: StageName | None = Field(description="Pipeline stage the lead should move to after this call. null to keep the current stage.")
    lost_reason: LostReason | None = Field(description="Only when suggested_stage is 'lost'. Otherwise null.")
    field_updates: list[FieldUpdate] = Field(
        default_factory=list,
        description="Lead fields the customer gave a value for on this call, including corrections to values the CRM already has. Only fields from <lead_fields>; skip anything not said or unchanged.",
    )
    whatsapp_message: str = Field(
        description="A short, polite follow-up WhatsApp message to the customer, in the customer's language and script style (Tanglish in Roman script if they spoke Tanglish)."
    )
    scorecard: Scorecard


# ---------------------------------------------------------------- Lead Research: AI lead brief
class CompanyProfile(BaseModel):
    name: str | None
    industry: str | None
    what_they_do: str | None = Field(description="1-2 sentences, from the website text only.")
    services: list[str] = Field(description="Up to 6 products/services they offer.")
    size_hint: str | None = Field(description="e.g. 'small local business', 'mid-size, multiple branches'. null if unclear.")
    location_hint: str | None


class LeadBrief(BaseModel):
    snapshot: str = Field(description="2-3 sentence English summary of who this lead is and where the deal stands.")
    priority: Literal["hot", "warm", "cold"]
    priority_reason: str = Field(description="One sentence explaining the priority.")
    fit_score: int = Field(description="0-100: how well this lead fits what the selling company offers, from the evidence.")
    customer_needs: list[str] = Field(description="Up to 4 needs/requirements, evidence-based.")
    buying_signals: list[str] = Field(description="Up to 4 positive signals seen in the data. Empty if none.")
    risks: list[str] = Field(description="Up to 4 risks or blockers (price, competitor, decision maker, going cold).")
    recommended_pitch: str = Field(description="2-3 sentences the sales executive should lead with on the next call.")
    questions_to_ask: list[str] = Field(description="3-5 open questions to ask next.")
    next_best_action: str
    company: CompanyProfile | None = Field(description="Only when website text is provided. Otherwise null.")


# ---------------------------------------------------------------- Sales Copilot
class CopilotResponse(BaseModel):
    style: Literal["empathise", "value", "question"]
    script: str = Field(description="What the sales executive can say, 1-3 short spoken sentences, in the requested language.")
    script_english: str = Field(description="Same script in simple English (repeat it if the requested language is English).")


class CopilotAnswer(BaseModel):
    what_customer_means: str = Field(description="The real concern behind the customer's words, one sentence.")
    responses: list[CopilotResponse] = Field(description="Exactly 3 options: one empathise, one value, one question-led.")
    follow_up_question: str = Field(description="One probing question to ask next, in the requested language.")
    avoid: list[str] = Field(description="Up to 3 things NOT to say or do.")
    next_step: str = Field(description="The concrete next step to propose on this call.")


# ---------------------------------------------------------------- Live Call Coach
class RiskSignal(BaseModel):
    type: Literal["price", "competitor", "delay", "trust", "not_interested", "decision_maker", "location", "loan", "other"]
    evidence: str = Field(description="The customer's own words, copied exactly from the transcript (max 15 words). Never a paraphrase.")


class LiveCoach(BaseModel):
    # First on purpose: the model must find what the customer actually said before it decides anything else.
    heard: str = Field(description="The customer's most recent meaningful words, copied exactly from the transcript (max 20 words). "
                       "Empty string if the customer has not said anything clear yet.")
    risk_level: Literal["low", "medium", "high"] = Field(description="How likely the lead is to be lost if the call continues as it is now.")
    risk_score: int = Field(description="0-100 chance of losing this lead based on the conversation so far.")
    customer_mood: Literal["positive", "neutral", "hesitant", "negative"]
    headline: str = Field(description="One short English line for the rep about what is happening NOW, based only on the transcript, "
                          "e.g. 'Price worry: give the breakup, don't discount' or 'Going well: ask for a visit date'.")
    signals: list[RiskSignal] = Field(description="Up to 3 loss signals heard most recently. Empty if none.")
    say_now: str = Field(description="What the rep should say next, 1-2 short spoken sentences, in the requested language. "
                         "It must answer the words in `heard` directly.")
    say_now_english: str = Field(description="Same line in simple English.")
    ask_next: str = Field(description="One question to ask next, in the requested language. Never something already answered in the call or known data.")
    avoid: list[str] = Field(description="Up to 2 things NOT to say right now.")
    still_missing: list[str] = Field(description="Up to 3 of: requirement, budget, timeline, decision maker, next step, that are NOT yet "
                                     "known from this call or the known data.")


DECK_KEYS = ("price", "family", "competitor", "later", "whatsapp", "loan", "location", "not_interested")


class DeckCard(BaseModel):
    key: Literal["price", "family", "competitor", "later", "whatsapp", "loan", "location", "not_interested"]
    say: str = Field(description="What the rep says if the customer raises this, 1-2 short spoken sentences, in the requested language, "
                     "using this lead's details.")
    say_english: str = Field(description="Same line in simple English.")
    ask: str = Field(description="One follow-up question, in the requested language.")


class LiveDeck(BaseModel):
    cards: list[DeckCard] = Field(description="Exactly one card per key: price, family, competitor, later, whatsapp, loan, location, not_interested.")


# ---------------------------------------------------------------- Lost Deal AI
class RootCause(BaseModel):
    cause: str
    evidence: str = Field(description="The numbers/patterns from the data that show it.")


class TeamAction(BaseModel):
    action: str
    owner: Literal["owner", "manager", "sales team", "marketing"]
    impact: Literal["high", "medium", "low"]


class LostDealInsights(BaseModel):
    headline: str = Field(description="One sentence: the single most important finding.")
    key_findings: list[str] = Field(description="3-5 findings, each citing numbers from the data.")
    root_causes: list[RootCause] = Field(description="2-4 root causes.")
    actions: list[TeamAction] = Field(description="3-5 specific actions to win more deals.")
    win_back_tip: str = Field(description="How to re-approach lost leads that may come back.")


# ---------------------------------------------------------------- Daily report
class DailySummary(BaseModel):
    headline: str = Field(description="One sentence summary of the day.")
    highlights: list[str] = Field(description="2-4 positives, citing numbers.")
    concerns: list[str] = Field(description="0-4 problems to fix, citing numbers. Empty if none.")
    shoutout: str | None = Field(description="One rep to appreciate and why, or null if not a team report.")
    tomorrow_focus: list[str] = Field(description="2-3 concrete priorities for tomorrow.")
