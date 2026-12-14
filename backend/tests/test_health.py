"""Customer Relationship Health Passport: metrics, missing data left out, bands, settings, history, scoping.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_health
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

from app import health as H  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.invoice_models import Invoice, InvoicePayment  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, HealthSnapshot, Lead, Organization, Task, User  # noqa: E402
from app.ticket_models import Ticket  # noqa: E402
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

    P, M = jwt("priya@qorvex.demo"), jwt("manager@qorvex.demo")
    now = utcnow()
    today = now.date()
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        org_id = db.get(User, ids["priya"]).org_id
        db.query(Activity).filter_by(org_id=org_id).delete()
        db.query(Task).filter_by(org_id=org_id).delete()
        db.query(Ticket).filter_by(org_id=org_id).delete()
        for inv in db.query(Invoice).filter_by(org_id=org_id).all():
            db.delete(inv)
        for conv in db.query(WaConversation).filter_by(org_id=org_id).all():
            db.query(WaMessage).filter_by(conversation_id=conv.id).delete()
            db.delete(conv)
        for lead in db.query(Lead).filter_by(org_id=org_id).all():
            db.delete(lead)
        db.flush()
        seq = {"inv": 0, "tk": 0}

        def mk(name, owner="priya", stage="won"):
            lead = Lead(org_id=org_id, owner_id=ids[owner], name=name, stage=stage, deal_value=100_000, created_at=now - timedelta(days=200))
            db.add(lead)
            db.flush()
            return lead

        def task(lead, due_days_ago, done_after=None):
            due = now - timedelta(days=due_days_ago)
            db.add(Task(org_id=org_id, lead_id=lead.id, assignee_id=lead.owner_id, title="Follow up", due_at=due,
                        done=done_after is not None, done_at=None if done_after is None else due + timedelta(days=done_after)))

        def call(lead, outcome, days_ago=5):
            db.add(Activity(org_id=org_id, lead_id=lead.id, user_id=lead.owner_id, type="call", outcome=outcome, created_at=now - timedelta(days=days_ago)))

        def invoice(lead, due_days_ago, paid_days_after_due=None, total=10_000):
            seq["inv"] += 1
            due = today - timedelta(days=due_days_ago)
            inv = Invoice(org_id=org_id, lead_id=lead.id, number=f"INV-{seq['inv']}", type="tax", status="sent", client_name=lead.name,
                          issue_date=due - timedelta(days=15), due_date=due, total=total, paid=0)
            db.add(inv)
            db.flush()
            if paid_days_after_due is not None:
                inv.paid, inv.status = total, "paid"
                db.add(InvoicePayment(invoice_id=inv.id, amount=total, paid_on=due + timedelta(days=paid_days_after_due)))

        def ticket(lead, due_days_ago, resolved_after=None, rating=None):
            seq["tk"] += 1
            due = now - timedelta(days=due_days_ago)
            db.add(Ticket(org_id=org_id, number=seq["tk"], subject="Issue", description="x", lead_id=lead.id, due_at=due,
                          created_at=due - timedelta(days=2), status="resolved" if resolved_after is not None else "open",
                          resolved_at=None if resolved_after is None else due + timedelta(days=resolved_after), rating=rating))

        good = mk("Good Co")
        task(good, 20, 0), task(good, 10, 0.5)
        call(good, "connected"), call(good, "callback")
        invoice(good, 30, 0)
        ticket(good, 15, -0.5, rating=5)

        quiet = mk("Quiet Co")  # nothing happened at all

        bad = mk("Bad Co")
        task(bad, 30), task(bad, 20), task(bad, 10)
        call(bad, "no_answer"), call(bad, "busy"), call(bad, "no_answer")
        call(bad, "wrong_number")  # left out
        invoice(bad, 30)  # unpaid, 30 days overdue
        ticket(bad, 5)  # open, past due

        late_payer = mk("Late Payer")
        invoice(late_payer, 40, 10)  # paid 10 days late -> 80
        invoice(late_payer, -10)  # not due yet: says nothing

        half = mk("Half Co", owner="karthik")
        task(half, 10, 0), task(half, 5, 3)  # one on time, one late -> 75

        broadcast = mk("Broadcast Only")
        conv = WaConversation(org_id=org_id, wa_id="919800000001", lead_id=broadcast.id)
        db.add(conv)
        db.flush()
        db.add(WaMessage(org_id=org_id, conversation_id=conv.id, direction="out", sender="campaign", body="Sale!", created_at=now - timedelta(days=3)))

        chat = mk("Chatty Co", stage="negotiation")
        conv2 = WaConversation(org_id=org_id, wa_id="919800000002", lead_id=chat.id)
        db.add(conv2)
        db.flush()
        for d in (2, 4):
            db.add(WaMessage(org_id=org_id, conversation_id=conv2.id, direction="out", sender="user", body="hi", created_at=now - timedelta(days=d)))
            db.add(WaMessage(org_id=org_id, conversation_id=conv2.id, direction="in", sender="customer", body="ok", created_at=now - timedelta(days=d) + timedelta(hours=1)))
        db.add(WaMessage(org_id=org_id, conversation_id=conv2.id, direction="out", sender="user", body="?", created_at=now - timedelta(days=6)))

        old_task = mk("Old News")
        task(old_task, 200)  # outside the 90-day window

        mk("Lost Co", stage="lost")
        db.commit()
        L = {x.name: x.id for x in db.query(Lead).filter_by(org_id=org_id).all()}

    r = c.get("/api/relationship-health?scope=all", headers=M)
    ok(r.status_code == 200, "list loads")
    r = r.json()
    by = {i["name"]: i for i in r["items"]}
    ok("Lost Co" not in by, "lost leads have no passport")
    g = by["Good Co"]
    ok(g["score"] == 100 and g["band"] == "healthy", f"all good -> 100, healthy ({g['score']})")
    ok(g["parts"] == {"followups": 100, "response": 100, "payments": 100, "support": 100}, f"each metric 100 ({g['parts']})")
    q = by["Quiet Co"]
    ok(q["score"] is None and q["band"] == "no_data", "silence alone is not unhappy: no data, no score")
    b = by["Bad Co"]
    ok(b["score"] == 0 and b["band"] == "at_risk", f"missed follow-ups, unanswered calls, overdue invoice, late ticket -> at risk ({b['score']})")
    ok(b["reason"] and ("overdue" in b["reason"] or "missed" in b["reason"] or "past due" in b["reason"]), f"plain reason shown ({b['reason']})")
    lp = by["Late Payer"]
    ok(lp["parts"]["payments"] == 80 and lp["score"] == 80 and lp["band"] == "healthy", f"only payments known -> weights renormalise ({lp})")
    ok(by["Half Co"]["parts"]["followups"] == 75, "late follow-up = half credit")
    ok(by["Broadcast Only"]["score"] is None, "unanswered campaign blast is not counted")
    ch = by["Chatty Co"]["parts"]["response"]
    ok(ch == 67, f"WhatsApp: replied on 2 of 3 days -> 67 ({ch})")
    ok(by["Old News"]["score"] is None, "tasks outside the window are ignored")
    s = r["summary"]
    ok(s["healthy"] == 2 and s["at_risk"] == 1 and s["no_data"] == 3 and s["total"] == 8, f"band counts ({s})")
    ok([i["name"] for i in r["items"]][0] == "Bad Co", "worst first")

    r = c.get("/api/relationship-health", headers=M).json()
    ok("Chatty Co" not in {i["name"] for i in r["items"]} and r["summary"]["total"] == 7, "default scope = won customers")
    r = c.get("/api/relationship-health?scope=open", headers=M).json()
    ok({i["name"] for i in r["items"]} == {"Chatty Co"}, "open scope = open deals")
    r = c.get("/api/relationship-health?scope=all&band=at_risk", headers=M).json()
    ok([i["name"] for i in r["items"]] == ["Bad Co"], "band filter")
    r = c.get("/api/relationship-health?scope=all", headers=P).json()
    ok("Half Co" not in {i["name"] for i in r["items"]} and "Good Co" in {i["name"] for i in r["items"]}, "reps see only their own customers")
    ok(c.get(f"/api/relationship-health/leads/{L['Half Co']}", headers=P).status_code == 404, "rep can't open someone else's passport")

    # history: one snapshot per lead per day; trend vs ~30 days ago
    with SessionLocal() as db:
        n = db.query(HealthSnapshot).filter_by(org_id=org_id, day=today).count()
        ok(n == 8, f"viewing the page stored today's snapshot for each passport ({n})")
        db.add(HealthSnapshot(org_id=org_id, lead_id=L["Good Co"], day=today - timedelta(days=29), score=60, parts={}))
        db.add(HealthSnapshot(org_id=org_id, lead_id=L["Good Co"], day=today - timedelta(days=3), score=90, parts={}))
        db.commit()
    c.get("/api/relationship-health?scope=all", headers=M)
    with SessionLocal() as db:
        ok(db.query(HealthSnapshot).filter_by(org_id=org_id, day=today).count() == 8, "no duplicate snapshot on second view")
    g = {i["name"]: i for i in c.get("/api/relationship-health?scope=all", headers=M).json()["items"]}["Good Co"]
    ok(g["change"] == 40, f"trend compares with ~30 days ago, not last week ({g['change']})")

    p = c.get(f"/api/relationship-health/leads/{L['Good Co']}", headers=P).json()
    ok(p["score"] == 100 and len(p["metrics"]) == 4 and p["metrics"][0]["label"] == "Follow-ups kept", "passport: score + 4 metrics")
    ok([h["score"] for h in p["history"]] == [60, 90, 100] and p["history"][-1]["day"] == today.isoformat(), f"passport history ({p['history']})")
    ok("2 of 2 follow-ups on time" in p["metrics"][0]["note"], f"metric note ({p['metrics'][0]['note']})")
    p = c.get(f"/api/relationship-health/leads/{L['Bad Co']}", headers=M).json()
    ok(len(p["reasons"]) >= 3, f"bad passport lists reasons ({p['reasons']})")

    # background tick: once per day per company
    with SessionLocal() as db:
        db.query(HealthSnapshot).filter_by(org_id=org_id, day=today).delete()
        db.commit()
        org = db.get(Organization, org_id)
        H.tick(db, org, now)
        db.commit()
        ok(db.query(HealthSnapshot).filter_by(org_id=org_id, day=today).count() == 8, "daily tick snapshots every passport")
        H.tick(db, org, now)
        db.commit()
        ok(db.query(HealthSnapshot).filter_by(org_id=org_id, day=today).count() == 8, "tick runs once a day")

    # settings
    st = c.get("/api/relationship-health/settings", headers=P).json()
    ok(st["settings"]["metrics"]["followups"]["weight"] == 30 and st["settings"]["healthy_from"] == 80, "default settings")
    body = st["settings"]
    ok(c.put("/api/relationship-health/settings", json=body, headers=P).status_code == 403, "reps can't change the rules")
    ok(c.put("/api/relationship-health/settings", json={**body, "attention_from": 85}, headers=M).status_code == 422, "attention must start below healthy")
    off = {k: {"enabled": False, "weight": 10} for k in H.METRICS}
    ok(c.put("/api/relationship-health/settings", json={**body, "metrics": off}, headers=M).status_code == 422, "at least one metric must be on")
    new = {**body, "healthy_from": 90, "attention_from": 60,
           "metrics": {**body["metrics"], "payments": {"enabled": False, "weight": 25}, "bogus": {"enabled": True, "weight": 50}}}
    r = c.put("/api/relationship-health/settings", json=new, headers=M)
    ok(r.status_code == 200 and "bogus" not in r.json()["settings"]["metrics"], "settings saved, unknown metric ignored")
    by = {i["name"]: i for i in c.get("/api/relationship-health?scope=all", headers=M).json()["items"]}
    ok(by["Late Payer"]["score"] is None, "payments switched off -> late payer has no data")
    ok(by["Half Co"]["score"] == 75 and by["Half Co"]["band"] == "attention", "custom thresholds move the bands (75 < 90)")
    bad_parts = by["Bad Co"]["parts"]
    ok(bad_parts["payments"] is None, "disabled metric isn't computed")

print("\nAll health checks passed.")
