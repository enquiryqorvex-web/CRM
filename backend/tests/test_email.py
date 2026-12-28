"""Email: mailbox settings, templates (built-in edit/reset, custom), merge tags + escaping, send to lead, log.

Safe: temporary database; SMTP is replaced by a fake (nothing leaves the machine).

    cd backend
    python -m tests.test_email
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
from app.models import Activity, Lead, Organization, User  # noqa: E402
from app.whatsapp.crypto import decrypt  # noqa: E402

sent = []
fail_next = []


def fake_deliver(cfg, msg):
    if fail_next:
        fail_next.pop()
        raise mail.EmailError("The mail server refused the username or password. For Gmail, use an app password.")
    sent.append((cfg, msg))


mail.deliver = fake_deliver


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
        lead.email, lead.name, lead.requirement = "arjun@example.com", "Arjun <b>Nair</b>", "3 BHK & garden"
        other = db.query(Lead).filter(Lead.owner_id != priya.id).first()
        no_email = db.query(Lead).filter(Lead.owner_id == priya.id, Lead.id != lead.id).first()
        no_email.email = None
        db.commit()
        lead_id, other_id, no_email_id = lead.id, other.id, no_email.id

    # ---- not set up
    ok(c.get("/api/email/status", headers=P).json() == {"configured": False}, "not configured at first")
    r = c.post(f"/api/leads/{lead_id}/email", headers=P, json={"subject": "Hi", "body": "Hello"})
    ok(r.status_code == 400 and "isn't set up" in r.json()["detail"], "sending before setup -> clear error")

    # ---- settings
    ok(c.get("/api/email/settings", headers=A).json()["enabled"] is True, "new mailbox form starts switched on")
    cfg = {"host": "smtp.gmail.com", "port": 587, "security": "starttls", "from_email": "sales@sunrise.in", "from_name": "Sunrise Sales", "password": "app-pass-1234"}
    ok(c.put("/api/email/settings", headers=M, json=cfg).status_code == 403, "manager can't change the mailbox")
    ok(c.put("/api/email/settings", headers=A, json={**cfg, "from_email": "nope"}).status_code == 422, "bad from address -> 422")
    ok(c.put("/api/email/settings", headers=A, json={**cfg, "host": "smtp.gmail.com; rm"}).status_code == 422, "bad host -> 422")
    s = c.put("/api/email/settings", headers=A, json=cfg).json()
    ok(s["configured"] and s["has_password"] and "password" not in s and s["username"] == "sales@sunrise.in", "admin saves; password never returned")
    with SessionLocal() as db:
        enc = db.query(Organization).first().email_settings["password_enc"]
        ok(enc != "app-pass-1234" and decrypt(enc) == "app-pass-1234", "password encrypted at rest")
    c.put("/api/email/settings", headers=A, json={**cfg, "password": ""})
    with SessionLocal() as db:
        ok(decrypt(db.query(Organization).first().email_settings["password_enc"]) == "app-pass-1234", "blank password keeps the saved one")
    ok(c.get("/api/email/settings", headers=P).status_code == 403, "rep can't read settings")
    r = c.post("/api/email/settings/test", headers=A, json={})
    ok(r.status_code == 200 and sent[-1][1]["To"] == "admin@qorvex.demo" and "Qorvex Solution" in sent[-1][1]["Subject"], "test email to the admin")
    fail_next.append(1)
    r = c.post("/api/email/settings/test", headers=A, json={})
    ok(r.status_code == 400 and "app password" in r.json()["detail"], "SMTP failure shown clearly")

    # ---- templates
    ts = {t["key"]: t for t in c.get("/api/email/templates", headers=P).json()}
    ok("lead_welcome" in ts and "invoice_send" in ts and not ts["lead_welcome"]["edited"], "built-in templates listed")
    ok(any(v["tag"] == "invoice.number" for v in ts["invoice_send"]["variables"]) and not any(v["tag"] == "invoice.number" for v in ts["lead_welcome"]["variables"]),
       "variables depend on the category")
    ok(c.put("/api/email/templates/lead_welcome", headers=P, json={**ts["lead_welcome"], "subject": "x"}).status_code == 403, "rep can't edit templates")
    body = {"name": "Welcome", "category": "general", "subject": "Hello {{lead.first_name}} from {{company.name}}", "body": "Hi {{lead.name}},\n\nYou asked for {{lead.requirement}}.\n\nVisit https://sunrise.in", "enabled": True}
    t = c.put("/api/email/templates/lead_welcome", headers=M, json=body).json()
    ok(t["edited"] and t["category"] == "lead" and t["subject"].startswith("Hello"), "manager edits a built-in (category kept)")
    c.delete("/api/email/templates/lead_welcome", headers=M)
    ok(c.get("/api/email/templates", headers=M).json()[0]["subject"] == "Thanks for your enquiry, {{lead.first_name}}", "delete on a built-in resets it")
    cu = c.post("/api/email/templates", headers=M, json={**body, "name": "Diwali offer"}).json()
    ok(cu["key"].startswith("custom_") and not cu["builtin"], "custom template created")
    dup = c.post(f"/api/email/templates/{cu['key']}/duplicate", headers=M).json()
    ok(dup["name"] == "Diwali offer (copy)" and dup["key"] != cu["key"], "duplicate")
    ok(c.delete(f"/api/email/templates/{dup['key']}", headers=M).status_code == 204 and dup["key"] not in [x["key"] for x in c.get("/api/email/templates", headers=M).json()], "custom template removed")
    ok(c.put("/api/email/templates/nope", headers=M, json=body).status_code == 404, "unknown template -> 404")

    # ---- preview
    pv = c.post("/api/email/preview", headers=P, json={"subject": body["subject"], "body": body["body"]}).json()
    ok(pv["sample"] and pv["subject"] == "Hello Priya from Qorvex Solution", "preview with sample data")
    pv = c.post("/api/email/preview", headers=P, json={"subject": body["subject"], "body": body["body"], "lead_id": lead_id}).json()
    ok("Arjun &lt;b&gt;Nair&lt;/b&gt;" in pv["html"] and "3 BHK &amp; garden" in pv["html"] and '<a href="https://sunrise.in">' in pv["html"], "lead values are escaped; links clickable")
    ok(c.post("/api/email/preview", headers=P, json={"subject": "x", "body": "y", "lead_id": other_id}).status_code == 404, "can't preview with someone else's lead")

    # ---- send
    ok(c.post(f"/api/leads/{other_id}/email", headers=P, json={"subject": "Hi", "body": "x"}).status_code == 404, "can't email someone else's lead")
    ok(c.post(f"/api/leads/{no_email_id}/email", headers=P, json={"subject": "Hi", "body": "x"}).status_code == 422, "lead without email -> 422")
    ok(c.post(f"/api/leads/{lead_id}/email", headers=P, json={"subject": "Hi", "body": "x", "cc": "bad@"}).status_code == 400, "bad cc -> 400")
    n = len(sent)
    r = c.post(f"/api/leads/{lead_id}/email", headers=P, json={"template_key": "post_call", "subject": "Hi {{lead.first_name}}", "body": body["body"], "cc": "boss@sunrise.in"})
    ok(r.status_code == 201 and r.json()["status"] == "sent" and len(sent) == n + 1, "rep emails her lead")
    msg = sent[-1][1]
    html = msg.get_body(("html",)).get_content()
    ok(msg["To"] == "arjun@example.com" and msg["Cc"] == "boss@sunrise.in" and msg["Reply-To"] == "priya@qorvex.demo" and msg["From"] == "Sunrise Sales <sales@sunrise.in>",
       "headers: to, cc, reply-to the rep, from the company")
    ok(msg["Subject"] == "Hi Arjun" and "&lt;b&gt;" in html and "Qorvex Solution" in html, "subject rendered, body escaped and branded")
    with SessionLocal() as db:
        act = db.query(Activity).filter_by(lead_id=lead_id, type="email").order_by(Activity.id.desc()).first()
        ok(act and "Hi Arjun" in act.content, "email logged on the lead timeline")
    fail_next.append(1)
    r = c.post(f"/api/leads/{lead_id}/email", headers=P, json={"subject": "Retry", "body": "x"})
    ok(r.status_code == 400, "send failure -> 400")

    # ---- log
    logs = c.get(f"/api/email/logs?lead_id={lead_id}", headers=P).json()
    ok([x["status"] for x in logs[:2]] == ["failed", "sent"] and logs[1]["sent_by"] == "Priya Raman", "lead log shows sent + failed")
    ok(all(x["sent_by"] != "Vignesh P" for x in c.get("/api/email/logs", headers=K).json()), "rep log doesn't show the admin's test mails")
    ok(len(c.get("/api/email/logs?status_=failed", headers=M).json()) == 2, "manager filters failed sends")

print("ALL EMAIL TESTS PASSED")
