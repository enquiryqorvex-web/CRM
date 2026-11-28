"""End-to-end tests for AI Call Intelligence. Safe: uses a temporary database and upload folder.

    cd backend
    python -m tests.test_call_intelligence            # API + permissions + apply flow (fake LLM)
    python -m tests.test_call_intelligence sample.wav # also runs real local Whisper on your recording

The LLM is faked so no Gemini key or quota is used. The audio part needs any short English call recording.
"""

import os
import sys
import tempfile
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
WAV = sys.argv[1] if len(sys.argv) > 1 else None

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.ai.pipeline as pipeline  # noqa: E402
from app.main import app  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")
tomorrow = (datetime.now(IST) + timedelta(days=1)).replace(hour=11, minute=0).strftime("%Y-%m-%dT%H:%M")
captured = {}


class FakeLLM:
    name, model = "fake", "fake-1"

    def __init__(self, **over):
        self.over = over

    def generate_structured(self, *, system, prompt, schema):
        captured["prompt"] = prompt
        d = dict(
            summary="Customer wants a 3BHK near OMR, budget 75 lakhs, comparing Casagrand.",
            call_outcome="connected", customer_language="English", interest_level="hot", sentiment="positive",
            requirement="3 BHK ready-to-move apartment near OMR IT corridor", budget="75 lakhs", budget_value_inr=7500000,
            timeline="Within 2 months", decision_makers="Wife", competitors=["Casagrand"],
            objections=[{"objection": "Price feels high", "handled_well": False, "suggested_response": "Explain value and EMI."}],
            customer_questions=["Loan options?"], next_action="Send price breakup on WhatsApp",
            followup_at=tomorrow, followup_reason="Confirm site visit", suggested_stage="demo", lost_reason=None,
            whatsapp_message="Hi Karthik, sharing the price breakup as discussed.",
            scorecard={"asked_requirement": True, "asked_budget": True, "asked_timeline": False, "handled_objections": False,
                       "set_next_step": True, "score": 140, "strengths": ["a", "b", "c", "d"], "coaching_tips": ["x"]},
        )
        d.update(self.over)
        return schema.model_validate(d)


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    def tok(e):
        r = c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"})
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, K, M = tok("priya@qorvex.demo"), tok("karthik@qorvex.demo"), tok("manager@qorvex.demo")
    st = c.get("/api/ai/status", headers=P).json()
    ok(st["llm"]["configured"] is False and "GEMINI_API_KEY" in st["llm"]["hint"], "status: Gemini not configured, with hint")
    lid = c.get("/api/leads?stage=interested&page_size=1", headers=P).json()["items"][0]["id"]
    other = c.get("/api/leads?page_size=1", headers=K).json()["items"][0]["id"]

    # 1. No key -> failed with a clear message
    r = c.post(f"/api/leads/{lid}/calls", headers=P, data={"transcript": "Customer wants a 3BHK near OMR with 75 lakh budget."})
    ok(r.status_code == 201, "paste transcript accepted")
    cid = r.json()["id"]
    g = c.get(f"/api/calls/{cid}", headers=P).json()
    ok(g["status"] == "failed" and "GEMINI_API_KEY" in g["error"], f"no key -> failed: {g['error']}")

    # 2. Retry with fake LLM -> ready, sanitized
    pipeline.get_llm = lambda: FakeLLM()
    ok(c.post(f"/api/calls/{cid}/retry", headers=P).status_code == 200, "retry accepted")
    g = c.get(f"/api/calls/{cid}", headers=P).json()
    ins = g["insights"]
    ok(g["status"] == "ready", "retry -> ready")
    ok(ins["scorecard"]["score"] == 100 and len(ins["scorecard"]["strengths"]) == 3, "score clamped, lists trimmed")
    ok(ins["followup_at"] == tomorrow, "future follow-up kept")
    ok("<call_transcript>" in captured["prompt"] and "Current stage: interested" in captured["prompt"], "prompt has CRM context + transcript")
    ok(c.post(f"/api/calls/{cid}/retry", headers=P).status_code == 409, "retry on ready call -> 409")

    # 3. Sanitize edge cases
    pipeline.get_llm = lambda: FakeLLM(followup_at="2020-01-01T10:00", suggested_stage="interested")
    cid2 = c.post(f"/api/leads/{lid}/calls", headers=P, data={"transcript": "x" * 40}).json()["id"]
    ins2 = c.get(f"/api/calls/{cid2}", headers=P).json()["insights"]
    ok(ins2["followup_at"] is None and ins2["suggested_stage"] is None, "past follow-up + same stage dropped")
    pipeline.get_llm = lambda: FakeLLM(suggested_stage="lost", lost_reason=None)
    cid3 = c.post(f"/api/leads/{lid}/calls", headers=P, data={"transcript": "x" * 40}).json()["id"]
    ok(c.get(f"/api/calls/{cid3}", headers=P).json()["insights"]["suggested_stage"] is None, "lost without reason dropped")

    # 4. Validation + access control
    ok(c.post(f"/api/leads/{lid}/calls", headers=P, data={"transcript": "short"}).status_code == 422, "short transcript -> 422")
    ok(c.post(f"/api/leads/{lid}/calls", headers=P, data={}).status_code == 422, "empty request -> 422")
    wav = open(WAV, "rb").read() if WAV else b"RIFF0000WAVEfmt "
    ok(c.post(f"/api/leads/{lid}/calls", headers=P, files={"file": ("a.wav", wav, "audio/wav")}).status_code == 422, "audio without consent -> 422")
    r = c.post(f"/api/leads/{lid}/calls", headers=P, files={"file": ("a.exe", b"xx", "application/octet-stream")}, data={"consent": "true"})
    ok(r.status_code == 415, "bad extension -> 415")
    ok(c.post(f"/api/leads/{other}/calls", headers=P, data={"transcript": "x" * 40}).status_code == 404, "rep blocked on other rep's lead")
    ok(c.get(f"/api/calls/{cid}", headers=K).status_code == 404, "rep blocked from other rep's call")
    ok(c.get(f"/api/calls/{cid}", headers=M).status_code == 200, "manager can read team call")

    # 5. Real audio -> local Whisper -> fake LLM (only when a recording is given)
    if not WAV:
        print("SKIP audio tests (pass a .wav/.mp3 path to run local Whisper)")
    pipeline.get_llm = lambda: FakeLLM()
    if not WAV:
        print("ALL CALL INTELLIGENCE TESTS PASSED (audio skipped)")
        sys.exit(0)
    r = c.post(f"/api/leads/{lid}/calls", headers=P, files={"file": ("karthik-call.wav", wav, "audio/wav")}, data={"consent": "true"})
    acid = r.json()["id"]
    a = c.get(f"/api/calls/{acid}", headers=P).json()
    ok(a["status"] == "ready" and len(a["transcript"] or "") > 10 and a["has_audio"],
       f"audio transcribed ({a['stt_model']}, lang={a['language']})")
    ok(c.get(f"/api/calls/{acid}/audio", headers=P).status_code == 200, "audio playback endpoint")

    # 6. Apply
    past = (datetime.now(IST) - timedelta(hours=1)).isoformat()
    ok(c.post(f"/api/calls/{acid}/apply", headers=P, json={"followup_override": past}).status_code == 422, "past follow-up override -> 422")
    r = c.post(f"/api/calls/{acid}/apply", headers=P, json={
        "apply_requirement": True, "apply_budget": True, "apply_deal_value": True, "apply_stage": True,
        "apply_followup": True, "mark_hot": True, "notes": "Will bring wife"})
    ok(r.status_code == 200 and r.json()["status"] == "applied", "apply -> applied")
    L = c.get(f"/api/leads/{lid}", headers=P).json()
    ok(L["stage"] == "demo" and L["budget"] == "75 lakhs" and L["deal_value"] == 7500000 and "hot" in L["tags"], "lead stage/budget/value/tag updated")
    want = datetime.fromisoformat(tomorrow).replace(tzinfo=IST)
    got = datetime.fromisoformat(L["next_followup_at"])
    ok(got == want, f"follow-up stored correctly in IST ({got.astimezone(IST):%d %b %H:%M})")
    acts = c.get(f"/api/leads/{lid}/activities", headers=P).json()
    ok(any(x["type"] == "call" and "AI call summary" in (x["content"] or "") and "Will bring wife" in x["content"] and x["duration_sec"] == a["duration_sec"] for x in acts),
       "call activity with AI summary + notes + duration")
    ok(any(x["type"] == "stage_change" and "Site visit" in (x["content"] or "") for x in acts), "stage change logged")
    ok(any(t["lead_id"] == lid for t in c.get("/api/tasks?scope=upcoming", headers=P).json()), "follow-up task created")
    ok(c.post(f"/api/calls/{acid}/apply", headers=P, json={}).status_code == 409, "apply twice -> 409")

    # 7. Lists + delete-lead cascade
    ok(len(c.get(f"/api/leads/{lid}/calls", headers=P).json()) == 4, "lead call list")
    ok(len(c.get("/api/calls", headers=M).json()) == 4, "manager sees team calls")
    ok(len(c.get("/api/calls", headers=K).json()) == 0, "other rep sees none")
    ok(c.delete(f"/api/leads/{lid}", headers=M).status_code == 204, "delete lead that has calls")
    ok(not os.listdir(f"{TMP}/uploads/1"), "audio files removed with the lead")

print("ALL CALL INTELLIGENCE TESTS PASSED")
