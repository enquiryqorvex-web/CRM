"""Live Call Coach, real-time mode (Sarvam streaming speech-to-text + streamed Gemini advice).

Flow (browser drives it):
  1. Call starts: POST /live/deck -> Gemini writes a personal tip card for each common worry (price, family, competitor,
     later, WhatsApp brush-off, loan, location, not interested) for THIS lead. The browser keeps them, so when the
     customer says one of those things the card shows instantly (no AI wait).
  2. WS /live/stream -> the browser streams 16 kHz PCM from the laptop mic; this server relays it to Sarvam
     (the key never reaches the browser) and relays words back: partial text while someone speaks, final text when
     they pause. The wallet is charged per 30 s of audio, up front.
  3. After each finished sentence: POST /live/coach/stream -> the same grounded coach as /live/coach, but written
     word by word (NDJSON), so "Say this now" starts appearing in about a second.
Clip mode (/live/transcribe + /live/coach) stays as the fallback when no Sarvam key is set.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from typing import Literal
from urllib.parse import urlencode

import websockets
from fastapi import APIRouter, HTTPException, WebSocket, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from starlette.websockets import WebSocketDisconnect, WebSocketState

from app.ai import billing
from app.ai.llm import AIError, GeminiProvider, get_llm, llm_status
from app.ai.schemas import DECK_KEYS, LiveDeck
from app.ai.service import run_ai
from app.api.copilot import LANGUAGE_RULE
from app.api.live import _HALLUCINATIONS, MAX_COACH_CHARS, SYSTEM, CoachIn, said_in
from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.security import decode_access_token
from app.deps import DB, CurrentUser, get_lead_or_404, scoped_leads
from app.lead_fields import lead_details
from app.models import CallAnalysis, Lead, Organization, User
from app.modules import allowed

log = logging.getLogger("qorvex.live")
router = APIRouter(prefix="/api/leads/{lead_id}/live", tags=["live-call"])

SAMPLE_RATE = 16_000
BLOCK_SECONDS = 30  # wallet charged per 30 s of streamed audio, before it is used
BLOCK_BYTES = SAMPLE_RATE * 2 * BLOCK_SECONDS  # 16-bit mono
MAX_FRAME = 16_000  # Sarvam's per-frame limit (500 ms)
AUTH_PROTOCOL = "qorvex.auth"  # browser sends ["qorvex.auth", <token>] as WebSocket subprotocols (no headers in browsers)

# Language picked on the call screen -> Sarvam language + output style.
# Tanglish: Roman letters (translit), so it reads the way reps type and matches the quick-tip phrases.
STT_LANG = {"tanglish": ("ta-IN", "translit"), "tamil": ("ta-IN", "transcribe"), "english": ("en-IN", "transcribe"), "hindi": ("hi-IN", "translit")}


def sarvam_url(language: str) -> str:
    code, mode = STT_LANG.get(language, STT_LANG["tanglish"])
    q = {
        "language_code": code, "model": get_settings().sarvam_model, "mode": mode, "stream_type": "fast",
        "encoding": "linear16", "sample_rate": SAMPLE_RATE, "endpointing": "vad",
        "silence_duration_ms": 450,  # a short pause ends the sentence: the coach reacts sooner
        "min_speech_duration_ms": 200,
    }
    return f"{get_settings().sarvam_ws_url}?{urlencode(q)}"


def _charge_block(org_id: int, user_id: int, lead_id: int) -> None:
    """Charge the next 30 s of live coaching. Raises billing.NoCredits when the wallet can't cover it."""
    units = BLOCK_SECONDS / 60
    with billing.metered(org_id, "live_coach", units=units, user_id=user_id, ref=f"lead:{lead_id}") as m:
        m.extra_cost = round(units * get_settings().sarvam_inr_per_min, 4)


def _ws_user(token: str | None, path: str, lead_id: int) -> tuple[tuple[int, int] | None, tuple[int, str] | None]:
    """(org_id, user_id) or a (close code, message) error, using the same rules as normal API calls."""
    with SessionLocal() as db:
        uid = decode_access_token(token) if token else None
        user = db.get(User, uid) if uid else None
        if not user or not user.is_active or not user.org.is_active:
            return None, (4401, "Not signed in. Refresh the page and sign in again.")
        if not allowed(user.org, path):
            return None, (4403, "AI Calling is not part of your plan. Contact Qorvex to turn it on.")
        if not db.scalar(scoped_leads(user).where(Lead.id == lead_id)):
            return None, (4404, "Lead not found.")
        return (user.org_id, user.id), None


@router.websocket("/stream")
async def live_stream(websocket: WebSocket, lead_id: int, lang: str = "tanglish"):
    protos = [p.strip() for p in websocket.headers.get("sec-websocket-protocol", "").split(",") if p.strip()]
    token = protos[1] if len(protos) >= 2 and protos[0] == AUTH_PROTOCOL else None
    who, err = await asyncio.to_thread(_ws_user, token, websocket.url.path, lead_id)
    await websocket.accept(subprotocol=AUTH_PROTOCOL if token else None)

    async def fail(code: str, message: str, close: int = 4000):
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.send_json({"type": "error", "code": code, "message": message})
            await websocket.close(close)

    if err:
        return await fail("auth", err[1], err[0])
    org_id, user_id = who
    key = get_settings().sarvam_api_key.strip()
    if not key:
        return await fail("not_configured", "Live streaming is not set up (SARVAM_API_KEY is empty).")
    try:
        await asyncio.to_thread(_charge_block, org_id, user_id, lead_id)
    except billing.NoCredits as e:
        return await fail("no_credits", e.message, 4402)

    prepaid = BLOCK_BYTES
    received = 0
    try:
        async with websockets.connect(sarvam_url(lang), additional_headers={"api-subscription-key": key}, open_timeout=10, max_size=2**20) as up:

            async def from_browser():
                nonlocal received, prepaid
                while True:
                    msg = await websocket.receive()
                    if msg["type"] == "websocket.disconnect":
                        return
                    data = msg.get("bytes")
                    if data:
                        received += len(data)
                        if received > prepaid:  # next 30 s, charged before it is used
                            try:
                                await asyncio.to_thread(_charge_block, org_id, user_id, lead_id)
                            except billing.NoCredits as e:
                                await websocket.send_json({"type": "error", "code": "no_credits", "message": e.message})
                                return
                            prepaid += BLOCK_BYTES
                        for i in range(0, len(data), MAX_FRAME):
                            await up.send(data[i:i + MAX_FRAME])
                    elif msg.get("text") == "end":
                        await up.send(json.dumps({"event": "end"}))

            async def from_sarvam():
                async for raw in up:
                    try:
                        ev = json.loads(raw)
                    except (TypeError, ValueError):
                        continue
                    kind = ev.get("event")
                    if kind in ("transcript.partial", "transcript.final"):
                        text = (ev.get("text") or "").strip()
                        if not text or _HALLUCINATIONS.match(text):
                            continue
                        await websocket.send_json({"type": "final" if kind == "transcript.final" else "partial",
                                                   "idx": ev.get("utterance_idx"), "text": text})
                    elif kind in ("vad.speech_start", "vad.speech_end"):
                        await websocket.send_json({"type": kind.split(".", 1)[1], "idx": ev.get("utterance_idx")})
                    elif kind == "error":
                        code = ev.get("code") or "error"
                        log.warning("Sarvam stream error %s: %s", code, ev.get("message"))
                        friendly = {
                            "invalid_subscription_key": "Sarvam rejected the API key. Check SARVAM_API_KEY in backend/.env.",
                            "inactivity_timeout": "No audio for a while, so live transcription stopped.",
                        }.get(code, f"Live transcription error: {ev.get('message') or code}")
                        await websocket.send_json({"type": "error", "code": f"stt_{code}", "message": friendly})
                        if ev.get("is_fatal"):
                            return
                    elif kind == "session.end":
                        return

            await websocket.send_json({"type": "ready"})
            tasks = [asyncio.create_task(from_browser()), asyncio.create_task(from_sarvam())]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            for t in done:
                if t.exception() and not isinstance(t.exception(), (WebSocketDisconnect, websockets.ConnectionClosed)):
                    log.warning("Live stream task failed: %r", t.exception())
    except websockets.InvalidStatus as e:
        code = getattr(e.response, "status_code", 0)
        msg = "Sarvam rejected the API key. Check SARVAM_API_KEY in backend/.env." if code in (401, 403) else \
            "Sarvam credits are finished. Top up your Sarvam account." if code == 402 else f"Sarvam refused the connection ({code})."
        return await fail("stt_rejected", msg, 4502)
    except (OSError, asyncio.TimeoutError, websockets.WebSocketException) as e:
        log.warning("Could not reach Sarvam: %r", e)
        return await fail("stt_unreachable", "Could not reach Sarvam for live transcription. Check the internet connection.", 4503)
    if websocket.client_state == WebSocketState.CONNECTED:
        await websocket.close()


# ------------------------------------------------------------------ tip deck
def _lead_context(db, user, lead) -> list[str]:
    org = db.get(Organization, user.org_id)
    ctx = [
        f"Selling company: {org.name if org else 'unknown'} (industry: {org.industry if org and org.industry else 'unknown'})",
        f"Customer: {lead.name} | stage: {lead.stage} | city: {lead.city or 'unknown'} | source: {lead.source or 'unknown'}",
        f"Known requirement: {lead.requirement or 'unknown'} | known budget: {lead.budget or 'unknown'}",
    ]
    if lead.custom_fields:
        ctx.append(lead_details(lead))
    last = db.scalar(
        select(CallAnalysis).where(CallAnalysis.lead_id == lead.id, CallAnalysis.insights.is_not(None))
        .order_by(CallAnalysis.created_at.desc()).limit(1)
    )
    if last and last.insights:
        ctx.append(f"Previous call summary (background only): {last.insights.get('summary', '')}")
    return ctx


DECK_SYSTEM = """You prepare a sales executive in India for a phone call that is about to start. For each common worry a
customer may raise, write what the executive should say, tailored to THIS customer's known details (requirement,
budget, city, last call). Rules: honest and calm; acknowledge the worry, then move to a small concrete next step
(visit, call-back time, sending specific details). Never invent discounts, offers, approvals, prices or facts not in
the data. Spoken and short: 1-2 sentences, no emojis."""


class DeckIn(BaseModel):
    language: Literal["tanglish", "tamil", "english", "hindi"] = "tanglish"


@router.post("/deck", response_model=LiveDeck)
def live_deck(lead_id: int, body: DeckIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    language = body.language
    prompt = (
        "<data>\n" + "\n".join(_lead_context(db, user, lead)) + "\n</data>\n\n"
        f"Worries, one card each: {', '.join(DECK_KEYS)}.\n"
        "Meaning: price = too costly / over budget; family = must discuss with family or boss; competitor = looking at "
        "other options; later = call later / will think; whatsapp = 'send details on WhatsApp' as a brush-off; loan = "
        "loan / EMI doubts; location = too far / location doubts; not_interested = just enquiring / not interested.\n"
        f"Language for say and ask: {LANGUAGE_RULE[language]}\nReturn the JSON."
    )
    deck, _ = run_ai(DECK_SYSTEM, prompt, LiveDeck, user=user, action="live_coach", units=0, ref=f"lead:{lead_id}")
    seen: set[str] = set()
    deck.cards = [c for c in deck.cards if not (c.key in seen or seen.add(c.key))]
    return deck


# ------------------------------------------------------------------ streamed coach
STREAM_FORMAT = """
OUTPUT FORMAT (plain text, not JSON). Write these lines in this order, each on its own line, nothing else.
SAY comes first because the Rep reads it while you write the rest: start it immediately.
SAY: <what the Rep should say now, 1-2 short spoken sentences, in the requested language; answers the customer's latest words directly>
ASK: <one question to ask next, in the requested language; never something already answered>
HEARD: <the customer's latest meaningful words that SAY answers, copied exactly from the transcript; empty if nothing clear>
RISK: <low|medium|high> <0-100>
HEADLINE: <one short English line about what is happening now>
SAY_EN: <the SAY line in simple English>
MOOD: <positive|neutral|hesitant|negative>
SIGNAL: <price|competitor|delay|trust|not_interested|decision_maker|location|loan|other> | <customer's exact words>
AVOID: <one thing not to say right now>
MISSING: <one of: requirement, budget, timeline, decision maker, next step; only if not yet known>
SIGNAL lines: 0-3 (none if the customer raised no concern). AVOID: 0-2 lines. MISSING: 0-3 lines."""

FIELD = {"HEARD": "heard", "SAY": "say_now", "ASK": "ask_next", "RISK": "risk", "HEADLINE": "headline", "SAY_EN": "say_now_english",
         "MOOD": "customer_mood", "SIGNAL": "signals", "AVOID": "avoid", "MISSING": "still_missing"}
SIGNAL_TYPES = {"price", "competitor", "delay", "trust", "not_interested", "decision_maker", "location", "loan", "other"}
MOODS = {"positive", "neutral", "hesitant", "negative"}


class CoachStreamParser:
    """Turns Gemini's line-by-line text into events for the browser, checking every quote against the transcript."""

    def __init__(self, transcript: str):
        self.transcript = transcript
        self.buf = ""
        self.sent_partial = ""
        self.c: dict = {"heard": "", "risk_level": "low", "risk_score": 0, "customer_mood": "neutral", "headline": "", "signals": [],
                        "say_now": "", "say_now_english": "", "ask_next": "", "avoid": [], "still_missing": []}

    @staticmethod
    def _split(line: str) -> tuple[str | None, str]:
        head, sep, rest = line.partition(":")
        key = head.strip().upper().lstrip("*-# ").rstrip("* ")
        return (key, rest.strip().strip("*").strip()) if sep and key in FIELD else (None, "")

    def _line(self, line: str) -> list[dict]:
        key, val = self._split(line)
        if not key:
            return []
        c = self.c
        if key == "HEARD":
            c["heard"] = val if val and said_in(val, self.transcript) else ""
            return [{"f": "heard", "v": c["heard"]}]
        if key == "RISK":
            words = val.lower().replace("|", " ").replace("%", " ").split()
            level = next((w for w in words if w in ("low", "medium", "high")), "low")
            score = next((int(w) for w in words if w.isdigit()), {"low": 20, "medium": 50, "high": 80}[level])
            c["risk_level"], c["risk_score"] = level, max(0, min(100, score))
            return [{"f": "risk", "v": {"risk_level": level, "risk_score": c["risk_score"]}}]
        if key == "SIGNAL":
            kind, _, quote = val.partition("|")
            kind, quote = kind.strip().lower(), quote.strip().strip('"“”')
            if kind in SIGNAL_TYPES and quote and len(c["signals"]) < 3 and said_in(quote, self.transcript):
                c["signals"].append({"type": kind, "evidence": quote})
                return [{"f": "signals", "v": c["signals"]}]
            return []
        if key in ("AVOID", "MISSING"):
            field, cap = ("avoid", 2) if key == "AVOID" else ("still_missing", 3)
            if val and len(c[field]) < cap:
                c[field].append(val)
                return [{"f": field, "v": c[field]}]
            return []
        if key == "MOOD":
            c["customer_mood"] = val.lower() if val.lower() in MOODS else "neutral"
            return []
        c[FIELD[key]] = val
        return [{"f": FIELD[key], "v": val}]

    def feed(self, delta: str) -> list[dict]:
        out: list[dict] = []
        self.buf += delta
        while "\n" in self.buf:
            line, self.buf = self.buf.split("\n", 1)
            out += self._line(line)
        # "Say this now" word by word, before its line is finished
        key, val = self._split(self.buf)
        if key == "SAY" and val and val != self.sent_partial:
            self.sent_partial = val
            out.append({"f": "say_now", "v": val, "partial": True})
        return out

    def finish(self) -> list[dict]:
        out = self._line(self.buf) if self.buf.strip() else []
        self.buf = ""
        c = self.c
        if not c["signals"] and c["risk_level"] == "high" and not c["heard"]:  # "high" needs something the customer said
            c["risk_level"], c["risk_score"] = "medium", min(c["risk_score"], 60)
        if not c["headline"]:
            c["headline"] = "Keep the conversation going"
        return out + [{"f": "done", "v": c}]


@router.post("/coach/stream")
async def live_coach_stream(lead_id: int, body: CoachIn, db: DB, user: CurrentUser):
    lead = get_lead_or_404(db, user, lead_id)
    llm = get_llm()
    if not isinstance(llm, GeminiProvider):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, llm_status()["hint"] or "AI is not configured (GEMINI_API_KEY).")
    transcript = body.transcript.strip()
    if len(transcript) > MAX_COACH_CHARS:
        transcript = "…" + transcript[-MAX_COACH_CHARS:]
    prompt = (
        "<data>\n" + "\n".join(_lead_context(db, user, lead)) + "\n</data>\n\n"
        "<live_transcript>\n" + transcript + "\n</live_transcript>\n\n"
        f"Language for SAY and ASK: {LANGUAGE_RULE[body.language]}\nAll other lines in English."
    )
    org_id, user_id = user.org_id, user.id
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()

    def work():  # one thread for the whole call, so billing's per-action context stays put
        try:
            with billing.metered(org_id, "live_coach", units=0, user_id=user_id, ref=f"lead:{lead_id}"):
                llm.stream_text(system=SYSTEM + "\n" + STREAM_FORMAT, prompt=prompt,
                                on_text=lambda d: loop.call_soon_threadsafe(q.put_nowait, ("d", d)))
            loop.call_soon_threadsafe(q.put_nowait, ("end", None))
        except AIError as e:
            loop.call_soon_threadsafe(q.put_nowait, ("err", e.message))
        except Exception:
            log.exception("Live coach stream failed")
            loop.call_soon_threadsafe(q.put_nowait, ("err", "The AI coach could not answer. The quick tips still work."))

    threading.Thread(target=work, daemon=True).start()

    async def events():
        parser = CoachStreamParser(transcript)
        while True:
            kind, val = await q.get()
            batch = parser.feed(val) if kind == "d" else parser.finish() if kind == "end" else [{"f": "error", "v": val}]
            for ev in batch:
                yield json.dumps(ev, ensure_ascii=False) + "\n"
            if kind != "d":
                return

    return StreamingResponse(events(), media_type="application/x-ndjson", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
