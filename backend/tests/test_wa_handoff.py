"""Tests for the WhatsApp bot → team hand-off: when the bot stops, what the customer is told, the WhatsApp alert to
the rep / owner (template with two link buttons), photos, and the no-login "Call & follow up" page.
Safe: temp DB, Meta and Gemini are faked.

    cd backend
    python -m tests.test_wa_handoff
"""

import os
import sys
import tempfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["PUBLIC_APP_URL"] = "https://crm.example.com"

import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity  # noqa: E402
from app.wa_models import WaAccount, WaHandoff  # noqa: E402
from app.whatsapp import crypto  # noqa: E402
from app.whatsapp import handoff  # noqa: E402
from app.whatsapp import meta as wmeta  # noqa: E402
from app.whatsapp import service as svc  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


REPLY = {"reply": "Sure sir, 2BHK options irukku.", "needs_human": False, "reason": "", "purpose": "", "interest": "warm", "captured": []}
llm_calls: list[str] = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        llm_calls.append(prompt)
        return schema.model_validate(REPLY)


svc.get_llm = lambda: FakeLLM()

sent: list[dict] = []


def fake_request(method, url, headers=None, timeout=None, json=None, params=None, **kw):
    req = httpx.Request(method, url)
    if url.endswith("/messages") and json and json.get("type"):
        sent.append(json)
        return httpx.Response(200, json={"messages": [{"id": f"wamid.{len(sent)}"}]}, request=req)
    if url.endswith("/message_templates") and method == "POST":
        sent.append({"template_create": json})
        return httpx.Response(200, json={"id": "777", "status": "PENDING"}, request=req)
    if url.endswith("/IMG1") and method == "GET":
        return httpx.Response(200, json={"url": "https://lookaside.fbsbx.com/whatsapp/media/img", "mime_type": "image/jpeg", "file_size": 9}, request=req)
    if url.startswith("https://lookaside.fbsbx.com/"):
        return httpx.Response(200, content=b"jpeg-bytes", headers={"content-type": "image/jpeg"}, request=req)
    return httpx.Response(200, json={"success": True}, request=req)


httpx.request = fake_request


def thread(c, h, cid):
    return c.get(f"/api/whatsapp/conversations/{cid}", headers=h).json()


def say(c, h, phone, text, name=None):
    return c.post("/api/whatsapp/simulate", headers=h, json={"phone": phone, "text": text, **({"name": name} if name else {})}).json()


with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    rep = c.post("/api/users", headers=U, json={"name": "Ravi Rep", "email": "rep@sky.in", "password": "Rep@12345", "role": "rep", "phone": "9876500001"}).json()
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "rep@sky.in", "password": "Rep@12345"}).json()["access_token"]}

    # ---------------------------------------------------------------- settings
    cfg = c.get("/api/whatsapp/assistant", headers=U).json()
    ok(cfg["handoff_alerts"] is True and cfg["handoff_after"] == 8 and cfg["handoff_on_hot"] is True, "hand-off defaults: alerts on, 8 replies, hot on")
    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": True, "business_info": "Flats in OMR", "handoff_keywords": ["call me"],
                                                      "handoff_after": 3, "handoff_message": "Nandri {name}! Team will call you soon."})
    ok(c.get("/api/whatsapp/assistant", headers=U).json()["handoff_after"] == 3, "settings saved")
    with SessionLocal() as db:  # an older row: NULL hand-off columns read as the defaults
        acc = db.query(WaAccount).one()
        acc.handoff_alerts = acc.handoff_on_hot = None
        db.commit()
    cfg = c.get("/api/whatsapp/assistant", headers=U).json()
    ok(cfg["handoff_alerts"] is True and cfg["handoff_on_hot"] is True, "NULL settings on older rows read as defaults")

    s = c.get("/api/whatsapp/handoff/setup", headers=U).json()
    ok(s["template"] is None and s["app_url"] == "https://crm.example.com" and s["app_url_fixed"], "setup: no alert template yet, app URL from server")
    people = {p["name"]: p for p in s["people"]}
    ok(people["Ravi Rep"]["has_whatsapp_number"] and not people["Anu"]["has_whatsapp_number"], "setup lists who can receive alerts")

    # ---------------------------------------------------------------- keyword hand-off, before the template exists
    conv = say(c, U, "9840011111", "Hi, flat details venum", "Kumar Swamy")
    th = thread(c, U, conv["id"])
    ok([m["sender"] for m in th["messages"]] == ["customer", "assistant"] and th["handoff"] is None, "normal chat: bot answers, no hand-off")
    say(c, U, "9840011111", "please call me")
    th = thread(c, U, conv["id"])
    ok(th["conversation"]["needs_human"] and th["messages"][-1]["body"] == "Nandri Kumar! Team will call you soon.", "keyword: bot tells the customer the team will contact them")
    h = th["handoff"]
    ok(h["reason"] == "keyword" and h["status"] == "no_template" and "template" in h["error"], "no approved template: alert recorded as not sent, with the reason")
    ok(h["user_name"] == "Anu", "unassigned lead: the admin is the one to alert")
    n = len(th["messages"])
    say(c, U, "9840011111", "hello?")
    ok(len(thread(c, U, conv["id"])["messages"]) == n + 1, "after hand-off the bot stays quiet")
    acts = c.get(f"/api/leads/{conv['lead_id']}/activities", headers=U).json()
    ok(any("handed this chat to Anu" in (a["content"] or "") for a in acts), "hand-off noted on the lead timeline")

    # ---------------------------------------------------------------- alert template (test mode: approved at once)
    t = c.post("/api/whatsapp/handoff/template", headers=U, json={"app_url": "http://ignored"}).json()
    ok(t["name"] == handoff.TEMPLATE_NAME and t["category"] == "UTILITY" and t["status"] == "APPROVED" and t["variables"] == 3, "alert template created")
    ok([b["url"] for b in t["buttons"]] == ["https://crm.example.com/h/{{1}}", "https://crm.example.com/whatsapp?c={{1}}"], "two dynamic link buttons: call page + chat")
    ok(c.post("/api/whatsapp/handoff/template", headers=U, json={}).status_code == 409, "can't create it twice")
    ok(c.post("/api/whatsapp/handoff/template", headers=R, json={}).status_code == 403, "reps can't create it")
    ok(c.post("/api/whatsapp/handoff/test", headers=U).status_code == 409, "test alert to someone with no mobile number is refused with the reason")
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json()})

    # ---------------------------------------------------------------- live mode: real alert payload to the assigned rep
    with SessionLocal() as db:
        acc = db.query(WaAccount).one()
        acc.mode, acc.phone_number_id, acc.waba_id, acc.display_phone = "live", "PN1", "WABA1", "+91 98400 00000"
        acc.access_token_enc = crypto.encrypt("TOKEN")
        db.commit()
    c.post(f"/api/whatsapp/conversations/{conv['id']}/lead", headers=U)
    c.patch(f"/api/leads/{conv['lead_id']}", headers=U, json={"owner_id": rep["id"]})

    REPLY.update(needs_human=True, purpose="2BHK in OMR, budget 60L, site visit")
    payload = {"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "PN1"}, "contacts": [{"wa_id": "919840022222", "profile": {"name": "Meena"}}],
                                                 "messages": [{"from": "919840022222", "id": "wamid.in1", "timestamp": "1700000000", "type": "text", "text": {"body": "Price evlo? book panna ready"}}]}}]}]}
    payload["entry"][0]["changes"][0]["value"]["messages"][0]["timestamp"] = str(int(utcnow().timestamp()))
    sent.clear()
    c.post("/api/whatsapp/webhook", json=payload)
    with SessionLocal() as db:
        conv2 = svc.conversation_for(db, 1, "919840022222")
        cid2, lead2 = conv2.id, conv2.lead_id
    th = thread(c, U, cid2)
    h = th["handoff"]
    ok(th["conversation"]["needs_human"] and h["reason"] == "ai" and h["purpose"] == "2BHK in OMR, budget 60L, site visit", "AI asks for a person: hand-off with the AI's purpose line")
    ok(h["status"] == "no_phone" and "no mobile number" in h["error"], "admin without a phone: alert not sent, reason shown")
    texts = [m for m in sent if m.get("type") == "text"]
    ok(len(texts) == 1 and texts[0]["to"] == "919840022222", "AI hand-off: only the AI's own reply goes to the customer (no second message)")

    # assign that lead to the rep, reset, and hand off again → alert goes to the rep
    c.patch(f"/api/leads/{lead2}", headers=U, json={"owner_id": rep["id"]})
    c.patch(f"/api/whatsapp/conversations/{cid2}", headers=U, json={"needs_human": False})
    sent.clear()
    payload["entry"][0]["changes"][0]["value"]["messages"][0].update(id="wamid.in2", text={"body": "Site visit Sunday?"}, timestamp=str(int(utcnow().timestamp())))
    c.post("/api/whatsapp/webhook", json=payload)
    h = thread(c, U, cid2)["handoff"]
    alert = next(m for m in sent if m.get("type") == "template")
    tpl = alert["template"]
    body = next(x for x in tpl["components"] if x["type"] == "body")["parameters"]
    btns = [x for x in tpl["components"] if x["type"] == "button"]
    ok(h["status"] == "sent" and h["user_name"] == "Ravi Rep" and alert["to"] == "919876500001", "alert sent to the lead's rep on WhatsApp")
    ok([p["text"] for p in body] == ["Meena", "+91 98400 22222", "2BHK in OMR, budget 60L, site visit"], "alert carries name, phone, purpose")
    with SessionLocal() as db:
        token = db.get(WaHandoff, h["id"]).token
    ok([b["parameters"][0]["text"] for b in btns] == [token, str(cid2)] and [b["index"] for b in btns] == ["0", "1"], "buttons get the call-page token and the chat id")
    REPLY.update(needs_human=False, purpose="")

    # ---------------------------------------------------------------- the "Call & follow up" page (no login)
    p = c.get(f"/api/whatsapp/h/{token}").json()
    ok(p["name"] == "Meena" and p["tel"] == "+919840022222" and p["company"] == "Sky Homes" and not p["expired"] and p["alerted"] == "Ravi Rep", "call page works without login")
    ok(c.get("/api/whatsapp/h/not-a-real-token-123").status_code == 404, "unknown link refused")
    when = (utcnow() + timedelta(days=1)).isoformat()
    p = c.post(f"/api/whatsapp/h/{token}/log", json={"outcome": "connected", "note": "Visit fixed Sunday 11am", "followup_at": when}).json()
    ok(p["outcome"] == "connected" and p["done_at"], "call result logged from the page")
    lead = c.get(f"/api/leads/{lead2}", headers=U).json()
    acts = c.get(f"/api/leads/{lead2}/activities", headers=U).json()
    ok(lead["next_followup_at"] and lead["stage"] == "contacted", "next follow-up set and lead moved to contacted")
    with SessionLocal() as db:
        call = db.query(Activity).filter(Activity.lead_id == lead2, Activity.type == "call").one()
        ok(call.outcome == "connected" and call.user_id == rep["id"] and "Visit fixed" in call.content, "call on the timeline, as the rep")
    with SessionLocal() as db:
        db.get(WaHandoff, h["id"]).expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    ok(c.get(f"/api/whatsapp/h/{token}").json()["expired"] and c.post(f"/api/whatsapp/h/{token}/log", json={"outcome": "busy"}).status_code == 410, "expired link: view only")

    # ---------------------------------------------------------------- photo from a lead (live): shown, bot hands over
    sent.clear()
    img = {"entry": [{"changes": [{"value": {"metadata": {"phone_number_id": "PN1"}, "contacts": [{"wa_id": "919840033333", "profile": {"name": "Selvi"}}],
                                             "messages": [{"from": "919840033333", "id": "wamid.img1", "timestamp": str(int(utcnow().timestamp())), "type": "image",
                                                           "image": {"id": "IMG1", "mime_type": "image/jpeg", "caption": "this plot"}}]}}]}]}
    n_llm = len(llm_calls)
    c.post("/api/whatsapp/webhook", json=img)
    with SessionLocal() as db:
        cid3 = svc.conversation_for(db, 1, "919840033333").id
    th = thread(c, U, cid3)
    pm = th["messages"][0]
    ok(pm["type"] == "image" and pm["has_media"] and pm["body"] == "[image] this plot", "photo stored as an image message")
    ok(th["messages"][-1]["body"].startswith("Got your photo 👍 Nandri Selvi!") and th["handoff"]["reason"] == "photo", "bot acknowledges the photo and hands over")
    ok(len(llm_calls) == n_llm, "no AI used for the photo")
    ok(th["handoff"]["purpose"] == "Sent a photo: this plot", "alert purpose mentions the photo and its caption")
    f = c.get(f"/api/whatsapp/messages/{pm['id']}/media", headers=U)
    ok(f.status_code == 200 and f.content == b"jpeg-bytes" and f.headers["content-type"] == "image/jpeg", "photo opens in the inbox (downloaded from Meta)")
    ok(c.get(f"/api/whatsapp/messages/{pm['id']}/media", headers=R).status_code == 404, "rep can't open photos from chats that aren't theirs")

    # ---------------------------------------------------------------- back to test mode: question limit, hot lead, simulator photo
    with SessionLocal() as db:
        db.query(WaAccount).one().mode = "test"
        db.commit()
    cid4 = say(c, U, "9840044444", "Hi", "Arun")["id"]
    for q in ("Location?", "Parking?"):
        say(c, U, "9840044444", q)
    th = thread(c, U, cid4)
    ok(not th["conversation"]["needs_human"] and sum(m["sender"] == "assistant" for m in th["messages"]) == 3, "bot answers up to the limit (3)")
    n_llm = len(llm_calls)
    say(c, U, "9840044444", "Lift irukka?")
    th = thread(c, U, cid4)
    ok(th["conversation"]["needs_human"] and th["handoff"]["reason"] == "limit" and len(llm_calls) == n_llm, "4th question: handed over without calling the AI")
    ok(th["messages"][-1]["body"] == "Nandri Arun! Team will call you soon.", "customer told the team will call")

    c.post(f"/api/whatsapp/conversations/{cid4}/messages", headers=U, json={"text": "Sir, Anu here"})
    c.patch(f"/api/whatsapp/conversations/{cid4}", headers=U, json={"needs_human": False})
    say(c, U, "9840044444", "One more doubt")
    ok(not thread(c, U, cid4)["conversation"]["needs_human"], "a person replying resets the question count")

    REPLY["interest"] = "hot"
    cid5 = say(c, U, "9840055555", "Ready to book today", "Divya")["id"]
    th = thread(c, U, cid5)
    ok(th["handoff"]["reason"] == "hot" and [m["sender"] for m in th["messages"]] == ["customer", "assistant", "assistant"], "hot lead: AI reply, then hand-off message")
    REPLY["interest"] = "warm"
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "handoff_on_hot": False, "handoff_after": 0})
    REPLY["interest"] = "hot"
    cid6 = say(c, U, "9840066666", "Ready to book", "Hari")["id"]
    ok(thread(c, U, cid6)["handoff"] is None, "hot hand-off can be switched off")
    REPLY["interest"] = "warm"

    sim = c.post("/api/whatsapp/simulate/media", headers=U, data={"phone": "9840077777", "name": "Bala", "caption": "my plan"},
                 files={"file": ("plan.png", b"\x89PNG-fake", "image/png")}).json()
    th = thread(c, U, sim["id"])
    ok(th["messages"][0]["has_media"] and th["handoff"]["reason"] == "photo", "simulator photo: shown and handed over")
    f = c.get(f"/api/whatsapp/messages/{th['messages'][0]['id']}/media", headers=U)
    ok(f.content == b"\x89PNG-fake" and f.headers["content-type"] == "image/png" and f.headers.get("x-content-type-options") == "nosniff", "simulated photo opens")
    ok(c.post("/api/whatsapp/simulate/media", headers=U, data={"phone": "9840077777"}, files={"file": ("x.html", b"<b>", "text/html")}).status_code == 422,
       "only photos and PDFs in the simulator")

    # alerts switched off: hand-off still happens, no alert
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "handoff_alerts": False})
    cid7 = say(c, U, "9840088888", "call me", "Gopi")["id"]
    h = thread(c, U, cid7)["handoff"]
    ok(h["status"] == "off" and thread(c, U, cid7)["conversation"]["needs_human"], "alerts off: chat handed over, no WhatsApp alert")

    # assistant off: a keyword only flags the chat (team works the inbox by hand)
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "assistant_enabled": False})
    cid8 = say(c, U, "9840099999", "call me", "Mohan")["id"]
    th = thread(c, U, cid8)
    ok(th["conversation"]["needs_human"] and th["handoff"] is None and len(th["messages"]) == 1, "assistant off: flagged only, nothing sent")

    # test alert to yourself
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "assistant_enabled": True})
    r = c.post("/api/whatsapp/handoff/test", headers=R)
    ok(r.status_code == 200 and r.json()["status"] == "sent" and r.json()["user_name"] == "Ravi Rep", "rep can send themselves a test alert")

    # template payload sent to Meta: URL buttons carry examples
    payload = wmeta.template_payload(type("T", (), {"category": "UTILITY", "header": None, "body": handoff.TEMPLATE_BODY, "examples": ["a", "b", "c"],
                                                     "footer": "f", "buttons": handoff.template_buttons("https://x.in"), "name": "n", "language": "en"})())
    b = next(x for x in payload["components"] if x["type"] == "BUTTONS")["buttons"]
    ok(b[0]["example"] == ["https://x.in/h/sample-link"] and b[1]["url"] == "https://x.in/whatsapp?c={{1}}", "Meta gets example URLs for the dynamic buttons")

print("\nAll hand-off tests passed.")
