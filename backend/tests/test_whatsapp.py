"""Tests for the WhatsApp module: settings, webhook, inbox, assistant, templates, campaigns, tools, public API.
Safe: temp DB, Meta and Gemini are faked.

    cd backend
    python -m tests.test_whatsapp
"""

import hashlib
import hmac
import json
import os
import sys
import tempfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.wa_models import WaAccount, WaConversation  # noqa: E402
from app.whatsapp import ai as wai  # noqa: E402
from app.whatsapp import service as svc  # noqa: E402
from app.whatsapp import crypto as svc_crypto  # noqa: E402
from app.whatsapp import voice as wvoice  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


# ---------------------------------------------------------------- fakes
REPLY = {"reply": "Vanakkam sir! 2 BHK ku budget evlo?", "needs_human": False, "reason": "", "interest": "warm",
         "captured": [{"field": "city", "value": "Chennai"}, {"field": "bhk", "value": "2 BHK"}, {"field": "requirement", "value": "2BHK flat"}]}
llm_calls: list[dict] = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        llm_calls.append({"system": system, "prompt": prompt})
        if schema is wvoice.VoiceInsight:
            return schema.model_validate({"summary": "Wants a 3 BHK in Velachery, budget 80 L.", "language": "Tanglish", "intent": "Flat enquiry",
                                          "interest": "hot", "sentiment": "positive", "next_step": "Call and share 3 BHK options",
                                          "captured": [{"field": "budget", "value": "80 L"}, {"field": "city", "value": "Velachery"}, {"field": "bhk", "value": "3 BHK"}],
                                          "suggested_reply": "Vanakkam sir! 3 BHK Velachery options share panren.", "needs_human": False})
        if schema is wai.ChatExtraction:
            return schema.model_validate({"name": "Ravi Kumar", "email": "ravi@x.in", "budget": "60 L", "requirement": "Villa",
                                          "summary": "Wants a villa near ECR.", "custom": [{"field": "property_type", "value": "Villa"}]})
        return schema.model_validate(REPLY)


svc.get_llm = lambda: FakeLLM()
wvoice.get_llm = lambda: FakeLLM()
stt_calls: list[str] = []


def fake_transcribe(path):
    stt_calls.append(open(path, "rb").read().decode())
    return "Vanakkam sir, enaku 3 BHK venum, Velachery la, budget 80 lakh varaikum", 9, "fake-stt"


wvoice.transcribe = fake_transcribe
import app.ai.service as ai_service  # noqa: E402

ai_service.get_llm = lambda: FakeLLM()  # run_ai (extraction) path

meta_calls: list[tuple] = []


def fake_request(method, url, headers=None, timeout=None, json=None, params=None, **kw):
    meta_calls.append((method, url, json, params))
    req = httpx.Request(method, url)
    if url.endswith("/messages") and json and json.get("type"):
        return httpx.Response(200, json={"messages": [{"id": f"wamid.{len(meta_calls)}"}]}, request=req)
    if url.endswith("/message_templates") and method == "POST":
        return httpx.Response(200, json={"id": "999", "status": "PENDING"}, request=req)
    if url.endswith("/message_templates") and method == "GET":
        return httpx.Response(200, json={"data": [{"id": "999", "name": "welcome_offer", "language": "en", "status": "APPROVED", "category": "MARKETING",
                                                   "components": [{"type": "BODY", "text": "Hi {{1}}, welcome to Sky Homes!", "example": {"body_text": [["Ravi"]]}}]}]},
                              request=req)
    if url.endswith("/MEDIA1") and method == "GET":
        return httpx.Response(200, json={"url": "https://lookaside.fbsbx.com/whatsapp/media/abc", "mime_type": "audio/ogg; codecs=opus", "file_size": 9}, request=req)
    if url.startswith("https://lookaside.fbsbx.com/"):
        return httpx.Response(200, content=b"meta-ogg!", headers={"content-type": "audio/ogg"}, request=req)
    if "fields" in (params or {}):
        if "BADTOKEN" in headers.get("Authorization", ""):
            return httpx.Response(401, json={"error": {"code": 190, "message": "Invalid OAuth access token"}}, request=req)
        return httpx.Response(200, json={"display_phone_number": "+91 98400 00000", "verified_name": "Sky Homes", "quality_rating": "GREEN"}, request=req)
    return httpx.Response(200, json={"success": True}, request=req)


httpx.request = fake_request


with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    c.post("/api/users", headers=U, json={"name": "Rep", "email": "rep@sky.in", "password": "Rep@12345", "role": "rep"})
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "rep@sky.in", "password": "Rep@12345"}).json()["access_token"]}

    # ---------------------------------------------------------------- settings
    a = c.get("/api/whatsapp/account", headers=U).json()
    ok(a["mode"] == "test" and a["webhook_url"].endswith("/api/whatsapp/webhook") and len(a["verify_token"]) > 20, "account starts in test mode with webhook URL + verify token")
    ok(c.put("/api/whatsapp/account", headers=R, json={"mode": "test"}).status_code == 403, "rep can't change WhatsApp settings")
    ok(c.put("/api/whatsapp/account", headers=U, json={"mode": "live"}).status_code == 422, "can't go live without number + token")

    # ---------------------------------------------------------------- simulator + inbox + assistant (test mode)
    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": True, "business_info": "2 and 3 BHK flats in OMR from 55 L.", "handoff_keywords": ["Manager", " call me "]})
    cfg = c.get("/api/whatsapp/assistant", headers=U).json()
    ok(cfg["handoff_keywords"] == ["manager", "call me"], "handoff keywords cleaned")
    conv = c.post("/api/whatsapp/simulate", headers=U, json={"phone": "98400 11111", "name": "Ravi", "text": "Hi, 2BHK flat venum, Chennai la"}).json()
    ok(conv["wa_id"] == "919840011111" and conv["lead_id"], "incoming message opens a chat and auto-creates a lead")
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok([m["sender"] for m in th["messages"]] == ["customer", "assistant"] and th["messages"][1]["body"].startswith("Vanakkam"), "assistant replied")
    ok("2 and 3 BHK flats" in llm_calls[-1]["system"] and "2BHK flat venum" in llm_calls[-1]["prompt"], "assistant sees business info + chat")
    lead = c.get(f"/api/leads/{conv['lead_id']}", headers=U).json()
    ok(lead["source"] == "WhatsApp" and lead["city"] == "Chennai" and lead["custom_fields"] == {"bhk": "2 BHK"} and lead["requirement"] == "2BHK flat",
       "assistant filled lead details")

    REPLY["needs_human"] = True
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9840011111", "text": "Price final ah evlo?"})
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok(th["conversation"]["needs_human"] and th["messages"][-1]["sender"] == "assistant", "assistant hands off but still sends a holding reply")
    n = len(th["messages"])
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9840011111", "text": "hello?"})
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok(len(th["messages"]) == n + 1, "assistant stays quiet once a human is needed")
    REPLY["needs_human"] = False

    m = c.post(f"/api/whatsapp/conversations/{conv['id']}/messages", headers=U, json={"text": "Sir, naan Anu. Unga budget sollunga"}).json()
    ok(m["sender"] == "user" and m["status"] == "sent", "agent replies inside the 24h window")
    th = c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=U).json()
    ok(th["conversation"]["needs_human"] is False and th["conversation"]["assignee_name"] == "Anu", "replying claims the chat and clears needs-human")
    acts = c.get(f"/api/leads/{conv['lead_id']}/activities", headers=U).json()
    ok(any(x["type"] == "whatsapp" for x in acts), "agent message logged on the lead timeline")

    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9000000001", "name": "Kavi", "text": "I want to talk to manager"})
    inbox = c.get("/api/whatsapp/conversations?filter=needs_human", headers=U).json()
    ok(any(x["name"] == "Kavi" for x in inbox["items"]), "handoff keyword flags the chat for a human")

    # ---------------------------------------------------------------- Voice Note Intelligence (test mode)
    n_calls = len(llm_calls)
    vc = c.post("/api/whatsapp/simulate/voice", headers=U, data={"phone": "9840066666", "name": "Mani"},
                files={"file": ("note.ogg", b"fake-audio", "audio/ogg")}).json()
    th = c.get(f"/api/whatsapp/conversations/{vc['id']}", headers=U).json()
    vm = th["messages"][0]
    v = vm["voice"]
    ok(vm["type"] == "audio" and v["status"] == "done" and stt_calls[-1] == "fake-audio" and vm["has_audio"], "voice note stored and transcribed")
    ok(vm["body"].startswith("[voice note] Vanakkam sir") and "file" not in v and v["duration"] == 9, "message body carries the transcript")
    ok(v["summary"].startswith("Wants a 3 BHK") and v["interest"] == "hot" and v["suggested_reply"].startswith("Vanakkam"), "AI summary, interest, suggested reply")
    ok([x["label"] for x in v["captured"]] == ["Budget", "City", "BHK"] and set(v["applied"]) == {"Budget", "City", "BHK"}, f"lead details captured + applied ({v['captured']})")
    ok("3 BHK venum" in llm_calls[n_calls]["prompt"] and "2 and 3 BHK flats" in llm_calls[n_calls]["system"], "insight AI sees the transcript + business info")
    ok("3 BHK venum" in llm_calls[-1]["prompt"] and [m["sender"] for m in th["messages"]] == ["customer", "assistant"], "assistant answered what was said in the voice note")
    vlead = c.get(f"/api/leads/{vc['lead_id']}", headers=U).json()
    ok(vlead["budget"] == "80 L" and vlead["custom_fields"].get("bhk") == "3 BHK" and "whatsapp-hot" in vlead["tags"], "lead filled from the voice note and tagged hot")
    acts = c.get(f"/api/leads/{vc['lead_id']}/activities", headers=U).json()
    ok(any("WhatsApp voice note (0:09)" in (x["content"] or "") for x in acts), "voice note logged on the lead timeline")
    au = c.get(f"/api/whatsapp/messages/{vm['id']}/audio", headers=U)
    ok(au.status_code == 200 and au.content == b"fake-audio" and au.headers["content-type"].startswith("audio/ogg"), "voice note plays back in the inbox")
    ok(c.get(f"/api/whatsapp/messages/{vm['id']}/audio", headers=R).status_code == 404, "rep can't play someone else's voice note")
    ok(c.post(f"/api/whatsapp/messages/{th['messages'][1]['id']}/voice", headers=U).status_code == 404, "retry only on voice notes")
    r = c.post(f"/api/whatsapp/messages/{vm['id']}/voice", headers=U)
    ok(r.status_code == 200 and c.get(f"/api/whatsapp/conversations/{vc['id']}", headers=U).json()["messages"][0]["voice"]["status"] == "done"
       and len(c.get(f"/api/whatsapp/conversations/{vc['id']}", headers=U).json()["messages"]) == 2, "re-analyse works and never re-sends a reply")
    ok(c.post("/api/whatsapp/simulate/voice", headers=U, data={"phone": "9840066666"}, files={"file": ("e.ogg", b"", "audio/ogg")}).status_code == 422, "empty audio refused")

    # 24-hour window
    with SessionLocal() as db:
        cv = db.get(WaConversation, conv["id"])
        cv.last_inbound_at = utcnow() - timedelta(hours=25)
        db.commit()
    r = c.post(f"/api/whatsapp/conversations/{conv['id']}/messages", headers=U, json={"text": "hello"})
    ok(r.status_code == 409 and "24-hour" in r.json()["detail"], "free text blocked after 24 hours")

    # rep scoping
    ok(c.get("/api/whatsapp/conversations", headers=R).json()["items"] == [], "rep doesn't see others' chats")
    ok(c.get(f"/api/whatsapp/conversations/{conv['id']}", headers=R).status_code == 404, "rep can't open others' chats")

    # ---------------------------------------------------------------- templates
    bad = c.post("/api/whatsapp/templates", headers=U, json={"name": "x", "body": "{{1}} hello"})
    ok(bad.status_code == 422, "template starting with a variable rejected")
    bad = c.post("/api/whatsapp/templates", headers=U, json={"name": "x", "body": "Hi {{2}} there"})
    ok(bad.status_code == 422, "out-of-order variables rejected")
    t = c.post("/api/whatsapp/templates", headers=U, json={"name": "Site Visit Invite", "body": "Hi {{1}}, your {{2}} site visit is ready. Reply YES to book.",
                                                        "examples": ["Ravi", "OMR"], "footer": "Reply STOP to opt out", "buttons": [{"type": "QUICK_REPLY", "text": "YES"}]})
    t = t.json()
    ok(t["name"] == "site_visit_invite" and t["status"] == "APPROVED" and t["variables"] == 2, "test mode: template created and auto-approved")
    m = c.post(f"/api/whatsapp/conversations/{conv['id']}/template", headers=U, json={"template_id": t["id"], "params": ["Ravi", "OMR"]}).json()
    ok(m["type"] == "template" and "Hi Ravi, your OMR site visit" in m["body"], "template sends after the window closed")
    r = c.post(f"/api/whatsapp/conversations/{conv['id']}/template", headers=U, json={"template_id": t["id"], "params": ["Ravi"]})
    ok(r.status_code == 400, "missing template values rejected")

    # ---------------------------------------------------------------- campaigns
    for i, (name, city) in enumerate([("Arun", "OMR"), ("Bala", "OMR"), ("Chitra", "")]):
        c.post("/api/leads", headers=U, json={"name": name, "phone": f"98411000{i:02d}", "city": city or None, "source": "Website"})
    c.post("/api/leads", headers=U, json={"name": "No Phone", "source": "Website"})
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9841100001", "text": "STOP"})  # Bala opts out
    variables = [{"source": "field", "value": "first_name"}, {"source": "field", "value": "city"}]
    p = c.post("/api/whatsapp/campaigns/preview", headers=U, json={"audience": {"sources": ["Website"]}, "variables": variables}).json()
    ok(p["matched"] == 3 and p["opted_out"] == 1 and p["missing_values"] == 1 and p["will_send"] == 1, f"audience preview excludes opted-out and incomplete ({p})")
    variables[1]["fallback"] = "Chennai"
    p = c.post("/api/whatsapp/campaigns/preview", headers=U, json={"audience": {"sources": ["Website"]}, "variables": variables}).json()
    ok(p["will_send"] == 2 and p["sample"][1]["params"] == ["Chitra", "Chennai"], "fallback value fills gaps")
    ok(c.get("/api/whatsapp/campaigns", headers=R).status_code == 403, "reps can't run campaigns")
    camp = c.post("/api/whatsapp/campaigns", headers=U, json={"name": "Dec launch", "template_id": t["id"], "audience": {"sources": ["Website"]},
                                                           "variables": variables, "launch": True}).json()
    camp = next(x for x in c.get("/api/whatsapp/campaigns", headers=U).json() if x["id"] == camp["id"])
    ok(camp["status"] == "done" and camp["stats"]["total"] == 2 and camp["stats"]["sent"] == 2, f"campaign sent to 2 ({camp['stats']})")
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9841100000", "text": "YES"})
    camp = next(x for x in c.get("/api/whatsapp/campaigns", headers=U).json() if x["id"] == camp["id"])
    ok(camp["stats"]["replied"] == 1 and camp["stats"]["read"] == 1, "customer reply counted on the campaign")
    later = c.post("/api/whatsapp/campaigns", headers=U, json={"name": "Later", "template_id": t["id"], "audience": {"lead_ids": [conv["lead_id"]]},
                                                            "variables": [{"source": "text", "value": "Sir"}, {"source": "text", "value": "ECR"}],
                                                            "launch": True, "scheduled_at": (utcnow() + timedelta(hours=2)).isoformat()}).json()
    ok(later["status"] == "scheduled", "campaign can be scheduled")
    ok(c.post(f"/api/whatsapp/campaigns/{later['id']}/cancel", headers=U).json()["status"] == "cancelled", "scheduled campaign can be cancelled")
    empty = c.post("/api/whatsapp/campaigns", headers=U, json={"name": "Empty", "template_id": t["id"], "audience": {"sources": ["Nobody"]},
                                                            "variables": variables, "launch": True})
    ok(empty.status_code == 422, "empty audience refused")

    # campaign to typed / Excel numbers (not CRM leads)
    pc = c.post("/api/whatsapp/campaigns/contacts/parse", headers=U, data={"text": "Divya, 98400 66666\n9840077777 - Ganesh\n98400 66666\nbad 123"}).json()
    ok([x["phone"] for x in pc["contacts"]] == ["+919840066666", "+919840077777"] and pc["duplicates"] == 1 and pc["contacts"][1]["name"] == "Ganesh",
       f"typed numbers parsed with names, duplicates dropped ({pc})")
    from openpyxl import Workbook
    import io as _io
    wb = Workbook()
    wb.active.append(["S.No", "Customer Name", "Mobile Number", "Offer"])
    wb.active.append([1, "Hari", 9840088888, "10% off"])
    wb.active.append([2, "Isha", "+91 98400 99999", None])
    wb.active.append([3, "No number", "", "x"])
    buf = _io.BytesIO()
    wb.save(buf)
    px = c.post("/api/whatsapp/campaigns/contacts/parse", headers=U,
                files={"file": ("nums.xlsx", buf.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}).json()
    ok([(x["name"], x["phone"]) for x in px["contacts"]] == [("Hari", "+919840088888"), ("Isha", "+919840099999")] and px["columns"] == ["Offer"]
       and px["invalid"] == 1 and px["contacts"][0]["extra"] == {"Offer": "10% off"}, f"Excel numbers parsed with extra columns ({px})")
    ok(c.get("/api/whatsapp/campaigns/contacts/sample", headers=U).content[:2] == b"PK", "sample numbers Excel downloads")
    ok(c.post("/api/whatsapp/campaigns/contacts/parse", headers=R, data={"text": "9840066666"}).status_code == 403, "reps can't upload campaign numbers")
    aud = {"mode": "contacts", "contacts": px["contacts"] + [{"name": "Bala again", "phone": "9841100001"}, {"name": "Arun X", "phone": "+91 98411 00000"}]}
    cv = [{"source": "field", "value": "first_name"}, {"source": "field", "value": "Offer", "fallback": "a gift"}]
    p = c.post("/api/whatsapp/campaigns/preview", headers=U, json={"audience": aud, "variables": cv}).json()
    ok(p["matched"] == 4 and p["opted_out"] == 1 and p["will_send"] == 3 and p["sample"][0]["params"] == ["Hari", "10% off"]
       and p["sample"][1]["params"] == ["Isha", "a gift"], f"numbers audience: extra columns fill values, opted-out skipped ({p})")
    camp2 = c.post("/api/whatsapp/campaigns", headers=U, json={"name": "Excel blast", "template_id": t["id"], "audience": aud, "variables": cv, "launch": True}).json()
    rec = c.get(f"/api/whatsapp/campaigns/{camp2['id']}/recipients", headers=U).json()
    ok(len(rec) == 3 and {r["wa_id"] for r in rec} == {"919840088888", "919840099999", "919841100000"}, "numbers campaign sent")
    ok(next(r for r in rec if r["wa_id"] == "919841100000")["lead_id"] is not None and next(r for r in rec if r["wa_id"] == "919840088888")["lead_id"] is None,
       "a number that is already a lead gets linked to it")

    # Authentication (OTP) and Flow templates
    otp = c.post("/api/whatsapp/templates", headers=U, json={"name": "login otp", "category": "AUTHENTICATION", "code_expiration_minutes": 5}).json()
    ok(otp["category"] == "AUTHENTICATION" and otp["body"].startswith("{{1}} is your verification code") and otp["buttons"][0]["type"] == "OTP"
       and otp["footer"] == "This code expires in 5 minutes.", f"OTP template created ({otp})")
    from app.whatsapp.meta import template_payload
    from app.wa_models import WaTemplate
    with SessionLocal() as db:
        pl = template_payload(db.get(WaTemplate, otp["id"]))
    ok(pl["components"][0] == {"type": "BODY", "add_security_recommendation": True} and pl["components"][1]["code_expiration_minutes"] == 5
       and pl["components"][2]["buttons"][0]["otp_type"] == "COPY_CODE", f"OTP payload matches Meta's format ({pl})")
    r = c.post("/api/whatsapp/templates", headers=U, json={"name": "book", "body": "Hi, book your visit here.", "buttons": [{"type": "FLOW", "text": "Book now"}]})
    ok(r.status_code == 422, "Flow button needs a Flow ID")
    fl = c.post("/api/whatsapp/templates", headers=U, json={"name": "book visit", "category": "UTILITY", "body": "Hi {{1}}, book your site visit in 1 minute.",
                                                         "examples": ["Ravi"], "buttons": [{"type": "FLOW", "text": "Book now", "flow_id": "123456789", "navigate_screen": "WELCOME"}]}).json()
    with SessionLocal() as db:
        pl = template_payload(db.get(WaTemplate, fl["id"]))
    ok(pl["components"][-1]["buttons"][0] == {"type": "FLOW", "text": "Book now", "flow_id": "123456789", "flow_action": "navigate", "navigate_screen": "WELCOME"},
       f"Flow template payload ({pl['components'][-1]})")
    m = c.post(f"/api/whatsapp/conversations/{conv['id']}/template", headers=U, json={"template_id": fl["id"], "params": ["Ravi"]}).json()
    ok(m["type"] == "template" and "book your site visit" in m["body"], "Flow template sends")
    ok(svc._text_of({"type": "interactive", "interactive": {"type": "nfm_reply", "nfm_reply": {"response_json": json.dumps({"flow_token": "x", "visit_date": "2026-12-10", "bhk": "2"})}}})
       == ("text", "[form] visit date: 2026-12-10; bhk: 2"), "submitted Flow form shows as text in the inbox")

    # assistant system prompt
    cfg = c.get("/api/whatsapp/assistant", headers=U).json()
    cfg["system_prompt"] = "Always ask for the site visit date. Call the customer 'sir' or 'madam'."
    ok(c.put("/api/whatsapp/assistant", headers=U, json=cfg).json()["system_prompt"].startswith("Always ask"), "system prompt saved")
    full = c.post("/api/whatsapp/assistant/prompt", headers=U, json=cfg).json()["prompt"]
    ok("<instructions>\nAlways ask for the site visit date" in full and "safety rules above still win" in full, "system prompt goes into the AI's instructions")

    # ---------------------------------------------------------------- flow templates (chatbot flows)
    masters = c.get("/api/whatsapp/flows/masters", headers=U).json()
    ok(len(masters) >= 5 and all(sum(n["type"] == "start" for n in m["nodes"]) == 1 for m in masters), "master flows: each has one trigger node")
    lc = next(m for m in masters if m["key"] == "lead_capture")
    t0 = c.post("/api/whatsapp/flows/test", headers=U, json={"nodes": lc["nodes"], "node_id": None}).json()
    ok(t0["replies"][0]["options"] == ["New enquiry", "Talk to sales", "Just browsing"] and t0["node_id"] == "start", f"test: flow starts ({t0})")
    t1 = c.post("/api/whatsapp/flows/test", headers=U, json={"nodes": lc["nodes"], "node_id": "start", "text": "something"}).json()
    ok(t1["node_id"] == "start" and "Sorry" in t1["replies"][0]["text"] and t1["replies"][0]["options"], "test: unmatched reply gets the fallback + options again")
    t2 = c.post("/api/whatsapp/flows/test", headers=U, json={"nodes": lc["nodes"], "node_id": "start", "text": "1"}).json()
    ok(t2["node_id"] == "q_name", "test: reply by number picks the option")
    t3 = c.post("/api/whatsapp/flows/test", headers=U, json={"nodes": lc["nodes"], "node_id": "q_budget", "text": "60 L"}).json()
    ok(t3["ended"] and "Saved budget = 60 L" in t3["effects"] and "Handed over to the team" in t3["effects"], f"test: question saves, hand-off ends ({t3})")
    body = {k: lc[k] for k in ("name", "category", "description", "nodes")} | {"keywords": [], "status": "live"}
    r = c.post("/api/whatsapp/flows", headers=U, json=body)
    ok(r.status_code == 422 and "trigger keyword" in r.json()["detail"], "flow can't go live without trigger keywords")
    ok(c.post("/api/whatsapp/flows", headers=R, json=body | {"status": "standby"}).status_code == 403, "reps can't create flows")
    flow = c.post("/api/whatsapp/flows", headers=U, json=body | {"keywords": ["Flat", "enquiry"]}).json()
    ok(flow["status"] == "live" and flow["keywords"] == ["flat", "enquiry"], "flow saved and live")
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500011111", "name": "Gopi", "text": "Hi, flat enquiry pls"})
    gc = next(x for x in c.get("/api/whatsapp/conversations", headers=U).json()["items"] if x["name"] == "Gopi")
    th = c.get(f"/api/whatsapp/conversations/{gc['id']}", headers=U).json()["messages"]
    ok(th[-1]["sender"] == "flow" and th[-1]["type"] == "interactive" and "1. New enquiry" in th[-1]["body"], "trigger keyword starts the flow (buttons)")
    n_llm = len(llm_calls)
    for txt in ["New enquiry", "Gopinath R", "Coimbatore", "80 lakhs"]:
        c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500011111", "text": txt})
    th = c.get(f"/api/whatsapp/conversations/{gc['id']}", headers=U).json()
    ok(len(llm_calls) == n_llm, "AI assistant stays quiet while a flow runs")
    ok(th["messages"][-1]["body"].startswith("Thank you! Our team will call you") and th["conversation"]["needs_human"], "flow hands over at the end")
    lead = c.get(f"/api/leads/{th['conversation']['lead_id']}", headers=U).json()
    ok(lead["name"] == "Gopinath R" and lead["city"] == "Coimbatore" and lead["budget"] == "80 lakhs", f"flow answers saved into the lead ({lead['name']}, {lead['city']}, {lead['budget']})")
    fl_ = next(x for x in c.get("/api/whatsapp/flows", headers=U).json() if x["id"] == flow["id"])
    ok(fl_["runs"] == 1 and fl_["completed"] == 1 and fl_["active"] == 0, f"flow stats ({fl_['runs']}/{fl_['completed']}/{fl_['active']})")
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500022222", "name": "Hema", "text": "enquiry"})
    ok(next(x for x in c.get("/api/whatsapp/flows", headers=U).json() if x["id"] == flow["id"])["active"] == 1, "customer waiting inside the flow counted as active")
    ok(c.post(f"/api/whatsapp/flows/{flow['id']}/status", headers=U, json={"status": "standby"}).json()["active"] == 0, "standby releases customers from the flow")
    dup = c.post(f"/api/whatsapp/flows/{flow['id']}/duplicate", headers=U).json()
    ok(dup["status"] == "standby" and dup["name"].endswith("(copy)"), "flow duplicated as standby")
    ok(c.delete(f"/api/whatsapp/flows/{dup['id']}", headers=U).status_code == 204, "flow deleted")

    # ---------------------------------------------------------------- template buttons: start a flow / AI reply
    btn_body = {"name": "visit nudge", "category": "MARKETING", "body": "Hi {{1}}, new flats are open for booking.", "examples": ["Ravi"]}
    r = c.post("/api/whatsapp/templates", headers=U, json=btn_body | {"buttons": [{"type": "URL", "text": "Site", "url": "https://x.in", "action": "ai"}]})
    ok(r.status_code == 422 and "quick reply" in r.json()["detail"], "only quick reply buttons get tap actions")
    r = c.post("/api/whatsapp/templates", headers=U, json=btn_body | {"buttons": [{"type": "QUICK_REPLY", "text": "Know more", "action": "flow"}]})
    ok(r.status_code == 422 and "which flow" in r.json()["detail"], "a start-a-flow button needs its flow")
    bt = c.post("/api/whatsapp/templates", headers=U, json=btn_body | {"buttons": [
        {"type": "QUICK_REPLY", "text": "Know more", "action": "flow", "start_flow": flow["id"]},
        {"type": "QUICK_REPLY", "text": "Talk to AI", "action": "ai", "start_flow": flow["id"]},
        {"type": "QUICK_REPLY", "text": "Not now"}]}).json()
    ok(bt["buttons"] == [{"type": "QUICK_REPLY", "text": "Know more", "action": "flow", "start_flow": flow["id"]},
                         {"type": "QUICK_REPLY", "text": "Talk to AI", "action": "ai"}, {"type": "QUICK_REPLY", "text": "Not now"}],
       f"button actions saved ({bt['buttons']})")
    from app.whatsapp.meta import template_payload as _tp
    from app.wa_models import WaTemplate as _WT
    with SessionLocal() as db:
        meta_btns = next(x for x in _tp(db.get(_WT, bt["id"]))["components"] if x["type"] == "BUTTONS")["buttons"]
    ok(meta_btns == [{"type": "QUICK_REPLY", "text": "Know more"}, {"type": "QUICK_REPLY", "text": "Talk to AI"}, {"type": "QUICK_REPLY", "text": "Not now"}],
       "Meta only sees plain quick replies")

    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": False})
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "name": "Siva", "text": "hi"})
    sc = next(x for x in c.get("/api/whatsapp/conversations", headers=U).json()["items"] if x["name"] == "Siva")
    c.post(f"/api/whatsapp/conversations/{sc['id']}/template", headers=U, json={"template_id": bt["id"], "params": ["Siva"]})
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "text": "Know more"})
    th = c.get(f"/api/whatsapp/conversations/{sc['id']}", headers=U).json()["messages"]
    ok(th[-1]["sender"] == "flow" and "1. New enquiry" in th[-1]["body"], "tapping a start-a-flow button starts that flow, even in standby")
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "text": "New enquiry"})
    th = c.get(f"/api/whatsapp/conversations/{sc['id']}", headers=U).json()["messages"]
    ok(th[-1]["sender"] == "flow" and th[-2]["body"] == "New enquiry", "the button-started flow carries on while in standby")

    c.post(f"/api/whatsapp/conversations/{sc['id']}/template", headers=U, json={"template_id": bt["id"], "params": ["Siva"]})
    n_llm = len(llm_calls)
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "text": "talk to ai"})
    th = c.get(f"/api/whatsapp/conversations/{sc['id']}", headers=U).json()
    ok(len(llm_calls) == n_llm + 1 and th["messages"][-1]["sender"] == "assistant", "AI reply button: the assistant answers though it is switched off")
    with SessionLocal() as db:
        ok(db.get(WaConversation, sc["id"]).flow_id is None, "AI reply button takes the customer out of the flow")
    n_msgs = len(th["messages"])
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "text": "Not now"})
    c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9500033333", "text": "ok thanks"})
    th = c.get(f"/api/whatsapp/conversations/{sc['id']}", headers=U).json()
    ok(len(th["messages"]) == n_msgs + 2 and len(llm_calls) == n_llm + 1, "plain buttons and later messages get no bot reply while the assistant is off")

    ta = c.put(f"/api/whatsapp/templates/{bt['id']}/actions", headers=U, json={"buttons": [{"action": "ai"}, {}, {"action": "flow", "start_flow": flow["id"]}]}).json()
    ok([b.get("action") for b in ta["buttons"]] == ["ai", None, "flow"] and "start_flow" not in ta["buttons"][0] and ta["buttons"][2]["text"] == "Not now",
       "button actions changed on a saved template")
    ok(c.put(f"/api/whatsapp/templates/{bt['id']}/actions", headers=U, json={"buttons": [{}]}).status_code == 422, "actions need one entry per button")
    ok(c.put(f"/api/whatsapp/templates/{bt['id']}/actions", headers=R, json={"buttons": [{}, {}, {}]}).status_code == 403, "reps can't change button actions")
    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": True})
    import json as _json
    js = _json.dumps({"name": "Pasted bot", "category": "Sales", "keywords": "offer, deal", "fallback": "Tap a button please",
                      "nodes": [{"key": "hello", "message": "Hi! Want our offer?", "options": [{"title": "Yes", "next_key": "ask"}, "No"]},
                                {"key": "ask", "type": "ask", "message": "Your city?", "field": "city", "next": "bye"},
                                {"key": "bye", "type": "human", "text": "Team will call you"}]})
    fj = c.post("/api/whatsapp/flows/from-json", headers=U, json={"json_text": js}).json()
    types = [n["type"] for n in fj["nodes"]]
    ok(fj["keywords"] == ["offer", "deal"] and types == ["start", "question", "handoff", "fallback"] and fj["nodes"][0]["options"][0]["next"] == "ask"
       and fj["nodes"][1]["save_to"] == "city" and fj["nodes"][3]["text"] == "Tap a button please" and fj["nodes"][1]["x"] > 0, f"flow from hand-written JSON ({fj})")
    rt = c.post("/api/whatsapp/flows/from-json", headers=U, json={"json_text": _json.dumps(fl_ | {"nodes": fl_["nodes"]})}).json()
    ok([n["id"] for n in rt["nodes"]] == [n["id"] for n in fl_["nodes"]], "exported flow JSON imports back unchanged")
    bad_js = c.post("/api/whatsapp/flows/from-json", headers=U, json={"json_text": "{nodes: ["})
    ok(bad_js.status_code == 422 and "valid JSON" in bad_js.json()["detail"], "broken JSON gets a clear error")
    from app.whatsapp import flows as flw
    bad = flw.clean_nodes([{"id": "a", "type": "start", "text": "x", "options": [{"label": "Go", "next": "zzz"}]}, {"id": "a", "type": "start"}])
    ok(sum(n["type"] == "start" for n in bad) == 1 and sum(n["type"] == "fallback" for n in bad) == 1 and bad[0]["options"][0]["next"] is None
       and len({n["id"] for n in bad}) == len(bad), "editor data cleaned: one start, one fallback, unique ids, broken links dropped")
    from app.whatsapp.meta import MetaClient as _MC
    meta_calls.clear()
    with SessionLocal() as db:
        a = db.scalar(svc.select(WaAccount))
        a2 = WaAccount(org_id=a.org_id, mode="live", phone_number_id="555", access_token_enc=svc_crypto.encrypt("tok"), verify_token="v")
    _MC(a2).send_interactive("919500011111", "Pick one", ["Yes", "No"])
    _MC(a2).send_interactive("919500011111", "Pick one", ["Option one is long!!", "B", "C", "D"])
    ok(meta_calls[0][2]["interactive"]["type"] == "button" and meta_calls[0][2]["interactive"]["action"]["buttons"][1]["reply"]["title"] == "No"
       and meta_calls[1][2]["interactive"]["type"] == "list" and len(meta_calls[1][2]["interactive"]["action"]["sections"][0]["rows"]) == 4,
       "flow options go out as WhatsApp buttons (≤3) or a list")

    # ---------------------------------------------------------------- tools
    ex = c.post(f"/api/whatsapp/tools/extract/{conv['id']}", headers=U).json()
    ok(ex["budget"] == "60 L" and ex["custom"][0]["field"] == "property_type", "AI extracts lead details from the chat")
    ap = c.post(f"/api/whatsapp/tools/extract/{conv['id']}/apply", headers=U, json={"values": {"budget": "60 L", "property_type": "Villa", "city": "Madurai"},
                                                                                  "note": "Wants a villa"}).json()
    ok(set(ap["changed"]) == {"Budget", "Property Type"}, f"apply fills empty fields only ({ap['changed']})")
    export = """12/05/24, 10:15 pm - Messages and calls are end-to-end encrypted.
12/05/24, 10:16 pm - +91 98400 22222: Hi, plot rate enna?
12/05/24, 10:17 pm - Sky Homes: Sir 1200 per sqft
13/05/24, 9:02 am - +91 98400 22222: OK. My friend number 9884033333
[14/05/24, 11:00:01 AM] +91 98400 11111: Ok thanks"""
    pr = c.post("/api/whatsapp/tools/parse", headers=U, files={"file": ("chat.txt", export.encode())}).json()
    phones = {x["phone"]: x for x in pr["contacts"]}
    ok(set(phones) == {"+919840022222", "+919884033333", "+919840011111"}, f"chat export parsed ({list(phones)})")
    ok(phones["+919840022222"]["messages"] == 2 and phones["+919840011111"]["existing_lead_id"] == conv["lead_id"], "message counts + existing leads flagged")
    pr2 = c.post("/api/whatsapp/tools/parse", headers=U, data={"text": "Suresh - 98400 44444\nMeena: +91 98400-55555\nbad 12345"}).json()
    ok([x["name"] for x in sorted(pr2["contacts"], key=lambda x: x["phone"])] == ["Suresh", "Meena"], "pasted list parsed with names")
    imp = c.post("/api/whatsapp/tools/import", headers=U, json={"contacts": [{"name": "Suresh", "phone": "9840044444"}, {"name": "Ravi", "phone": "9840011111"}, {"phone": "12"}]}).json()
    ok(imp == {"created": 1, "duplicates": 1, "invalid": 1}, "import contacts as leads")
    csv_text = c.get("/api/whatsapp/tools/export?kind=messages", headers=U).text
    ok("Hi Ravi, your OMR site visit" in csv_text and "assistant" in csv_text, "messages export CSV")

    # ---------------------------------------------------------------- go live: Meta connection, webhook, statuses
    c.put("/api/whatsapp/account", headers=U, json={"phone_number_id": "1234567890", "waba_id": "555", "access_token": "BADTOKEN"})
    a = c.post("/api/whatsapp/account/test", headers=U).json()
    ok(a["status"] == "error" and "token" in a["status_detail"].lower(), "bad token explained in plain words")
    c.put("/api/whatsapp/account", headers=U, json={"access_token": "EAAG-good", "app_secret": "shh"})
    a = c.post("/api/whatsapp/account/test", headers=U).json()
    ok(a["status"] == "connected" and a["verified_name"] == "Sky Homes" and a["has_token"] and "EAAG" not in json.dumps(a), "connected; token never returned")
    with SessionLocal() as db:
        acc = db.query(WaAccount).first()
        ok(acc.access_token_enc and "EAAG" not in acc.access_token_enc, "token stored encrypted")
    a = c.put("/api/whatsapp/account", headers=U, json={"mode": "live"}).json()
    ok(a["mode"] == "live", "switched to live")

    vt = a["verify_token"]
    r = c.get("/api/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": vt, "hub.challenge": "42"})
    ok(r.status_code == 200 and r.text == "42", "Meta webhook verification")
    ok(c.get("/api/whatsapp/webhook", params={"hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1"}).status_code == 403, "wrong verify token refused")

    def hook(payload, secret="shh"):
        raw = json.dumps(payload).encode()
        sig = "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
        return c.post("/api/whatsapp/webhook", content=raw, headers={"X-Hub-Signature-256": sig, "content-type": "application/json"})

    inbound = {"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "1234567890"}, "contacts": [{"wa_id": "919876500000", "profile": {"name": "Deepa"}}],
               "messages": [{"from": "919876500000", "id": "wamid.IN1", "timestamp": str(int(utcnow().timestamp())), "type": "text", "text": {"body": "Villa price?"}}]}}]}]}
    ok(hook(inbound, "wrong").status_code == 403, "bad webhook signature refused")
    meta_calls.clear()
    ok(hook(inbound).status_code == 200, "signed webhook accepted")
    hook(inbound)  # Meta retries: must not duplicate
    deepa = next(x for x in c.get("/api/whatsapp/conversations", headers=U).json()["items"] if x["name"] == "Deepa")
    th = c.get(f"/api/whatsapp/conversations/{deepa['id']}", headers=U).json()
    ok([m["sender"] for m in th["messages"]] == ["customer", "assistant"], "live inbound stored once, assistant replied via Meta")
    sent = [x for x in meta_calls if x[2] and x[2].get("type") == "text"]
    ok(len(sent) == 1 and sent[0][2]["to"] == "919876500000" and sent[0][1].endswith("/1234567890/messages"), "reply posted to Meta Cloud API")
    ok(any(x[2] and x[2].get("status") == "read" for x in meta_calls), "incoming message marked read (blue ticks)")
    wamid = th["messages"][1]["id"]
    out_wamid = sent[0] and f"wamid.{[i for i, x in enumerate(meta_calls, 1) if x is sent[0]][0]}"
    hook({"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "1234567890"}, "statuses": [{"id": out_wamid, "status": "delivered"}, {"id": out_wamid, "status": "read"}, {"id": out_wamid, "status": "delivered"}]}}]}]})
    th = c.get(f"/api/whatsapp/conversations/{deepa['id']}", headers=U).json()
    ok(th["messages"][1]["status"] == "read", "delivery/read ticks update and never go backwards")

    voice_in = {"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "1234567890"}, "contacts": [{"wa_id": "919876511111", "profile": {"name": "Selvi"}}],
                "messages": [{"from": "919876511111", "id": "wamid.VOICE1", "timestamp": str(int(utcnow().timestamp())), "type": "audio",
                              "audio": {"id": "MEDIA1", "mime_type": "audio/ogg; codecs=opus", "voice": True}}]}}]}]}
    ok(hook(voice_in).status_code == 200, "live voice note webhook accepted")
    selvi = next(x for x in c.get("/api/whatsapp/conversations", headers=U).json()["items"] if x["name"] == "Selvi")
    th = c.get(f"/api/whatsapp/conversations/{selvi['id']}", headers=U).json()
    ok(th["messages"][0]["voice"]["status"] == "done" and stt_calls[-1] == "meta-ogg!" and th["messages"][1]["sender"] == "assistant",
       "live voice note downloaded from Meta, transcribed, then answered")
    ok(c.get("/api/whatsapp/conversations?q=Velachery", headers=U).json()["items"] != [], "voice notes are searchable by what was said")

    r = c.post("/api/whatsapp/templates/sync", headers=U).json()
    ok(any(x["name"] == "welcome_offer" and x["status"] == "APPROVED" for x in r), "templates synced from Meta")
    tp = c.post("/api/whatsapp/templates", headers=U, json={"name": "followup", "category": "UTILITY", "body": "Hi {{1}}, any update on your enquiry?", "examples": ["Ravi"]}).json()
    posted = [x for x in meta_calls if x[1].endswith("/555/message_templates") and x[0] == "POST"][-1][2]
    ok(tp["status"] == "PENDING" and posted["components"][0]["example"]["body_text"] == [["Ravi"]], "live template submitted to Meta for approval")
    ok(c.post("/api/whatsapp/simulate", headers=U, json={"phone": "9000000009", "text": "x"}).status_code == 409, "simulator off in live mode")

    # ---------------------------------------------------------------- public API
    key = c.post("/api/whatsapp/account/api-key", headers=U).json()["api_key"]
    ok(c.post("/api/whatsapp/v1/messages", json={"to": "+919876500000", "text": "hi"}).status_code == 401, "public API needs a key")
    r = c.post("/api/whatsapp/v1/messages", headers={"X-API-Key": key}, json={"to": "+919876500000", "text": "Your visit is confirmed"})
    ok(r.status_code == 200 and r.json()["id"].startswith("wamid."), "public API sends a message")
    r = c.post("/api/whatsapp/v1/templates/send", headers={"X-API-Key": key}, json={"to": "9840011111", "template": "welcome_offer", "params": ["Ravi"]})
    ok(r.status_code == 200, "public API sends a template")
    r = c.post("/api/whatsapp/v1/leads", headers={"X-API-Key": key}, json={"name": "Web Lead", "phone": "9840077777", "source": "Website form"})
    ok(r.status_code == 201 and r.json()["created"], "public API creates a lead")
    ok(c.post("/api/whatsapp/v1/leads", headers={"X-API-Key": key}, json={"name": "Again", "phone": "9840077777"}).json()["created"] is False, "duplicate lead returned, not re-created")
    c.delete("/api/whatsapp/account/api-key", headers=U)
    ok(c.post("/api/whatsapp/v1/messages", headers={"X-API-Key": key}, json={"to": "+919876500000", "text": "x"}).status_code == 401, "revoked key stops working")

    s = c.get("/api/whatsapp/stats", headers=U).json()
    ok(s["connected"] and s["assistant_replies_7d"] >= 2, f"stats ({s})")

print("\nAll WhatsApp tests passed.")
