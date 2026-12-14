"""Email: Connect with Google (Gmail API, mocked) and email broadcasts.

Safe: temporary database; Google and SMTP are replaced by fakes (nothing leaves the machine).

    cd backend
    python -m tests.test_email_broadcast
"""

import os
import sys
import tempfile
from datetime import timedelta
from urllib.parse import parse_qs, urlparse

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"
os.environ["GOOGLE_CLIENT_ID"] = "test-client.apps.googleusercontent.com"
os.environ["GOOGLE_CLIENT_SECRET"] = "test-secret"
os.environ["PUBLIC_APP_URL"] = "https://app.example.com"
os.environ["PUBLIC_API_URL"] = "https://api.example.com"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.mail.service as mail  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.mail import broadcast as bc  # noqa: E402
from app.mail import google  # noqa: E402
from app.mail_models import EmailCampaign, EmailLog, EmailRecipient, EmailSuppression  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, Organization, User  # noqa: E402
from app.whatsapp.crypto import decrypt  # noqa: E402

real_deliver = mail.deliver
sent = []
fail_with = []


def fake_deliver(cfg, msg):
    if fail_with:
        raise mail.EmailError(fail_with.pop())
    sent.append((cfg, msg))


mail.deliver = fake_deliver


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def html_of(msg):
    return msg.get_body(("html",)).get_content()


# ---------------------------------------------------------------- Google token/send layer with a fake HTTP
class FakeResp:
    def __init__(self, code, data):
        self.status_code, self._data = code, data

    def json(self):
        return self._data


calls = []
send_script = []


def fake_post(url, data=None, json=None, headers=None, timeout=None):
    calls.append((url, data, json, headers))
    if url == google.TOKEN_URL:
        if data.get("grant_type") == "authorization_code":
            if data["code"] == "no-scope":
                return FakeResp(200, {"access_token": "at0", "refresh_token": "rt", "scope": "openid email", "expires_in": 3600})
            return FakeResp(200, {"access_token": "at1", "refresh_token": "refresh-123", "expires_in": 3600,
                                  "scope": "openid email profile https://www.googleapis.com/auth/gmail.send"})
        if data["refresh_token"] == "dead":
            return FakeResp(400, {"error": "invalid_grant"})
        return FakeResp(200, {"access_token": "at-new", "expires_in": 3600})
    if url == google.SEND_URL:
        return send_script.pop(0) if send_script else FakeResp(200, {"id": "gm-1"})
    return FakeResp(200, {})


def fake_get(url, headers=None, timeout=None):
    return FakeResp(200, {"email": "Sales@Sunrise.in", "email_verified": True, "name": "Sunrise Sales"})


google.httpx.post = fake_post
google.httpx.get = fake_get

with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    A, M, P = jwt("admin@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo")

    # ================================================================ Connect with Google
    s = c.get("/api/email/settings", headers=A).json()
    ok(s["provider"] == "smtp" and s["google_available"] and not s["google_email"] and s["broadcast_daily_limit"] == 300,
       "settings show Google is available, not connected; SMTP default limit 300")
    ok(c.get("/api/email/google/start", headers=M).status_code == 403, "manager can't connect Google")
    r = c.get("/api/email/google/start", headers=A)
    url = r.json()["url"]
    q = parse_qs(urlparse(url).query)
    ok(url.startswith(google.AUTH_URL) and "gmail.send" in q["scope"][0] and "readonly" not in q["scope"][0]
       and q["access_type"] == ["offline"] and q["redirect_uri"] == ["https://api.example.com/api/email/google/callback"],
       "start: Google URL asks only for send access, offline, correct redirect")
    state = q["state"][0]

    r = c.get("/api/email/google/callback", params={"state": "forged", "code": "x"}, follow_redirects=False)
    ok(r.status_code == 303 and "google=expired" in r.headers["location"], "forged state is rejected")
    r = c.get("/api/email/google/callback", params={"state": state, "error": "access_denied"}, follow_redirects=False)
    ok("google=cancelled" in r.headers["location"], "user pressed cancel on Google -> back with cancelled")
    r = c.get("/api/email/google/callback", params={"state": state, "code": "no-scope"}, follow_redirects=False)
    ok("google=error" in r.headers["location"] and "Send%20email" in r.headers["location"], "send permission unticked -> clear error")
    with SessionLocal() as db:
        ok(db.query(Organization).first().email_settings is None or "google" not in (db.query(Organization).first().email_settings or {}),
           "nothing saved after a failed connect")

    r = c.get("/api/email/google/callback", params={"state": state, "code": "good"}, follow_redirects=False)
    ok(r.status_code == 303 and r.headers["location"] == "https://app.example.com/email?tab=mailbox&google=connected", "connect OK -> back to the app")
    s = c.get("/api/email/settings", headers=A).json()
    ok(s["provider"] == "google" and s["google_email"] == "sales@sunrise.in" and s["configured"] and s["broadcast_daily_limit"] == 400,
       "Google connected: provider google, address lower-cased, limit 400")
    ok("refresh" not in str(s), "refresh token never returned")
    with SessionLocal() as db:
        es = db.query(Organization).first().email_settings
        ok(es["google"]["refresh_enc"] != "refresh-123" and decrypt(es["google"]["refresh_enc"]) == "refresh-123", "refresh token stored encrypted")
        org = db.query(Organization).first()
        cfg = mail.smtp_config(org)
        ok(cfg.provider == "google" and cfg.from_email == "sales@sunrise.in" and cfg.google_refresh == "refresh-123", "mail config uses Google")
    ok(c.get("/api/email/status", headers=P).json()["configured"], "reps see email as ready")

    # real dispatch: deliver() -> Gmail API
    from email.message import EmailMessage

    m = EmailMessage()
    m["To"], m["From"], m["Subject"] = "a@b.com", "sales@sunrise.in", "x"
    m.set_content("hi")
    calls.clear()
    google._cache.clear()
    real_deliver(cfg, m)
    sends = [x for x in calls if x[0] == google.SEND_URL]
    ok(len(sends) == 1 and sends[0][3]["Authorization"] == "Bearer at-new" and sends[0][2]["raw"], "deliver() sends through the Gmail API")
    calls.clear()
    real_deliver(cfg, m)
    ok(not [x for x in calls if x[0] == google.TOKEN_URL], "access token is reused (no refresh per email)")
    send_script[:] = [FakeResp(401, {"error": {"message": "expired"}}), FakeResp(200, {"id": "gm-2"})]
    calls.clear()
    real_deliver(cfg, m)
    ok(len([x for x in calls if x[0] == google.TOKEN_URL]) == 1 and len([x for x in calls if x[0] == google.SEND_URL]) == 2,
       "401 from Gmail -> refresh once and retry")
    send_script[:] = [FakeResp(429, {"error": {"message": "User-rate limit exceeded"}})]
    try:
        real_deliver(cfg, m)
        ok(False, "429 should fail")
    except mail.EmailError as e:
        ok("sending limit" in str(e), "Gmail quota -> 'sending limit' error")
    cfg.google_refresh = "dead"
    try:
        real_deliver(cfg, m)
        ok(False, "revoked should fail")
    except mail.EmailError as e:
        ok("connect Google again" in str(e), "revoked access -> 'connect Google again'")

    # SMTP save keeps the Google account (unused), and switching back works
    smtp = {"host": "smtp.zoho.in", "port": 587, "security": "starttls", "from_email": "hello@sunrise.in", "password": "pw-1"}
    s = c.put("/api/email/settings", headers=A, json=smtp).json()
    ok(s["provider"] == "smtp" and s["google_email"] == "sales@sunrise.in", "saving SMTP switches to SMTP; Google stays connected")
    s = c.post("/api/email/google/use", headers=A).json()
    ok(s["provider"] == "google", "switch back to Google")
    s = c.patch("/api/email/settings", headers=A, json={"from_name": "Sunrise Team", "broadcast_daily_limit": 3}).json()
    ok(s["from_name"] == "Sunrise Team" and s["broadcast_daily_limit"] == 3 and s["provider"] == "google", "sender name + daily limit saved")
    ok(c.patch("/api/email/settings", headers=M, json={"from_name": "x"}).status_code == 403, "manager can't change sender settings")

    # hiring templates can now be saved (category was missing before)
    r = c.post("/api/email/templates", headers=M, json={"name": "Offer note", "category": "hiring", "subject": "Hi {{candidate.name}}", "body": "x"})
    ok(r.status_code == 201, "hiring category accepted for templates")

    # ================================================================ broadcasts
    with SessionLocal() as db:
        org = db.query(Organization).first()
        leads = db.query(Lead).filter_by(org_id=org.id).order_by(Lead.id).all()
        for i, ld in enumerate(leads):
            ld.email = None
        targets = leads[:6]
        for i, ld in enumerate(targets):
            ld.stage, ld.city = "qualified", "Chennai"
            ld.email = f"buyer{i}@example.com"
        targets[1].email = "BUYER0@example.com"  # duplicate address (case differs)
        targets[2].email = "not-an-email"
        leads[6].stage, leads[6].city, leads[6].email = "qualified", "Chennai", None  # no email
        db.add(EmailSuppression(org_id=org.id, email="buyer3@example.com", reason="manual"))
        targets[0].name = "Arjun <b>Nair</b>"
        db.commit()
        lead0 = targets[0].id

    aud = {"mode": "leads", "stages": ["qualified"], "cities": ["chennai"]}
    ok(c.post("/api/email/broadcasts/audience", headers=P, json=aud).status_code == 403, "reps can't use broadcasts")
    a = c.post("/api/email/broadcasts/audience", headers=M, json=aud).json()
    ok(a["count"] == 3 and a["duplicate"] == 1 and a["invalid"] == 1 and a["suppressed"] == 1 and a["no_email"] >= 1,
       f"audience counts: 3 ok, dup/invalid/suppressed/no-email left out ({a})")

    body = {"name": "Diwali offer", "subject": "{{lead.first_name}}, a festive offer", "track_opens": True, "audience": aud,
            "body": "Hi {{lead.first_name}},\n\nOffer for {{lead.city}} from {{company.name}}."}
    camp = c.post("/api/email/broadcasts", headers=M, json=body).json()
    cid = camp["id"]
    ok(camp["status"] == "draft" and camp["stats"]["total"] == 0, "draft created")
    d = c.get(f"/api/email/broadcasts/{cid}", headers=M).json()
    ok(d["audience_summary"]["count"] == 3, "draft detail shows live audience count")
    pv = c.post("/api/email/broadcasts/preview", headers=M, json=body).json()
    ok(pv["subject"] == "Arjun, a festive offer" and "&lt;b&gt;" not in pv["html"] and "Offer for Chennai" in pv["html"], "preview uses the first recipient")

    sent.clear()
    r = c.post(f"/api/email/broadcasts/{cid}/test", headers=M, json={})
    ok(r.status_code == 200 and len(sent) == 1 and sent[0][1]["To"] == "manager@qorvex.demo" and sent[0][1]["Subject"].startswith("[Test] Arjun"),
       "test send goes to me with the first recipient's details")
    ok(c.get("/api/email/broadcasts/x", headers=M).status_code == 422, "bad id -> 422")

    # launch now; recipients frozen
    launched = c.post(f"/api/email/broadcasts/{cid}/launch", headers=M, json={}).json()
    ok(launched["status"] == "running" and launched["stats"]["pending"] == 3, "launch: running with 3 pending")
    ok(c.put(f"/api/email/broadcasts/{cid}", headers=M, json=body).status_code == 409, "can't edit after launch")
    ok(c.post(f"/api/email/broadcasts/{cid}/launch", headers=M, json={}).status_code == 409, "can't launch twice")

    # daily limit 3, but 1 test-free slot already? Only broadcast sends count. Make room for exactly 2 by pre-filling one.
    with SessionLocal() as db:
        other = EmailCampaign(org_id=org.id, name="old", subject="s", body="b", status="done")
        db.add(other)
        db.flush()
        db.add(EmailRecipient(campaign_id=other.id, email="old@example.com", status="sent", sent_at=utcnow() - timedelta(hours=23)))
        db.commit()
    sent.clear()
    bc.process_campaign(cid, sleep=False)
    d = c.get(f"/api/email/broadcasts/{cid}", headers=M).json()
    ok(len(sent) == 2 and d["stats"]["sent"] == 2 and d["stats"]["pending"] == 1, "daily limit: 2 sent, 1 waits")
    ok(d["status"] == "running" and d["waiting_until"] and "Daily limit" in d["note"], "broadcast waits with a clear note")
    wu = d["waiting_until"]
    bc.process_campaign(cid, sleep=False)
    ok(len(sent) == 2, "still waiting: nothing more sent")

    msg = sent[0][1]
    h = html_of(msg)
    ok(msg["To"] == "buyer0@example.com" and msg["Subject"] == "Arjun, a festive offer" and "&lt;b&gt;" not in h, "personalised subject + body")
    ok(msg["List-Unsubscribe"].startswith("<https://api.example.com/api/public/email/unsubscribe/") and
       msg["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click", "one-click unsubscribe headers")
    ok("Unsubscribe</a>" in h and "/api/public/email/open/" in h, "unsubscribe link + open pixel in the body")
    ok("Unsubscribe: https://api.example.com" in msg.get_body(("plain",)).get_content(), "plain-text part has the unsubscribe link")
    with SessionLocal() as db:
        ok(db.query(Activity).filter(Activity.lead_id == lead0, Activity.content.contains("Diwali offer")).count() == 1, "lead timeline notes the broadcast")
    ok(all(x["related_type"] != "broadcast" for x in c.get("/api/email/logs", headers=M).json()), "broadcast mails stay out of the everyday sent log")

    # window frees up -> carries on and finishes
    with SessionLocal() as db:
        db.query(EmailRecipient).filter(EmailRecipient.email == "old@example.com").update({EmailRecipient.sent_at: utcnow() - timedelta(hours=25)})
        db.query(EmailCampaign).filter(EmailCampaign.id == cid).update({EmailCampaign.waiting_until: utcnow() - timedelta(seconds=1)})
        db.commit()
    bc.process_due()
    d = c.get(f"/api/email/broadcasts/{cid}", headers=M).json()
    ok(d["status"] == "done" and d["stats"]["sent"] == 3 and d["note"] is None, "next window: remaining sent, broadcast done")
    ok(len({m["To"] for _, m in sent}) == 3, "no one emailed twice")

    # open pixel + unsubscribe
    import re as _re

    tok_o = _re.search(r"/open/([0-9a-f-]+)\.gif", h).group(1)
    tok_u = _re.search(r"/unsubscribe/([0-9a-f-]+)", msg["List-Unsubscribe"]).group(1)
    r = c.get(f"/api/public/email/open/{tok_o}.gif")
    c.get(f"/api/public/email/open/{tok_o}.gif")
    ok(r.status_code == 200 and r.headers["content-type"] == "image/gif", "pixel returns a gif")
    ok(c.get("/api/public/email/open/1-000000000000000000000000.gif").status_code == 200, "bad pixel token still returns a gif (no info leak)")
    d = c.get(f"/api/email/broadcasts/{cid}?show=opened", headers=M).json()
    ok(d["stats"]["opened"] == 1 and d["recipients"][0]["open_count"] == 2, "opens counted once per person, total kept")
    ok(c.get(f"/api/public/email/unsubscribe/{tok_o}").text.count("Link not valid") >= 1, "pixel token can't be used to unsubscribe")
    page = c.get(f"/api/public/email/unsubscribe/{tok_u}")
    ok("<form method=\"post\">" in page.text and "buyer0@example.com" in page.text, "GET shows a confirm button (scanners don't unsubscribe)")
    with SessionLocal() as db:
        ok(not db.query(EmailSuppression).filter_by(email="buyer0@example.com").count(), "GET alone doesn't unsubscribe")
    r = c.post(f"/api/public/email/unsubscribe/{tok_u}")
    ok(r.status_code == 200 and "unsubscribed" in r.text, "one-click POST unsubscribes")
    c.post(f"/api/public/email/unsubscribe/{tok_u}")
    with SessionLocal() as db:
        ok(db.query(EmailSuppression).filter_by(email="buyer0@example.com", reason="unsubscribed").count() == 1, "suppressed once")
        ok(db.query(Activity).filter(Activity.lead_id == lead0, Activity.content.contains("Unsubscribed")).count() == 1, "lead timeline shows unsubscribe")
    d = c.get(f"/api/email/broadcasts/{cid}", headers=M).json()
    ok(d["stats"]["unsubscribed"] == 1, "stats count unsubscribes")

    sup = c.get("/api/email/broadcasts/suppressions/list", headers=M).json()
    me = next(x for x in sup if x["email"] == "buyer0@example.com")
    ok(c.delete(f"/api/email/broadcasts/suppressions/list/{me['id']}", headers=M).status_code == 409, "self-unsubscribed can't be removed by staff")
    r = c.post("/api/email/broadcasts/suppressions/list", headers=M, json={"emails": ["X@Example.com", "bad", "x@example.com"]}).json()
    ok(r == {"added": 1, "invalid": 1}, "manual suppression: added, deduped, invalid counted")

    # duplicate for non-openers -> buyer0 opened, so 2 left; and buyer0 is suppressed anyway
    dup = c.post(f"/api/email/broadcasts/{cid}/duplicate?who=not_opened", headers=M).json()
    ok(dup["status"] == "draft" and dup["audience"]["mode"] == "contacts" and len(dup["audience"]["contacts"]) == 2, "resend to non-openers draft")

    # contacts mode (pasted list) with extra columns, scheduling, cancel
    paste = {"mode": "contacts", "contacts": [{"email": "Ravi@Corp.com", "name": "Ravi Kumar", "extra": {"plan": "Gold"}},
                                              {"email": "buyer0@example.com", "name": "Arjun"}, {"email": ""}]}
    a = c.post("/api/email/broadcasts/audience", headers=M, json=paste).json()
    ok(a["count"] == 1 and a["suppressed"] == 1 and a["no_email"] == 1, "pasted list: unsubscribed person left out")
    c2 = c.post("/api/email/broadcasts", headers=M, json={**body, "name": "Plan note", "subject": "{{lead.plan}} plan",
                                                          "body": "Dear {{lead.first_name}}", "audience": paste}).json()
    when = (utcnow() + timedelta(hours=2)).isoformat()
    r = c.post(f"/api/email/broadcasts/{c2['id']}/launch", headers=M, json={"scheduled_at": when}).json()
    ok(r["status"] == "scheduled", "scheduled for later")
    bc.process_due()
    ok(c.get(f"/api/email/broadcasts/{c2['id']}", headers=M).json()["stats"]["sent"] == 0, "not sent before its time")
    ok(c.put(f"/api/email/broadcasts/{c2['id']}", headers=M, json={**body, "name": "Plan note", "subject": "{{lead.plan}} plan",
                                                                     "body": "Dear {{lead.first_name}}", "audience": paste}).json()["status"] == "draft",
       "editing a scheduled broadcast returns it to draft")
    c.post(f"/api/email/broadcasts/{c2['id']}/launch", headers=M, json={})
    sent.clear()
    with SessionLocal() as db:
        db.query(Organization).first()
    c.patch("/api/email/settings", headers=A, json={"broadcast_daily_limit": 100})
    bc.process_campaign(c2["id"], sleep=False)
    ok(len(sent) == 1 and sent[0][1]["Subject"] == "Gold plan" and "Dear Ravi" in html_of(sent[0][1]), "pasted list: extra columns as merge tags")

    # mailbox problem pauses instead of failing everyone
    c3 = c.post("/api/email/broadcasts", headers=M, json={**body, "name": "Third", "audience": {"mode": "contacts",
                "contacts": [{"email": f"p{i}@x.com"} for i in range(4)]}}).json()
    c.post(f"/api/email/broadcasts/{c3['id']}/launch", headers=M, json={})
    fail_with[:] = ["Google access was removed or expired. An admin needs to connect Google again in Email → Mailbox."]
    bc.process_campaign(c3["id"], sleep=False)
    d = c.get(f"/api/email/broadcasts/{c3['id']}", headers=M).json()
    ok(d["stats"]["pending"] == 4 and d["stats"]["failed"] == 0 and "connect Google again" in d["note"], "revoked Google pauses the broadcast, nobody marked failed")
    ok(d["recipients"][0]["sent_at"] is None, "paused recipient untouched")
    fail_with[:] = ["Could not send: mailbox full"]
    with SessionLocal() as db:
        db.query(EmailCampaign).filter(EmailCampaign.id == c3["id"]).update({EmailCampaign.waiting_until: None})
        db.commit()
    sent.clear()
    bc.process_campaign(c3["id"], sleep=False)
    d = c.get(f"/api/email/broadcasts/{c3['id']}", headers=M).json()
    ok(d["status"] == "done" and d["stats"]["failed"] == 1 and d["stats"]["sent"] == 3, "one bad address fails alone; the rest go out")
    dup = c.post(f"/api/email/broadcasts/{c3['id']}/duplicate?who=failed", headers=M).json()
    ok(len(dup["audience"]["contacts"]) == 1, "retry-failed draft")

    # cancel mid-way + delete rules
    c4 = c.post("/api/email/broadcasts", headers=M, json={**body, "name": "Fourth", "audience": {"mode": "contacts",
                "contacts": [{"email": f"q{i}@x.com"} for i in range(3)]}}).json()
    c.post(f"/api/email/broadcasts/{c4['id']}/launch", headers=M, json={})
    ok(c.delete(f"/api/email/broadcasts/{c4['id']}", headers=M).status_code == 409, "can't delete while sending")
    d = c.post(f"/api/email/broadcasts/{c4['id']}/cancel", headers=M).json()
    ok(d["status"] == "cancelled" and d["stats"]["skipped"] == 3, "stop: pending ones skipped")
    ok(c.delete(f"/api/email/broadcasts/{c4['id']}", headers=M).status_code == 204, "delete after stop")

    # empty audience can't launch; no mailbox can't launch
    c5 = c.post("/api/email/broadcasts", headers=M, json={**body, "name": "Empty", "audience": {"mode": "contacts", "contacts": []}}).json()
    r = c.post(f"/api/email/broadcasts/{c5['id']}/launch", headers=M, json={})
    ok(r.status_code == 422 and c.get(f"/api/email/broadcasts/{c5['id']}", headers=M).json()["status"] == "draft", "empty audience -> 422, stays draft")
    s = c.post("/api/email/google/disconnect", headers=A).json()
    ok(s["provider"] == "smtp" and not s["google_email"] and any(x[0] == google.REVOKE_URL for x in calls), "disconnect revokes at Google")
    meta = c.get("/api/email/broadcasts/meta", headers=M).json()
    ok(meta["configured"] and meta["provider"] == "smtp", "falls back to the saved SMTP mailbox")

    # another company can't see these broadcasts
    with SessionLocal() as db:
        o2 = Organization(name="Other Co")
        db.add(o2)
        db.flush()
        from app.core.security import hash_password

        db.add(User(org_id=o2.id, name="Boss", email="boss@other.co", password_hash=hash_password("Qorvex@123"), role="admin"))
        db.commit()
    O = jwt("boss@other.co")
    ok(c.get(f"/api/email/broadcasts/{cid}", headers=O).status_code == 404 and c.get("/api/email/broadcasts", headers=O).json() == [],
       "other company sees nothing")

print("ALL EMAIL BROADCAST TESTS PASSED")
