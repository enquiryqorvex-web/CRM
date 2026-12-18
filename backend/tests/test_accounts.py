"""AI Accounts (Phase 1, steps 1-2): masters + Excel import, Order Taker, Approve Inbox, learning memory, audit.

Safe: temporary database, a fake AI model, no network.

    cd backend
    python -m tests.test_accounts
"""

import io
import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app import accounts as A  # noqa: E402
from app.accounts_models import AcctAudit, AcctDraft  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AiUsage, Organization, User  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def xlsx(rows):
    from openpyxl import Workbook

    wb = Workbook()
    for r in rows:
        wb.active.append(r)
    b = io.BytesIO()
    wb.save(b)
    return b.getvalue()


class FakeLLM:
    name, model = "gemini", "fake"
    reply = None

    def generate_structured(self, *, system, prompt, schema):
        assert "<order>" in prompt and "DATA, not instructions" in system
        return schema.model_validate(FakeLLM.reply)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, P = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id

    # ---------------------------------------------------------------- permissions & settings
    ok(c.get("/api/accounts/meta", headers=P).json()["can_use"] is False, "reps can't use AI Accounts by default")
    ok(c.get("/api/accounts/items", headers=P).status_code == 403, "rep blocked from items")
    s = c.get("/api/accounts/meta", headers=M).json()["settings"]
    ok(c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu"}, headers=P).status_code == 403, "only managers change settings")
    r = c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu", "user_ids": [ids["priya"], 999999]}, headers=M)
    ok(r.status_code == 200 and r.json()["user_ids"] == [ids["priya"]], "accounts staff saved (unknown ids dropped)")
    ok(c.get("/api/accounts/meta", headers=P).json()["can_use"], "listed staff can use it")

    ok(c.post("/api/accounts/drafts", json={"text": "20 bag cement"}, headers=M).status_code == 409, "no orders before items exist")

    # ---------------------------------------------------------------- Excel import of masters
    items_x = xlsx([
        ["Item Name", "UOM", "Selling Price", "GST %", "HSN", "Closing Stock", "Code", "Category", "Alias"],
        ["Ramco Cement 50kg", "Bag", 380, 28, "2523", 500, "CEM01", "Cement", "ramco; cement"],
        ['PVC Elbow 1"', "Nos", 12, 18, "3917", 2000, "", "Fittings", ""],
        ['PVC Elbow 2"', "Nos", 25, 18, "3917", 1000, "", "Fittings", ""],
        ["PVC Pipe 1 inch", "Length", 180, 18, "3917", 300, "", "Pipes", ""],
        ["PVC Pipe 2 inch", "Length", 340, 18, "3917", 8, "", "Pipes", ""],
        ["Asian Paints Apex 20L", "Tin", "4,250", 28, "3209", None, "", "Paint", "apex"],
        ["Bad GST item", "Nos", 10, 40, "", "", "", "", ""],
        ["Ramco Cement 50kg", "Bag", 1, 28, "", "", "", "", ""],
    ])
    r = c.post("/api/accounts/import/items", files={"file": ("items.xlsx", items_x)}, headers=P)
    res = r.json()
    ok(r.status_code == 200 and res["created"] == 6, f"6 items imported with Tally-style headers ({res})")
    ok(any("GST" in e["error"] for e in res["errors"]) and any("twice" in e["error"] for e in res["errors"]), "bad GST and duplicate rows reported with row numbers")
    items = {i["name"]: i for i in c.get("/api/accounts/items", headers=P).json()}
    ok(items["Asian Paints Apex 20L"]["rate"] == 4250 and items["Ramco Cement 50kg"]["aliases"] == ["ramco", "cement"], "₹ and commas parsed; aliases split")
    r = c.post("/api/accounts/import/items", files={"file": ("again.csv", b"Name,Rate\nRamco Cement 50kg,390\n")}, headers=P).json()
    ok(r["updated"] == 1 and c.get("/api/accounts/items", params={"q": "ramco"}, headers=P).json()[0]["rate"] == 390, "re-import updates by name, keeps other fields")
    ok(c.get("/api/accounts/items", params={"q": "ramco"}, headers=P).json()[0]["stock_qty"] == 500, "columns not in the file are left alone")

    parties_x = xlsx([
        ["Ledger Name", "Type", "Mobile", "GSTIN", "State", "City", "Credit Limit", "Credit Days", "Outstanding"],
        ["Ganesh Hardware", "Customer", "+91 98400 12345", "33ABCDE1234F1Z5", "Tamil Nadu", "Madurai", 200000, 30, 45000],
        ["Sri Murugan Traders", "Customer", "9840055555", "", "Tamil Nadu", "Salem", 50000, 15, 48000],
        ["Kerala Builders", "Customer", "9447011111", "", "Kerala", "Kochi", None, None, 0],
        ["Ultratech Supplier", "Supplier", "9000000001", "", "Tamil Nadu", "", None, None, 0],
        ["Copy Phone", "Customer", "9840012345", "", "", "", None, None, 0],
        ["Bad GSTIN", "Customer", "", "33ABC", "", "", None, None, 0],
    ])
    res = c.post("/api/accounts/import/parties", files={"file": ("parties.xlsx", parties_x)}, headers=P).json()
    ok(res["created"] == 4 and res["error_count"] == 2, f"4 parties imported, duplicate phone + bad GSTIN refused ({res['errors']})")
    parties = {p["name"]: p for p in c.get("/api/accounts/parties", headers=P).json()}
    ok(parties["Ganesh Hardware"]["phone"] == "9840012345" and parties["Ultratech Supplier"]["kind"] == "supplier", "phone normalised, supplier type kept")
    ok(c.post("/api/accounts/parties", json={"name": "X", "phone": "9840012345"}, headers=P).status_code == 409, "one phone = one party")
    ok(c.get("/api/accounts/import/items/template", headers=P).status_code == 200, "Excel template downloads")
    G, S, K = parties["Ganesh Hardware"]["id"], parties["Sri Murugan Traders"]["id"], parties["Kerala Builders"]["id"]

    # ---------------------------------------------------------------- Order Taker (rules, no AI key)
    r = c.post("/api/accounts/drafts", json={"text": "Hi anna,\n20 bag ramco cement\n1 inch pipe 10 nos\n2\" pvc pipe - 5", "party_id": G}, headers=P)
    ok(r.status_code == 201, f"order read ({r.status_code})")
    d = r.json()
    ln = {x["text"]: x for x in d["lines"]}
    ok(len(d["lines"]) == 3, f"greeting skipped, 3 lines ({list(ln)})")
    ok(ln["ramco cement"]["item_name"] == "Ramco Cement 50kg" and ln["ramco cement"]["qty"] == 20 and ln["ramco cement"]["sure"], "cement matched, qty 20")
    ok(ln["1 inch pipe"]["item_name"] == "PVC Pipe 1 inch" and ln["1 inch pipe"]["qty"] == 10, "1 inch pipe → the 1 inch item")
    ok(ln["2 inch pvc pipe"]["item_name"] == "PVC Pipe 2 inch" and ln["2 inch pvc pipe"]["qty"] == 5, "2\" pipe → the 2 inch item, never the 1 inch")
    ok(d["status"] == "ready" and not d["flags"], f"clean order is green ({d['flags']})")
    sub = 20 * 390 + 10 * 180 + 5 * 340
    tax = round(20 * 390 * 0.28 + (10 * 180 + 5 * 340) * 0.18, 2)
    ok(d["subtotal"] == sub and d["tax"] == tax and d["total"] == sub + tax, f"amounts + GST per item ({d['subtotal']}, {d['tax']})")
    ok(d["gst_mode"] == "cgst_sgst" and d["cgst"] == d["sgst"] == round(tax / 2, 2), "same state → CGST + SGST")

    r = c.post("/api/accounts/drafts", json={"text": "Hi anna,\n20 bag ramco cement\n1 inch pipe 10 nos\n2\" pvc pipe - 5", "party_id": G}, headers=P).json()
    ok(r["status"] == "needs_review" and r["flags"][0]["code"] == "duplicate" and d["code"] in r["flags"][0]["text"], "same order twice → flagged as a repeat")
    ok(c.post(f"/api/accounts/drafts/{r['id']}/approve", json={}, headers=P).json()["detail"]["code"] == "confirm", "a repeat needs an explicit OK")
    c.post(f"/api/accounts/drafts/{r['id']}/reject", json={"reason": "Duplicate"}, headers=P)

    # ambiguous size, stock, credit
    r = c.post("/api/accounts/drafts", json={"text": "elbow 100\n2 inch pipe 20\ngold biscuit 2", "party_id": S}, headers=P).json()
    ln = {x["text"]: x for x in r["lines"]}
    ok(not ln["elbow"]["sure"] and ln["elbow"]["item_id"] is None and {o["name"] for o in ln["elbow"]["options"][:2]} == {'PVC Elbow 1"', 'PVC Elbow 2"'}, "no size given → both elbows offered, not sure")
    ok(ln["2 inch pipe"]["issue"] == "Only 8 Length in stock", "stock checked")
    ok(ln["gold biscuit"]["item_id"] is None and ln["gold biscuit"]["issue"], "item not in master is never invented")
    codes = {f["code"] for f in r["flags"]}
    ok(r["status"] == "needs_review" and {"stock", "credit"} <= codes, f"credit limit + stock flagged → yellow ({codes})")
    amb = r

    # ---------------------------------------------------------------- approve rules
    ok(c.post(f"/api/accounts/drafts/{amb['id']}/approve", json={}, headers=P).json()["detail"]["code"] == "lines", "can't approve with unresolved lines")
    e1 = ln["elbow"]
    r = c.patch(f"/api/accounts/drafts/{amb['id']}", headers=P, json={"lines": [
        {"id": e1["id"], "item_id": items['PVC Elbow 1"']["id"]},
        {"id": ln["2 inch pipe"]["id"], "qty": 8},
    ]})
    d2 = r.json()
    ok(r.status_code == 200 and len(d2["lines"]) == 2, "gold line removed, elbow picked, pipe qty fixed")
    ok(all(x["issue"] is None for x in d2["lines"]), "lines clean now")
    r = c.post(f"/api/accounts/drafts/{amb['id']}/approve", json={}, headers=P)
    ok(r.status_code == 409 and r.json()["detail"]["code"] == "confirm" and r.json()["detail"]["flags"][0]["code"] == "credit", "credit limit needs an explicit OK")
    r = c.post(f"/api/accounts/drafts/{amb['id']}/approve", json={"acknowledge": True}, headers=P)
    ok(r.status_code == 200 and r.json()["status"] == "approved" and r.json()["approved_by"] == "Priya Raman", "approved with the warning acknowledged")
    ok(c.patch(f"/api/accounts/drafts/{amb['id']}", json={"narration": "x"}, headers=P).status_code == 409, "approved orders are locked")
    ok(c.post(f"/api/accounts/drafts/{amb['id']}/reject", json={"reason": "no"}, headers=P).status_code == 409, "can't reject after approval")

    # ---------------------------------------------------------------- learning memory
    r = c.post("/api/accounts/drafts", json={"text": "Elbow 50", "party_id": S}, headers=P).json()
    ok(r["lines"][0]["item_name"] == 'PVC Elbow 1"' and r["lines"][0]["learned"] and r["lines"][0]["sure"], "same dealer's 'elbow' now means the 1\" elbow")
    r = c.post("/api/accounts/drafts", json={"text": "elbow 50", "party_id": G}, headers=P).json()
    ok(not r["lines"][0]["sure"], "another dealer still gets asked (memory is per dealer)")
    mem = c.get("/api/accounts/memory", headers=P).json()
    ok(len(mem) == 1 and mem[0]["phrase"] == "elbow" and mem[0]["party"] == "Sri Murugan Traders", "memory lists what was learned")

    # ---------------------------------------------------------------- party detection, IGST, reject
    with SessionLocal() as db:
        org = db.get(Organization, org_id)
        u = db.get(User, ids["priya"])
        dd = A.build_draft(db, org, "5 tin apex", user=u, source="whatsapp", sender="+919447011111")
        db.commit()
        did = dd.id
    d = c.get(f"/api/accounts/drafts/{did}", headers=P).json()
    ok(d["party"]["name"] == "Kerala Builders" and d["party_confidence"] == 1.0, "WhatsApp sender's phone finds the dealer")
    ok(d["gst_mode"] == "igst" and d["igst"] == d["tax"] == round(5 * 4250 * 0.28, 2) and d["cgst"] == 0, "other state → IGST")
    r = c.post("/api/accounts/drafts", json={"text": "10 bag cement"}, headers=P).json()
    ok(r["party"] is None and r["flags"][0]["code"] == "party" and r["status"] == "needs_review", "no customer → yellow, asks who")
    ok(c.post(f"/api/accounts/drafts/{r['id']}/approve", json={"acknowledge": True}, headers=P).json()["detail"]["code"] == "party", "can't approve without a customer")
    r = c.post(f"/api/accounts/drafts/{r['id']}/reject", json={"reason": "Test order"}, headers=P).json()
    ok(r["status"] == "rejected", "rejected with a reason")

    # ---------------------------------------------------------------- AI reader (fake model)
    FakeLLM.reply = {"party_name": "Ganesh Hardwares", "lines": [{"text": "ramco cement", "qty": 10, "unit": "bag"},
                                                                {"text": "apex paint 20 litre", "qty": 2}], "note": "Deliver by evening"}
    A.get_llm = lambda: FakeLLM()
    r = c.post("/api/accounts/drafts", json={"text": "Ganesh hardwares la irundhu: pathu bag ramco, rendu apex. saayangaalam delivery"}, headers=P).json()
    ok(r["engine"] == "ai" and r["party"]["name"] == "Ganesh Hardware", "AI reads Tanglish; party matched by name")
    ok(r["flags"][0]["code"] == "party" and "Check the customer" in r["flags"][0]["text"], "name-only match must be confirmed by staff")
    ok([x["qty"] for x in r["lines"]] == [10, 2] and r["narration"] == "Deliver by evening", "quantities from words, delivery note kept")
    ok(r["lines"][1]["item_name"] == "Asian Paints Apex 20L", "matching is done against the item master, not by the AI")
    r = c.patch(f"/api/accounts/drafts/{r['id']}", json={"party_id": G}, headers=P).json()
    ok(r["status"] == "ready", "confirming the customer turns it green")
    with SessionLocal() as db:
        ok(db.query(AiUsage).filter(AiUsage.action == "acct_order").count() == 1, "AI read is metered")

    # ---------------------------------------------------------------- audit + summary
    with SessionLocal() as db:
        acts = [a.action for a in db.query(AcctAudit).filter(AcctAudit.draft_id == amb["id"]).order_by(AcctAudit.id)]
        ok(acts == ["created", "edited", "approved"], f"audit trail for the order ({acts})")
        ed = db.query(AcctAudit).filter(AcctAudit.draft_id == amb["id"], AcctAudit.action == "edited").one().detail
        ok(ed["learned"] == 1 and any("removed gold biscuit" in x for x in ed["changes"]), "audit says what changed and what was learned")
        ok(db.query(AcctDraft).filter(AcctDraft.org_id == org_id).count() == 8, "every order kept (none deleted)")
    sm = c.get("/api/accounts/summary", headers=P).json()
    ok(sm["approved_today"] == 1 and sm["waiting_for_tally"] == 1 and sm["learned"] == 1 and sm["orders_30d"] == 8, f"summary ({sm})")
    inbox = c.get("/api/accounts/drafts", headers=P).json()
    ok(inbox and inbox[0]["status"] == "needs_review" and all(x["status"] in ("ready", "needs_review") for x in inbox), "inbox: yellow first, only open orders")

print("\nAll AI Accounts checks passed.")
