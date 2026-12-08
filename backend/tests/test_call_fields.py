"""Call -> lead field fill with rep approval. Safe: temporary database, fake LLM.

    cd backend
    python -m tests.test_call_fields
"""

import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.ai.pipeline as pipeline  # noqa: E402
from app.main import app  # noqa: E402

captured = {}
UPDATES = [
    {"field": "city", "value": "Coimbatore", "evidence": "I moved to Coimbatore"},
    {"field": "cf:property_type", "value": "villa", "evidence": "we want a villa now"},  # case -> option
    {"field": "cf:bhk", "value": "7 BHK", "evidence": "x"},  # not an option -> dropped
    {"field": "cf:purpose", "value": "Investment", "evidence": "x"},  # same as current -> dropped
    {"field": "email", "value": "not-an-email", "evidence": "x"},  # invalid -> dropped
    {"field": "city", "value": "Madurai", "evidence": "x"},  # duplicate field -> dropped
    {"field": "password", "value": "x", "evidence": "x"},  # unknown -> dropped
    {"field": "cf:site_visit_date", "value": "2027-01-09", "evidence": "Saturday 9th"},
]


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        captured["prompt"], captured["system"] = prompt, system
        return schema.model_validate(dict(
            summary="Customer now wants a villa in Coimbatore.", call_outcome="connected", customer_language="English",
            interest_level="warm", sentiment="positive", requirement=None, budget=None, budget_value_inr=None, timeline=None,
            decision_makers=None, competitors=[], objections=[], customer_questions=[], next_action="Share villa options",
            followup_at=None, followup_reason=None, suggested_stage=None, lost_reason=None, whatsapp_message="Hi",
            field_updates=UPDATES,
            scorecard={"asked_requirement": True, "asked_budget": False, "asked_timeline": False, "handled_objections": True,
                       "set_next_step": False, "score": 60, "strengths": [], "coaching_tips": []},
        ))


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    P = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "priya@qorvex.demo", "password": "Qorvex@123"}).json()["access_token"]}
    lid = c.get("/api/leads?page_size=1", headers=P).json()["items"][0]["id"]
    r = c.patch(f"/api/leads/{lid}", headers=P, json={"city": "Chennai", "custom_fields": {"property_type": "Flat", "purpose": "Investment", "bhk": "2 BHK"}})
    ok(r.status_code == 200, "lead has existing data")

    pipeline.get_llm = lambda: FakeLLM()
    cid = c.post(f"/api/leads/{lid}/calls", headers=P, data={"transcript": "Customer says they moved to Coimbatore and want a villa now."}).json()["id"]
    ins = c.get(f"/api/calls/{cid}", headers=P).json()["insights"]
    got = {u["field"]: u["value"] for u in ins["field_updates"]}
    ok(got == {"city": "Coimbatore", "cf:property_type": "Villa", "cf:site_visit_date": "2027-01-09"}, f"suggestions sanitized: {got}")
    p = captured["prompt"]
    ok("<lead_fields>" in p and "city (City, text) current: Chennai" in p and "cf:property_type (Property Type, select: Flat | Villa" in p, "prompt lists fields with current values")

    # Bad approvals are rejected and nothing is applied.
    ok(c.post(f"/api/calls/{cid}/apply", headers=P, json={"field_values": {"phone": "123"}}).status_code == 422, "unknown field -> 422")
    ok(c.post(f"/api/calls/{cid}/apply", headers=P, json={"field_values": {"cf:property_type": "Castle"}}).status_code == 422, "bad option -> 422")
    ok(c.get(f"/api/calls/{cid}", headers=P).json()["status"] == "ready", "call still ready after rejected apply")

    # Rep approves city + property type, edits a value, skips the date, sets temperature.
    r = c.post(f"/api/calls/{cid}/apply", headers=P, json={
        "field_values": {"city": "Coimbatore", "cf:property_type": "Villa", "cf:preferred_location": "Saravanampatti", "requirement": "Villa near Saravanampatti"},
        "temperature": "warm"})
    ok(r.status_code == 200 and r.json()["status"] == "applied", "apply -> applied")
    L = c.get(f"/api/leads/{lid}", headers=P).json()
    cf = L["custom_fields"]
    ok(L["city"] == "Coimbatore" and L["requirement"] == "Villa near Saravanampatti" and L["temperature"] == "warm", "core fields overwritten")
    ok(cf.get("property_type") == "Villa" and cf.get("preferred_location") == "Saravanampatti", "business fields filled/overwritten")
    ok(cf.get("purpose") == "Investment" and cf.get("bhk") == "2 BHK" and "site_visit_date" not in cf, "untouched + unapproved fields kept as they were")
    acts = c.get(f"/api/leads/{lid}/activities", headers=P).json()
    ok(any("City: Chennai → Coimbatore" in (a["content"] or "") and "Property Type: Flat → Villa" in a["content"] for a in acts), "call note lists the changes")

print("ALL CALL FIELD TESTS PASSED")
