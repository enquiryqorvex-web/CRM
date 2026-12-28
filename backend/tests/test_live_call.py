"""Tests for the Live Call Coach and production setup. Safe: temp DB, fake Whisper + fake LLM.

    cd backend
    python -m tests.test_live_call
"""

import os
import sys
import tempfile
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["LIVE_STT_PROVIDER"] = "local_whisper"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.ai.service as service  # noqa: E402
import app.api.live as live  # noqa: E402
from app.ai.llm import AIError, GeminiProvider  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.main import app  # noqa: E402

COACH = dict(heard="Rate romba jaasthi ah irukku sir", risk_level="high", risk_score=140, customer_mood="hesitant", headline="Price worry: show the breakup.",
             signals=[{"type": "price", "evidence": "rate romba jaasthi"}] * 5, say_now="Puriyudhu sir…", say_now_english="I understand, sir…",
             ask_next="Budget evlo sir?", avoid=["a", "b", "c"], still_missing=["budget", "timeline", "decision maker", "next step"])
prompts: list[str] = []
clips: list[dict] = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        prompts.append(prompt)
        return schema.model_validate(COACH)


def fake_clip(path, *, language=None, context="", wait_s=20):
    clips.append({"exists": Path(path).exists(), "language": language, "context": context})
    return "Rate romba jaasthi ah irukku sir", "ta"


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:300]}"))
    if not cond:
        sys.exit(1)


AUDIO = b"\x1aE\xdf\xa3" + b"0" * 4000  # looks like a webm clip; Whisper is faked

with TestClient(app) as c:
    def tok(e):
        return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"}).json()["access_token"]}

    P, K = tok("priya@qorvex.demo"), tok("karthik@qorvex.demo")
    lead = c.get("/api/leads?page_size=1", headers=P).json()["items"][0]
    url = f"/api/leads/{lead['id']}/live"
    live.transcribe_clip = fake_clip

    # ---- transcribe
    r = c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "false"})
    ok(r.status_code == 422 and "agreed" in r.json()["detail"], "no consent -> 422")
    r = c.post(f"{url}/transcribe", headers=K, files={"file": ("c.webm", AUDIO)}, data={"consent": "true"})
    ok(r.status_code == 404, "other rep's lead -> 404")
    r = c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "true", "language": "ta", "context": "x" * 900})
    ok(r.status_code == 200 and "jaasthi" in r.json()["text"], "clip transcribed")
    ok(clips[-1]["exists"] and clips[-1]["language"] == "ta" and len(clips[-1]["context"]) == 300, "temp file passed, language + trimmed context")
    ok(not any((Path(TMP) / "uploads" / "live-tmp").iterdir()), "live audio deleted after transcription")
    r = c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", b"tiny")}, data={"consent": "true"})
    ok(r.status_code == 200 and r.json()["text"] == "", "empty clip -> empty text, Whisper not called")
    ok(c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "true", "language": "fr"}).status_code == 422, "bad language -> 422")

    live.transcribe_clip = lambda *a, **k: ("Thank you for watching.", "en")
    ok(c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "true"}).json()["text"] == "", "Whisper silence hallucination filtered")

    def busy(*a, **k):
        raise AIError("Whisper is busy", busy=True)

    live.transcribe_clip = busy
    ok(c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "true"}).status_code == 503, "Whisper busy -> 503")

    # ---- Gemini live transcription (the default provider)
    get_settings().live_stt_provider = "gemini"
    r = c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO, "audio/webm;codecs=opus")}, data={"consent": "true"})
    ok(r.status_code == 503 and "GEMINI_API_KEY" in r.json()["detail"], "gemini live STT without key -> 503 with hint")
    sent = {}
    fake_gemini = GeminiProvider.__new__(GeminiProvider)
    fake_gemini.transcribe_audio = lambda **kw: sent.update(kw) or "Customer: Vera project la 70 lakhs sir"
    live.get_llm = lambda: fake_gemini
    r = c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO, "audio/webm;codecs=opus")},
               data={"consent": "true", "language": "", "context": "Rep: vanakkam sir"})
    ok(r.status_code == 200 and r.json()["text"].startswith("Customer:"), "gemini transcribes clip")
    ok(sent["mime_type"] == "audio/webm" and sent["data"] == AUDIO and "Tanglish" in sent["instructions"] and "vanakkam" in sent["instructions"],
       "gemini gets clean mime, audio, Tanglish rule and context")
    ok(not (Path(TMP) / "uploads" / "live-tmp").exists() or not any((Path(TMP) / "uploads" / "live-tmp").iterdir()), "no audio written to disk")

    def gem_busy(**kw):
        raise AIError("busy", busy=True)

    fake_gemini.transcribe_audio = gem_busy
    ok(c.post(f"{url}/transcribe", headers=P, files={"file": ("c.webm", AUDIO)}, data={"consent": "true"}).status_code == 503, "gemini busy -> 503")

    # ---- coach
    body = {"transcript": "[00:05] Rate romba jaasthi ah irukku sir, vera project um paakuren", "language": "tanglish"}
    r = c.post(f"{url}/coach", headers=P, json=body)
    ok(r.status_code == 503 and "GEMINI_API_KEY" in r.json()["detail"], "no AI key -> 503 with hint")
    service.get_llm = lambda: FakeLLM()
    r = c.post(f"{url}/coach", headers=P, json=body)
    j = r.json()
    ok(r.status_code == 200 and j["risk_level"] == "high", "coach returns risk")
    ok(j["risk_score"] == 100 and len(j["signals"]) == 3 and len(j["avoid"]) == 2 and len(j["still_missing"]) == 3, "coach output clamped")
    ok(lead["name"] in prompts[-1] and "vera project" in prompts[-1] and "Tanglish" in prompts[-1], "prompt has lead, transcript, language")
    long = {"transcript": "a" * 20000 + "LATEST WORDS", "language": "english"}
    c.post(f"{url}/coach", headers=P, json=long)
    ok("LATEST WORDS" in prompts[-1] and prompts[-1].count("a" * 9000) == 0, "long transcript keeps only the recent part")
    ok(c.post(f"{url}/coach", headers=K, json=body).status_code == 404, "coach scoped to own leads")

    # ---- grounding: the coach may only react to what the customer really said
    saved = dict(COACH)
    COACH.update(heard="Loan approval kidaikuma nu doubt", signals=[{"type": "loan", "evidence": "loan approval doubt irukku"},
                                                                  {"type": "price", "evidence": "rate romba jaasthi"}])
    j = c.post(f"{url}/coach", headers=P, json=body).json()
    ok([s["type"] for s in j["signals"]] == ["price"], "invented worry (loan, never said) is dropped; real quote kept", j["signals"])
    ok(j["heard"] == "", "'heard' that is not in the transcript is blanked", j["heard"])
    COACH.update(heard="", signals=[{"type": "competitor", "evidence": "they went to another builder"}], risk_level="high", risk_score=90)
    j = c.post(f"{url}/coach", headers=P, json=body).json()
    ok(j["signals"] == [] and j["risk_level"] == "medium" and j["risk_score"] <= 60, "'high risk' with nothing the customer said is toned down", j)
    ok("GROUNDING" in live.SYSTEM, "prompt tells the AI to stay on what was said")
    COACH.clear(); COACH.update(saved)

    # ---- end of call: transcript saved through Call Intelligence
    r = c.post(f"/api/leads/{lead['id']}/calls", headers=P, data={"transcript": body["transcript"], "consent": "false"})
    ok(r.status_code == 201 and r.json()["source"] == "transcript", "live transcript saved for full analysis")

# ---- repeated words between clips are dropped
from app.api.live import drop_repeat  # noqa: E402

ctx = "[00:00] Customer: Hello? Yes, who is this?\n[00:08] Customer: Oh yes, I had enquired on your website last week. I am looking"
ok(drop_repeat("Customer: Oh yes, I had enquired on your website last week. I am looking for a 2 BHK.", ctx) == "Customer: For a 2 BHK.",
   "clip that rewrites the previous sentence keeps only the new words")
ok(drop_repeat("Customer: Hello? Yes, who is this?", ctx) == "", "clip that only repeats earlier words -> empty")
ok(drop_repeat("Customer: My budget is 75 lakhs.", ctx) == "Customer: My budget is 75 lakhs.", "new speech unchanged")
ok(drop_repeat("Rep: Sure.", "") == "Rep: Sure.", "start of call unchanged")
dump = "Customer: Hello? Yes, who is this? Customer: Oh yes, I had enquired on your website last week. I am looking"
ok(drop_repeat(dump, ctx) == "", "silent clip answered with the whole context -> empty")
ok(drop_repeat("Customer: I am looking. Can I get a loan?", ctx) == "Customer: Can I get a loan?", "repeat then new words -> new words only")

print("ALL LIVE CALL TESTS PASSED")
