"""Business logic shared across routes: scoring, phone normalisation, serialisation helpers.

Scoring is rule-based in Phase 1. Phase 3 (AI Lead Research) replaces `compute_score`
with a model that also uses research signals — keep the 0-100 contract.
"""

import math
import re
from datetime import datetime, timedelta, tzinfo
from zoneinfo import ZoneInfo

from app.core.database import utcnow
from app.models import Activity, Lead, Stage, Task
from app.schemas import ActivityOut, LeadOut, TaskOut

STAGE_BASE = {
    Stage.new: 35,
    Stage.contacted: 40,
    Stage.interested: 60,
    Stage.demo: 72,
    Stage.negotiation: 82,
    Stage.won: 0,
    Stage.lost: 0,
}


def compute_score(lead: Lead, now: datetime | None = None) -> int:
    stage = Stage(lead.stage or Stage.new)  # defaults aren't applied until flush
    if stage in (Stage.won, Stage.lost):
        return 0
    now = now or utcnow()
    score = STAGE_BASE.get(stage, 30)
    # Bigger deals matter more (log scale, max +10 at ~1 crore).
    if lead.deal_value and lead.deal_value > 0:
        score += min(10, int(math.log10(lead.deal_value + 1) * 10 / 7))
    # Speed-to-lead: fresh leads convert far better when called fast.
    if stage == Stage.new and (lead.created_at is None or now - lead.created_at < timedelta(days=2)):
        score += 12
    # Overdue follow-ups are revenue leaking.
    if lead.next_followup_at and lead.next_followup_at < now:
        score += 8
    # Interested but untouched for a week = going cold.
    if lead.last_contacted_at and now - lead.last_contacted_at > timedelta(days=7) and stage != Stage.new:
        score -= 10
    # The rep's own read of the lead (hot / warm / cold), or the AI's "hot" tag from a call.
    if lead.temperature == "hot" or "hot" in (lead.tags or []):
        score += 6
    elif lead.temperature == "cold":
        score -= 6
    return max(1, min(100, score))


def org_tz(name: str | None) -> tzinfo:
    try:
        return ZoneInfo(name or "Asia/Kolkata")
    except Exception:
        return ZoneInfo("UTC")


def day_bounds(tz: tzinfo, now: datetime | None = None) -> tuple[datetime, datetime]:
    """Start and end of 'today' in the org's timezone, returned as aware datetimes."""
    local = (now or utcnow()).astimezone(tz)
    start = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return start, start + timedelta(days=1)


_PHONE_STRIP = re.compile(r"[^\d+]")


def normalize_phone(raw: object) -> str | None:
    """Normalise Indian numbers to +91XXXXXXXXXX. Returns None when clearly invalid."""
    if raw is None:
        return None
    s = str(raw).strip()
    if s.endswith(".0"):  # Excel stores numbers as floats
        s = s[:-2]
    s = _PHONE_STRIP.sub("", s)
    if not s:
        return None
    digits = s.lstrip("+")
    if len(digits) == 10 and digits[0] in "6789":
        return "+91" + digits
    if len(digits) == 11 and digits.startswith("0") and digits[1] in "6789":
        return "+91" + digits[1:]
    if len(digits) == 12 and digits.startswith("91") and digits[2] in "6789":
        return "+" + digits
    if s.startswith("+") and 8 <= len(digits) <= 15:  # international
        return s
    return None


def lead_out(lead: Lead) -> LeadOut:
    out = LeadOut.model_validate(lead)
    out.owner_name = lead.owner.name if lead.owner else None
    return out


def activity_out(a: Activity) -> ActivityOut:
    out = ActivityOut.model_validate(a)
    out.user_name = a.user.name if a.user else None
    return out


def task_out(t: Task) -> TaskOut:
    out = TaskOut.model_validate(t)
    out.lead_name = t.lead.name if t.lead else None
    out.lead_phone = t.lead.phone if t.lead else None
    out.assignee_name = t.assignee.name if t.assignee else None
    return out
