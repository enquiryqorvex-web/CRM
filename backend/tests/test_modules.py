"""Owner switches modules on or off per company: menu data, server blocks, dependencies, defaults. Safe: temp DB.

    cd backend
    python -m tests.test_modules
"""

import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["INITIAL_OWNER_EMAIL"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models import PlatformOwner  # noqa: E402
from app.modules import KEYS  # noqa: E402


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:300]}"))
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    with SessionLocal() as db:
        db.add(PlatformOwner(name="Boss", email="boss@qorvex.in", password_hash=hash_password("Owner@12345")))
        db.commit()
    O = {"Authorization": "Bearer " + c.post("/api/owner/login", json={"email": "boss@qorvex.in", "password": "Owner@12345"}).json()["access_token"]}

    cat = c.get("/api/owner/modules", headers=O).json()
    ok([m["key"] for m in cat] == KEYS and any(m.get("requires") == ["leads"] for m in cat), "owner sees the module list (calling needs leads)")
    ok(c.get("/api/owner/modules").status_code == 401, "module list needs an owner login")

    # ---- a WhatsApp-only company
    r = c.post("/api/owner/orgs", headers=O, json={"name": "Chat Shop", "admin_name": "Wa", "admin_email": "wa@shop.in", "admin_password": "Shop@12345",
                                                   "modules": ["whatsapp", "nonsense"]})
    ok(r.status_code == 201 and r.json()["modules"] == ["whatsapp"] and r.json()["all_modules"] is False, "created with WhatsApp only (unknown key ignored)", r.text)
    wa_org = r.json()["id"]
    t = c.post("/api/auth/login", json={"email": "wa@shop.in", "password": "Shop@12345"}).json()
    W = {"Authorization": "Bearer " + t["access_token"]}
    ok(t["user"]["org"]["enabled_modules"] == ["whatsapp"], "login tells the app which modules are on")
    ok(c.get("/api/auth/me", headers=W).json()["org"]["enabled_modules"] == ["whatsapp"], "/me has the modules too")

    r = c.get("/api/leads", headers=W)
    ok(r.status_code == 403 and r.json()["detail"]["code"] == "module_off" and "Leads" in r.json()["detail"]["message"], "leads blocked", r.text)
    for path in ("/api/queue", "/api/calls", "/api/reports/daily", "/api/invoices", "/api/email/templates", "/api/hiring/jobs", "/api/hr/attendance/me",
                 "/api/accounts/items", "/api/planning/forecast", "/api/tasks"):
        ok(c.get(path, headers=W).status_code == 403, f"{path} blocked")
    ok(c.post("/api/leads", headers=W, json={"name": "x"}).status_code == 403, "can't add a lead either")
    for path in ("/api/whatsapp/conversations", "/api/ai-support/overview", "/api/whatsapp/contacts"):
        ok(c.get(path, headers=W).status_code == 200, f"{path} works")
    for path in ("/api/dashboard", "/api/users", "/api/hr/employees", "/api/tickets", "/api/auth/me"):
        ok(c.get(path, headers=W).status_code == 200, f"always-on {path} works")

    # ---- switch to calling + coach: leads comes with it
    r = c.patch(f"/api/owner/orgs/{wa_org}", headers=O, json={"modules": ["calling"]})
    ok(r.json()["modules"] == ["leads", "calling"], "AI Calling switches Leads on too", r.json()["modules"])
    lead = c.post("/api/leads", headers=W, json={"name": "Ravi", "phone": "9840011111"})
    ok(lead.status_code == 201, "leads now work", lead.text)
    lid = lead.json()["id"]
    for path in ("/api/queue", f"/api/leads/{lid}/calls", "/api/calls", "/api/reports/lost-deals"):
        ok(c.get(path, headers=W).status_code == 200, f"{path} works with calling on")
    ok(c.get("/api/whatsapp/conversations", headers=W).status_code == 403, "WhatsApp now blocked")
    ok(c.get("/api/reports/daily", headers=W).status_code == 403, "daily report is Reports, still blocked")

    # ---- leads only: the calling parts of a lead are blocked, the lead itself works
    c.patch(f"/api/owner/orgs/{wa_org}", headers=O, json={"modules": ["leads"]})
    ok(c.get(f"/api/leads/{lid}", headers=W).status_code == 200 and c.get(f"/api/leads/{lid}/activities", headers=W).status_code == 200, "lead page data works")
    ok(c.get(f"/api/leads/{lid}/calls", headers=W).status_code == 403 and c.get("/api/queue", headers=W).status_code == 403, "call recordings and queue blocked")
    ok(c.post(f"/api/leads/{lid}/live/coach", headers=W, json={}).status_code == 403, "live coach blocked")

    # ---- everything back: stored as "all", data kept
    r = c.patch(f"/api/owner/orgs/{wa_org}", headers=O, json={"modules": KEYS})
    ok(r.json()["all_modules"] is True and r.json()["modules"] == KEYS, "ticking every module = all (new modules included later)")
    ok(c.get(f"/api/leads/{lid}", headers=W).json()["name"] == "Ravi", "data is still there after switching back on")
    c.patch(f"/api/owner/orgs/{wa_org}", headers=O, json={"modules": []})
    ok(c.get("/api/owner/orgs/" + str(wa_org), headers=O).json()["modules"] == [], "everything can be switched off")
    ok(c.get("/api/dashboard", headers=W).status_code == 200 and c.get("/api/leads", headers=W).status_code == 403, "only the always-on parts remain")
    r = c.patch(f"/api/owner/orgs/{wa_org}", headers=O, json={"modules": None})
    ok(r.json()["all_modules"] is True, "null gives everything back")

    # ---- old / self sign-up companies keep everything
    s = c.post("/api/auth/signup", json={"org_name": "Old Co", "name": "A", "email": "a@old.in", "password": "Old@12345"}).json()
    ok(s["user"]["org"]["enabled_modules"] == KEYS, "a self sign-up company has every module")
    ok(c.get("/api/owner/orgs", headers=O).json()[0]["all_modules"] in (True, False), "company list shows modules")
    r = c.post("/api/owner/orgs", headers=O, json={"name": "Full Co", "admin_name": "F", "admin_email": "f@full.in", "admin_password": "Full@12345"})
    ok(r.json()["all_modules"] is True, "creating without choosing = everything")

print("\nAll module access tests passed.")
