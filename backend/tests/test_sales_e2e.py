"""End-to-end walk through the whole sales side, as a real team would use it. Safe: temp DB.

Admin sets up the team, leads come in (by hand, Excel import, JustDial capture), reps work them (calls, notes,
stages, follow-ups, tasks), the manager uses bulk actions, recovery, reports, forecast, health, SLA and silent leads.
Every page's API is also opened as a rep and as a manager to catch crashes and data leaks between reps.

    cd backend
    python -m tests.test_sales_e2e
"""

import io
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import Workbook  # noqa: E402

from app.main import app  # noqa: E402

FAILS: list[str] = []


def ok(cond, msg, detail=None):
    print(("PASS " if cond else "FAIL ") + msg + ("" if cond or detail is None else f"  -> {str(detail)[:400]}"))
    if not cond:
        FAILS.append(msg)


def xlsx(rows) -> bytes:
    wb = Workbook()
    for r in rows:
        wb.active.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def iso(dt: datetime) -> str:
    return dt.isoformat()


NOW = datetime.now(timezone.utc)

with TestClient(app, raise_server_exceptions=False) as c:
    # ------------------------------------------------------------------ 1. team setup
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu Admin", "email": "anu@sky.in", "password": "Sky@12345"})
    ok(r.status_code == 201, "admin signs up a new company", r.text)
    A = {"Authorization": "Bearer " + r.json()["access_token"]}

    def add_user(name, email, role):
        r = c.post("/api/users", headers=A, json={"name": name, "email": email, "password": "Pass@1234", "role": role, "phone": "+919800000000"})
        ok(r.status_code == 201, f"admin adds {role} {name}", r.text)
        t = c.post("/api/auth/login", json={"email": email, "password": "Pass@1234"})
        ok(t.status_code == 200, f"{name} can log in", t.text)
        return r.json()["id"], {"Authorization": "Bearer " + t.json()["access_token"]}

    MID, M = add_user("Mani Manager", "mani@sky.in", "manager")
    R1, P1 = add_user("Ravi Rep", "ravi@sky.in", "rep")
    R2, P2 = add_user("Kavi Rep", "kavi@sky.in", "rep")
    ok(c.post("/api/users", headers=P1, json={"name": "X", "email": "x@sky.in", "password": "Pass@1234"}).status_code == 403, "a rep cannot add users")
    ok(c.post("/api/users", headers=M, json={"name": "X", "email": "x2@sky.in", "password": "Pass@1234", "role": "admin"}).status_code == 403,
       "a manager cannot create an admin")

    # ------------------------------------------------------------------ 2. leads by hand
    def new_lead(h, **kw):
        return c.post("/api/leads", headers=h, json=kw)

    r = new_lead(A, name="Suresh Kumar", phone="98400 11111", email="suresh@gmail.com", city="Chennai", source="Website",
                 deal_value=4500000, requirement="3 BHK flat", budget="45L", owner_id=R1)
    ok(r.status_code == 201, "admin adds a lead for Ravi", r.text)
    L1 = r.json()
    ok(L1.get("phone") == "+919840011111", "phone saved in +91 format", L1.get("phone"))
    ok(L1.get("owner_id") == R1 and L1.get("stage") == "new", "owner Ravi, stage New")

    r = new_lead(P1, name="Meena", phone="9840022222", source="Walk-in")
    ok(r.status_code == 201 and r.json().get("owner_id") == R1, "a rep's own lead is assigned to that rep", r.text)
    L2 = r.json()
    r = new_lead(P2, name="Kannan", phone="9840033333", source="Referral", deal_value=2000000)
    ok(r.status_code == 201 and r.json().get("owner_id") == R2, "Kavi adds his own lead", r.text)
    L3 = r.json()

    ok(new_lead(A, name="No phone or email").status_code in (201, 422), "lead with only a name is handled (no crash)")
    ok(new_lead(A, name="").status_code == 422, "empty name is refused")
    ok(new_lead(A, name="Bad mail", email="not-an-email").status_code == 422, "invalid email is refused")

    # duplicates
    r = new_lead(P2, name="Suresh again", phone="+91 98400-11111")
    ok(r.status_code == 409 and r.json()["detail"].get("code") == "duplicate", "same phone again: blocked as duplicate", r.text)
    dup = r.json()["detail"] if r.status_code == 409 else {}
    ok(dup.get("can_override") is False, "a rep cannot override a duplicate")
    r = new_lead(M, name="Suresh again", phone="9840011111", override_reason="Different person, same family phone")
    ok(r.status_code == 201, "a manager can override a duplicate with a reason", r.text)
    LDUP = r.json() if r.status_code == 201 else None
    ok(c.get("/api/duplicates", headers=M).status_code == 200 and c.get("/api/duplicates/stats", headers=M).status_code == 200, "duplicate log and stats open")

    # ------------------------------------------------------------------ 3. Excel import
    sheet = xlsx([
        ["Name", "Mobile", "Email", "City", "Source", "Requirement", "Budget"],
        ["Arjun", "9840044444", "arjun@x.com", "Coimbatore", "Facebook", "2 BHK", "30L"],
        ["Lakshmi", "9840055555", "", "Madurai", "Facebook", "Villa", "1Cr"],
        ["Bad Row", "12", "", "", "", "", ""],
        ["Meena dup", "9840022222", "", "", "", "", ""],
        ["Vimal", "9840066666", "", "Trichy", "Google", "Plot", "20L"],
    ])
    r = c.post("/api/leads/import", headers=M, files={"file": ("leads.xlsx", sheet)}, params={"assign": "round_robin"})
    ok(r.status_code == 200, "manager imports an Excel sheet", r.text)
    imp = r.json() if r.status_code == 200 else {}
    print("     import result:", {k: v for k, v in imp.items() if not isinstance(v, list)})
    ok(imp.get("created") == 3, "3 good rows imported (bad number and duplicate skipped)", imp)
    ok(c.get("/api/leads/import/template", headers=M).status_code == 200, "sample Excel downloads")

    # ------------------------------------------------------------------ 4. JustDial capture
    r = c.post("/api/integrations", headers=A, json={"provider": "justdial", "assign_mode": "round_robin", "assign_user_ids": [R1, R2]})
    ok(r.status_code in (200, 201), "admin connects JustDial", r.text)
    if r.status_code in (200, 201):
        url = r.json()["capture_path"]
        cr = c.get(url, params={"leadid": "JD9", "name": "Priya JD", "mobile": "9840077777", "category": "Flat", "city": "Chennai"})
        ok(cr.status_code == 200 and cr.json().get("status") == "created", "a JustDial lead arrives by itself", cr.text)

    # ------------------------------------------------------------------ 5. who sees what
    def leads(h, **p):
        r = c.get("/api/leads", headers=h, params={"page_size": 100, **p})
        return r.json() if r.status_code == 200 else {"items": [], "total": -1, "_err": r.text}

    all_m = leads(M)
    ok(all_m["total"] >= 9, f"manager sees every lead ({all_m['total']})", all_m.get("_err"))
    mine1 = leads(P1)
    ok(mine1["total"] >= 2 and all(x["owner_id"] == R1 for x in mine1["items"]), f"Ravi sees only his leads ({mine1['total']})")
    ok(c.get(f"/api/leads/{L3['id']}", headers=P1).status_code in (403, 404), "Ravi cannot open Kavi's lead")
    ok(c.patch(f"/api/leads/{L3['id']}", headers=P1, json={"name": "hack"}).status_code in (403, 404), "Ravi cannot edit Kavi's lead")
    ok(c.post(f"/api/leads/{L3['id']}/activities", headers=P1, json={"type": "note", "content": "x"}).status_code in (403, 404), "Ravi cannot log on Kavi's lead")

    ok(any(x["id"] == L1["id"] for x in leads(M, q="suresh")["items"]), "search by name")
    ok(any(x["id"] == L1["id"] for x in leads(M, q="9840011111")["items"]), "search by phone")
    ok(all(x["source"] == "Facebook" for x in leads(M, source="Facebook")["items"]) and leads(M, source="Facebook")["total"] == 2, "filter by source")
    ok(leads(M, owner_id=R2)["total"] >= 1, "filter by owner")
    for s in ("score", "created", "updated", "followup", "value", "name"):
        ok(c.get("/api/leads", headers=M, params={"sort": s}).status_code == 200, f"sort by {s}")
    p1 = c.get("/api/leads", headers=M, params={"page": 1, "page_size": 3}).json()
    p2 = c.get("/api/leads", headers=M, params={"page": 2, "page_size": 3}).json()
    ok(len(p1["items"]) == 3 and not {x["id"] for x in p1["items"]} & {x["id"] for x in p2["items"]}, "paging gives different leads")
    ok(c.get("/api/leads/sources", headers=M).status_code == 200, "source list opens")

    # ------------------------------------------------------------------ 6. working a lead (the rep's day)
    lid = L1["id"]
    r = c.patch(f"/api/leads/{lid}", headers=P1, json={"temperature": "hot", "tags": ["vip", "site-visit"], "deal_value": 5000000, "custom_fields": {"BHK": "3 BHK"}})
    ok(r.status_code == 200 and r.json()["temperature"] == "hot" and "vip" in r.json()["tags"], "rep edits lead: hot, tags, value", r.text)

    fu = NOW + timedelta(days=1)
    r = c.post(f"/api/leads/{lid}/activities", headers=P1, json={"type": "call", "outcome": "connected", "duration_sec": 240,
               "content": "Liked the project, wants site visit", "new_stage": "contacted", "next_followup_at": iso(fu)})
    ok(r.status_code in (200, 201), "rep logs a connected call + stage + follow-up in one step", r.text)
    L = c.get(f"/api/leads/{lid}", headers=P1).json()
    ok(L["stage"] == "contacted", "stage moved to Contacted", L.get("stage"))
    ok(L.get("next_followup_at") and abs((datetime.fromisoformat(L["next_followup_at"].replace("Z", "+00:00")).replace(tzinfo=timezone.utc) - fu).total_seconds()) < 120,
       "follow-up date saved", L.get("next_followup_at"))
    ok(L.get("last_contacted_at") is not None, "last contacted time set", L.get("last_contacted_at"))

    for st in ("interested", "demo", "negotiation"):
        r = c.post(f"/api/leads/{lid}/activities", headers=P1, json={"type": "call", "outcome": "connected", "new_stage": st})
        ok(r.status_code in (200, 201) and c.get(f"/api/leads/{lid}", headers=P1).json()["stage"] == st, f"move to {st}", r.text)
    c.post(f"/api/leads/{lid}/activities", headers=P1, json={"type": "note", "content": "Asked for 2% discount"})
    c.post(f"/api/leads/{lid}/activities", headers=P1, json={"type": "call", "outcome": "no_answer"})
    r = c.patch(f"/api/leads/{lid}", headers=P1, json={"stage": "won"})
    ok(r.status_code == 200 and r.json()["stage"] == "won", "deal Won", r.text)
    acts = c.get(f"/api/leads/{lid}/activities", headers=P1).json()
    types = [a["type"] for a in acts]
    ok(types.count("stage_change") >= 5, f"every stage move is on the timeline ({types.count('stage_change')})", types)
    ok("note" in types and types.count("call") >= 5, "calls and notes on the timeline", types)
    ok(acts == sorted(acts, key=lambda a: a["created_at"], reverse=True) or acts == sorted(acts, key=lambda a: a["created_at"]), "timeline is in time order")

    # lost needs a reason
    r = c.patch(f"/api/leads/{L2['id']}", headers=P1, json={"stage": "lost"})
    ok(r.status_code in (400, 422), "Lost without a reason is refused", f"{r.status_code} {r.text}")
    r = c.post(f"/api/leads/{L2['id']}/activities", headers=P1, json={"type": "call", "outcome": "not_interested", "new_stage": "lost", "lost_reason": "Budget too low"})
    ok(r.status_code in (200, 201), "Lost with a reason from the call screen", r.text)
    L2x = c.get(f"/api/leads/{L2['id']}", headers=P1).json()
    ok(L2x["stage"] == "lost" and L2x.get("lost_reason") == "Budget too low", "lost reason saved", L2x)
    r = c.patch(f"/api/leads/{L2['id']}", headers=P1, json={"stage": "contacted"})
    ok(r.status_code == 200 and r.json()["stage"] == "contacted", "a lost lead can be reopened", r.text)

    r = c.post(f"/api/leads/{L3['id']}/activities", headers=P2, json={"type": "call", "outcome": "callback", "duration_sec": -5})
    ok(r.status_code == 422, "negative call duration refused")

    # ------------------------------------------------------------------ 7. tasks / follow-ups
    t1 = c.post("/api/tasks", headers=P1, json={"title": "Send brochure", "due_at": iso(NOW + timedelta(hours=2)), "lead_id": L2["id"]})
    ok(t1.status_code == 201, "rep adds a task on a lead", t1.text)
    t2 = c.post("/api/tasks", headers=P1, json={"title": "Old pending call", "due_at": iso(NOW - timedelta(days=2))})
    t3 = c.post("/api/tasks", headers=P1, json={"title": "Next week visit", "due_at": iso(NOW + timedelta(days=6))})
    ok(t2.status_code == 201 and t3.status_code == 201, "more tasks added")
    ok(c.post("/api/tasks", headers=P1, json={"title": "for Kavi", "due_at": iso(NOW), "lead_id": L3["id"]}).status_code in (403, 404),
       "rep cannot add a task on someone else's lead")
    t4 = c.post("/api/tasks", headers=M, json={"title": "Manager gives Kavi a task", "due_at": iso(NOW + timedelta(hours=1)), "assignee_id": R2})
    ok(t4.status_code == 201 and t4.json()["assignee_id"] == R2, "manager assigns a task to a rep", t4.text)

    def task_ids(h, scope):
        r = c.get("/api/tasks", headers=h, params={"scope": scope})
        return [t["id"] for t in r.json()] if r.status_code == 200 else None

    ok(t2.json()["id"] in (task_ids(P1, "overdue") or []), "overdue list has the old task")
    ok(t1.json()["id"] in (task_ids(P1, "today") or []) or t1.json()["id"] in (task_ids(P1, "upcoming") or []), "today's task is listed")
    ok(t3.json()["id"] in (task_ids(P1, "upcoming") or []), "upcoming list has next week's task")
    ok(t4.json()["id"] not in (task_ids(P1, "open") or []), "Ravi does not see Kavi's task")
    r = c.patch(f"/api/tasks/{t2.json()['id']}", headers=P1, json={"done": True})
    ok(r.status_code == 200 and r.json()["done"] and r.json()["done_at"], "task marked done", r.text)
    ok(t2.json()["id"] in (task_ids(P1, "done") or []) and t2.json()["id"] not in (task_ids(P1, "overdue") or []), "done task leaves overdue")
    ok(c.patch(f"/api/tasks/{t4.json()['id']}", headers=P1, json={"done": True}).status_code in (403, 404), "Ravi cannot close Kavi's task")
    ok(c.delete(f"/api/tasks/{t3.json()['id']}", headers=P1).status_code in (200, 204), "task deleted")

    # ------------------------------------------------------------------ 8. bulk actions + recovery bin
    ids = [x["id"] for x in leads(M, source="Facebook")["items"]]
    r = c.post("/api/leads/bulk", headers=M, json={"ids": ids, "action": "assign", "owner_id": R2})
    ok(r.status_code == 200 and all(x["owner_id"] == R2 for x in leads(M, source="Facebook")["items"]), "bulk assign to Kavi", r.text)
    r = c.post("/api/leads/bulk", headers=M, json={"ids": ids, "action": "tag", "tag": "fb-campaign"})
    ok(r.status_code == 200 and all("fb-campaign" in x["tags"] for x in leads(M, source="Facebook")["items"]), "bulk tag", r.text)
    r = c.post("/api/leads/bulk", headers=M, json={"ids": ids, "action": "stage", "stage": "contacted"})
    ok(r.status_code == 200 and all(x["stage"] == "contacted" for x in leads(M, source="Facebook")["items"]), "bulk stage", r.text)
    r = c.post("/api/leads/bulk", headers=P1, json={"ids": [L3["id"]], "action": "delete"})
    ok(r.status_code in (403, 404) or c.get(f"/api/leads/{L3['id']}", headers=M).status_code == 200, "a rep cannot bulk-delete others' leads", r.text)
    r = c.post("/api/leads/bulk", headers=M, json={"ids": ids, "action": "delete"})
    ok(r.status_code == 200 and leads(M, source="Facebook")["total"] == 0, "bulk delete", r.text)
    binr = c.get("/api/recovery/bin", headers=M)
    ok(binr.status_code == 200, "recovery bin opens", binr.text)
    print("     bin:", str(binr.json())[:200])
    r = c.post("/api/recovery/restore", headers=M, json={"ids": ids})
    ok(r.status_code == 200 and leads(M, source="Facebook")["total"] == 2, "deleted leads restored", r.text)
    ok(c.get("/api/recovery/history", headers=M).status_code == 200, "change history opens")
    if LDUP:
        ok(c.delete(f"/api/leads/{LDUP['id']}", headers=M).status_code in (200, 204), "single lead delete")

    # ------------------------------------------------------------------ 9. every sales page opens, for rep and manager
    pages = [
        ("/api/dashboard", "Dashboard"), ("/api/queue", "Today's queue"), ("/api/tasks", "Follow-ups"),
        ("/api/calls", "Call insights"), ("/api/phone-calls", "Call review"), ("/api/phone-calls/summary", "Call review counts"),
        ("/api/ai/status", "AI status"), ("/api/reports/daily", "Daily report"), ("/api/reports/lost-deals", "Lost deals"),
        ("/api/planning/forecast", "Forecast"), ("/api/planning/forecast/settings", "Forecast settings"),
        ("/api/planning/simulator/baseline", "Simulator"), ("/api/silent-leads", "Silent leads"), ("/api/silent-leads/count", "Silent count"),
        ("/api/relationship-health", "Relationship health"), ("/api/relationship-health/settings", "Health settings"),
        ("/api/sla/summary", "SLA summary"), ("/api/sla/breaches", "SLA breaches"), ("/api/sla/badge", "SLA badge"), ("/api/sla/settings", "SLA settings"),
        ("/api/research/health", "Research"), ("/api/integrations", "Integrations"), ("/api/integrations/catalog", "Integration catalog"),
        ("/api/settings/lead-fields", "Lead fields"), (f"/api/leads/{lid}/calls", "Lead calls"), (f"/api/leads/{lid}/brief", "Lead brief"),
        (f"/api/sla/lead/{lid}", "Lead SLA"), (f"/api/relationship-health/leads/{lid}", "Lead health"),
    ]
    for who, h in (("manager", M), ("rep", P1)):
        for path, name in pages:
            r = c.get(path, headers=h)
            ok(r.status_code < 500 and r.status_code != 404 or (who == "rep" and r.status_code == 403),
               f"{name} opens for {who} ({r.status_code})", r.text)

    d = c.get("/api/dashboard", headers=M)
    print("     manager dashboard keys:", list(d.json())[:25] if d.status_code == 200 else d.text[:200])
    d1 = c.get("/api/dashboard", headers=P1).json() if c.get("/api/dashboard", headers=P1).status_code == 200 else {}
    q1 = c.get("/api/queue", headers=P1)
    print("     rep queue:", str(q1.json())[:300] if q1.status_code == 200 else q1.text[:200])
    if q1.status_code == 200:
        names = str(q1.json())
        ok("Kannan" not in names, "Ravi's queue does not show Kavi's leads")

    rep_rep = c.get("/api/reports/daily", headers=M)
    print("     daily report:", str(rep_rep.json())[:300] if rep_rep.status_code == 200 else rep_rep.text[:200])
    lost = c.get("/api/reports/lost-deals", headers=M)
    print("     lost deals:", str(lost.json())[:300] if lost.status_code == 200 else lost.text[:200])
    fc = c.get("/api/planning/forecast", headers=M)
    print("     forecast:", str(fc.json())[:300] if fc.status_code == 200 else fc.text[:200])
    ok(c.post("/api/sla/run", headers=M).status_code < 500, "SLA check runs")

    # ------------------------------------------------------------------ 10. AI features without an AI key: clear message, no crash
    r = c.post(f"/api/leads/{L3['id']}/calls", headers=P2, data={"transcript": "Customer: what is the price of 2 BHK? Agent: 45 lakhs. Customer: ok I will visit Sunday.", "consent": "true"})
    ok(r.status_code < 500 or (r.status_code == 503 and "GEMINI_API_KEY" in r.text), f"call transcript upload without AI key: no crash, clear message ({r.status_code})", r.text)
    r = c.post("/api/copilot", headers=P1, json={"message": "Price is too high", "lead_id": lid})
    ok(r.status_code < 500 or (r.status_code == 503 and "GEMINI_API_KEY" in r.text), f"objection coach without AI key: no crash, clear message ({r.status_code})", r.text)
    r = c.post(f"/api/leads/{lid}/brief", headers=P1)
    ok(r.status_code < 500 or (r.status_code == 503 and "GEMINI_API_KEY" in r.text), f"lead brief without AI key: no crash, clear message ({r.status_code})", r.text)
    r = c.post("/api/reports/daily/summary", headers=M)
    ok(r.status_code < 500 or (r.status_code == 503 and "GEMINI_API_KEY" in r.text), f"daily AI summary without AI key: clear message ({r.status_code})", r.text)
    r = c.post("/api/reports/lost-deals/insights", headers=M)
    ok(r.status_code < 500 or (r.status_code == 503 and "GEMINI_API_KEY" in r.text), f"lost-deal insights without AI key: no crash, clear message ({r.status_code})", r.text)

    # ------------------------------------------------------------------ 11. a rep never sees another rep's leads in reports
    for path in ("/api/reports/daily", "/api/reports/lost-deals", "/api/dashboard", "/api/queue", "/api/planning/forecast", "/api/calls",
                 "/api/relationship-health", "/api/sla/breaches", "/api/silent-leads", "/api/planning/simulator/baseline"):
        txt = c.get(path, headers=P1).text
        ok("Kannan" not in txt and "Kavi Rep" not in txt, f"Ravi's {path} shows nothing of Kavi's")
    for path, body in (("/api/sla/settings", {}), ("/api/relationship-health/settings", {}), ("/api/planning/forecast/settings", {}),
                       ("/api/silent-leads/settings", {"days": 9})):
        ok(c.put(path, headers=P1, json=body).status_code == 403, f"a rep cannot change {path}")

    # ------------------------------------------------------------------ 12. silent leads
    sl = c.get("/api/silent-leads", headers=M)
    if sl.status_code == 200:
        print("     silent:", str(sl.json())[:200])

print()
if FAILS:
    print(f"{len(FAILS)} FAILED:")
    for f in FAILS:
        print("  -", f)
    sys.exit(1)
print("All sales end-to-end tests passed.")
