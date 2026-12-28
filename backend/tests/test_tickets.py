"""Support tickets: who sees what, status rules, internal notes, SLA/overdue, owner portal.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_tickets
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

from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Lead, PlatformOwner, User  # noqa: E402
from app.ticket_models import Ticket  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, K, M, A = jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("manager@qorvex.demo"), jwt("admin@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        priya_lead = db.query(Lead).filter_by(owner_id=ids["priya"]).first().id
        other_lead = db.query(Lead).filter(Lead.owner_id != ids["priya"]).first().id
        db.add(PlatformOwner(name="Boss", email="boss@qorvex.in", password_hash=hash_password("Owner@12345")))
        db.commit()

    meta = c.get("/api/tickets/meta", headers=P).json()
    ok("bug" in [x["key"] for x in meta["categories"]["support"]] and meta["sla_hours"]["urgent"] == 4, "meta lists categories + SLA")
    ok(c.get("/api/tickets").status_code == 401, "no login -> 401")

    # ---- create
    bad = c.post("/api/tickets", headers=P, json={"subject": "Hi", "description": "x"})
    ok(bad.status_code == 422, "too-short subject -> 422")
    bad = c.post("/api/tickets", headers=P, json={"subject": "Wrong cat", "description": "x", "category": "new_feature"})
    ok(bad.status_code == 422, "category from the other type -> 422")
    ok(c.post("/api/tickets", headers=P, json={"subject": "Lead link", "description": "x", "lead_id": other_lead}).status_code == 404,
       "can't link someone else's lead")
    r = c.post("/api/tickets", headers=P, json={"subject": "Call recording not uploading", "description": "Fails after hang up",
                                               "category": "calls", "priority": "high", "lead_id": priya_lead})
    ok(r.status_code == 201, "rep raises a ticket")
    t1 = r.json()
    ok(t1["number"] == 1 and t1["status"] == "open" and t1["lead"]["id"] == priya_lead and t1["category_label"] == "Calls", "ticket #1, open, linked to lead")
    ok(t1["allowed"]["statuses"] == ["open", "closed"] and not t1["allowed"]["manage"] and not t1["allowed"]["internal"], "creator may only close/reopen")
    r = c.post("/api/tickets", headers=K, json={"type": "request", "subject": "Need 3 more users", "description": "New joiners",
                                               "category": "extra_users", "priority": "low"})
    t2 = r.json()
    ok(t2["number"] == 2, "numbers are per company and increase")

    # ---- visibility
    ok(c.get(f"/api/tickets/{t1['id']}", headers=K).status_code == 404, "another rep can't open it")
    ok([t["id"] for t in c.get("/api/tickets", headers=P).json()] == [t1["id"]], "rep sees only own tickets")
    ok(len(c.get("/api/tickets", headers=M).json()) == 2, "manager sees all company tickets")
    ok(len(c.get("/api/tickets?type=request", headers=M).json()) == 1, "filter by type")
    ok(len(c.get("/api/tickets?q=%231", headers=M).json()) == 1 and len(c.get("/api/tickets?q=recording", headers=M).json()) == 1, "search by #number and text")
    s = c.get("/api/tickets/stats", headers=M).json()
    ok(s["open"] == 2 and s["attention"] == 2, "manager stats + badge = open tickets")

    # ---- rules
    ok(c.patch(f"/api/tickets/{t1['id']}", headers=P, json={"priority": "urgent"}).status_code == 403, "rep can't change priority")
    ok(c.patch(f"/api/tickets/{t1['id']}", headers=P, json={"status": "resolved"}).status_code == 403, "creator can't mark resolved")
    ok(c.patch(f"/api/tickets/{t1['id']}", headers=M, json={"assignee_id": 99999}).status_code == 400, "bad assignee -> 400")
    r = c.patch(f"/api/tickets/{t1['id']}", headers=M, json={"assignee_id": ids["karthik"]})
    ok(r.status_code == 200 and r.json()["status"] == "in_progress" and r.json()["assignee"]["name"] == "Karthik S", "assigning moves it to in progress")
    ok(c.get(f"/api/tickets/{t1['id']}", headers=K).status_code == 200, "assignee can now open it")
    ok(c.get("/api/tickets/stats", headers=K).json()["attention"] == 1, "assignee badge counts it")
    due_high = r.json()["due_at"]
    r = c.patch(f"/api/tickets/{t1['id']}", headers=M, json={"priority": "urgent"})
    ok(r.json()["due_at"] < due_high, "raising priority pulls the due time in")

    # ---- replies & internal notes
    ok(c.post(f"/api/tickets/{t1['id']}/replies", headers=P, json={"message": "secret", "is_internal": True}).status_code == 403,
       "creator can't write internal notes")
    c.post(f"/api/tickets/{t1['id']}/replies", headers=K, json={"message": "Checking the upload logs", "is_internal": True})
    c.post(f"/api/tickets/{t1['id']}/replies", headers=K, json={"message": "Please try again now"})
    mine = c.get(f"/api/tickets/{t1['id']}", headers=P).json()
    ok([x["message"] for x in mine["replies"]] == ["Please try again now"] and mine["reply_count"] == 1, "creator doesn't see internal notes")
    ok(len(c.get(f"/api/tickets/{t1['id']}", headers=M).json()["replies"]) == 2, "manager sees internal notes")
    r = c.patch(f"/api/tickets/{t1['id']}", headers=K, json={"status": "resolved"})
    ok(r.json()["status"] == "resolved" and r.json()["resolved_at"], "assignee resolves it")
    r = c.post(f"/api/tickets/{t1['id']}/replies", headers=P, json={"message": "Still failing"})
    ok(r.json()["status"] == "open" and r.json()["resolved_at"] is None, "creator replying on resolved reopens it")
    r = c.patch(f"/api/tickets/{t1['id']}", headers=P, json={"status": "closed"})
    ok(r.json()["status"] == "closed" and r.json()["allowed"]["statuses"] == ["open"], "creator closes it")
    ok(c.post(f"/api/tickets/{t1['id']}/replies", headers=P, json={"message": "hm"}).status_code == 400, "can't reply on closed without reopening")
    ok(c.patch(f"/api/tickets/{t1['id']}", headers=P, json={"status": "open"}).json()["status"] == "open", "creator reopens it")


    # ---- attachments
    from pathlib import Path

    png = b"\x89PNG\r\n\x1a\n" + b"0" * 100
    up = lambda tid, h, name, data: c.post(f"/api/tickets/{tid}/attachments", headers=h, files={"file": (name, data, "image/png")})
    r = up(t1["id"], P, "screen shot.png", png)
    ok(r.status_code == 201 and r.json()["attachments"][0]["filename"] == "screen shot.png" and r.json()["attachment_count"] == 1,
       "creator attaches a screenshot")
    a1 = r.json()["attachments"][0]
    ok(a1["mine"] and a1["can_delete"] and a1["content_type"] == "image/png" and a1["size"] == len(png), "attachment details")
    ok(up(t1["id"], P, "evil.html", b"<script>").status_code == 415, "HTML can't be attached")
    ok(up(t1["id"], P, "x.svg", b"<svg/>").status_code == 415, "SVG can't be attached")
    ok(up(t1["id"], P, "empty.pdf", b"").status_code == 422, "empty file refused")
    ok(up(t1["id"], P, "big.pdf", b"0" * (10 * 1024 * 1024 + 1)).status_code == 413, "over 10 MB refused")
    ok(up(t1["id"], P, "..\\..\\notes.txt", b"hi").json()["attachments"][-1]["filename"] == "notes.txt", "path in the name is stripped")
    with SessionLocal() as db:
        from app.ticket_models import TicketAttachment

        rows = db.query(TicketAttachment).all()
        ok(len(rows) == 2 and all(Path(x.path).parent == Path(TMP) / "uploads" / "tickets" / str(x.ticket.org_id) for x in rows),
           "only good files kept, under uploads/tickets/<org>")
    d = c.get(f"/api/tickets/{t1['id']}/attachments/{a1['id']}", headers=M)
    ok(d.status_code == 200 and d.content == png and "attachment" in d.headers["content-disposition"]
       and d.headers["x-content-type-options"] == "nosniff", "manager downloads it (as a download)")
    ok(c.get(f"/api/tickets/{t1['id']}/attachments/{a1['id']}", headers=A).status_code == 200, "admin downloads it")
    ok(c.get(f"/api/tickets/{t2['id']}/attachments/{a1['id']}", headers=M).status_code == 404, "file id under another ticket -> 404")
    ok(c.get(f"/api/tickets/{t1['id']}/attachments/{a1['id']}").status_code == 401, "no login -> 401")
    r = up(t1["id"], K, "log.txt", b"upload failed at 12:01")
    ka = r.json()["attachments"][-1]
    ok(r.status_code == 201 and not next(x for x in r.json()["attachments"] if x["id"] == a1["id"])["can_delete"], "assignee attaches; can't remove others' files")
    ok(c.delete(f"/api/tickets/{t1['id']}/attachments/{a1['id']}", headers=K).status_code == 403, "assignee can't delete creator's file")
    ok(c.delete(f"/api/tickets/{t1['id']}/attachments/{ka['id']}", headers=M).status_code == 200, "manager removes a file")
    with SessionLocal() as db:
        ok(db.get(TicketAttachment, ka["id"]) is None and len(list((Path(TMP) / "uploads" / "tickets").rglob("*.txt"))) == 1,
           "removed file is gone from disk too")
    ok(c.post(f"/api/tickets/{t2['id']}/attachments", headers=P, files={"file": ("a.png", png)}).status_code == 404,
       "can't attach to a ticket you can't see")

    # ---- feedback
    ok(c.post(f"/api/tickets/{t1['id']}/feedback", headers=P, json={"rating": 5}).status_code == 400, "can't rate an open ticket")
    ok(not c.get(f"/api/tickets/{t1['id']}", headers=P).json()["allowed"]["rate"], "rate not offered while open")
    c.patch(f"/api/tickets/{t1['id']}", headers=K, json={"status": "resolved"})
    ok(c.get(f"/api/tickets/{t1['id']}", headers=P).json()["allowed"]["rate"], "rate offered once resolved")
    ok(not c.get(f"/api/tickets/{t1['id']}", headers=K).json()["allowed"]["rate"], "assignee can't rate")
    ok(c.post(f"/api/tickets/{t1['id']}/feedback", headers=K, json={"rating": 5}).status_code == 403, "only the creator rates")
    ok(c.post(f"/api/tickets/{t1['id']}/feedback", headers=P, json={"rating": 6}).status_code == 422, "rating must be 1-5")
    r = c.post(f"/api/tickets/{t1['id']}/feedback", headers=P, json={"rating": 4, "comment": "  Fixed quickly  "})
    ok(r.status_code == 200 and r.json()["rating"] == 4 and r.json()["feedback"] == "Fixed quickly" and r.json()["rated_at"], "creator rates the fix")
    r = c.post(f"/api/tickets/{t1['id']}/feedback", headers=P, json={"rating": 3, "comment": ""})
    ok(r.json()["rating"] == 3 and r.json()["feedback"] is None, "rating can be changed")
    s = c.get("/api/tickets/stats", headers=M).json()
    ok(s["rated"] == 1 and s["avg_rating"] == 3.0, "stats show the average rating")
    r = c.post(f"/api/tickets/{t1['id']}/replies", headers=P, json={"message": "Broke again"})
    ok(r.json()["status"] == "open" and r.json()["rating"] is None, "reopening clears the rating")

    # ---- overdue
    with SessionLocal() as db:
        db.get(Ticket, t2["id"]).due_at = utcnow() - timedelta(hours=1)
        db.commit()
    ok(c.get(f"/api/tickets/{t2['id']}", headers=M).json()["overdue"], "past due & active = overdue")
    ok([t["id"] for t in c.get("/api/tickets?status_=overdue", headers=M).json()] == [t2["id"]], "overdue filter")
    ok(c.get("/api/tickets/stats", headers=M).json()["overdue"] == 1, "overdue counted in stats")

    # ---- owner portal
    O = {"Authorization": "Bearer " + c.post("/api/owner/login", json={"email": "boss@qorvex.in", "password": "Owner@12345"}).json()["access_token"]}
    ok(c.get("/api/owner/tickets", headers=P).status_code == 401, "CRM token can't use owner tickets")
    rows = c.get("/api/owner/tickets", headers=O).json()
    ok(len(rows) == 2 and rows[0]["org_name"] == "Qorvex Solution", "owner sees every company's tickets")
    r = c.post(f"/api/owner/tickets/{t2['id']}/replies", headers=O, json={"message": "Added 3 seats to your plan"})
    ok(r.status_code == 201 and r.json()["status"] == "in_progress" and r.json()["replies"][-1]["mine"], "owner reply picks the ticket up")
    r = c.patch(f"/api/owner/tickets/{t2['id']}", headers=O, json={"status": "resolved"})
    ok(r.json()["status"] == "resolved" and not r.json()["overdue"], "owner resolves it")
    k = c.get(f"/api/tickets/{t2['id']}", headers=K).json()
    ok(k["replies"][-1]["from_support"] and "Qorvex support" in k["replies"][-1]["author"], "company sees the reply as Qorvex support")

    # owner sees and adds files
    r = c.post(f"/api/owner/tickets/{t1['id']}/attachments", headers=O, files={"file": ("fix-guide.pdf", b"%PDF-1.4 x")})
    ok(r.status_code == 201 and r.json()["attachments"][-1]["from_support"] and r.json()["attachments"][-1]["mine"], "owner attaches a file")
    oa = r.json()["attachments"][-1]
    ok(c.get(f"/api/owner/tickets/{t1['id']}/attachments/{a1['id']}", headers=O).content == png, "owner downloads company's file")
    pa = next(x for x in c.get(f"/api/tickets/{t1['id']}", headers=P).json()["attachments"] if x["id"] == oa["id"])
    ok("Qorvex support" in pa["uploaded_by"] and not pa["can_delete"], "company sees it from Qorvex support")
    ok(c.get(f"/api/owner/tickets/{t1['id']}/attachments/{a1['id']}", headers=P).status_code == 401, "CRM token can't use owner file route")
    ok(c.delete(f"/api/owner/tickets/{t1['id']}/attachments/{oa['id']}", headers=O).status_code == 200, "owner removes a file")

print("ALL TICKET TESTS PASSED")
