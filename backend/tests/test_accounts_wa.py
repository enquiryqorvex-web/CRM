"""AI Accounts step 4: dealers' WhatsApp orders land in the Approve Inbox; approved bills go back to the dealer.

Safe: temporary database, WhatsApp in test mode (nothing is sent to Meta), no AI key.

    cd backend
    python -m tests.test_accounts_wa
"""

import os
import sys
import tempfile
from datetime import timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app import accounts as A  # noqa: E402
from app import accounts_wa as AW  # noqa: E402
from app.accounts_models import AcctDraft  # noqa: E402
from app.ai.billing import NoCredits  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Lead  # noqa: E402
from app.wa_models import WaConversation, WaMessage  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M = jwt("manager@qorvex.demo")
    s = c.get("/api/accounts/meta", headers=M).json()["settings"]
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu"}, headers=M)
    c.post("/api/accounts/import/items", files={"file": ("i.csv", b"Name,Unit,Rate,GST,Stock\nRamco Cement 50kg,Bag,390,28,500\n"
                                                       b"PVC Pipe 1 inch,Length,180,18,300\nPVC Pipe 2 inch,Length,340,18,300\n")}, headers=M)
    c.post("/api/accounts/import/parties", files={"file": ("p.csv", b"Name,Mobile,State,Credit Limit\nGanesh Hardware,9840012345,Tamil Nadu,200000\n"
                                                         b"Kerala Builders,9447011111,Kerala,\n")}, headers=M)
    parties = {p["name"]: p["id"] for p in c.get("/api/accounts/parties", headers=M).json()}

    def wa(phone, text):
        r = c.post("/api/whatsapp/simulate", headers=M, json={"phone": phone, "text": text})
        assert r.status_code == 200, r.text
        return r.json()

    def drafts():
        return c.get("/api/accounts/drafts", params={"view": "inbox"}, headers=M).json()

    def chat(wa_id):
        with SessionLocal() as db:
            conv = db.query(WaConversation).filter_by(wa_id=wa_id).one()
            return [(m.direction, m.body) for m in db.query(WaMessage).filter_by(conversation_id=conv.id).order_by(WaMessage.id)]

    G = "919840012345"

    # ---------------------------------------------------------------- what is and isn't an order
    wa("9000000001", "20 bag ramco cement")
    ok(drafts() == [], "a number that isn't a dealer: normal chat, no order")
    wa("9840012345", "Hi anna, eppadi irukeenga")
    ok(drafts() == [], "a dealer saying hello: normal chat, no order")
    wa("9840012345", "Payment 25000 anuppiten")
    ok(drafts() == [], "a dealer talking about payment: no order")
    with SessionLocal() as db:
        ok(db.query(Lead).filter(Lead.phone == "+919840012345").count() == 0, "dealers don't become CRM leads")

    # ---------------------------------------------------------------- an order arrives
    wa("98400 12345", "20 bag ramco cement\n10 nos pvc pipe 1 inch")
    ds = drafts()
    ok(len(ds) == 1 and ds[0]["source"] == "whatsapp" and ds[0]["sender"] == G and ds[0]["party"]["name"] == "Ganesh Hardware",
       "dealer's order → Approve Inbox, customer known from the number")
    d1 = c.get(f"/api/accounts/drafts/{ds[0]['id']}", headers=M).json()
    ok([ln["item_name"] for ln in d1["lines"]] == ["Ramco Cement 50kg", "PVC Pipe 1 inch"], "lines matched to items")
    ok(chat(G)[-1][0] == "out" and f"Order {d1['code']} received" in chat(G)[-1][1], "dealer gets 'order received' straight away")

    wa("9840012345", "also 5 length pvc pipe 2 inch")
    ds = drafts()
    d1 = c.get(f"/api/accounts/drafts/{d1['id']}", headers=M).json()
    ok(len(ds) == 1 and len(d1["lines"]) == 3 and "also 5 length" in d1["raw_text"], "a second message joins the same order")
    ok(sum(1 for w, b in chat(G) if w == "out" and "received" in (b or "")) == 1, "only one 'received' reply")
    ok(any(h["action"] == "added_message" for h in d1["history"]), "joining is in the order's history")

    with SessionLocal() as db:
        first = db.query(WaMessage).filter(WaMessage.body == "20 bag ramco cement\n10 nos pvc pipe 1 inch").one().id
    ok(AW.capture(first) is None and len(drafts()) == 1, "the same message read twice makes nothing new")

    # ---------------------------------------------------------------- approve → confirmation on WhatsApp
    r = c.post(f"/api/accounts/drafts/{d1['id']}/approve", json={"acknowledge": True}, headers=M).json()
    ok(r["status"] == "approved", "approved")
    d1 = c.get(f"/api/accounts/drafts/{d1['id']}", headers=M).json()
    msg = chat(G)[-1][1]
    ok(d1["confirm_status"] == "sent" and msg.startswith(f"✅ Order {d1['code']} confirmed"), "confirmed bill sent back to the dealer")
    ok("Ramco Cement 50kg × 20 Bag = ₹9,984" in msg and "Total: ₹" in msg and "(incl. GST)" in msg, f"each line with GST and the total ({msg!r})")
    ok(any(h["action"] == "confirm_sent" for h in d1["history"]), "confirmation in the history")
    ok(c.post(f"/api/accounts/drafts/{d1['id']}/confirm", headers=M).status_code == 409, "can't send it twice")

    wa("9840012345", "10 bag ramco cement")
    ds = drafts()
    ok(len(ds) == 1 and ds[0]["id"] != d1["id"], "after approval, a new message is a new order")
    d2 = ds[0]

    # someone started on an order → a new message doesn't change it under their hands
    line = c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()["lines"][0]
    c.patch(f"/api/accounts/drafts/{d2['id']}", json={"lines": [{"id": line["id"], "text": line["text"], "qty": 12, "unit": line["unit"],
                                                                 "item_id": line["item_id"]}]}, headers=M)
    wa("9840012345", "4 length pvc pipe 2 inch")
    ok(len(drafts()) == 2 and len(c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()["lines"]) == 1, "order being edited is left alone; new one made")

    # ---------------------------------------------------------------- confirmation when Meta's 24-hour window is closed
    with SessionLocal() as db:
        conv = db.query(WaConversation).filter_by(wa_id=G).one()
        conv.last_inbound_at = utcnow() - timedelta(days=2)
        db.commit()
    c.post(f"/api/accounts/drafts/{d2['id']}/approve", json={"acknowledge": True}, headers=M)
    d2 = c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()
    ok(d2["confirm_status"].startswith("failed:") and "24-hour" in d2["confirm_status"], f"window closed → shown why ({d2['confirm_status']})")
    r = c.post(f"/api/accounts/drafts/{d2['id']}/confirm", headers=M)
    ok(r.status_code == 409 and "24-hour" in r.json()["detail"], "resend explains the same")
    wa("9840012345", "ok thanks")
    r = c.post(f"/api/accounts/drafts/{d2['id']}/confirm", headers=M)
    ok(r.status_code == 200 and r.json()["confirm_status"] == "sent", "dealer wrote again → resend works")

    # with an approved template, the confirmation goes out even after the window closed
    with SessionLocal() as db:
        from app.wa_models import WaTemplate

        conv = db.query(WaConversation).filter_by(wa_id=G).one()
        db.add(WaTemplate(org_id=conv.org_id, name="order_confirmed", language="en", category="UTILITY", status="APPROVED",
                          body="Your order {{1}} is confirmed. Total {{2}}. Thank you!"))
        conv.last_inbound_at = utcnow() - timedelta(days=2)
        db.commit()
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu", "confirm_template": "order_confirmed"}, headers=M)
    t = c.post("/api/accounts/drafts", json={"text": "7 bag ramco cement", "party_id": parties["Ganesh Hardware"]}, headers=M).json()
    c.post(f"/api/accounts/drafts/{t['id']}/approve", json={"acknowledge": True}, headers=M)
    ok(c.get(f"/api/accounts/drafts/{t['id']}", headers=M).json()["confirm_status"] == "sent" and f"Your order {t['code']} is confirmed. Total ₹" in chat(G)[-1][1],
       "window closed + approved template → confirmation sent as the template")
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu"}, headers=M)

    # ---------------------------------------------------------------- pasted orders, switches
    k = c.post("/api/accounts/drafts", json={"text": "3 bag ramco cement", "party_id": parties["Kerala Builders"]}, headers=M).json()
    c.post(f"/api/accounts/drafts/{k['id']}/approve", json={"acknowledge": True}, headers=M)
    ok(c.get(f"/api/accounts/drafts/{k['id']}", headers=M).json()["confirm_status"] == "no_chat", "no chat with the dealer → nothing sent, shown as such")

    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu", "wa_orders": False}, headers=M)
    n = len(drafts())
    wa("9840012345", "50 bag ramco cement")
    ok(len(drafts()) == n, "WhatsApp orders switched off → stays a chat")
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu", "confirm_to_dealer": False, "wa_ack": False}, headers=M)
    before = len(chat(G))
    wa("9840012345", "6 bag ramco cement")
    new = [x for x in drafts() if x["sender"] == G and x["total"] and x["id"] not in (d1["id"], d2["id"])]
    ok(len(chat(G)) == before + 1, "'received' reply switched off → no reply")
    last = max(new, key=lambda x: x["id"])
    c.post(f"/api/accounts/drafts/{last['id']}/approve", json={"acknowledge": True}, headers=M)
    ok(c.get(f"/api/accounts/drafts/{last['id']}", headers=M).json()["confirm_status"] is None and len(chat(G)) == before + 1,
       "confirmation switched off → nothing sent")
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu"}, headers=M)

    # ---------------------------------------------------------------- voice notes, no AI credits
    wa("9447011111", "hello")
    with SessionLocal() as db:
        conv = db.query(WaConversation).filter_by(wa_id="919447011111").one()
        m = WaMessage(org_id=conv.org_id, conversation_id=conv.id, direction="in", type="audio", body="[voice note] 8 bag ramco cement",
                      status="received", sender="customer")
        db.add(m)
        db.commit()
        mid = m.id
    did = AW.capture(mid)
    with SessionLocal() as db:
        vd = db.get(AcctDraft, did)
        ok(vd and vd.raw_text == "8 bag ramco cement" and vd.party_id == parties["Kerala Builders"], "a voice note order (transcript) is taken too")

    class Broke:
        def generate_structured(self, **kw):
            raise NoCredits(0, 1)

    real = A.get_llm
    A.get_llm = lambda: Broke()
    try:
        wa("9000000002", "x")  # keep the dealer chat below free of other orders
        c.post("/api/accounts/import/parties", files={"file": ("p.csv", b"Name,Mobile,State\nVelan Stores,9500000003,Tamil Nadu\n")}, headers=M)
        wa("9500000003", "15 bag ramco cement")
    finally:
        A.get_llm = real
    vel = [x for x in drafts() if x["sender"] == "919500000003"]
    ok(len(vel) == 1 and vel[0]["engine"] == "basic", "AI credits finished → the order is still taken (rules reader)")

    r = [(x.text, x.qty) for x in A.read_basic("apram 5 elbow 1 inch\nanna 20 bag ramco cement kudunga").lines]
    ok(r == [("elbow 1 inch", 5), ("ramco cement", 20)], f"Tanglish fillers don't hide the quantity ({r})")

    # ---------------------------------------------------------------- the confirmation text itself
    ok(AW._inr(123456.5) == "₹1,23,456.50" and AW._inr(999) == "₹999" and AW._inr(10000000) == "₹1,00,00,000", "Indian money format")

print("\nAll WhatsApp order checks passed.")
