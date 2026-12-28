"""AI billing: meter every Gemini call and charge each company's wallet per AI action.

How it works
- Every AI feature runs inside `metered(org_id, action)`. Gemini calls made inside it report their tokens here
  (llm.py calls `record`), so we know the real cost of each action: tokens x the model's price x USD→INR.
- When the action succeeds, the company is charged the owner's price for that action (price list in the owner
  portal, "AI Spend"), and one `AiUsage` row is written: charged (₹ from the wallet) and cost (₹ we paid Google).
  Profit = charged - cost.
- Failed actions are never charged, but their Gemini cost is still recorded (we paid for it).
- With "Charge wallets" on, an action whose price is more than the wallet balance is refused up front with
  `NoCredits`. The core CRM keeps working; only AI features stop. With it off, usage and cost are still tracked.
- Local Whisper is free: it reports no tokens.
"""

from __future__ import annotations

import logging
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field

from sqlalchemy import update

from app.ai.llm import AIError
from app.core.database import SessionLocal, utcnow

log = logging.getLogger("qorvex.ai")

SETTINGS_KEY = "ai_billing"

# key: (label, unit, default price ₹, typical cost ₹ shown as a guide)
ACTIONS: dict[str, tuple[str, str, float, float]] = {
    "wa_auto_reply": ("WhatsApp auto-reply", "reply", 0.50, 0.20),
    "voice_note": ("Voice note", "voice note", 1.00, 0.30),
    "copilot": ("Sales Copilot", "answer", 0.50, 0.18),
    "lead_brief": ("AI lead brief", "brief", 1.00, 0.35),
    "call_analysis": ("Call recording analysis", "recording", 2.00, 0.60),
    "live_coach": ("Live Call Coach", "minute", 3.00, 1.00),
    "daily_report": ("Daily report summary", "report", 1.00, 0.25),
    "lost_deal": ("Lost Deal AI", "analysis", 2.00, 0.45),
    "wa_extract": ("WhatsApp AI extract", "extract", 0.50, 0.20),
    "flow_builder": ("AI flow builder", "flow", 2.00, 0.80),
    "resume_score": ("AI resume score", "resume", 1.00, 0.15),
    "resume_import": ("AI resume import", "resume", 1.50, 0.25),
    "screening_ai": ("AI screening review", "review", 0.50, 0.10),
    "screen_questions": ("AI screening questions", "set", 0.50, 0.10),
    "acct_order": ("AI Accounts: order read", "order", 1.00, 0.15),
}

# Gemini Developer API, paid tier, USD per 1M tokens: [input (text/image/audio), output incl. thinking].
# Source: aistudio.google.com/docs/pricing (Dec 2026). The Flash prices double on 1 Jan 2027: edit them in the portal.
MODEL_PRICES: dict[str, list[float]] = {
    "gemini-3.5-flash-lite": [0.30, 2.50],
    "gemini-3.6-flash": [0.75, 3.75],
    "gemini-3.8-flash": [0.75, 3.75],
}

DEFAULTS = {"charge_wallet": False, "usd_inr": 88.0, "low_balance_alert": 100.0, "prices": {k: v[2] for k, v in ACTIONS.items()},
            "model_prices": MODEL_PRICES}

LIVE_CLIP_SECONDS = 8  # the Live Call Coach sends one clip every 8 s (frontend CLIP_MS)


class NoCredits(AIError):
    def __init__(self, balance: float, price: float):
        super().__init__(f"AI credits are finished (wallet ₹{balance:g}, this needs ₹{price:g}). Ask your admin to top up the wallet.",
                         retryable=False)
        self.balance = balance
        self.price = price


# ------------------------------------------------------------------ settings
def load_settings(db=None) -> dict:
    from app.models import PlatformSetting

    own = db is None
    db = db or SessionLocal()
    try:
        row = db.get(PlatformSetting, SETTINGS_KEY)
        saved = dict(row.value or {}) if row else {}
    finally:
        if own:
            db.close()
    out = {**DEFAULTS, **{k: v for k, v in saved.items() if k in DEFAULTS}}
    out["prices"] = {**DEFAULTS["prices"], **{k: float(v) for k, v in (saved.get("prices") or {}).items() if k in ACTIONS}}
    out["model_prices"] = {**MODEL_PRICES, **(saved.get("model_prices") or {})}
    return out


def save_settings(db, values: dict) -> dict:
    from app.models import PlatformSetting

    cur = load_settings(db)
    cur.update({k: v for k, v in values.items() if k in DEFAULTS and v is not None})
    row = db.get(PlatformSetting, SETTINGS_KEY)
    if row:
        row.value = cur
    else:
        db.add(PlatformSetting(key=SETTINGS_KEY, value=cur))
    db.commit()
    return cur


def model_cost_usd(prices: dict[str, list[float]], model: str, input_tokens: int, output_tokens: int) -> float:
    p = prices.get(model)
    if p is None:  # unknown model: assume the most expensive known one, never under-count
        p = max(prices.values(), key=lambda x: x[0] + x[1]) if prices else [0, 0]
    return (input_tokens * p[0] + output_tokens * p[1]) / 1_000_000


# ------------------------------------------------------------------ metering
@dataclass
class Meter:
    org_id: int
    action: str
    input_tokens: int = 0
    output_tokens: int = 0
    calls: int = 0
    by_model: dict[str, list[int]] = field(default_factory=dict)
    extra_cost: float = 0.0  # ₹ paid to non-Gemini services for this action (e.g. Sarvam speech-to-text)


_current: ContextVar[Meter | None] = ContextVar("ai_meter", default=None)


def record(model: str, usage) -> None:
    """Called by llm.py after every successful Gemini response (usage = response.usage_metadata)."""
    m = _current.get()
    if m is None:
        if usage is not None:
            log.warning("Unmetered Gemini call (%s): wrap the feature in billing.metered()", model)
        return
    inp = int(getattr(usage, "prompt_token_count", 0) or 0)
    out = int(getattr(usage, "candidates_token_count", 0) or 0) + int(getattr(usage, "thoughts_token_count", 0) or 0)
    m.input_tokens += inp
    m.output_tokens += out
    m.calls += 1
    t = m.by_model.setdefault(model, [0, 0])
    t[0] += inp
    t[1] += out


def _balance(db, org_id: int) -> float:
    from app.models import Organization

    return float(db.query(Organization.wallet_balance).filter(Organization.id == org_id).scalar() or 0)


def check(org_id: int, action: str, units: float = 1) -> None:
    """Raise NoCredits when charging is on and the wallet can't pay for this action."""
    with SessionLocal() as db:
        s = load_settings(db)
        if not s["charge_wallet"]:
            return
        price = round(s["prices"].get(action, 0) * units, 2)
        bal = _balance(db, org_id)
        if price > 0 and bal < price:
            raise NoCredits(bal, price)


@contextmanager
def metered(org_id: int, action: str, *, units: float = 1, user_id: int | None = None, ref: str | None = None, precheck: bool = True):
    """Run one AI action: refuse it if the wallet is empty, meter its Gemini calls, charge it when it succeeds.
    Nested use joins the outer action (one charge)."""
    if _current.get() is not None:
        yield _current.get()
        return
    if precheck:
        check(org_id, action, units)
    meter = Meter(org_id=org_id, action=action)
    token = _current.set(meter)
    ok = False
    try:
        yield meter
        ok = True
    finally:
        _current.reset(token)
        try:
            _write(meter, units if ok else 0, user_id, ref, "ok" if ok else "failed")
        except Exception:  # billing must never break the feature itself
            log.exception("Could not record AI usage for org %s (%s)", org_id, action)


def _write(m: Meter, units: float, user_id: int | None, ref: str | None, status: str) -> None:
    from app.models import AiUsage, Organization

    if status == "failed" and m.calls == 0 and not m.extra_cost:
        return  # nothing was spent
    with SessionLocal() as db:
        s = load_settings(db)
        cost_usd = sum(model_cost_usd(s["model_prices"], model, t[0], t[1]) for model, t in m.by_model.items())
        cost = round(cost_usd * float(s["usd_inr"]) + m.extra_cost, 4)
        price = round(s["prices"].get(m.action, 0) * units, 2) if status == "ok" else 0.0
        charged = price if s["charge_wallet"] and price > 0 else 0.0
        if charged:
            db.execute(update(Organization).where(Organization.id == m.org_id)
                       .values(wallet_balance=func_round(Organization.wallet_balance - charged)))
        models = ", ".join(sorted(m.by_model)) or None
        db.add(AiUsage(org_id=m.org_id, user_id=user_id, action=m.action, units=units if status == "ok" else 0, charged=charged,
                       cost=cost, input_tokens=m.input_tokens, output_tokens=m.output_tokens, calls=m.calls, model=models,
                       status=status, ref=ref, created_at=utcnow()))
        db.commit()


def func_round(expr):
    from sqlalchemy import func

    return func.round(expr, 2)


def label(action: str) -> str:
    return ACTIONS.get(action, (action,))[0]
