"""Phone calls: ingest (lead matching, analysis, unmatched inbox, timeline), CRM review endpoints, Gemini audio prep.

Safe: temporary database, fake speech-to-text and fake LLM (no network).

    cd backend
    python -m tests.test_phone
"""

import io
import math
import os
import struct
import sys
import tempfile
import wave
from datetime import datetime, timedelta, timezone
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.ai.pipeline as pipeline  # noqa: E402
from app.ai.llm import AIError  # noqa: E402
from app.api.phone import CallRejected, ingest_call  # noqa: E402
from app.ai.stt import Transcript, to_speech_opus  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import CallAnalysis, PhoneCall, User  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
transcribed = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        return schema.model_validate(dict(
            summary="Customer wants a 2 BHK in Velachery.", call_outcome="connected", customer_language="English",
            interest_level="warm", sentiment="positive", requirement="2 BHK in Velachery", budget="75 lakhs",
            budget_value_inr=7500000, timeline=None, decision_makers=None, competitors=[], objections=[],
            customer_questions=[], next_action="Call back Saturday", followup_at=None, followup_reason=None,
            suggested_stage=None, lost_reason=None, whatsapp_message="Hi",
            field_updates=[{"field": "city", "value": "Velachery", "evidence": "flat in Velachery"}],
            scorecard={"asked_requirement": True, "asked_budget": True, "asked_timeline": False, "handled_objections": True,
                       "set_next_step": True, "score": 70, "strengths": [], "coaching_tips": []},
        ))


def fake_transcribe(path):
    transcribed.append(path)
    assert Path(path).exists(), "audio must be on disk when transcribing"
    return Transcript(text="[00:00] Rep: Hello sir\n[00:03] Customer: I want a 2 BHK in Velachery, budget 75 lakhs.",
                      language="en", language_probability=0.9, duration_sec=120, model="fake-stt")


pipeline.get_llm = lambda: FakeLLM()
pipeline.transcribe = fake_transcribe


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def when(minutes_ago=30):
    return datetime.now(IST) - timedelta(minutes=minutes_ago)


AUDIO = object()  # marker: "this call has a recording"
saved_files: list[Path] = []


def sine_wav(seconds=3, rate=8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(seconds * rate)))
    return buf.getvalue()


with TestClient(app) as c:
    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, K, M = jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("manager@qorvex.demo")
    me_p = c.get("/api/auth/me", headers=P).json()

    # ---- leads to call
    p_leads = [l for l in c.get("/api/leads?page_size=200", headers=P).json()["items"] if l["phone"]]
    k_leads = [l for l in c.get("/api/leads?page_size=200", headers=K).json()["items"] if l["phone"]]
    lead, lead2, lead3 = p_leads[0], p_leads[1], p_leads[2]
    k_lead = k_leads[0]
    local = lead["phone"][3:]  # +91XXXXXXXXXX -> XXXXXXXXXX

    class Resp:  # same shape the old HTTP helper returned, so the checks below read the same
        def __init__(self, out):
            self._j = out.model_dump(mode="json")

        def json(self):
            return self._j

    def upload(cid, phone, direction="outgoing", duration=120, file=AUDIO, at=None, user="priya@qorvex.demo"):
        """Reports a finished call the way a call source (telephony webhook) does, then runs the queued analysis."""
        audio = None
        if file is AUDIO:
            audio = Path(TMP) / "uploads" / f"{cid}.m4a"
            audio.parent.mkdir(parents=True, exist_ok=True)
            audio.write_bytes(b"fake-audio-bytes" * 100)
            saved_files.append(audio)
        with SessionLocal() as db:
            u = db.scalar(db.query(User).filter_by(email=user).statement)
            out, queued = ingest_call(db, u, external_id=cid, phone=phone, direction=direction,
                                      started_at=at or when(), duration_sec=duration, audio=audio)
        if queued:
            pipeline.process_call(queued)
        return Resp(out)

    def n_analyses():
        with SessionLocal() as db:
            return db.query(CallAnalysis).count()

    before = n_analyses()

    # ---- matched call with recording -> analysis queued and processed
    r = upload("log-1", "0" + local)  # 0XXXXXXXXXX must match +91XXXXXXXXXX
    j = r.json()
    ok(j["status"] == "analysing" and j["lead_id"] == lead["id"] and j["call_analysis_id"], f"matched -> analysing ({j.get('status')})")
    call = c.get(f"/api/calls/{j['call_analysis_id']}", headers=P).json()
    ok(call["status"] == "ready" and call["origin"] == "phone" and call["direction"] == "outgoing" and call["call_at"], "analysis ready, origin=phone")
    ok(call["insights"]["field_updates"][0]["value"] == "Velachery", "AI captured a lead field")
    ok(len(transcribed) == 1, "transcribed once")

    r = upload("log-1", "0" + local)
    ok(r.json()["duplicate"] is True and r.json()["id"] == j["id"] and n_analyses() == before + 1, "same external id -> duplicate, no second analysis")
    ok(not saved_files[-1].exists(), "duplicate's recording deleted from disk")

    # rep reviews, edits and applies, exactly like an uploaded call
    r = c.post(f"/api/calls/{call['id']}/apply", headers=P, json={"field_values": {"city": "Velachery East"}, "apply_requirement": True})
    ok(r.status_code == 200 and r.json()["status"] == "applied", "apply phone-call suggestions")
    l = c.get(f"/api/leads/{lead['id']}", headers=P).json()
    ok(l["city"] == "Velachery East" and l["requirement"] == "2 BHK in Velachery", "rep-edited value saved on the lead")

    # ---- matched call without a usable recording -> timeline entry only
    r = upload("log-2", "+91 " + lead2["phone"][3:], duration=45, file=None)
    ok(r.json()["status"] == "logged" and r.json()["note"] == "No recording", "no recording -> logged")
    acts = c.get(f"/api/leads/{lead2['id']}/activities", headers=P).json()
    ok(any("No recording analysed" in (a["content"] or "") and a["outcome"] == "connected" for a in acts), "logged call on the lead timeline")
    r = upload("log-3", lead2["phone"], direction="missed", duration=0, file=None)
    ok(r.json()["status"] == "logged" and r.json()["note"] == "Not answered", "missed -> logged as not answered")
    r = upload("log-4", lead2["phone"], duration=8)
    ok(r.json()["status"] == "logged" and r.json()["note"] == "Too short to analyse" and not r.json()["has_audio"], "8 s recording -> not analysed")
    ok(not saved_files[-1].exists(), "short recording deleted from disk")
    ok(n_analyses() == before + 1, "no analyses for logged calls")

    # ---- unknown numbers
    r = upload("log-5", "9000000001", file=None)
    ok(r.json()["status"] == "ignored" and r.json()["id"] == 0, "unknown number, no recording -> ignored (personal call)")
    with SessionLocal() as db:
        ok(db.query(PhoneCall).filter_by(device_call_id="log-5").count() == 0, "ignored call is not stored")
    r = upload("log-6", "9000000002")
    u1 = r.json()
    ok(u1["status"] == "unmatched" and u1["has_audio"] and u1["note"] == "No lead has this number", "unknown number + recording -> unmatched")
    r = upload("log-7", k_lead["phone"])
    u2 = r.json()
    ok(u2["status"] == "unmatched" and "another team member" in u2["note"] and k_lead["name"] not in u2["note"], "other rep's lead -> unmatched, lead name hidden")
    r = upload("log-8", "")
    u3 = r.json()
    ok(u3["status"] == "unmatched" and u3["note"] == "Hidden or invalid number", "hidden number -> unmatched")

    s = c.get("/api/phone-calls/summary", headers=P).json()
    ok(s["unmatched"] == 3, f"summary unmatched=3 ({s})")
    ok(c.get("/api/phone-calls/summary", headers=K).json()["unmatched"] == 0, "Karthik sees none of Priya's calls")
    ok(len(c.get("/api/phone-calls?status=unmatched", headers=M).json()) == 3, "manager sees the team's unmatched calls")
    ok(c.get(f"/api/phone-calls/{u1['id']}/audio", headers=P).status_code == 200, "rep can play an unmatched recording")
    ok(c.get(f"/api/phone-calls/{u1['id']}/audio", headers=K).status_code == 404, "other rep cannot")

    # ---- link / create lead / discard
    ok(c.post(f"/api/phone-calls/{u2['id']}/link", headers=P, json={"lead_id": k_lead["id"]}).status_code == 404, "rep cannot link to another rep's lead")
    r = c.post(f"/api/phone-calls/{u2['id']}/link", headers=M, json={"lead_id": k_lead["id"]})
    ok(r.status_code == 200 and r.json()["lead_id"] == k_lead["id"] and r.json()["status"] == "queued", "manager links it -> queued")
    ok(c.get(f"/api/calls/{r.json()['id']}", headers=M).json()["status"] == "ready", "linked call analysed")
    ok(c.post(f"/api/phone-calls/{u2['id']}/link", headers=M, json={"lead_id": k_lead["id"]}).status_code == 409, "link twice -> 409")

    r = c.post(f"/api/phone-calls/{u1['id']}/create-lead", headers=P, json={"name": "Ramesh Kumar", "city": "Chennai"})
    ok(r.status_code == 200 and r.json()["status"] == "queued", "create lead from unmatched call -> queued")
    ok(c.get(f"/api/calls/{r.json()['id']}", headers=P).json()["status"] == "ready", "new-lead call analysed")
    nl = c.get(f"/api/leads/{r.json()['lead_id']}", headers=P).json()
    ok(nl["phone"] == "+919000000002" and nl["owner_id"] == me_p["id"] and nl["source"] == "Phone call", "new lead: number, owner, source")
    r = upload("log-9", "9000000002", duration=60)
    ok(r.json()["status"] == "analysing" and r.json()["lead_id"] == nl["id"], "next call from that number matches the new lead")
    ok(c.post(f"/api/phone-calls/{u3['id']}/create-lead", headers=P, json={"name": "X"}).status_code == 422, "hidden number -> cannot create lead")

    r = c.post(f"/api/phone-calls/{u3['id']}/discard", headers=P)
    ok(r.status_code == 200 and r.json()["status"] == "discarded" and not r.json()["has_audio"], "discard deletes the recording")
    ok(c.post(f"/api/phone-calls/{u3['id']}/discard", headers=P).status_code == 409, "discard twice -> 409")
    with SessionLocal() as db:
        ok(db.get(PhoneCall, u3["id"]).audio_path is None, "audio path cleared")

    s = c.get("/api/phone-calls/summary", headers=P).json()
    ok(s["unmatched"] == 0 and s["to_review"] >= 2, f"summary after handling ({s})")

    # ---- validation
    for cid, kw, why in [("v-1", {"at": datetime.now()}, "naive started_at"),
                         ("v-2", {"at": datetime.now(IST) + timedelta(hours=2)}, "future started_at"),
                         ("v-3", {"direction": "sideways"}, "bad direction")]:
        try:
            upload(cid, local, **kw)
            ok(False, f"{why} should be rejected")
        except CallRejected:
            ok(True, f"{why} -> rejected")
    with SessionLocal() as db:
        ok(db.query(PhoneCall).filter(PhoneCall.device_call_id.like("v-%")).count() == 0, "rejected calls store nothing")

    # ---- calling from the CRM (demo provider)
    A = jwt("admin@qorvex.demo")
    ok(c.get("/api/telephony/status", headers=P).json() == {"provider": "none", "enabled": False, "demo": False}, "calling is off by default")
    ok(c.put("/api/telephony/settings", headers=P, json={"mode": "demo"}).status_code == 403, "rep cannot turn calling on")
    ok(c.put("/api/telephony/settings", headers=M, json={"mode": "demo"}).status_code == 403, "manager cannot either (admin only)")
    ok(c.put("/api/telephony/settings", headers=A, json={"mode": "live"}).status_code == 422, "unknown mode -> 422")
    r = c.put("/api/telephony/settings", headers=A, json={"mode": "demo"})
    ok(r.status_code == 200 and r.json() == {"mode": "demo"}, "admin turns demo calling on")
    ok(c.get("/api/telephony/settings", headers=P).json() == {"mode": "demo"}, "everyone can read the setting")
    st = c.get("/api/telephony/status", headers=P).json()
    ok(st == {"provider": "fake", "enabled": True, "demo": True}, f"telephony status ({st})")
    tl = p_leads[5]
    with SessionLocal() as db:  # another of Priya's leads with the same number: the dialed lead must still win
        from app.models import Lead
        twin = db.get(Lead, p_leads[6]["id"])
        twin.phone = tl["phone"]
        db.commit()

    def demo_call(lead_id, cid, duration=95, audio=True, headers=None):
        files = {"file": ("call.webm", b"webm-bytes" * 200, "audio/webm")} if audio else None
        data = {"lead_id": str(lead_id), "call_id": cid, "started_at": when(2).isoformat(), "duration_sec": str(duration)}
        return c.post("/api/telephony/fake/calls", headers=P if headers is None else headers, data=data, files=files)

    r = demo_call(tl["id"], "demo-call-0001")
    j = r.json()
    ok(r.status_code == 200 and j["call_analysis_id"] and j["phone_call"]["lead_id"] == tl["id"], f"demo call -> analysis on the dialed lead ({r.status_code})")
    call = c.get(f"/api/calls/{j['call_analysis_id']}", headers=P).json()
    ok(call["status"] == "ready" and call["origin"] == "phone" and call["direction"] == "outgoing", "demo call analysed like a phone call")
    ok(demo_call(tl["id"], "demo-call-0001").json()["phone_call"]["duplicate"] is True, "same call id -> duplicate")
    r = demo_call(tl["id"], "demo-call-0002", duration=0, audio=False)
    ok(r.json()["call_analysis_id"] is None and r.json()["phone_call"]["note"] == "Not answered", "unanswered demo call -> logged")
    ok(demo_call(k_lead["id"], "demo-call-0003").status_code == 404, "cannot call another rep's lead")
    ok(demo_call(tl["id"], "demo-call-0004", headers={}).status_code == 401, "needs login")
    ok(c.put("/api/telephony/settings", headers=A, json={"mode": "off"}).json() == {"mode": "off"}, "admin turns calling off")
    ok(c.get("/api/telephony/status", headers=P).json()["enabled"] is False, "calling off -> status disabled")
    ok(demo_call(tl["id"], "demo-call-0005").status_code == 404, "calling off -> demo endpoint 404")

# ---- audio prep for Gemini (no network)
src = Path(TMP) / "tone.wav"
src.write_bytes(sine_wav(3))
data, secs = to_speech_opus(str(src))
ok(data[:4] == b"OggS" and secs == 3 and len(data) < 30_000, f"WAV -> 16 kHz mono Opus ({len(data)} bytes, {secs}s)")
bad = Path(TMP) / "bad.m4a"
bad.write_bytes(b"not audio at all" * 50)
try:
    to_speech_opus(str(bad))
    ok(False, "garbage audio should fail")
except AIError as e:
    ok(not e.retryable and "could not be decoded" in e.message, "garbage audio -> clear, non-retryable error")

print("\nALL PHONE CALL TESTS PASSED")
