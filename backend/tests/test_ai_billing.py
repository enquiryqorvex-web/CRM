"""Tests for AI billing: metering Gemini tokens, the owner's AI price list, wallet charges and the AI Spend report.
Safe: temp DB, Gemini is faked (it reports a fixed token usage).

    cd backend
    python -m tests.test_ai_billing
"""

import os
import sys
import tempfile
from types import SimpleNamespace

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402

import app.ai.service as ai_service  # noqa: E402
from app.ai import billing  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AiUsage, PlatformOwner  # noqa: E402
from app.whatsapp import ai as wai  # noqa: E402
from app.whatsapp import service as svc  # noqa: E402

# 10,000 input + 1,000 output tokens on flash-lite = (10000*0.30 + 1000*2.50) / 1M = $0.0055 = ₹0.484 at ₹88
USAGE = SimpleNamespace(prompt_token_count=10_000, candidates_token_count=600, thoughts_token_count=400)
COST = round((10_000 * 0.30 + 1_000 * 2.50) / 1_000_000 * 88, 4)
COPILOT = {"what_customer_means": "Worried about price", "follow_up_question": "Budget evlo?", "avoid": [], "next_step": "Offer a visit",
           "responses": [{"style": s, "script": "x", "script_english": "x"} for s in ("empathise", "value", "question")]}
REPLY = {"reply": "Vanakkam!", "needs_human": False, "interest": "warm", "captured": []}
fail_next = {"on": False}


class FakeLLM:
    name, model = "gemini", "gemini-3.5-flash-lite"

    def generate_structured(self, *, system, prompt, schema):
        billing.record(self.model, USAGE)  # what llm.py does after every Gemini response
        if fail_next["on"]:
            fail_next["on"] = False
            raise billing.AIError("Gemini is busy", busy=True)
        return schema.model_validate(REPLY if schema is wai.AssistantReply else COPILOT)


ai_service.get_llm = lambda: FakeLLM()
svc.get_llm = lambda: FakeLLM()


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    with SessionLocal() as db:
        db.add(PlatformOwner(name="Boss", email="boss@qorvex.in", password_hash=hash_password("Owner@12345")))
        db.commit()
    O = {"Authorization": "Bearer " + c.post("/api/owner/login", json={"email": "boss@qorvex.in", "password": "Owner@12345"}).json()["access_token"]}
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    org_id = r.json()["user"]["org"]["id"]

    # ---- price list
    s = c.get("/api/owner/ai/settings", headers=O).json()
    prices = {a["key"]: a["price"] for a in s["actions"]}
    ok(s["charge_wallet"] is False and prices["wa_auto_reply"] == 0.5 and prices["voice_note"] == 1 and prices["live_coach"] == 3, "default AI price list, charging off")
    ok(c.get("/api/owner/ai/settings", headers=U).status_code == 401, "CRM users can't see the AI price list")
    ok(c.put("/api/owner/ai/settings", headers=O, json={"prices": {"copilot": -1}}).status_code == 422, "negative price refused")
    ok(c.put("/api/owner/ai/settings", headers=O, json={"prices": {"nope": 1}}).status_code == 422, "unknown action refused")

    # ---- charging off: usage + cost tracked, nothing charged, AI works with an empty wallet
    ok(c.post("/api/copilot", headers=U, json={"message": "Price too high"}).status_code == 200, "AI works with ₹0 wallet while charging is off")
    with SessionLocal() as db:
        u = db.query(AiUsage).one()
        ok(u.action == "copilot" and u.charged == 0 and abs(u.cost - COST) < 1e-6 and u.input_tokens == 10_000 and u.output_tokens == 1_000,
           f"usage metered: tokens + real cost ₹{u.cost}")

    # ---- charging on
    s = c.put("/api/owner/ai/settings", headers=O, json={"charge_wallet": True, "prices": {"copilot": 0.75}}).json()
    ok(s["charge_wallet"] and next(a for a in s["actions"] if a["key"] == "copilot")["price"] == 0.75 and
       next(a for a in s["actions"] if a["key"] == "voice_note")["price"] == 1, "owner sets a price; others keep theirs")
    r = c.post("/api/copilot", headers=U, json={"message": "Price too high"})
    ok(r.status_code == 402 and "top up" in r.json()["detail"], "empty wallet: AI refused with 402")
    c.post(f"/api/owner/orgs/{org_id}/wallet", headers=O, json={"amount": 1, "reason": "Top-up"})
    ok(c.post("/api/copilot", headers=U, json={"message": "Price too high"}).status_code == 200, "after top-up the AI works")
    ok(c.get(f"/api/owner/orgs/{org_id}", headers=O).json()["wallet_balance"] == 0.25, "₹0.75 taken from the wallet")
    ok(c.post("/api/copilot", headers=U, json={"message": "Price too high"}).status_code == 402, "₹0.25 left is not enough for ₹0.75")

    # ---- failures are never charged (but the Gemini cost is recorded)
    c.post(f"/api/owner/orgs/{org_id}/wallet", headers=O, json={"amount": 10, "reason": "Top-up"})
    fail_next["on"] = True
    c.post("/api/copilot", headers=U, json={"message": "Price too high"})
    ok(c.get(f"/api/owner/orgs/{org_id}", headers=O).json()["wallet_balance"] == 10.25, "failed AI call not charged")
    with SessionLocal() as db:
        f = db.query(AiUsage).filter(AiUsage.status == "failed").one()
        ok(f.charged == 0 and f.cost > 0, "failed call's Gemini cost still tracked")

    # ---- WhatsApp auto-reply: charged per reply; empty wallet hands the chat to a person
    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": True, "business_info": "Flats in OMR"})
    conv = c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9840011111", "name": "Ravi", "text": "Hi"}).json()
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok(th["messages"][-1]["sender"] == "assistant" and c.get(f"/api/owner/orgs/{org_id}", headers=O).json()["wallet_balance"] == 9.75,
       "auto-reply sent and ₹0.50 charged")
    c.post(f"/api/owner/orgs/{org_id}/wallet", headers=O, json={"amount": -9.75, "reason": "Test"})
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9840011111", "text": "Price?"})
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok(th["conversation"]["needs_human"] and "team will contact" in th["messages"][-1]["body"] and th["handoff"]["reason"] == "no_credits",
       "no credits: no AI reply; the customer is told the team will contact them and the chat is handed to a person")
    ok(c.post("/api/whatsapp/assistant/try", headers=U, json={"messages": [{"role": "customer", "text": "hi"}]}).status_code == 402, "playground refused with 402")

    # ---- AI Spend report
    sp = c.get("/api/owner/ai/spend?days=30", headers=O).json()
    t = sp["totals"]
    ok(t["charged"] == 1.25 and t["companies"] == 1 and abs(t["cost"] - round(4 * COST, 2)) < 0.011 and t["profit"] == round(t["charged"] - t["cost"], 2),
       f"totals: charged ₹{t['charged']}, cost ₹{t['cost']}, profit ₹{t['profit']}")
    acts = {a["key"]: a for a in sp["by_action"]}
    ok(acts["copilot"]["charged"] == 0.75 and acts["wa_auto_reply"]["charged"] == 0.5 and acts["wa_auto_reply"]["qty"] == 1, "spend by action")
    co = sp["by_company"][0]
    ok(co["name"] == "Sky Homes" and co["low_balance"] and co["wallet_balance"] == 0, "spend by company with low-balance flag")
    ok(len(sp["daily"]) == 1 and sp["daily"][0]["charged"] == 1.25, "daily series")
    one = c.get(f"/api/owner/orgs/{org_id}/ai", headers=O).json()
    ok(len(one["recent"]) == 4 and {r["status"] for r in one["recent"]} == {"ok", "failed"} and one["recent"][0]["label"], "company AI usage detail")
    ok(c.get("/api/owner/ai/spend", headers=U).status_code == 401, "CRM users can't see AI spend")

print("\nAll AI billing tests passed.")
