"""Agreements (e-sign SLA): create, totals, links, public signing, signed PDF, invoice after signing, emails.

Safe: temporary database; SMTP is replaced by a fake (nothing leaves the machine).

    cd backend
    python -m tests.test_agreements
"""

import base64
import io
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
from PIL import Image, ImageDraw  # noqa: E402

import app.mail.service as mail  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.invoice_models import Invoice  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, User  # noqa: E402
from app.sla_models import Agreement  # noqa: E402

sent = []
mail.deliver = lambda cfg, msg: sent.append(msg)


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def sig(blank=False):
    im = Image.new("RGBA", (400, 140), (0, 0, 0, 0))
    if not blank:
        ImageDraw.Draw(im).line([(30, 100), (110, 30), (190, 110), (300, 40)], fill=(10, 10, 40, 255), width=5)
    b = io.BytesIO()
    im.save(b, "PNG")
    return "data:image/png;base64," + base64.b64encode(b.getvalue()).decode()


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    A, M, P, K = jwt("admin@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo")
    with SessionLocal() as db:
        priya = db.query(User).filter_by(email="priya@qorvex.demo").one()
        lead = db.query(Lead).filter_by(owner_id=priya.id).first()
        lead.email = "ravi@acme.in"
        other = db.query(Lead).filter(Lead.owner_id != priya.id).first()
        db.commit()
        lead_id, other_id = lead.id, other.id
    c.put("/api/billing/profile", headers=M, json={"legal_name": "Sunrise Realty Pvt Ltd", "gstin": "33AABCS1234F1Z5", "address": "12 Anna Salai, Chennai"})

    # ---- settings
    ok(c.put("/api/agreements/settings", headers=P, json={}).status_code == 403, "rep can't change agreement settings")
    ok(c.put("/api/agreements/settings", headers=M, json={"provider_signature": sig(blank=True)}).status_code == 422, "blank provider signature -> 422")
    s = c.put("/api/agreements/settings", headers=M, json={"provider_signature": sig(), "provider_name": "Sathya Narayanan", "advance_value": 30}).json()
    ok(s["has_provider_signature"] and s["advance_value"] == 30 and s["after_sign"] == "proforma", "manager saves settings + signature")
    ok(c.get("/api/agreements/settings/provider-signature", headers=P).content[:8] == b"\x89PNG\r\n\x1a\n", "signature stored as clean PNG")
    s = c.put("/api/agreements/settings", headers=M, json={**{k: v for k, v in s.items() if k not in ("has_provider_signature", "tags")}, "link_days": 5}).json()
    ok(s["has_provider_signature"], "saving without a signature keeps the old one")

    # ---- create
    base = {"lead_id": lead_id, "client_name": "Acme Pvt Ltd", "services": [{"description": "CRM setup", "amount": 100000}, {"description": "Support (1 yr)", "amount": 50000}]}
    ok(c.post("/api/agreements", headers=P, json={**base, "lead_id": other_id}).status_code == 404, "rep can't use someone else's lead")
    ok(c.post("/api/agreements", headers=P, json={**base, "lead_id": None}).status_code == 422, "rep must pick a lead")
    ok(c.post("/api/agreements", headers=P, json={**base, "advance_type": "percent", "advance_value": 150}).status_code == 422, "advance > 100% -> 422")
    a = c.post("/api/agreements", headers=P, json=base)
    ok(a.status_code == 201, "rep creates agreement")
    a = a.json()
    ok(a["number"] == "AGR-001" and a["status"] == "draft", "AGR-001 draft")
    ok(a["subtotal"] == 150000 and a["tax"] == 27000 and a["total"] == 177000 and a["advance_amount"] == 53100 and a["balance"] == 123900,
       "GST exclusive 18% + 30% advance")
    ok(a["client_email"] == "ravi@acme.in" and "Scope of services" in a["body"], "email from lead, default text")
    ok(str(a["expiry_date"]) > str(a["effective_date"]), "end date set from validity")
    inc = c.post("/api/agreements", headers=M, json={**base, "gst_mode": "inclusive", "advance_type": "fixed", "advance_value": 0,
                                                     "services": [{"description": "Package", "amount": 118000}]}).json()
    ok(inc["subtotal"] == 100000 and inc["tax"] == 18000 and inc["total"] == 118000 and inc["advance_amount"] == 0, "GST inclusive")
    ok(c.get(f"/api/agreements/{inc['id']}", headers=K).status_code == 404, "other rep can't see it")
    r = c.get(f"/api/agreements/{a['id']}/pdf", headers=P)
    ok(r.status_code == 200 and r.content[:4] == b"%PDF", "draft PDF renders")

    # ---- link without email
    r = c.post(f"/api/agreements/{a['id']}/send", headers=P, json={"email": False})
    ok(r.status_code == 200 and r.json()["status"] == "sent" and "/sign/" in r.json()["sign_url"], "copy-link mode gives a link")
    tok1 = r.json()["sign_token"]
    pub = c.get(f"/api/public/sign/{tok1}")
    ok(pub.status_code == 200 and pub.json()["status"] == "sent" and pub.json()["total"] == 177000, "public page opens without login")
    ok(any(b["kind"] == "h" and "Fees" in b["text"] for b in pub.json()["blocks"]) and
       any("Rs. 1,77,000.00" in b["text"] for b in pub.json()["blocks"]), "terms rendered with tags filled")
    ok(c.get(f"/api/agreements/{a['id']}", headers=P).json()["viewed_at"], "staff sees it was opened")
    ok(c.get("/api/public/sign/nope").status_code == 404, "unknown token -> 404")

    # ---- email (mailbox not set up -> clean error, old link still works)
    r = c.post(f"/api/agreements/{a['id']}/send", headers=P, json={})
    ok(r.status_code == 400 and "isn't set up" in r.json()["detail"], "email before mailbox setup -> 400")
    ok(c.get(f"/api/public/sign/{tok1}").status_code == 200, "failed email leaves the old link working")
    c.put("/api/email/settings", headers=A, json={"host": "smtp.gmail.com", "port": 587, "security": "starttls", "from_email": "sales@sunrise.in", "from_name": "Sunrise", "password": "pw"})
    r = c.post(f"/api/agreements/{a['id']}/send", headers=P, json={})
    ok(r.status_code == 200 and r.json()["sent_to"] == "ravi@acme.in", "emailed sign request")
    tok2 = r.json()["sign_token"]
    msg = sent[-1]
    body = msg.get_body(("html", "plain")).get_content()
    ok(tok2 in body and "AGR-001" in msg["Subject"], "email carries the new link")
    ok([p.get_filename() for p in msg.iter_attachments()] == ["AGR-001.pdf"], "agreement PDF attached")
    ok(c.get(f"/api/public/sign/{tok1}").status_code == 404, "resend kills the old link")

    # ---- edit a sent agreement -> back to draft, link off
    r = c.put(f"/api/agreements/{inc['id']}", headers=M, json={**base, "services": [{"description": "Package", "amount": 1000}]})
    c.post(f"/api/agreements/{inc['id']}/send", headers=M, json={"email": False})
    t_inc = c.get(f"/api/agreements/{inc['id']}", headers=M).json()["sign_token"]
    r = c.put(f"/api/agreements/{inc['id']}", headers=M, json={**base, "services": [{"description": "Package", "amount": 2000}]}).json()
    ok(r["status"] == "draft" and r["sign_token"] is None and c.get(f"/api/public/sign/{t_inc}").status_code == 404, "editing a sent one switches the link off")

    # ---- sign
    good = {"name": "Ravi Kumar", "designation": "Director", "email": "ravi@acme.in", "company": "Acme Pvt Ltd", "address": "5 MG Road, Bengaluru",
            "gstin": "29AAAAA0000A1Z5", "signature": sig(), "agree": True}
    ok(c.post(f"/api/public/sign/{tok2}", json={**good, "agree": False}).status_code == 422, "must tick agree")
    ok(c.post(f"/api/public/sign/{tok2}", json={**good, "signature": sig(blank=True)}).status_code == 422, "empty signature -> 422")
    ok(c.post(f"/api/public/sign/{tok2}", json={**good, "signature": "data:text/html;base64,PHNjcmlwdD4="}).status_code == 422, "non-image signature -> 422")
    ok(c.post(f"/api/public/sign/{tok2}", json={**good, "gstin": "BAD"}).status_code == 422, "bad GSTIN -> 422")
    n = len(sent)
    r = c.post(f"/api/public/sign/{tok2}", json=good)
    ok(r.status_code == 200 and r.json()["status"] == "signed" and r.json()["signer_name"] == "Ravi Kumar", "client signs")
    ok(c.post(f"/api/public/sign/{tok2}", json=good).status_code == 409, "can't sign twice")
    d = c.get(f"/api/agreements/{a['id']}", headers=P).json()
    ok(d["status"] == "signed" and d["signed_hash"] and d["signer"]["ip"] and "user_agent" not in d["signer"], "signed with hash + IP")
    ok(d["client_gstin"] == "29AAAAA0000A1Z5" and d["client_address"] == "5 MG Road, Bengaluru", "client details from signer")
    ok(d["invoice_id"], "invoice raised after signing")
    with SessionLocal() as db:
        inv = db.get(Invoice, d["invoice_id"])
        ag = db.get(Agreement, a["id"])
        import hashlib
        ok(inv.type == "proforma" and float(inv.total) == 53100.0 and inv.agreement_id == a["id"] and inv.lead_id == lead_id, "proforma for the advance (53,100)")
        ok(inv.supply_type == "inter" and float(inv.igst) > 0, "client GSTIN in Karnataka -> IGST")
        ok(inv.sent_at is not None, "invoice emailed automatically")
        ok(hashlib.sha256(ag.signed_pdf).hexdigest() == ag.signed_hash, "hash matches the stored signed PDF")
        acts = [x.content for x in db.query(Activity).filter_by(lead_id=lead_id)]
        ok(any("signed by Ravi Kumar" in x for x in acts) and any("raised from agreement AGR-001" in x for x in acts), "lead timeline updated")
    new = sent[n:]
    subjects = [m["Subject"] for m in new]
    ok(any("AGR-001 signed" in s for s in subjects), "signed copy emailed")
    signed_msg = next(m for m in new if "signed" in m["Subject"])
    ok("ravi@acme.in" in signed_msg["To"] and "priya@qorvex.demo" in signed_msg["To"], "signed copy to client and creator")
    ok([p.get_filename() for p in signed_msg.iter_attachments()] == ["AGR-001-signed.pdf"], "signed PDF attached")
    ok(any(inv.number in s for s in subjects), "invoice email sent")
    staff_pdf = c.get(f"/api/agreements/{a['id']}/pdf", headers=P).content
    pub_pdf = c.get(f"/api/public/sign/{tok2}/pdf").content
    ok(staff_pdf == pub_pdf and hashlib.sha256(staff_pdf).hexdigest() == d["signed_hash"], "everyone gets the same frozen signed PDF")
    ok(c.put(f"/api/agreements/{a['id']}", headers=P, json=base).status_code == 409, "signed can't be edited")
    ok(c.post(f"/api/agreements/{a['id']}/cancel", headers=P).status_code == 409, "signed can't be cancelled")
    ok(c.post(f"/api/agreements/{a['id']}/send", headers=P, json={"email": False}).status_code == 409, "signed can't get a new link")

    # ---- expiry
    x = c.post("/api/agreements", headers=P, json=base).json()
    tx = c.post(f"/api/agreements/{x['id']}/send", headers=P, json={"email": False}).json()["sign_token"]
    with SessionLocal() as db:
        db.get(Agreement, x["id"]).token_expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    ok(c.get(f"/api/public/sign/{tx}").json()["status"] == "expired", "old link shows expired")
    ok(c.post(f"/api/public/sign/{tx}", json=good).status_code == 410, "expired link can't sign")
    ok(c.get(f"/api/agreements/{x['id']}", headers=P).json()["status"] == "expired", "staff sees expired")
    ok(c.post(f"/api/agreements/{x['id']}/send", headers=P, json={"email": False}).json()["status"] == "sent", "resend revives it")

    # ---- delete / cancel / list / summary
    dr = c.post("/api/agreements", headers=P, json=base).json()
    ok(c.delete(f"/api/agreements/{dr['id']}", headers=K).status_code == 404, "other rep can't delete")
    ok(c.delete(f"/api/agreements/{dr['id']}", headers=P).status_code == 204, "creator deletes draft")
    ok(c.delete(f"/api/agreements/{x['id']}", headers=P).status_code == 409, "sent one can't be deleted")
    ok(c.post(f"/api/agreements/{x['id']}/cancel", headers=P).json()["status"] == "cancelled", "creator cancels")
    ok(c.get(f"/api/public/sign/{tx}").status_code == 404, "cancelled link is dead")
    mine = c.get("/api/agreements", headers=P).json()
    ok({i["number"] for i in mine} == {"AGR-001", "AGR-002", "AGR-003"}, "rep list = agreements on own leads")
    ok([i["number"] for i in c.get("/api/agreements?status_=signed", headers=M).json()] == ["AGR-001"], "filter signed")
    ok(len(c.get("/api/agreements?q=acme", headers=M).json()) == 3, "search")
    sm = c.get("/api/agreements/summary", headers=M).json()
    ok(sm["signed"] == 1 and sm["signed_value"] == 177000 and sm["draft"] == 1 and sm["total"] == 2, "summary")

    # ---- after_sign = none and tax
    c.put("/api/agreements/settings", headers=M, json={"after_sign": "none"})
    y = c.post("/api/agreements", headers=M, json={**base, "lead_id": None}).json()
    ty = c.post(f"/api/agreements/{y['id']}/send", headers=M, json={"email": False}).json()["sign_token"]
    c.post(f"/api/public/sign/{ty}", json=good)
    ok(c.get(f"/api/agreements/{y['id']}", headers=M).json()["invoice_id"] is None, "after_sign=none -> no invoice")
    c.put("/api/agreements/settings", headers=M, json={"after_sign": "tax", "advance_value": 0})
    z = c.post("/api/agreements", headers=P, json=base).json()
    tz = c.post(f"/api/agreements/{z['id']}/send", headers=P, json={"email": False}).json()["sign_token"]
    c.post(f"/api/public/sign/{tz}", json=good)
    zi = c.get(f"/api/agreements/{z['id']}", headers=P).json()["invoice_id"]
    inv = c.get(f"/api/invoices/{zi}", headers=P).json()
    ok(inv["type"] == "tax" and inv["total"] == 177000 and len(inv["items"]) == 2, "no advance -> full tax invoice with each service")

print("\nAll agreement checks passed.")
