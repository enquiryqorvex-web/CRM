"""Admin deletes a user: work moves to someone else, history keeps the name, login is closed, email is free. Safe: temp DB.

    cd backend
    python -m tests.test_delete_user
"""

import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:300]}"))
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    A = {"Authorization": "Bearer " + r.json()["access_token"]}
    me = r.json()["user"]["id"]

    def add(name, email, role="rep"):
        u = c.post("/api/users", headers=A, json={"name": name, "email": email, "password": "Pass@1234", "role": role}).json()
        t = c.post("/api/auth/login", json={"email": email, "password": "Pass@1234"}).json()["access_token"]
        return u["id"], {"Authorization": "Bearer " + t}

    MID, M = add("Mani", "mani@sky.in", "manager")
    R1, P1 = add("Ravi", "ravi@sky.in")
    R2, P2 = add("Kavi", "kavi@sky.in")

    l1 = c.post("/api/leads", headers=P1, json={"name": "Suresh", "phone": "9840011111"}).json()
    l2 = c.post("/api/leads", headers=P1, json={"name": "Meena", "phone": "9840022222"}).json()
    c.post(f"/api/leads/{l1['id']}/activities", headers=P1, json={"type": "call", "outcome": "connected", "content": "first call"})
    due = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    t_open = c.post("/api/tasks", headers=P1, json={"title": "call back", "due_at": due, "lead_id": l1["id"]}).json()
    t_done = c.post("/api/tasks", headers=P1, json={"title": "done one", "due_at": due}).json()
    c.patch(f"/api/tasks/{t_done['id']}", headers=P1, json={"done": True})
    integ = c.post("/api/integrations", headers=A, json={"provider": "justdial", "assign_mode": "round_robin", "assign_user_ids": [R1]}).json()
    c.patch(f"/api/hr/employees/{R2}", headers=A, json={"reports_to_id": R1})

    # ---- who can delete
    ok(c.get(f"/api/hr/employees/{R1}/workload", headers=M).status_code == 403, "a manager cannot see the delete screen")
    ok(c.delete(f"/api/hr/employees/{R1}", headers=M, params={"transfer_to": R2}).status_code == 403, "a manager cannot delete a user")
    ok(c.delete(f"/api/hr/employees/{R2}", headers=P1).status_code == 403, "a rep cannot delete a user")
    ok(c.delete(f"/api/hr/employees/{me}", headers=A).status_code == 422, "an admin cannot delete themselves")

    w = c.get(f"/api/hr/employees/{R1}/workload", headers=A).json()
    ok(w["leads"] == 2 and w["open_tasks"] == 1 and w["integrations"] == 0, "workload counts leads and open tasks", w)
    r = c.delete(f"/api/hr/employees/{R1}", headers=A)
    ok(r.status_code == 422 and "takes over" in r.text, "must pick who takes over when work is left", r.text)
    ok(c.delete(f"/api/hr/employees/{R1}", headers=A, params={"transfer_to": R1}).status_code == 422, "cannot hand work to the same person")
    c.patch(f"/api/hr/employees/{MID}", headers=A, json={"is_active": False})
    ok(c.delete(f"/api/hr/employees/{R1}", headers=A, params={"transfer_to": MID}).status_code == 422, "cannot hand work to an inactive person")
    c.patch(f"/api/hr/employees/{MID}", headers=A, json={"is_active": True})

    # ---- delete Ravi, work goes to Kavi
    r = c.delete(f"/api/hr/employees/{R1}", headers=A, params={"transfer_to": R2})
    ok(r.status_code == 200 and r.json()["moved_to"] == "Kavi", "Ravi deleted, work moved to Kavi", r.text)
    for lid in (l1["id"], l2["id"]):
        ok(c.get(f"/api/leads/{lid}", headers=A).json()["owner_id"] == R2, f"lead {lid} now belongs to Kavi")
    kavi_tasks = [t["id"] for t in c.get("/api/tasks", headers=P2, params={"scope": "open"}).json()]
    ok(t_open["id"] in kavi_tasks, "open task moved to Kavi")
    acts = c.get(f"/api/leads/{l1['id']}/activities", headers=A).json()
    ok(any(a.get("user_name") == "Ravi" and a["type"] == "call" for a in acts), "old call still shows Ravi's name")
    ok(R2 in c.get(f"/api/integrations/{integ['id']}", headers=A).json()["assign_user_ids"], "Kavi takes Ravi's place in the JustDial rotation")

    ok(all(u["id"] != R1 for u in c.get("/api/users", headers=A).json()), "Ravi gone from the user list (owner dropdowns)")
    ok(all(e["id"] != R1 for e in c.get("/api/hr/employees", headers=A).json()), "Ravi gone from People")
    kavi = next(e for e in c.get("/api/hr/employees", headers=A).json() if e["id"] == R2)
    ok(kavi.get("reports_to_id") in (None, R2) or kavi.get("reports_to_id") != R1, "nobody reports to a deleted user", kavi.get("reports_to_id"))
    ok(c.post("/api/auth/login", json={"email": "ravi@sky.in", "password": "Pass@1234"}).status_code == 401, "Ravi cannot log in")
    ok(c.get("/api/leads", headers=P1).status_code == 401, "Ravi's open session stops working")
    ok(c.delete(f"/api/hr/employees/{R1}", headers=A, params={"transfer_to": R2}).status_code == 404, "deleting again: not found")
    ok(c.patch(f"/api/hr/employees/{R1}", headers=A, json={"is_active": True}).status_code == 404, "a deleted user cannot be switched back on")

    r = c.post("/api/users", headers=A, json={"name": "Ravi New", "email": "ravi@sky.in", "password": "Pass@1234"})
    ok(r.status_code == 201, "the email can be used for a new account", r.text)

    # ---- someone with no work: no taker needed
    X, _ = add("Temp", "temp@sky.in")
    ok(c.delete(f"/api/hr/employees/{X}", headers=A).status_code == 200, "a user with no work is deleted without a taker")

print("\nAll delete-user tests passed.")
