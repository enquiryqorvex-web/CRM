"""Live Call Coach, real-time mode: Sarvam stream relay, tip deck, streamed coach, wallet charges. Safe: temp DB,
fake Sarvam socket, fake Gemini.

    cd backend
    python -m tests.test_live_stream
"""

import json
import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["SARVAM_API_KEY"] = ""

from app.seed import seed  # noqa: E402

seed(reset=True)

from fastapi.testclient import TestClient  # noqa: E402

import app.ai.service as service  # noqa: E402
import app.api.live_stream as ls  # noqa: E402
from app.ai import billing  # noqa: E402
from app.ai.llm import GeminiProvider  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AiUsage, Organization  # noqa: E402


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:400]}"))
    if not cond:
        sys.exit(1)


# ---------------------------------------------------------------- fakes
class FakeSarvam:
    """Stands in for the Sarvam socket: records what is sent, replies with scripted events."""
    last = None

    def __init__(self, url, headers):
        self.url, self.headers, self.sent = url, headers, []
        self.events = [
            {"event": "session.begin", "request_id": "r1"},
            {"event": "vad.speech_start", "utterance_idx": 0},
            {"event": "transcript.partial", "utterance_idx": 0, "text": "rate romba"},
            {"event": "transcript.final", "utterance_idx": 0, "text": "rate romba jaasthi sir"},
            {"event": "transcript.final", "utterance_idx": 1, "text": "Thank you for watching."},  # silence hallucination
        ]
        FakeSarvam.last = self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def send(self, data):
        self.sent.append(data)
        if isinstance(data, str) and json.loads(data).get("event") == "end":
            self.events.append({"event": "session.end", "audio_duration_s": 1.0})

    def __aiter__(self):
        return self

    async def __anext__(self):
        import asyncio
        for _ in range(200):
            if self.events:
                return json.dumps(self.events.pop(0))
            await asyncio.sleep(0.01)
        raise StopAsyncIteration


ls.websockets.connect = lambda url, additional_headers=None, **kw: FakeSarvam(url, additional_headers)

DECK = {"cards": [{"key": k, "say": f"say {k}", "say_english": f"en {k}", "ask": f"ask {k}"} for k in
                  ("price", "family", "competitor", "later", "whatsapp", "loan", "location", "not_interested", "price")]}


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        FakeLLM.prompt = prompt
        return schema.model_validate(DECK)


STREAM = ("HEARD: Rate romba jaasthi sir\nSAY: Puriyudhu sir, breakup anuppuren.\nASK: Budget evlo sir?\nRISK: medium 55\n"
          "HEADLINE: Price worry\nSAY_EN: I understand, I'll send the breakup.\nMOOD: hesitant\n"
          "SIGNAL: price | rate romba jaasthi\nSIGNAL: loan | loan approval doubt\nAVOID: Don't discount\nMISSING: budget\n")


class FakeGemini(GeminiProvider):
    def __init__(self):  # no real client
        self.models, self.model = ["fake"], "fake"

    def stream_text(self, *, system, prompt, on_text, max_output_tokens=700):
        FakeGemini.system, FakeGemini.prompt = system, prompt
        for i in range(0, len(STREAM), 7):  # arrives in small pieces, like a real stream
            on_text(STREAM[i:i + 7])
        return STREAM


def wallet(org_id):
    with SessionLocal() as db:
        return db.get(Organization, org_id).wallet_balance


with TestClient(app) as c:
    def login(e):
        return c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"}).json()["access_token"]

    tp, tk = login("priya@qorvex.demo"), login("karthik@qorvex.demo")
    P = {"Authorization": "Bearer " + tp}
    lead = c.get("/api/leads?page_size=1", headers=P).json()["items"][0]
    org_id = c.get("/api/auth/me", headers=P).json()["org"]["id"]
    base = f"/api/leads/{lead['id']}/live"

    ok(c.get("/api/ai/status", headers=P).json()["live_streaming"] is False, "no Sarvam key -> live_streaming off")

    # ---- websocket: auth + setup errors
    with c.websocket_connect(f"{base}/stream") as ws:
        m = ws.receive_json()
        ok(m["type"] == "error" and m["code"] == "auth", "stream without a token is refused", m)
    with c.websocket_connect(f"{base}/stream", subprotocols=["qorvex.auth", tk]) as ws:
        m = ws.receive_json()
        ok(m["code"] == "auth" and "not found" in m["message"].lower(), "another rep's lead is refused", m)
    with c.websocket_connect(f"{base}/stream", subprotocols=["qorvex.auth", tp]) as ws:
        m = ws.receive_json()
        ok(m["code"] == "not_configured", "no SARVAM_API_KEY -> clear message", m)

    get_settings().sarvam_api_key = "test-key"
    ok(c.get("/api/ai/status", headers=P).json()["live_streaming"] is True, "with a Sarvam key -> live_streaming on")

    # ---- wallet: charging on, enough for one 30 s block only
    billing.save_settings(SessionLocal(), {"charge_wallet": True})
    with SessionLocal() as db:
        db.get(Organization, org_id).wallet_balance = 2.0
        db.commit()
    with c.websocket_connect(f"{base}/stream?lang=tanglish", subprotocols=["qorvex.auth", tp]) as ws:
        ok(ws.receive_json()["type"] == "ready", "stream opens: ready")
        f = FakeSarvam.last
        ok("language_code=ta-IN" in f.url and "mode=translit" in f.url and "sample_rate=16000" in f.url and "saaras" in f.url,
           "Sarvam asked for Tamil, Roman-letter Tanglish, 16 kHz", f.url)
        ok(f.headers == {"api-subscription-key": "test-key"}, "Sarvam key sent as a header from the server only")
        ws.send_bytes(b"\x00\x01" * 1600)  # 100 ms of audio
        got = [ws.receive_json() for _ in range(3)]
        ok([g["type"] for g in got] == ["speech_start", "partial", "final"], "relays speech start, partial and final words", got)
        ok(got[2]["text"] == "rate romba jaasthi sir", "final text relayed")
        ok(wallet(org_id) == 0.5, "first 30 s charged up front (₹1.5 of ₹2)", wallet(org_id))
        ws.send_bytes(b"\x00" * (ls.BLOCK_BYTES + 10))  # past 30 s: next block can't be paid
        m = ws.receive_json()
        ok(m["type"] == "error" and m["code"] == "no_credits", "when 30 s more can't be paid, the stream says so", m)
    ok(any(isinstance(s, bytes) and len(s) == 3200 for s in FakeSarvam.last.sent), "audio forwarded to Sarvam")
    with SessionLocal() as db:
        u = db.query(AiUsage).filter(AiUsage.action == "live_coach").order_by(AiUsage.id.desc()).first()
        ok(u and u.charged == 1.5 and u.cost > 0, "usage row records the charge and the Sarvam cost", (u.charged, u.cost) if u else None)

    with c.websocket_connect(f"{base}/stream", subprotocols=["qorvex.auth", tp]) as ws:
        m = ws.receive_json()
        ok(m["code"] == "no_credits", "empty wallet -> refused before connecting to Sarvam", m)
    billing.save_settings(SessionLocal(), {"charge_wallet": False})

    # big frames are split under Sarvam's 16 KB limit; "end" closes the Sarvam session
    with c.websocket_connect(f"{base}/stream", subprotocols=["qorvex.auth", tp]) as ws:
        ws.receive_json()
        ws.send_bytes(b"\x00" * 40_000)
        [ws.receive_json() for _ in range(3)]
        ws.send_text("end")
    sizes = [len(s) for s in FakeSarvam.last.sent if isinstance(s, bytes)]
    ok(sizes == [16000, 16000, 8000], "frames split to Sarvam's 16 KB limit", sizes)
    ok(any(isinstance(s, str) and json.loads(s)["event"] == "end" for s in FakeSarvam.last.sent), "end of call closes the Sarvam session")

    # ---- tip deck
    service.get_llm = lambda: FakeLLM()
    r = c.post(f"{base}/deck", headers=P, json={"language": "tanglish"})
    keys = [x["key"] for x in r.json()["cards"]]
    ok(r.status_code == 200 and keys == ["price", "family", "competitor", "later", "whatsapp", "loan", "location", "not_interested"],
       "deck: one personal card per worry, duplicates dropped", keys)
    ok(lead["name"] in FakeLLM.prompt and "Tanglish" in FakeLLM.prompt, "deck prompt has the lead and the language")
    ok(c.post(f"{base}/deck", headers={"Authorization": "Bearer " + tk}, json={}).status_code == 404, "deck scoped to own leads")

    # ---- streamed coach
    body = {"transcript": "[00:03] Rep: vanakkam sir\n[00:09] Rate romba jaasthi sir", "language": "tanglish"}
    r = c.post(f"{base}/coach/stream", headers=P, json=body)
    ok(r.status_code == 503, "streamed coach without Gemini -> 503")
    ls.get_llm = lambda: FakeGemini()
    r = c.post(f"{base}/coach/stream", headers=P, json=body)
    evs = [json.loads(x) for x in r.text.splitlines() if x.strip()]
    ok(r.status_code == 200 and r.headers["content-type"].startswith("application/x-ndjson"), "streamed coach answers as NDJSON")
    partial = [e["v"] for e in evs if e["f"] == "say_now" and e.get("partial")]
    ok(len(partial) >= 2 and partial[-1].startswith("Puriyudhu"), "'Say this now' arrives word by word", partial)
    order = [e["f"] for e in evs if not e.get("partial")]
    ok(order.index("heard") < order.index("say_now") < order.index("risk"), "heard, then say, then risk", order)
    done = evs[-1]
    ok(done["f"] == "done", "stream ends with the full coaching")
    d = done["v"]
    ok(d["heard"] == "Rate romba jaasthi sir" and d["say_now"].startswith("Puriyudhu") and d["ask_next"] == "Budget evlo sir?", "fields parsed", d)
    ok([s["type"] for s in d["signals"]] == ["price"], "invented worry (loan) dropped, real quote kept", d["signals"])
    ok(d["risk_level"] == "medium" and d["risk_score"] == 55 and d["customer_mood"] == "hesitant", "risk and mood parsed")
    ok(d["avoid"] == ["Don't discount"] and d["still_missing"] == ["budget"], "avoid and missing parsed")
    ok("OUTPUT FORMAT" in FakeGemini.system and "GROUNDING" in FakeGemini.system and "vanakkam" in FakeGemini.prompt, "uses the grounded coach prompt")
    ok(c.post(f"{base}/coach/stream", headers={"Authorization": "Bearer " + tk}, json=body).status_code == 404, "streamed coach scoped to own leads")

    # ---- parser edge cases
    p = ls.CoachStreamParser("customer: naan vera project paakuren")
    p.feed("**HEARD:** something never said\nRISK: HIGH 90\n")
    d = p.finish()[-1]["v"]
    ok(d["heard"] == "" and d["risk_level"] == "medium" and d["risk_score"] <= 60, "made-up 'heard' blanked; high risk without evidence toned down", d)

print("\nAll live streaming checks passed.")
