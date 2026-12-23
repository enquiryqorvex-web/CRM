"""Tests for AI Support: knowledge (text, FAQ, PDF, website), the AI answering from it, questions it couldn't answer
(owner answers → AI learns), complaint tickets, approve mode (drafts) and the overview dashboard.
Safe: temp DB, Meta, Gemini and websites are faked.

    cd backend
    python -m tests.test_ai_support
"""

import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.ticket_models import Ticket  # noqa: E402
from app.whatsapp import knowledge as kb  # noqa: E402
from app.whatsapp import service as svc  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


REPLY = {"reply": "2BHK starts at 55 L sir.", "needs_human": False, "reason": "", "purpose": "", "interest": "warm", "captured": [],
         "unanswered": "", "complaint": False}
systems: list[str] = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        systems.append(system)
        return schema.model_validate(REPLY)


svc.get_llm = lambda: FakeLLM()


def fake_get(url, **kw):
    req = httpx.Request("GET", url)
    if url == "https://sky.example.com/old":
        return httpx.Response(301, headers={"location": "/prices"}, request=req)
    if url == "https://sky.example.com/prices":
        page = ("<html><head><title>Sky Homes Prices</title><script>var x=1;</script></head>"
                "<body><h1>Prices</h1><p>Villa plots from 32 L in Kelambakkam.</p><p>Site visit every day 9 to 6.</p></body></html>")
        return httpx.Response(200, text=page, headers={"content-type": "text/html; charset=utf-8"}, request=req)
    return httpx.Response(404, request=req)


httpx.get = fake_get
kb._public_host = lambda host: host.endswith("example.com")  # no DNS in tests; anything else counts as private


def pdf_bytes(lines: list[str]) -> bytes:
    from fpdf import FPDF

    p = FPDF()
    p.add_page()
    p.set_font("Helvetica", size=11)
    for line in lines:
        p.cell(0, 8, line, new_x="LMARGIN", new_y="NEXT")
    return bytes(p.output())


def thread(c, h, cid):
    return c.get(f"/api/whatsapp/conversations/{cid}", headers=h).json()


def say(c, h, phone, text, name=None):
    return c.post("/api/whatsapp/simulate", headers=h, json={"phone": phone, "text": text, **({"name": name} if name else {})}).json()


A = "/api/ai-support"

with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    c.post("/api/users", headers=U, json={"name": "Rep", "email": "rep@sky.in", "password": "Rep@12345", "role": "rep"})
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "rep@sky.in", "password": "Rep@12345"}).json()["access_token"]}

    # ---------------------------------------------------------------- knowledge
    k = c.post(f"{A}/knowledge", headers=U, json={"kind": "text", "title": "Price list", "content": "2BHK from 55 L.\n3BHK from 78 L.\n\n\nParking free."}).json()
    ok(k["kind"] == "text" and k["content"] == "2BHK from 55 L.\n3BHK from 78 L.\n\nParking free." and k["chars"] > 10, "text knowledge added and cleaned")
    ok(c.post(f"{A}/knowledge", headers=R, json={"title": "x", "content": "y"}).status_code == 403, "reps can't change knowledge")
    ok(c.get(f"{A}/knowledge", headers=R).status_code == 200, "reps can read knowledge")

    pdf = pdf_bytes(["Sky Residency price list", "Possession: June 2027", "Home loan: SBI, HDFC, ICICI"])
    f = c.post(f"{A}/knowledge/upload", headers=U, files={"file": ("Price List.pdf", pdf, "application/pdf")}).json()
    ok(f["kind"] == "file" and "June 2027" in f["content"] and f["title"] == "Price List" and f["source"] == "Price List.pdf", "PDF price list read")
    ok(c.post(f"{A}/knowledge/upload", headers=U, files={"file": ("x.pdf", b"not a pdf", "application/pdf")}).status_code == 422, "broken PDF refused")
    ok(c.post(f"{A}/knowledge/upload", headers=U, files={"file": ("x.exe", b"MZ", "application/octet-stream")}).status_code == 422, "other file types refused")
    t = c.post(f"{A}/knowledge/upload", headers=U, files={"file": ("faq.txt", "Timings: 9 AM to 7 PM".encode(), "text/plain")}).json()
    ok("9 AM" in t["content"], "text file read")

    w = c.post(f"{A}/knowledge/website", headers=U, json={"url": "sky.example.com/old"}).json()
    ok(w["kind"] == "website" and w["title"] == "Sky Homes Prices" and "Villa plots from 32 L" in w["content"] and "var x" not in w["content"]
       and w["source"] == "https://sky.example.com/old", "website read (redirect followed, scripts dropped)")
    bad = c.post(f"{A}/knowledge/website", headers=U, json={"url": "http://127.0.0.1:8000/admin"})
    ok(bad.status_code == 422 and "public" in bad.json()["detail"], "private / local addresses are never fetched")

    lst = c.get(f"{A}/knowledge", headers=U).json()
    ok(len(lst["items"]) == 4 and lst["total_chars"] > 0, "knowledge list")

    # ---------------------------------------------------------------- search picks the matching pieces
    with SessionLocal() as db:
        ctx_all = kb.context(db, 1, "hello")
        ok("55 L" in ctx_all and "Villa plots" in ctx_all, "small knowledge: everything goes to the AI")
        ctx = kb.context(db, 1, "villa plot price evlo?", limit=200)
        ok("Villa plots" in ctx and "June 2027" not in ctx, f"large knowledge: only the matching piece ({ctx!r})")
        ok(kb.context(db, 1, "enna sir", limit=200) == "", "no matching words: nothing extra")

    # ---------------------------------------------------------------- the AI answers from it
    c.put("/api/whatsapp/assistant", headers=U, json={"assistant_enabled": True, "business_info": ""})
    cid = say(c, U, "9840011111", "2BHK price evlo?", "Ravi")["id"]
    ok("<knowledge>" in systems[-1] and "2BHK from 55 L" in systems[-1], "assistant gets the knowledge in its instructions")
    ok(thread(c, U, cid)["messages"][-1]["body"] == "2BHK starts at 55 L sir.", "assistant replied")
    c.patch(f"{A}/knowledge/{k['id']}", headers=U, json={"enabled": False})
    say(c, U, "9840011111", "3BHK?")
    ok("78 L" not in systems[-1], "switched-off knowledge isn't used")
    c.patch(f"{A}/knowledge/{k['id']}", headers=U, json={"enabled": True})
    pg = c.post("/api/whatsapp/assistant/try", headers=U, json={"messages": [{"role": "customer", "text": "villa plot?"}]})
    ok(pg.status_code == 200 and "Villa plots" in systems[-1], "playground uses the knowledge too")

    # ---------------------------------------------------------------- unknown questions → owner answers → AI learns
    REPLY.update(unanswered="Is there a swimming pool?", needs_human=True)
    cid2 = say(c, U, "9840022222", "Swimming pool irukka?", "Meena")["id"]
    REPLY.update(unanswered="Is there a swimming pool", needs_human=False)
    c.patch(f"/api/whatsapp/conversations/{cid2}", headers=U, json={"needs_human": False})
    say(c, U, "9840033333", "pool irukka sir", "Kavi")
    qs = c.get(f"{A}/questions", headers=U).json()
    ok(len(qs["items"]) == 1 and qs["items"][0]["asked"] == 2 and qs["counts"]["open"] == 1, "unanswered question recorded and repeats counted")
    qid = qs["items"][0]["id"]
    ok(c.post(f"{A}/questions/{qid}/answer", headers=R, json={"answer": "x"}).status_code == 403, "reps can't answer for the AI")
    a = c.post(f"{A}/questions/{qid}/answer", headers=U, json={"answer": "Yes, a 25 m pool on the terrace."}).json()
    ok(a["status"] == "answered" and c.get(f"{A}/questions", headers=U).json()["counts"]["answered"] == 1, "owner answered")
    faq = [x for x in c.get(f"{A}/knowledge", headers=U).json()["items"] if x["kind"] == "faq"]
    ok(len(faq) == 1 and "25 m pool" in faq[0]["content"] and faq[0]["content"].startswith("Q: Is there a swimming pool?"), "answer saved as an FAQ")
    REPLY["unanswered"] = ""
    say(c, U, "9840044444", "Pool irukka?", "Arun")
    ok("25 m pool" in systems[-1], "next time the AI knows the answer")
    c.delete(f"{A}/knowledge/{faq[0]['id']}", headers=U)
    ok(c.get(f"{A}/questions", headers=U).json()["counts"]["open"] == 1, "deleting the FAQ re-opens the question")
    ok(c.post(f"{A}/questions/{qid}/status", headers=U, json={"status": "ignored"}).json()["status"] == "ignored", "question can be ignored")

    # ---------------------------------------------------------------- complaint → Support Desk ticket (once per chat)
    REPLY.update(complaint=True, reply="Sorry sir, I'll get this checked.")
    cid5 = say(c, U, "9840055555", "Very bad service, nobody called back!", "Gopi")["id"]
    say(c, U, "9840055555", "Still waiting!!")
    with SessionLocal() as db:
        tk = db.query(Ticket).filter(Ticket.category == "customer_complaint").all()
        ok(len(tk) == 1 and tk[0].priority == "high" and "Very bad service" in tk[0].description and f"/whatsapp?c={cid5}" in tk[0].description,
           "complaint opened one high-priority ticket with the chat")
    ok(any(x["category"] == "customer_complaint" for x in c.get("/api/tickets", headers=U).json()), "ticket shows in the Support Desk")
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "auto_ticket": False})
    say(c, U, "9840066666", "Worst experience", "Hari")
    with SessionLocal() as db:
        ok(db.query(Ticket).filter(Ticket.category == "customer_complaint").count() == 1, "auto tickets can be switched off")
    REPLY.update(complaint=False, reply="2BHK starts at 55 L sir.")

    # ---------------------------------------------------------------- approve mode
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "approve_mode": True})
    cid7 = say(c, U, "9840077777", "Hi, price?", "Bala")["id"]
    th = thread(c, U, cid7)
    d = th["messages"][-1]
    ok(d["status"] == "draft" and d["sender"] == "assistant" and th["conversation"]["last_preview"] == "Hi, price?", "approve mode: AI reply kept as a draft")
    say(c, U, "9840077777", "3BHK also?")
    th = thread(c, U, cid7)
    drafts = [m for m in th["messages"] if m["status"] == "draft"]
    ok(len(drafts) == 1 and th["messages"][-1]["status"] == "draft", "only the newest draft is kept")
    ok(all("2BHK starts" not in b for _, b in svc.history_of(SessionLocal(), cid7)), "drafts aren't part of the chat the AI reads")
    s = c.post(f"/api/whatsapp/messages/{drafts[0]['id']}/approve", headers=U, json={"text": "2BHK 55 L, 3BHK 78 L sir."}).json()
    ok(s["status"] == "sent" and s["body"] == "2BHK 55 L, 3BHK 78 L sir." and s["sender"] == "assistant", "approve sends the (edited) draft")
    ok(c.post(f"/api/whatsapp/messages/{drafts[0]['id']}/approve", headers=U, json={}).status_code == 404, "a draft can't be sent twice")
    say(c, U, "9840077777", "Ok thanks")
    d2 = thread(c, U, cid7)["messages"][-1]
    ok(c.delete(f"/api/whatsapp/messages/{d2['id']}", headers=U).status_code == 204 and thread(c, U, cid7)["messages"][-1]["status"] != "draft", "draft can be discarded")
    say(c, U, "9840077777", "One more")
    c.post(f"/api/whatsapp/conversations/{cid7}/messages", headers=U, json={"text": "Sir, Anu here"})
    ok(not any(m["status"] == "draft" for m in thread(c, U, cid7)["messages"]), "replying yourself removes the AI draft")
    sent_id = s["id"]
    ok(c.delete(f"/api/whatsapp/messages/{sent_id}", headers=U).status_code == 404, "sent messages can't be deleted")

    # ---------------------------------------------------------------- overview
    o = c.get(f"{A}/overview?days=7", headers=U).json()
    ok(o["chats"] == 7 and o["ai_replies"] >= 8 and o["staff_replies"] == 1, f"overview counts chats and replies ({o['chats']}, {o['ai_replies']}, {o['staff_replies']})")
    ok(o["hours_saved"] == round(o["ai_replies"] * 2 / 60, 1) and o["money_saved"] == round(o["hours_saved"] * 150), "time and money saved")
    ok(o["handoffs"] >= 1 and o["handoff_reasons"] and o["approve_mode"] and o["knowledge_items"] >= 4 and o["avg_ai_reply_seconds"] is not None,
       "hand-offs, settings, knowledge and reply speed")
    ok(len(o["daily"]) == 7 and sum(d["ai_replies"] for d in o["daily"]) == o["ai_replies"], "daily series adds up")
    c.put("/api/whatsapp/assistant", headers=U, json={**c.get("/api/whatsapp/assistant", headers=U).json(), "minutes_per_reply": 6, "staff_hourly_cost": 300})
    o2 = c.get(f"{A}/overview?days=7", headers=U).json()
    ok(o2["hours_saved"] == round(o2["ai_replies"] * 6 / 60, 1) and o2["money_saved"] == round(o2["hours_saved"] * 300), "saved-money assumptions can be changed")

print("\nAll AI Support tests passed.")
