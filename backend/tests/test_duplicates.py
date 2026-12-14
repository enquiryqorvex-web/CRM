"""Duplicate Prevention Lock: live check, block + owner shown, manager override, approval flow, edit + import, history.

Safe: temporary database, no network.

    cd backend
    python -m tests.test_duplicates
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

from app.core.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Activity, DuplicateAttempt, Lead, User  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    P, K, M = jwt("priya@qorvex.demo"), jwt("karthik@qorvex.demo"), jwt("manager@qorvex.demo")
    with SessionLocal() as db:
        ids = {u.email.split("@")[0]: u.id for u in db.query(User).all()}
        theirs = db.query(Lead).filter(Lead.owner_id == ids["karthik"], Lead.phone.is_not(None), Lead.email.is_not(None)).first()
        T = {"id": theirs.id, "name": theirs.name, "phone": theirs.phone, "email": theirs.email}

    # ---- live check
    r = c.post("/api/duplicates/check", json={"phone": T["phone"][-10:]}, headers=P).json()
    ok(r["blocked"] and r["matches"][0]["id"] == T["id"] and r["matches"][0]["match"] == ["phone"], "phone typed without +91 still matches")
    m = r["matches"][0]
    ok(m["owner_name"] == "Karthik S" and m["can_open"] is False, "rep sees the owner but can't open another rep's lead")
    r = c.post("/api/duplicates/check", json={"email": T["email"].upper()}, headers=P).json()
    ok(r["blocked"] and r["matches"][0]["match"] == ["email"], "email matches in any case")
    r = c.post("/api/duplicates/check", json={"name": "  " + T["name"].upper() + " "}, headers=P).json()
    ok(not r["blocked"] and r["matches"] and r["matches"][0]["match"] == ["name"], "same name only warns")
    ok(c.post("/api/duplicates/check", json={"name": "Zz Brand New Person", "phone": "9000011111"}, headers=P).json()["matches"] == [], "new person: no match")
    with SessionLocal() as db:
        ok(db.query(DuplicateAttempt).count() == 0, "checking while typing logs nothing")

    # ---- rep blocked, sees owner, asks for approval
    new = {"name": "Ramesh Copy", "phone": T["phone"], "email": "ramesh.copy@example.com", "deal_value": 250000, "city": "Madurai"}
    r = c.post("/api/leads", json=new, headers=P)
    ok(r.status_code == 409, "rep's duplicate is blocked")
    d = r.json()["detail"]
    ok(d["code"] == "duplicate" and "Karthik S" in d["message"] and d["can_override"] is False, f"message names the owner: {d['message']}")
    aid = d["attempt_id"]
    ok(c.post("/api/leads", json={**new, "override_reason": "trust me"}, headers=P).status_code == 403, "rep can't override")
    ok(c.post(f"/api/duplicates/{aid}/request", json={"note": "Different person, same family phone"}, headers=K).status_code == 404, "another rep can't touch it")
    ok(c.post(f"/api/duplicates/{aid}/request", json={"note": "Different person, same family phone"}, headers=P).json()["status"] == "pending", "rep asks for approval")
    ok(c.post(f"/api/duplicates/{aid}/request", json={}, headers=P).status_code == 400, "can't ask twice")
    ok(c.get("/api/duplicates/stats", headers=M).json()["pending"] >= 1, "manager sees a pending request")
    ok(c.post(f"/api/duplicates/{aid}/approve", json={}, headers=P).status_code == 403, "rep can't approve")
    r = c.post(f"/api/duplicates/{aid}/approve", json={"note": "OK, joint family"}, headers=M).json()
    ok(r["status"] == "approved" and r["lead_id"], "manager approves -> lead created")
    with SessionLocal() as db:
        lead = db.get(Lead, r["lead_id"])
        ok(lead.owner_id == ids["priya"] and lead.city == "Madurai" and lead.deal_value == 250000, "created exactly as the rep typed it, owned by the rep")
        ok(db.query(Activity).filter(Activity.lead_id == lead.id, Activity.content.like("%duplicate approval%")).count() == 1, "approval noted on the lead")
    ok(c.post(f"/api/duplicates/{aid}/approve", json={}, headers=M).status_code == 400, "can't approve twice")

    # ---- reject
    r = c.post("/api/leads", json={**new, "phone": None, "email": T["email"]}, headers=P).json()["detail"]
    c.post(f"/api/duplicates/{r['attempt_id']}/request", json={}, headers=P)
    ok(c.post(f"/api/duplicates/{r['attempt_id']}/reject", json={"note": "Same customer, talk to Karthik"}, headers=M).json()["status"] == "rejected", "manager rejects")

    # ---- manager override on the spot
    r = c.post("/api/leads", json={**new, "name": "Mgr Copy"}, headers=M)
    ok(r.status_code == 409 and r.json()["detail"]["can_override"], "manager is warned too, but may override")
    r = c.post("/api/leads", json={**new, "name": "Mgr Copy", "override_reason": "Second branch of same company"}, headers=M)
    ok(r.status_code == 201, "manager overrides with a reason")
    with SessionLocal() as db:
        a = db.query(DuplicateAttempt).filter_by(status="overridden").one()
        ok(a.note == "Second branch of same company" and a.lead_id == r.json()["id"], "override logged with reason")

    # ---- edit into a duplicate
    mine = c.post("/api/leads", json={"name": "Fresh One", "phone": "9000022222"}, headers=P).json()
    r = c.patch(f"/api/leads/{mine['id']}", json={"email": T["email"]}, headers=P)
    ok(r.status_code == 409 and r.json()["detail"]["code"] == "duplicate", "editing email into a duplicate is blocked")
    ok(c.patch(f"/api/leads/{mine['id']}", json={"phone": "9000022222", "city": "Salem"}, headers=P).status_code == 200, "saving own phone again is fine")

    # ---- deleted lead in the bin: warns, doesn't block
    c.delete(f"/api/leads/{mine['id']}", headers=M)
    r = c.post("/api/duplicates/check", json={"phone": "9000022222"}, headers=M).json()
    ok(not r["blocked"] and r["matches"][0]["in_bin"], "lead in the Recovery Center is flagged, not blocking")

    # ---- import logs skipped duplicates
    csv = f"Name,Phone,Email\nImported Dup,{T['phone']},\nBrand New,9000033333,\nBrand New Again,9000033333,\n"
    r = c.post("/api/leads/import?assign=me", files={"file": ("x.csv", io.BytesIO(csv.encode()), "text/csv")}, headers=P).json()
    ok(r["created"] == 1 and r["duplicates"] == 2, "import skips both duplicates")
    imp = c.get("/api/duplicates?source=import", headers=M).json()
    ok(len(imp) == 1 and imp[0]["matches"][0]["owner_name"] == "Karthik S", "import duplicate logged with the owner (in-file repeat isn't)")

    # ---- history + scope
    mine_hist = c.get("/api/duplicates", headers=P).json()
    allh = c.get("/api/duplicates", headers=M).json()
    ok(all(h["user_name"] == "Priya Raman" for h in mine_hist) and len(allh) > len(mine_hist), "rep sees own attempts, manager sees all")
    statuses = {h["status"] for h in allh}
    ok({"approved", "rejected", "overridden", "blocked"} <= statuses, f"all outcomes in history: {statuses}")
    s = c.get("/api/duplicates/stats", headers=M).json()
    ok(s["pending"] == 0 and s["total"] == len(allh) and s["top_users"][0]["user_name"] == "Priya Raman", "stats")

print("\nAll duplicate-lock checks passed.")
