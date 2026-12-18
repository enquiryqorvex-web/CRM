"""Tests for sign-up, the owner portal (companies, wallet, users) and token separation. Safe: temp DB.

    cd backend
    python -m tests.test_owner
"""

import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["INITIAL_OWNER_EMAIL"] = ""  # don't pick up a dev owner login from backend/.env

from fastapi.testclient import TestClient  # noqa: E402

from app.core.database import SessionLocal  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models import PlatformOwner  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    with SessionLocal() as db:
        db.add(PlatformOwner(name="Boss", email="boss@qorvex.in", password_hash=hash_password("Owner@12345")))
        db.commit()

    # ---- self sign-up
    r = c.post("/api/auth/signup", json={"org_name": "Acme Realty", "industry": "Real Estate", "name": "Anu", "email": "Anu@Acme.in", "password": "short"})
    ok(r.status_code == 422, "weak password rejected")
    r = c.post("/api/auth/signup", json={"org_name": "Acme Realty", "industry": "Real Estate", "name": "Anu", "email": "Anu@Acme.in", "password": "Acme@12345"})
    ok(r.status_code == 201 and r.json()["user"]["role"] == "admin" and r.json()["user"]["org"]["name"] == "Acme Realty", "signup creates company + admin")
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    ok(c.get("/api/auth/me", headers=U).json()["email"] == "anu@acme.in", "signup token works, email lower-cased")
    ok(c.post("/api/auth/signup", json={"org_name": "X Co", "name": "Y", "email": "anu@acme.in", "password": "Acme@12345"}).status_code == 409, "duplicate email -> 409")
    ok(c.get("/api/leads", headers=U).json()["total"] == 0, "new company starts empty")

    # ---- owner login + token separation
    ok(c.post("/api/owner/login", json={"email": "boss@qorvex.in", "password": "wrong-pass"}).status_code == 401, "owner wrong password -> 401")
    r = c.post("/api/owner/login", json={"email": "BOSS@qorvex.in", "password": "Owner@12345"})
    ok(r.status_code == 200, "owner login")
    O = {"Authorization": "Bearer " + r.json()["access_token"]}
    ok(c.get("/api/owner/orgs", headers=U).status_code == 401, "CRM user token can't open owner portal")
    ok(c.get("/api/auth/me", headers=O).status_code == 401, "owner token can't act inside a CRM")
    ok(c.get("/api/owner/orgs").status_code == 401, "no token -> 401")

    # ---- companies
    acme = c.get("/api/owner/orgs", headers=O).json()[0]
    ok(acme["name"] == "Acme Realty" and acme["signup_source"] == "self" and acme["users"] == 1 and acme["admin_email"] == "anu@acme.in", "self sign-up visible to owner")
    r = c.post("/api/owner/orgs", headers=O, json={"name": "Beta Insurance", "industry": "Insurance", "opening_credits": 500,
                                                   "admin_name": "Bala", "admin_email": "bala@beta.in", "admin_password": "Beta@12345"})
    ok(r.status_code == 201 and r.json()["wallet_balance"] == 500 and r.json()["signup_source"] == "owner", "owner creates company with opening credits")
    beta = r.json()
    ok(c.post("/api/owner/orgs", headers=O, json={"name": "Dup", "admin_name": "D", "admin_email": "bala@beta.in", "admin_password": "Beta@12345"}).status_code == 409, "company admin email must be unique")
    B = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "bala@beta.in", "password": "Beta@12345"}).json()["access_token"]}
    ok(c.get("/api/auth/me", headers=B).json()["org"]["wallet_balance"] == 500, "company admin sees wallet balance")
    s = c.get("/api/owner/stats", headers=O).json()
    ok(s["companies"] == 2 and s["users"] == 2 and s["wallet_total"] == 500, "owner stats")
    ok(len(c.get("/api/owner/orgs?q=beta", headers=O).json()) == 1, "search companies")

    # ---- wallet
    ok(c.post(f"/api/owner/orgs/{beta['id']}/wallet", headers=O, json={"amount": -600, "reason": "Too much"}).status_code == 422, "can't go below zero")
    ok(c.post(f"/api/owner/orgs/{beta['id']}/wallet", headers=O, json={"amount": 0, "reason": "Nothing"}).status_code == 422, "zero amount rejected")
    r = c.post(f"/api/owner/orgs/{beta['id']}/wallet", headers=O, json={"amount": -125.5, "reason": "AI usage Nov"})
    ok(r.status_code == 201 and r.json()["balance_after"] == 374.5 and r.json()["owner_name"] == "Boss", "debit recorded")
    c.post(f"/api/owner/orgs/{beta['id']}/wallet", headers=O, json={"amount": 1000, "reason": "Top-up"})
    h = c.get(f"/api/owner/orgs/{beta['id']}/wallet", headers=O).json()
    ok([t["amount"] for t in h] == [1000, -125.5, 500] and h[0]["balance_after"] == 1374.5, "wallet history newest first, balances chain")

    # ---- users in a company
    r = c.post(f"/api/owner/orgs/{beta['id']}/users", headers=O, json={"name": "Ravi", "email": "ravi@beta.in", "role": "rep", "password": "Ravi@12345"})
    ok(r.status_code == 201 and r.json()["role"] == "rep", "owner creates user in company")
    ravi = r.json()
    ok(any(u["email"] == "ravi@beta.in" for u in c.get("/api/users", headers=B).json()), "new user visible in company's Team")
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "ravi@beta.in", "password": "Ravi@12345"}).json()["access_token"]}
    c.patch(f"/api/owner/orgs/{beta['id']}/users/{ravi['id']}", headers=O, json={"password": "NewPass@123"})
    ok(c.post("/api/auth/login", json={"email": "ravi@beta.in", "password": "NewPass@123"}).status_code == 200, "owner resets a user's password")
    c.patch(f"/api/owner/orgs/{beta['id']}/users/{ravi['id']}", headers=O, json={"is_active": False})
    ok(c.get("/api/auth/me", headers=R).status_code == 401, "deactivated user is logged out")
    ok(c.patch(f"/api/owner/orgs/{acme['id']}/users/{ravi['id']}", headers=O, json={"is_active": True}).status_code == 404, "user must belong to that company")
    bala_id = c.get("/api/auth/me", headers=B).json()["id"]
    ok(c.patch(f"/api/owner/orgs/{beta['id']}/users/{bala_id}", headers=O, json={"role": "rep"}).status_code == 422, "can't remove the last admin")

    # ---- suspend a company
    c.patch(f"/api/owner/orgs/{beta['id']}", headers=O, json={"is_active": False})
    ok(c.get("/api/auth/me", headers=B).status_code == 401, "suspended company: existing session cut off")
    r = c.post("/api/auth/login", json={"email": "bala@beta.in", "password": "Beta@12345"})
    ok(r.status_code == 403 and "suspended" in r.json()["detail"], "suspended company can't log in")
    ok(c.get("/api/auth/me", headers=U).status_code == 200, "other companies unaffected")
    c.patch(f"/api/owner/orgs/{beta['id']}", headers=O, json={"is_active": True, "name": "Beta Insurance Pvt Ltd"})
    ok(c.post("/api/auth/login", json={"email": "bala@beta.in", "password": "Beta@12345"}).status_code == 200, "re-activated company can log in")
    ok(c.get(f"/api/owner/orgs/{beta['id']}", headers=O).json()["name"] == "Beta Insurance Pvt Ltd", "company renamed")

    # ---- owner accounts
    ok(len(c.get("/api/owner/owners", headers=O).json()) == 1, "list owners")
    r = c.post("/api/owner/owners", headers=O, json={"name": "Second", "email": "Two@Qorvex.in", "password": "Second@123"})
    ok(r.status_code == 201 and r.json()["email"] == "two@qorvex.in", "create another owner")
    two = r.json()
    ok(c.post("/api/owner/owners", headers=O, json={"name": "X", "email": "two@qorvex.in", "password": "Second@123"}).status_code == 409, "duplicate owner email -> 409")
    T = {"Authorization": "Bearer " + c.post("/api/owner/login", json={"email": "two@qorvex.in", "password": "Second@123"}).json()["access_token"]}
    c.patch(f"/api/owner/owners/{two['id']}", headers=O, json={"password": "Reset@1234", "email": "owner2@qorvex.in"})
    ok(c.post("/api/owner/login", json={"email": "owner2@qorvex.in", "password": "Reset@1234"}).status_code == 200, "reset another owner's password + email")
    me_id = c.get("/api/owner/me", headers=O).json()["id"]
    ok(c.patch(f"/api/owner/owners/{me_id}", headers=O, json={"is_active": False}).status_code == 422, "can't deactivate yourself")
    c.patch(f"/api/owner/owners/{two['id']}", headers=O, json={"is_active": False})
    ok(c.get("/api/owner/orgs", headers=T).status_code == 401, "deactivated owner is cut off")
    ok(c.post("/api/owner/me/password", headers=O, json={"current_password": "nope", "new_password": "Changed@123"}).status_code == 422, "wrong current password rejected")
    ok(c.post("/api/owner/me/password", headers=O, json={"current_password": "Owner@12345", "new_password": "Changed@123"}).status_code == 204, "change own password")
    ok(c.post("/api/owner/login", json={"email": "boss@qorvex.in", "password": "Changed@123"}).status_code == 200, "login with new password")
    ok(c.patch(f"/api/owner/owners/{me_id}", headers=U, json={"password": "Hacked@123"}).status_code == 401, "CRM user can't touch owner accounts")

print("ALL OWNER PORTAL TESTS PASSED")
