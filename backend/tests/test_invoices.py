"""Invoices: billing profile, GST maths (intra/inter), numbering, access, payments/status, convert, PDF, email.

Safe: temporary database; SMTP is replaced by a fake (nothing leaves the machine).

    cd backend
    python -m tests.test_invoices
"""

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

import app.mail.service as mail  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, User  # noqa: E402

sent = []
mail.deliver = lambda cfg, msg: sent.append(msg)


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    A, M, P, K = jwt("admin@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo")
    with SessionLocal() as db:
        priya = db.query(User).filter_by(email="priya@qorvex.demo").one()
        lead = db.query(Lead).filter_by(owner_id=priya.id).first()
        lead.email = "client@example.com"
        other = db.query(Lead).filter(Lead.owner_id != priya.id).first()
        db.commit()
        lead_id, other_id = lead.id, other.id

    # ---- billing profile
    ok(c.put("/api/billing/profile", headers=P, json={}).status_code == 403, "rep can't change billing profile")
    ok(c.put("/api/billing/profile", headers=M, json={"gstin": "BAD"}).status_code == 422, "bad GSTIN -> 422")
    prof = {"legal_name": "Sunrise Solutions Pvt Ltd", "gstin": "33ABCDE1234F1Z5", "address": "12 Anna Salai, Chennai", "pincode": "600002",
            "bank": {"account_name": "Sunrise Solutions", "account_no": "1234567890", "ifsc": "HDFC0001234", "bank_name": "HDFC"},
            "default_terms": "Payment within 15 days.", "default_due_days": 10}
    r = c.put("/api/billing/profile", headers=M, json=prof).json()
    ok(r["state"] == "Tamil Nadu", "state worked out from GSTIN")
    ok(c.get("/api/invoices/next-number?type=proforma", headers=P).json()["number"] == "PI-001", "first proforma number")

    item = {"description": "CRM subscription (annual)", "hsn": "998314", "quantity": 2, "unit_price": 999.99, "discount_pct": 0, "tax_rate": 18}
    base = {"type": "tax", "lead_id": lead_id, "client_name": "Ravi Kumar", "items": [item, {"description": "Setup", "quantity": 1, "unit_price": 300}]}

    # ---- access
    ok(c.post("/api/invoices", headers=P, json={**base, "lead_id": other_id}).status_code == 404, "rep can't invoice someone else's lead")
    ok(c.post("/api/invoices", headers=P, json={**base, "lead_id": None}).status_code == 422, "rep must pick a lead")
    ok(c.post("/api/invoices", headers=P, json={**base, "items": []}).status_code == 422, "needs at least one item")

    # ---- intra-state GST
    inv = c.post("/api/invoices", headers=P, json={**base, "client_state": "Tamil Nadu"})
    ok(inv.status_code == 201, "rep creates invoice for own lead")
    inv = inv.json()
    ok(inv["number"] == "INV-001" and inv["status"] == "draft", "numbered INV-001, draft")
    ok(inv["supply_type"] == "intra" and inv["cgst"] == 207.0 and inv["sgst"] == 207.0 and inv["igst"] == 0, "same state -> CGST + SGST")
    ok(inv["subtotal"] == 2299.98 and inv["total"] == 2713.98, "totals right")
    ok(inv["client_email"] == "client@example.com", "client email prefilled from lead")
    ok(inv["terms"] == "Payment within 15 days.", "default terms filled in")
    ok((inv["due_date"] and inv["issue_date"]) and inv["can_edit"], "due date set, editable")
    ok(c.post("/api/invoices", headers=M, json={**base, "number": "INV-001"}).status_code == 409, "duplicate number -> 409")

    # ---- inter-state from GSTIN
    inter = c.post("/api/invoices", headers=M, json={**base, "lead_id": None, "client_gstin": "29AAAAA0000A1Z5"}).json()
    ok(inter["client_state"] == "Karnataka" and inter["supply_type"] == "inter" and inter["igst"] == 414.0 and inter["cgst"] == 0,
       "other state (from GSTIN) -> IGST")
    ok(inter["number"] == "INV-002", "next number INV-002")
    ok(c.get(f"/api/invoices/{inter['id']}", headers=K).status_code == 404, "another rep can't see it")
    ok(c.get(f"/api/invoices/{inv['id']}", headers=P).status_code == 200, "rep sees own")

    # ---- edit
    r = c.put(f"/api/invoices/{inv['id']}", headers=P, json={**base, "client_state": "Tamil Nadu", "tds_amount": 48,
                                                         "items": [{"description": "Plan", "quantity": 1, "unit_price": 2000}]}).json()
    ok(r["total"] == 2360.0 and r["net_payable"] == 2312.0 and r["due_date"], "edit recomputes totals and TDS, keeps due date")

    # ---- payments
    r = c.post(f"/api/invoices/{inv['id']}/payments", headers=P, json={"amount": 5000})
    ok(r.status_code == 422, "can't receive more than the balance")
    r = c.post(f"/api/invoices/{inv['id']}/payments", headers=P, json={"amount": 1000, "method": "upi", "reference": "UTR1"}).json()
    ok(r["status"] == "partially_paid" and r["balance"] == 1312.0, "part payment -> partially_paid")
    ok(not r["can_edit"], "no edits once paid")
    ok(c.put(f"/api/invoices/{inv['id']}", headers=P, json=base).status_code == 409, "edit after payment -> 409")
    ok(c.post(f"/api/invoices/{inv['id']}/cancel", headers=M).status_code == 409, "can't cancel with payments")
    pid = r["payments"][0]["id"]
    ok(c.delete(f"/api/invoices/{inv['id']}/payments/{pid}", headers=P).status_code == 403, "rep can't delete a payment")
    r = c.post(f"/api/invoices/{inv['id']}/payments", headers=P, json={"amount": 1312, "method": "bank", "send_receipt": True}).json()
    ok(r["status"] == "paid" and r["balance"] == 0, "fully paid -> paid")
    ok(r["warning"] and "isn't set up" in r["warning"], "receipt fails politely when mailbox isn't set up")
    r = c.post(f"/api/invoices/{inv['id']}/payments", headers=M, json={"kind": "refund", "amount": 312}).json()
    ok(r["status"] == "partially_paid" and r["paid"] == 2000.0, "refund lowers paid")
    with SessionLocal() as db:
        acts = [a.content for a in db.query(Activity).filter_by(lead_id=lead_id)]
    ok(any("INV-001 created" in a for a in acts) and any("Payment received: Rs. 1,000.00" in a for a in acts), "lead timeline has invoice events")

    # ---- PDF
    r = c.get(f"/api/invoices/{inv['id']}/pdf", headers=P)
    ok(r.status_code == 200 and r.content[:4] == b"%PDF" and r.headers["content-type"] == "application/pdf", "PDF renders")
    r = c.get(f"/api/invoices/{inter['id']}/pdf?download=true", headers=M)
    ok(r.status_code == 200 and "attachment" in r.headers["content-disposition"], "IGST PDF downloads")

    # ---- email
    ok(c.post(f"/api/invoices/{inter['id']}/send", headers=M, json={}).status_code == 400, "send without client email -> 400")
    ok(c.post(f"/api/invoices/{inter['id']}/send", headers=M, json={"to": "x@example.com"}).status_code == 400, "send before mailbox setup -> 400")
    c.put("/api/email/settings", headers=A, json={"host": "smtp.gmail.com", "port": 587, "security": "starttls", "from_email": "sales@sunrise.in",
                                                   "from_name": "Sunrise", "password": "pw"})
    r = c.post(f"/api/invoices/{inter['id']}/send", headers=M, json={"to": "accounts@client.in"})
    ok(r.status_code == 200 and r.json()["status"] == "sent" and r.json()["sent_to"] == "accounts@client.in", "send -> status sent")
    msg = sent[-1]
    atts = [p for p in msg.iter_attachments()]
    ok(msg["Subject"] == "Invoice INV-002 from Sunrise Solutions" or "INV-002" in msg["Subject"], "subject uses invoice number")
    ok(len(atts) == 1 and atts[0].get_filename() == "INV-002.pdf" and atts[0].get_content()[:4] == b"%PDF", "PDF attached")
    n = len(sent)
    r = c.post(f"/api/invoices/{inv['id']}/payments", headers=P, json={"amount": 312, "send_receipt": True}).json()
    ok(r["status"] == "paid" and not r["warning"] and len(sent) == n + 1, "receipt email sent")
    ok("Rs. 312.00" in sent[-1].get_body(("plain", "html")).get_content(), "receipt shows payment amount")
    logs = c.get("/api/email/logs", headers=M).json()
    ok(any(l.get("related_type") == "invoice" for l in (logs if isinstance(logs, list) else logs.get("items", []))), "email log links to invoice")

    # ---- proforma -> tax
    pro = c.post("/api/invoices", headers=P, json={**base, "type": "proforma", "client_state": "Tamil Nadu"}).json()
    ok(pro["number"] == "PI-001", "proforma numbered PI-001")
    c.post(f"/api/invoices/{pro['id']}/payments", headers=P, json={"amount": 500})
    ok(c.put(f"/api/invoices/{pro['id']}", headers=M, json={**base, "type": "tax"}).status_code == 409, "paid proforma locked")
    tax = c.post(f"/api/invoices/{pro['id']}/convert", headers=P)
    ok(tax.status_code == 201, "convert proforma")
    tax = tax.json()
    ok(tax["type"] == "tax" and tax["number"] == "INV-003" and tax["linked_invoice_id"] == pro["id"], "tax invoice INV-003 linked")
    ok(tax["paid"] == 500 and tax["status"] == "partially_paid" and tax["total"] == pro["total"], "payments + items move across")
    old = c.get(f"/api/invoices/{pro['id']}", headers=P).json()
    ok(old["status"] == "converted" and old["paid"] == 0 and old["linked_invoice_id"] == tax["id"], "proforma marked converted")
    ok(c.post(f"/api/invoices/{pro['id']}/convert", headers=P).status_code == 409, "can't convert twice")
    ok(c.post(f"/api/invoices/{tax['id']}/convert", headers=P).status_code == 409, "can't convert a tax invoice")

    # ---- delete / cancel / list / summary
    d = c.post("/api/invoices", headers=P, json={**base, "client_state": "Tamil Nadu"}).json()
    ok(c.delete(f"/api/invoices/{d['id']}", headers=K).status_code == 404, "other rep can't delete")
    ok(c.delete(f"/api/invoices/{d['id']}", headers=P).status_code == 204, "creator deletes own draft")
    ok(c.delete(f"/api/invoices/{inter['id']}", headers=M).status_code == 409, "sent invoice can't be deleted")
    ok(c.post(f"/api/invoices/{inter['id']}/cancel", headers=P).status_code == 403, "rep can't cancel")
    ok(c.post(f"/api/invoices/{inter['id']}/cancel", headers=M).json()["status"] == "cancelled", "manager cancels")
    ok(c.post(f"/api/invoices/{inter['id']}/payments", headers=M, json={"amount": 1}).status_code == 409, "no payments on cancelled")

    mine = c.get("/api/invoices", headers=P).json()
    ok({i["number"] for i in mine} == {"INV-001", "PI-001", "INV-003"}, "rep list = own lead invoices")
    ok(len(c.get("/api/invoices?q=PI-", headers=M).json()) == 1, "search by number")
    ok(len(c.get(f"/api/invoices?lead_id={lead_id}&type=tax", headers=M).json()) == 2, "filter by lead + type")
    ok(len(c.get("/api/invoices?status_=paid", headers=M).json()) == 1, "filter by status")
    s = c.get("/api/invoices/summary", headers=M).json()
    ok(s["count"] == 2 and s["received"] == 2812.0 and s["outstanding"] == round(tax["net_payable"] - 500, 2), "summary skips cancelled/converted")

    # overdue
    with SessionLocal() as db:
        from datetime import date

        from app.invoice_models import Invoice
        row = db.get(Invoice, tax["id"])
        row.due_date = date(2020, 1, 1)
        db.commit()
    ov = c.get("/api/invoices?status_=overdue", headers=M).json()
    ok([i["number"] for i in ov] == ["INV-003"] and ov[0]["overdue"], "overdue filter")
    ok(c.get("/api/invoices/summary", headers=M).json()["overdue_count"] == 1, "summary counts overdue")

print("\nAll invoice checks passed.")
