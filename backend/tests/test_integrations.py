"""Integrations: JustDial capture URL, dedupe, match existing, paused, round robin, regenerate, test lead, scope.

Safe: temporary database.

    cd backend
    python -m tests.test_integrations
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

from app.api import integrations as api  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.integration_models import IntegrationEvent  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, Lead, Stage, User  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def lead(lead_id):
    with SessionLocal() as db:
        return db.get(Lead, lead_id)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, REP = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo")
    with SessionLocal() as db:
        uid = {u.email.split("@")[0]: u.id for u in db.query(User)}
    reps = [uid["priya"], uid["karthik"]]

    # ---- staff side
    ok(c.get("/api/integrations", headers=REP).status_code == 403, "reps can't see integrations")
    cat = c.get("/api/integrations/catalog", headers=M).json()
    ok({x["provider"] for x in cat} >= {"justdial", "indiamart", "google_sheets", "meta", "shopify"}, "catalog lists all five sources")
    ok(c.post("/api/integrations", headers=M, json={"provider": "woocommerce"}).status_code == 422, "unknown source refused")
    ok(c.post("/api/integrations", headers=M, json={"provider": "justdial", "assign_mode": "owner"}).status_code == 422, "owner mode needs an owner")
    ok(c.post("/api/integrations", headers=M, json={"provider": "justdial", "assign_user_ids": [99999]}).status_code == 422, "unknown assignee refused")
    r = c.post("/api/integrations", headers=M, json={"provider": "justdial", "assign_user_ids": reps, "tags": ["jd", " jd ", ""]})
    ok(r.status_code == 201, "JustDial connected")
    jd = r.json()
    ok(jd["name"] == "JustDial" and jd["tags"] == ["jd"] and jd["capture_path"].startswith("/api/capture/"), "defaults, tags cleaned, capture path")
    url = jd["capture_path"]

    # ---- capture URL
    ok(c.get("/api/capture/nope").status_code == 404, "short token: 404")
    ok(c.get("/api/capture/" + "x" * 43).status_code == 404, "unknown token: 404 (no default company)")
    ping = c.get(url)
    ok(ping.status_code == 200 and "ready" in ping.json()["message"], "empty GET answers ready")

    r = c.get(url, params={"leadid": "JD1", "prefix": "Mr", "name": "Ravi Kumar", "mobile": "98450 11111", "category": "Modular Kitchen",
                           "city": "Chennai", "area": "Adyar", "date": "2026-12-09", "time": "10:00", "brancharea": "x", "extra_note": "call after 5"})
    ok(r.status_code == 200 and r.json()["status"] == "created", "GET query-string lead created")
    ev = c.get(f"/api/integrations/{jd['id']}/events", headers=M).json()[0]
    L1 = lead(ev["lead_id"])
    ok(L1.name == "Mr Ravi Kumar" and L1.phone == "+919845011111" and L1.source == "JustDial", "name prefix, phone normalised, source")
    ok(L1.requirement == "Modular Kitchen" and L1.city == "Chennai" and "jd" in L1.tags, "requirement, city, tags")
    ok(L1.owner_id in reps, "assigned to a chosen rep")
    with SessionLocal() as db:
        note = db.query(Activity).filter_by(lead_id=L1.id).first().content
    ok("Adyar" in note and "call after 5" in note, "area and unknown fields kept on the timeline")

    ok(c.get(url, params={"leadid": "JD1", "name": "Ravi", "mobile": "9845011111"}).json()["status"] == "duplicate", "same leadid again: duplicate")

    r = c.post(url, json={"leadid": "JD2", "name": "Sana", "mobile": "9845022222", "email": "Sana@Example.com", "category": "Wardrobes"})
    ok(r.json()["status"] == "created", "POST JSON lead created")
    r = c.post(url, data={"leadid": "JD3", "caller_name": "Form Person", "caller_phone": "09845033333", "search_category": "Sofa"})
    ok(r.json()["status"] == "created", "POST form lead (alternate field names) created")
    evs = c.get(f"/api/integrations/{jd['id']}/events", headers=M).json()
    owners = [lead(e["lead_id"]).owner_id for e in evs if e["status"] == "created"]
    ok(set(owners) == set(reps), "round robin spread across both reps")
    L3 = lead(evs[0]["lead_id"])
    ok(L3.name == "Form Person" and L3.phone == "+919845033333" and L3.requirement == "Sofa", "alternate names mapped")

    # matched: an existing person enquires again; their lost lead reopens
    with SessionLocal() as db:
        l2 = db.query(Lead).filter_by(phone="+919845022222").one()
        l2.stage = Stage.lost
        db.commit()
        n_leads = db.query(Lead).count()
    r = c.post(url, json={"leadid": "JD4", "name": "Sana again", "mobile": "+91 98450 22222", "category": "Bed"})
    ok(r.json()["status"] == "matched", "same phone: matched, not duplicated")
    with SessionLocal() as db:
        ok(db.query(Lead).count() == n_leads, "no new lead")
        l2 = db.query(Lead).filter_by(phone="+919845022222").one()
        ok(l2.stage == Stage.new, "lost lead reopened")
        ok(any("enquired again" in a.content.lower() or "again via" in a.content for a in db.query(Activity).filter_by(lead_id=l2.id)), "note added")
    r = c.post(url, json={"leadid": "JD5", "name": "By email", "email": "sana@example.com"})
    ok(r.json()["status"] == "matched", "same email (any case): matched")

    # failed / no id
    r = c.get(url, params={"leadid": "JD6", "name": "No number", "mobile": "123"})
    ok(r.json()["status"] == "failed" and not r.json()["ok"], "no usable phone/email: failed, logged")
    a = c.get(url, params={"name": "No id", "mobile": "9845077777"}).json()["status"]
    b = c.get(url, params={"name": "No id", "mobile": "9845077777"}).json()["status"]
    ok((a, b) == ("created", "duplicate"), "no leadid: identical retry still caught")

    # owner mode
    r = c.put(f"/api/integrations/{jd['id']}", headers=M, json={"assign_mode": "owner", "owner_id": uid["divya"]})
    ok(r.status_code == 200 and r.json()["owner_id"] == uid["divya"], "switched to owner mode")
    c.get(url, params={"leadid": "JD7", "name": "Owner test", "mobile": "9845088888"})
    ok(lead(c.get(f"/api/integrations/{jd['id']}/events", headers=M).json()[0]["lead_id"]).owner_id == uid["divya"], "owner mode assigns the owner")
    ok(c.put(f"/api/integrations/{jd['id']}", headers=M, json={"owner_id": None}).status_code == 422, "owner mode can't drop the owner")

    # paused
    c.put(f"/api/integrations/{jd['id']}", headers=M, json={"enabled": False})
    r = c.get(url, params={"leadid": "JD8", "name": "Paused", "mobile": "9845099999"})
    ok(r.status_code == 200 and r.json()["status"] == "skipped", "paused: answers 200, logs, no lead")
    with SessionLocal() as db:
        ok(not db.query(Lead).filter_by(phone="+919845099999").first(), "no lead while paused")
    c.put(f"/api/integrations/{jd['id']}", headers=M, json={"enabled": True})

    # test lead
    r = c.post(f"/api/integrations/{jd['id']}/test", headers=M)
    ok(r.status_code == 200 and r.json()["status"] == "created", "test lead goes through the real path")
    ok("test" in lead(r.json()["lead_id"]).tags, "test lead tagged")
    info = c.get(f"/api/integrations/{jd['id']}", headers=M).json()
    ok(info["leads_24h"] == 5 and info["failed_24h"] == 1 and info["leads_created"] == 6, f"counters (24h excludes test): {info['leads_24h']}/{info['failed_24h']}/{info['leads_created']}")
    ok(len(c.get(f"/api/integrations/{jd['id']}/events", headers=M, params={"status_": "failed"}).json()) == 1, "events filter")

    # regenerate
    new = c.post(f"/api/integrations/{jd['id']}/regenerate", headers=M).json()["capture_path"]
    ok(new != url and c.get(url).status_code == 404 and c.get(new).status_code == 200, "regenerate: old URL dead, new works")

    # rate limit
    api.RATE = 3
    api._hits.clear()
    codes = [c.get(new).status_code for _ in range(4)]
    ok(codes == [200, 200, 200, 429], "rate limited per token")
    api.RATE = 120
    api._hits.clear()

    # bad body
    ok(c.post(new, content=b"{not json", headers={"content-type": "application/json"}).status_code == 400, "broken JSON: 400")

    # other org can't see it; disconnect
    ok(c.get(f"/api/integrations/{jd['id']}", headers=REP).status_code == 403, "rep can't open one")
    ok(c.delete(f"/api/integrations/{jd['id']}", headers=M).status_code == 204, "disconnected")
    ok(c.get(new).status_code == 404, "capture URL stops working")
    with SessionLocal() as db:
        ok(db.query(Lead).filter_by(phone="+919845011111").first() is not None, "captured leads stay")
        ok(db.query(IntegrationEvent).count() == 0, "events go with it")


# ================================================================ IndiaMART
from datetime import timedelta  # noqa: E402

from app.core.database import utcnow  # noqa: E402
from app.integration_models import Integration  # noqa: E402
from app.integrations import indiamart as IM  # noqa: E402
from app.integrations import sync as SY  # noqa: E402

calls = []
reply = {"CODE": 200, "STATUS": "SUCCESS", "RESPONSE": []}


def fake_fetch(key, start, end):
    calls.append((key, start, end))
    if isinstance(reply, Exception):
        raise reply
    return reply


IM.fetch = fake_fetch


def rec(qid, name, mobile, **kw):
    return {"UNIQUE_QUERY_ID": qid, "QUERY_TYPE": "W", "QUERY_TIME": "2026-12-09 10:00:00", "SENDER_NAME": name, "SENDER_MOBILE": mobile,
            "SENDER_EMAIL": "", "SUBJECT": "Requirement for Steel Almirah", "SENDER_COMPANY": "Acme Traders", "SENDER_CITY": "Madurai",
            "SENDER_STATE": "Tamil Nadu", "QUERY_PRODUCT_NAME": "Steel Almirah", "QUERY_MESSAGE": "Need 20 pieces.<br>Urgent &amp; best price", **kw}


def set_try(iid, **kw):
    with SessionLocal() as db:
        i = db.get(Integration, iid)
        for k, v in kw.items():
            setattr(i, k, v)
        db.commit()


with TestClient(app) as c:
    M = jwt("manager@qorvex.demo")
    r = c.post("/api/integrations", headers=M, json={"provider": "indiamart", "config": {"crm_key": "  SECRETKEY123  "}})
    ok(r.status_code == 201, "IndiaMART connected with a key")
    im = r.json()
    ok("crm_key" not in str(im["config"]) and im["has_secret"] == {"crm_key": True}, "key never sent back, only 'saved'")
    with SessionLocal() as db:
        i = db.get(Integration, im["id"])
        ok("SECRETKEY123" not in str(i.config) and IM.crm_key(i) == "SECRETKEY123", "key stored encrypted, trimmed")
    ok(im["next_sync_at"] is not None, "next sync shown")

    # first pull: last 7 days
    reply = {"CODE": 200, "STATUS": "SUCCESS", "RESPONSE": [rec("IM1", "Murugan S", "+91-9790011111"), rec("IM2", "No Phone", "", SENDER_EMAIL="buyer@acme.in"),
                                                            rec("IM3", "Broken", "")]}
    r = c.post(f"/api/integrations/{im['id']}/sync", headers=M)
    ok(r.status_code == 200, f"sync now: {r.text[:200]}")
    res = r.json()["result"]
    ok((res["created"], res["failed"], res["fetched"]) == (2, 1, 3), f"2 leads, 1 failed: {res}")
    key, start, end = calls[-1]
    ok(key == "SECRETKEY123" and timedelta(days=6, hours=23) < end - start < timedelta(days=7), "first window ~7 days")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(phone="+919790011111").one()
        ok(L.source == "IndiaMART" and L.company == "Acme Traders" and L.city == "Madurai", "source, company, city")
        ok(L.requirement.startswith("Steel Almirah") and "Urgent & best price" in L.requirement and "<br>" not in L.requirement, "requirement: product + clean message")
        note = db.query(Activity).filter_by(lead_id=L.id).first().content
        ok("Direct enquiry" in note and "Tamil Nadu" in note, "enquiry type and state on the timeline")
        ok(db.query(Lead).filter_by(email="buyer@acme.in").one().phone is None, "email-only buyer still a lead")

    # 5-minute guard
    r = c.post(f"/api/integrations/{im['id']}/sync", headers=M)
    ok(r.status_code == 429 and "5 minutes" in r.json()["detail"], "too soon: our own 429, IndiaMART not called")
    ok(len(calls) == 1, "no extra call")

    # next pull: from last sync minus 10 min; repeats are duplicates
    set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=6))
    with SessionLocal() as db:
        last = db.get(Integration, im["id"]).last_sync_at
    reply = {"CODE": 200, "RESPONSE": [rec("IM1", "Murugan S", "+91-9790011111"), rec("IM4", "Lakshmi", "9790044444", QUERY_TYPE="P", CALL_DURATION="95")]}
    res = c.post(f"/api/integrations/{im['id']}/sync", headers=M).json()["result"]
    ok((res["created"], res["duplicate"]) == (1, 1), f"overlap repeat is a duplicate: {res}")
    ok(abs((calls[-1][1] - (last - IM.OVERLAP)).total_seconds()) < 2, "window starts 10 min before last sync")
    with SessionLocal() as db:
        note = db.query(Activity).filter_by(lead_id=db.query(Lead).filter_by(phone="+919790044444").one().id).first().content
        ok("Phone call (PNS)" in note and "95 s" in note, "PNS call type and length")

    # IndiaMART errors, in plain words, saved on the connection
    for code_reply, status_, words in (({"CODE": 401, "MESSAGE": "Invalid key"}, 400, "key is wrong"),
                                       ({"CODE": 429, "MESSAGE": "too many"}, 429, "wait"),
                                       ({"CODE": 500, "MESSAGE": "Server busy"}, 400, "Server busy")):
        set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=6))
        reply = code_reply
        r = c.post(f"/api/integrations/{im['id']}/sync", headers=M)
        ok(r.status_code == status_ and words in r.json()["detail"], f"IndiaMART {code_reply['CODE']}: {r.json()['detail']}")
    ok(words in c.get(f"/api/integrations/{im['id']}", headers=M).json()["last_error"], "error kept on the connection")
    set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=6))
    reply = __import__("httpx").ConnectError("down")
    ok(c.post(f"/api/integrations/{im['id']}/sync", headers=M).status_code == 502, "IndiaMART unreachable: 502")
    set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=6))
    reply = {"CODE": 204, "MESSAGE": "No data"}
    r = c.post(f"/api/integrations/{im['id']}/sync", headers=M)
    ok(r.status_code == 200 and r.json()["integration"]["last_error"] is None, "204 (nothing new) is fine and clears the error")

    # background tick: only when due, only with a key, only when on
    n = len(calls)
    SY.tick()
    ok(len(calls) == n, "tick: not due yet")
    set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=11), last_sync_at=utcnow() - timedelta(minutes=11))
    SY.tick()
    ok(len(calls) == n + 1, "tick: due after 10 min")
    set_try(im["id"], last_try_at=utcnow() - timedelta(minutes=11), last_sync_at=utcnow() - timedelta(minutes=11), enabled=False)
    SY.tick()
    ok(len(calls) == n + 1, "tick: paused source not pulled")
    ok(c.post(f"/api/integrations/{im['id']}/sync", headers=M).status_code == 409, "sync now while paused: 409")
    set_try(im["id"], enabled=True)

    # key: keep, replace, remove
    c.put(f"/api/integrations/{im['id']}", headers=M, json={"config": {"crm_key": None}})
    with SessionLocal() as db:
        ok(IM.crm_key(db.get(Integration, im["id"])) == "SECRETKEY123", "None keeps the key")
    c.put(f"/api/integrations/{im['id']}", headers=M, json={"config": {"crm_key": "NEWKEY"}})
    with SessionLocal() as db:
        i = db.get(Integration, im["id"])
        ok(IM.crm_key(i) == "NEWKEY" and i.last_try_at is None, "new key replaces and can pull at once")
    r = c.put(f"/api/integrations/{im['id']}", headers=M, json={"config": {"crm_key": ""}}).json()
    ok(r["has_secret"] == {} and r["next_sync_at"] is None, "empty removes the key; no more syncing")
    ok(c.post(f"/api/integrations/{im['id']}/sync", headers=M).json()["detail"].startswith("Add your IndiaMART CRM key"), "no key: asks for it")

    # push API (same record, wrapped)
    url = c.get(f"/api/integrations/{im['id']}", headers=M).json()["capture_path"]
    r = c.post(url, json={"CODE": 200, "STATUS": "SUCCESS", "RESPONSE": rec("IM9", "Pushed Buyer", "9790099999")})
    ok(r.json()["status"] == "created", "IndiaMART push API lead created")
    ok(c.post(f"/api/integrations/{im['id']}/test", headers=M).json()["status"] == "created", "IndiaMART test lead")
    ok(c.post(f"/api/integrations/{c.post('/api/integrations', headers=M, json={'provider': 'justdial'}).json()['id']}/sync", headers=M).status_code == 422,
       "JustDial has nothing to pull")


# ================================================================ Google Sheets
from app.integrations import sheets as SH  # noqa: E402

HEAD = "Timestamp,Full Name,Mobile Number,Email Address,Which city?,What are you looking for?,Remarks\n"
sheet = {"status": 200, "final": None, "ctype": "text/csv", "body": HEAD}
fetched = []


def fake_sheet(url):
    fetched.append(url)
    return sheet["status"], sheet["final"] or url, sheet["ctype"], sheet["body"].encode("utf-8-sig")


SH.fetch = fake_sheet
LINK = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=12345"


def ready_again(iid):
    set_try(iid, last_try_at=utcnow() - timedelta(minutes=6))


with TestClient(app) as c:
    M = jwt("manager@qorvex.demo")
    # ---- Apps Script push (default mode)
    gs = c.post("/api/integrations", headers=M, json={"provider": "google_sheets", "name": "Website form"}).json()
    ok(gs["config"]["mode"] == "script", "Sheets starts in Apps Script mode")
    url = gs["capture_path"]
    row = {"Timestamp": "10/12/2026 09:15:00", "Full Name": "Deepa", "Mobile Number": "98400 55555", "Which city?": "Salem",
           "What are you looking for?": "3 BHK villa", "Your budget": "80 L", "Remarks": "", "_sheet": "Form Responses 1", "_row": 2}
    r = c.post(url, json=row)
    ok(r.json()["status"] == "created", "script row created")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(phone="+919840055555").one()
        ok((L.name, L.city, L.requirement, L.budget, L.source) == ("Deepa", "Salem", "3 BHK villa", "80 L", "Google Sheets"), "form-question headers mapped")
        ok("Form Responses 1" in db.query(Activity).filter_by(lead_id=L.id).first().content, "sheet name on the timeline")
    r = c.post(url, json={**row, "Remarks": "called, interested", "_row": 2})
    ok(r.json()["status"] == "duplicate", "same row with remarks typed in: not a new enquiry")
    r = c.post(url, json={**row, "Timestamp": "11/12/2026 10:00:00", "_row": 9})
    ok(r.json()["status"] == "matched", "same person, new form submission: existing lead gets a note")
    ok(c.post(f"/api/integrations/{gs['id']}/sync", headers=M).json()["detail"].startswith("This sheet sends"), "script mode: nothing to pull")
    ok(c.post(f"/api/integrations/{gs['id']}/test", headers=M).json()["status"] == "created", "sheets test lead")

    # ---- link mode
    ok(c.put(f"/api/integrations/{gs['id']}", headers=M, json={"config": {"mode": "link", "sheet_url": "https://example.com/x"}}).status_code == 422, "non-sheet link refused")
    r = c.put(f"/api/integrations/{gs['id']}", headers=M, json={"config": {"mode": "link", "sheet_url": LINK}})
    ok(r.status_code == 200 and r.json()["config"]["sheet_id"].startswith("1AbC") and r.json()["config"]["gid"] == "12345", "link parsed: sheet + tab")
    ok(r.json()["next_sync_at"] is not None, "link mode: scheduled")

    # private sheet
    sheet.update(status=200, final="https://accounts.google.com/ServiceLogin?x", ctype="text/html", body="<html>")
    r = c.post(f"/api/integrations/{gs['id']}/sync", headers=M)
    ok(r.status_code == 400 and "Anyone with the link" in r.json()["detail"], "private sheet: tells how to share")
    ok(fetched[-1].endswith("/export?format=csv&gid=12345"), "reads the right tab as CSV")
    # no phone/email column
    ready_again(gs["id"])
    sheet.update(final=None, ctype="text/csv", body="Name,Notes\nA,B\n")
    r = c.post(f"/api/integrations/{gs['id']}/sync", headers=M)
    ok(r.status_code == 400 and "Phone or Email column" in r.json()["detail"], "no contact column: says which to add")

    # first read: only new rows (existing ones are the baseline)
    ready_again(gs["id"])
    old_rows = "".join(f"0{d}/12/2026 10:00:00,Old {d},9790{d}00000,,Erode,Plot,\n" for d in range(1, 4))
    sheet.update(body=HEAD + old_rows)
    res = c.post(f"/api/integrations/{gs['id']}/sync", headers=M).json()["result"]
    ok(res["created"] == 0 and res["baseline"] == 3, f"existing 3 rows skipped by default: {res}")
    # new rows appended, one inserted above, a remark added to an old row, a blank row
    ready_again(gs["id"])
    new_rows = ("10/12/2026 11:00:00,New One,9790100001,new1@x.in,Erode,Shop,\n"
                ",,,,,,\n"
                "10/12/2026 11:05:00,New Two,,new2@x.in,Karur,Land,\n")
    sheet.update(body=HEAD + "10/12/2026 10:30:00,Inserted Above,9790100003,,Erode,Flat,\n" + old_rows.replace("Plot,\n", "Plot,follow up\n", 1) + new_rows)
    res = c.post(f"/api/integrations/{gs['id']}/sync", headers=M).json()["result"]
    ok((res["created"], res["fetched"]) == (3, 6), f"3 new rows (incl. one inserted above), old rows with remarks ignored: {res}")
    with SessionLocal() as db:
        ok(db.query(Lead).filter_by(phone="+919790100003").count() == 1, "row inserted above the old ones is captured")
        ok(db.query(Lead).filter_by(phone="+919790300000").count() == 0, "old row (moved down) not imported")
    evs = c.get(f"/api/integrations/{gs['id']}/events", headers=M).json()
    ok(all(e["status"] != "baseline" for e in evs), "baseline rows hidden from the log")
    ready_again(gs["id"])
    res = c.post(f"/api/integrations/{gs['id']}/sync", headers=M).json()["result"]
    ok(res["created"] == 0 and res["duplicate"] == 0, "next read: nothing new, nothing re-logged")

    # import existing rows on a fresh sheet link
    r = c.put(f"/api/integrations/{gs['id']}", headers=M,
              json={"config": {"sheet_url": "https://docs.google.com/spreadsheets/d/1ZZZZZZZZZZZZZZZZZZZZZZZZZZZZ/edit", "import_existing": True}})
    ok(r.json()["config"]["gid"] is None, "link without gid: first tab")
    sheet.update(body=HEAD + "".join(f"0{d}/12/2026 08:00:00,Back {d},9791{d}00000,,Trichy,Flat,\n" for d in range(1, 6)))
    res = c.post(f"/api/integrations/{gs['id']}/sync", headers=M).json()["result"]
    ok(res["created"] == 5, f"import existing: all 5 rows: {res}")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(phone="+919791100000").one()
        ok(L.city == "Trichy" and L.source == "Google Sheets", "imported row mapped")

    # background tick pulls link sheets that are due
    set_try(gs["id"], last_try_at=utcnow() - timedelta(minutes=6), last_sync_at=utcnow() - timedelta(minutes=6))
    sheet.update(body=sheet["body"] + "10/12/2026 12:00:00,Tick Lead,9791900000,,Trichy,Flat,\n")
    SY.tick()
    with SessionLocal() as db:
        ok(db.query(Lead).filter_by(phone="+919791900000").count() == 1, "tick: link sheet pulled after 5 min")


# ================================================================ Meta Lead Ads
import hashlib  # noqa: E402
import hmac  # noqa: E402
import json as _json  # noqa: E402

from app.integrations import meta as MT  # noqa: E402
from app.integrations.intake import PullError  # noqa: E402

PAGE_TOKEN, USER_TOKEN, MULTI_TOKEN = "EAAPAGE" + "x" * 30, "EAAUSER" + "x" * 30, "EAAMULTI" + "x" * 30
graph_calls = []


def lead_obj(lid, name, phone, **kw):
    return {"id": lid, "created_time": "2026-12-10T08:00:00+0000", "platform": "fb", "campaign_name": "Diwali Villas", "adset_name": "Chennai 25-45",
            "ad_name": "Carousel 1", "form_id": "F1", "field_data": [{"name": "full_name", "values": [name]}, {"name": "phone_number", "values": [phone]},
                                                                      {"name": "email", "values": [kw.get("email", "")]}, {"name": "city", "values": ["Chennai"]},
                                                                      {"name": "which_property_type_are_you_looking_for?", "values": ["Villa"]}]}


graph = {"leads_F1": [[lead_obj("L1", "Meena K", "+919445011111"), lead_obj("L2", "Arjun", "+919445022222")], [lead_obj("L3", "Page Two", "p:+919445033333")]],
         "leads_F2": [[]], "error": None}


def fake_get(path, params, tok):
    graph_calls.append((path, params, tok))
    if graph["error"]:
        raise MT.graph_error(graph["error"])
    if tok.startswith("EXPIRED"):
        raise MT.graph_error({"code": 190, "message": "Session has expired"})
    if path == "me":
        if tok == PAGE_TOKEN:
            return {"id": "PAGE1", "name": "Sunrise Realty", "category": "Real Estate"}
        raise MT.graph_error({"code": 100, "message": "Tried accessing nonexisting field (category)"})
    if path == "me/accounts":
        pages = [{"id": "PAGE1", "name": "Sunrise Realty", "access_token": PAGE_TOKEN}]
        if tok == MULTI_TOKEN:
            pages.append({"id": "PAGE2", "name": "Sunrise Rentals", "access_token": "EAAPAGE2" + "y" * 30})
        return {"data": pages if tok in (USER_TOKEN, MULTI_TOKEN) else []}
    if path.endswith("/leadgen_forms"):
        return {"data": [{"id": "F1", "name": "Villa enquiry"}, {"id": "F2", "name": "Old form"}]}
    if path.endswith("/leads") or path.startswith("https://next/"):
        form = path.split("/")[-2] if not path.startswith("https://") else path.split("/")[3]
        pages = graph[f"leads_{form}"]
        idx = int(path.split("/")[-1]) if path.startswith("https://") else 0
        out = {"data": pages[idx]}
        if idx + 1 < len(pages):
            out["paging"] = {"next": f"https://next/{form}/{idx + 1}"}
        return out
    if path in ("L9", "L10"):
        return lead_obj(path, "Webhook " + path, "+9194450999" + path[-2:].replace("L", "0"))
    raise AssertionError(path)


subscribed = []
MT.get = fake_get
MT.post = lambda path, params, tok: subscribed.append((path, params, tok)) or {"success": True}

with TestClient(app) as c:
    M = jwt("manager@qorvex.demo")
    mt = c.post("/api/integrations", headers=M, json={"provider": "meta"}).json()
    ok(len(mt["config"]["verify_token"]) >= 20, "verify token made on connect")
    ok(mt["next_sync_at"] is None, "no Page yet: no sync")
    base = f"/api/integrations/{mt['id']}"

    r = c.post(base + "/meta/page", headers=M, json={"token": "EXPIRED" + "x" * 20})
    ok(r.status_code == 400 and "expired" in r.json()["detail"], "expired token: plain message")
    r = c.post(base + "/meta/page", headers=M, json={"token": MULTI_TOKEN})
    ok(r.status_code == 409 and "Sunrise Rentals" in r.json()["detail"], "user token with 2 Pages: asks which")
    r = c.post(base + "/meta/page", headers=M, json={"token": MULTI_TOKEN, "page_id": "PAGE1"})
    ok(r.status_code == 200 and r.json()["config"]["page_name"] == "Sunrise Realty", "picked Page from a user token")
    with SessionLocal() as db:
        ok(MT.token(db.get(Integration, mt["id"])) == PAGE_TOKEN, "the Page token is kept, not the user token")
    r = c.post(base + "/meta/page", headers=M, json={"token": PAGE_TOKEN}).json()
    ok(r["name"] == "Sunrise Realty" and "page_token_enc" not in r["config"], "Page token works directly; name from Page; token hidden")

    # pull: all forms, paging, since 3 days
    res = c.post(base + "/sync", headers=M).json()["result"]
    ok((res["created"], res["forms"], res["fetched"]) == (3, 2, 3), f"pulled 3 leads over 2 forms and 2 pages: {res}")
    flt = _json.loads([cl for cl in graph_calls if cl[0] == "F1/leads"][-1][1]["filtering"])[0]
    ok(flt["field"] == "time_created" and abs(flt["value"] - (utcnow() - timedelta(days=3)).timestamp()) < 60, "first pull looks back 3 days")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(phone="+919445011111").one()
        ok((L.name, L.city, L.requirement, L.source) == ("Meena K", "Chennai", "Villa", "Meta Lead Ads"), "Meta fields mapped")
        note = db.query(Activity).filter_by(lead_id=L.id).first().content
        ok("Diwali Villas" in note and "Carousel 1" in note and "Villa enquiry" in note and "Facebook" in note, "campaign, ad, form, platform on the timeline")
        ok(db.query(Lead).filter_by(phone="+919445033333").count() == 1, "'p:+91…' phone cleaned")
    set_try(mt["id"], last_try_at=utcnow() - timedelta(minutes=2))
    res = c.post(base + "/sync", headers=M).json()["result"]
    ok(res["created"] == 0 and res["duplicate"] == 3, "repeat pull: duplicates by lead id")

    # errors
    set_try(mt["id"], last_try_at=utcnow() - timedelta(minutes=2))
    graph["error"] = {"code": 200, "message": "Requires leads_retrieval permission"}
    r = c.post(base + "/sync", headers=M)
    ok(r.status_code == 400 and "leads_retrieval" in r.json()["detail"], "missing permission: names it")
    graph["error"] = None

    # webhook: verify handshake
    cap = mt["capture_path"]
    vt = c.get(base, headers=M).json()["config"]["verify_token"]
    r = c.get(cap, params={"hub.mode": "subscribe", "hub.verify_token": vt, "hub.challenge": "12345"})
    ok(r.status_code == 200 and r.text == "12345", "Meta verify: challenge echoed")
    ok(c.get(cap, params={"hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1"}).status_code == 403, "wrong verify token: 403")

    body = _json.dumps({"object": "page", "entry": [{"id": "PAGE1", "changes": [{"field": "leadgen", "value": {"leadgen_id": "L9", "page_id": "PAGE1", "form_id": "F1"}}]}]}).encode()
    ok(c.post(cap, content=body, headers={"content-type": "application/json"}).status_code == 403, "no app secret saved: webhook refused")
    c.put(base, headers=M, json={"config": {"app_secret": "s3cr3t-app"}})
    sig = "sha256=" + hmac.new(b"s3cr3t-app", body, hashlib.sha256).hexdigest()
    ok(c.post(cap, content=body, headers={"content-type": "application/json", "x-hub-signature-256": "sha256=" + "0" * 64}).status_code == 403, "bad signature: 403")
    r = c.post(cap, content=body, headers={"content-type": "application/json", "x-hub-signature-256": sig})
    ok(r.status_code == 200 and r.json()["results"] == ["created"], "signed webhook: lead fetched and created")
    r = c.post(cap, content=body, headers={"content-type": "application/json", "x-hub-signature-256": sig})
    ok(r.json()["results"] == ["duplicate"], "webhook retry: duplicate")
    other = _json.dumps({"entry": [{"changes": [{"field": "leadgen", "value": {"leadgen_id": "L10", "page_id": "PAGE9"}}]}]}).encode()
    r = c.post(cap, content=other, headers={"content-type": "application/json", "x-hub-signature-256": "sha256=" + hmac.new(b"s3cr3t-app", other, hashlib.sha256).hexdigest()})
    ok(r.json()["results"] == ["skipped"], "lead for another Page: ignored")

    ok(c.post(base + "/meta/subscribe", headers=M).json()["ok"] and subscribed[-1][0] == "PAGE1/subscribed_apps", "subscribe Page to leadgen")
    ok(c.post(base + "/test", headers=M).json()["status"] == "created", "Meta test lead")
    r = c.delete(base + "/meta/page", headers=M).json()
    ok("page_id" not in r["config"] and r["next_sync_at"] is None, "Page removed: no more syncing")


# ================================================================ Shopify
import base64  # noqa: E402

SECRET = "shpss_test_signing_key"


def shop_post(c, url, topic, body, *, secret=SECRET, shop="sunrise-sarees.myshopify.com"):
    raw = _json.dumps(body).encode()
    sig = base64.b64encode(hmac.new(secret.encode(), raw, hashlib.sha256).digest()).decode()
    return c.post(url, content=raw, headers={"content-type": "application/json", "x-shopify-topic": topic, "x-shopify-hmac-sha256": sig,
                                             "x-shopify-shop-domain": shop})


with TestClient(app) as c:
    M = jwt("manager@qorvex.demo")
    sp = c.post("/api/integrations", headers=M, json={"provider": "shopify"}).json()
    base, url = f"/api/integrations/{sp['id']}", sp["capture_path"]
    ok(sp["config"]["kinds"] == ["customer", "order", "checkout"], "all three events on by default")
    cust = {"id": 7001, "first_name": "Nila", "last_name": "V", "email": "nila@example.com", "phone": "+919600011111",
            "default_address": {"city": "Coimbatore", "province": "Tamil Nadu"}, "email_marketing_consent": {"state": "subscribed"}}

    ok(shop_post(c, url, "customers/create", cust).status_code == 403, "no signing key saved: refused (never unsigned)")
    c.put(base, headers=M, json={"config": {"webhook_secret": SECRET}})
    ok(shop_post(c, url, "customers/create", cust, secret="wrong").status_code == 401, "bad signature: 401")
    ok(c.post(url, json=cust, headers={"x-shopify-topic": "customers/create"}).status_code == 401, "unsigned: 401")
    r = shop_post(c, url, "customers/create", cust)
    ok(r.status_code == 200 and r.json()["status"] == "created", "signed customer: created")
    ok(c.get(base, headers=M).json()["config"]["shop_domain"] == "sunrise-sarees.myshopify.com", "store remembered from the first call")
    ok(shop_post(c, url, "customers/create", cust, shop="other.myshopify.com").status_code == 403, "another store on this URL: refused")
    ok(shop_post(c, url, "customers/create", cust).json()["status"] == "duplicate", "webhook retry: duplicate")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(email="nila@example.com").one()
        ok((L.name, L.city, L.source) == ("Nila V", "Coimbatore", "Shopify") and "shopify-customer" in L.tags, "customer mapped and tagged")

    # abandoned checkout: waits for contact, updates are one lead, then the order lands on the same lead
    chk = {"token": "ck_abc", "abandoned_checkout_url": "https://sunrise-sarees.com/checkouts/ck_abc/recover", "currency": "INR", "total_price": "3499.00",
           "line_items": [{"title": "Kanchipuram Silk Saree"}], "shipping_address": {"city": "Madurai"}}
    ok(shop_post(c, url, "checkouts/create", chk).json()["status"] == "waiting", "checkout without contact: waits")
    chk2 = {**chk, "email": "ravi.k@example.com", "shipping_address": {"first_name": "Ravi", "last_name": "K", "city": "Madurai", "phone": "9600022222"}}
    ok(shop_post(c, url, "checkouts/update", chk2).json()["status"] == "created", "checkout with email: abandoned-cart lead")
    ok(shop_post(c, url, "checkouts/update", chk2).json()["status"] == "duplicate", "more checkout updates: same lead")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(email="ravi.k@example.com").one()
        ok("abandoned-cart" in L.tags and "Kanchipuram" in L.requirement and L.budget == "Rs. 3499.00", "cart items and value on the lead")
        note = db.query(Activity).filter_by(lead_id=L.id).first().content
        ok("recover" in note, "recovery link on the timeline")
    ok(shop_post(c, url, "checkouts/update", {**chk2, "completed_at": "2026-12-10T10:00:00Z"}).json()["status"] == "ignored", "completed checkout ignored")
    order = {"id": 9901, "name": "#1042", "order_number": 1042, "email": "ravi.k@example.com", "currency": "INR", "total_price": "3499.00",
             "financial_status": "paid", "customer": {"first_name": "Ravi", "last_name": "K", "email": "ravi.k@example.com"},
             "line_items": [{"title": "Kanchipuram Silk Saree"}]}
    ok(shop_post(c, url, "orders/create", order).json()["status"] == "matched", "the cart person orders: same lead, note added")
    with SessionLocal() as db:
        L = db.query(Lead).filter_by(email="ravi.k@example.com").one()
        ok("shopify-order" in L.tags and any("#1042" in a.content for a in db.query(Activity).filter_by(lead_id=L.id)), "order tag and note")

    # choose events
    c.put(base, headers=M, json={"config": {"kinds": ["order"]}})
    ok(shop_post(c, url, "customers/create", {**cust, "id": 7002, "email": "new@example.com", "phone": ""}).json()["status"] == "ignored", "event switched off: ignored")
    ok(c.put(base, headers=M, json={"config": {"kinds": ["refunds"]}}).status_code == 422, "unknown event refused")
    ok(shop_post(c, url, "products/update", {"id": 1}).json()["status"] == "ignored", "other topics ignored")
    ok(c.post(base + "/test", headers=M).json()["status"] == "created", "Shopify test lead")

print("\nAll integration checks passed.")
