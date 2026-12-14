"""Tests for Lead Research, Sales Copilot, Lost Deal AI and Daily Report. Safe: temp DB, fake LLM.

    cd backend
    python -m tests.test_ai_features
"""

import os
import sys
import tempfile
from datetime import date, timedelta

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

import app.ai.service as service  # noqa: E402
from app.main import app  # noqa: E402

FAKE = {
    "LeadBrief": dict(snapshot="Warm buyer.", priority="warm", priority_reason="Engaged recently.", fit_score=130,
                      customer_needs=["3 BHK"], buying_signals=["Asked for site visit"], risks=["Price"],
                      recommended_pitch="Lead with value.", questions_to_ask=["When do you plan to move?"],
                      next_best_action="Call tomorrow", company={"name": "X", "industry": "IT", "what_they_do": "Y", "services": [], "size_hint": None, "location_hint": None}),
    "CopilotAnswer": dict(what_customer_means="Worried about price.",
                          responses=[{"style": "question", "script": "q", "script_english": "q"},
                                     {"style": "empathise", "script": "e", "script_english": "e"},
                                     {"style": "value", "script": "v", "script_english": "v"}],
                          follow_up_question="What budget works?", avoid=["a", "b", "c", "d"], next_step="Share breakup"),
    "LostDealInsights": dict(headline="Price is the top reason.", key_findings=["k1", "k2", "k3"],
                             root_causes=[{"cause": "c", "evidence": "e"}, {"cause": "c2", "evidence": "e2"}],
                             actions=[{"action": "a", "owner": "manager", "impact": "high"}] * 3, win_back_tip="Call back."),
    "DailySummary": dict(headline="Good day.", highlights=["h1", "h2"], concerns=[], shoutout="Priya", tomorrow_focus=["f1", "f2"]),
}
prompts: list[str] = []


class FakeLLM:
    name, model = "fake", "fake-1"

    def generate_structured(self, *, system, prompt, schema):
        prompts.append(prompt)
        return schema.model_validate(FAKE[schema.__name__])


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    def tok(e):
        return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": e, "password": "Qorvex@123"}).json()["access_token"]}

    P, K, M = tok("priya@qorvex.demo"), tok("karthik@qorvex.demo"), tok("manager@qorvex.demo")
    plead = c.get("/api/leads?stage=interested&page_size=1", headers=P).json()["items"][0]
    klead = c.get("/api/leads?page_size=1", headers=K).json()["items"][0]

    # ---- AI not configured -> clear 503
    r = c.post("/api/copilot", headers=P, json={"message": "Price too high"})
    ok(r.status_code == 503 and "GEMINI_API_KEY" in r.json()["detail"], "no key -> 503 with setup hint")
    service.get_llm = lambda: FakeLLM()

    # ---- Data health
    h = c.get("/api/research/health", headers=M).json()
    ok(h["total_leads"] == 180 and 0 <= h["avg_completeness"] <= 100, "health totals")
    hp = c.get("/api/research/health", headers=P).json()
    ok(hp["total_leads"] < h["total_leads"], "rep health is scoped to own leads")
    a = c.post("/api/leads", headers=M, json={"name": "Dup Test", "email": "dup.test@acme.in", "city": "Chennai", "owner_id": plead["owner_id"]}).json()
    b = c.post("/api/leads", headers=M, json={"name": "Dup Test", "email": "DUP.TEST@acme.in", "phone": "9000011111", "city": "Chennai", "budget": "50 L",
                                                     "override_reason": "test: let a duplicate in for Lead Cleanup"}).json()
    c.post(f"/api/leads/{b['id']}/activities", headers=M, json={"type": "note", "content": "note on duplicate"})
    h = c.get("/api/research/health", headers=M).json()
    grp = [g for g in h["duplicates"]["groups"] if {x["id"] for x in g["leads"]} >= {a["id"], b["id"]}]
    ok(len(grp) == 1 and "Same email" in grp[0]["reason"] and "Same name & city" in grp[0]["reason"], f"duplicate detected ({grp[0]['reason'] if grp else '-'})")
    ok(c.post("/api/research/merge", headers=P, json={"primary_id": a["id"], "duplicate_ids": [b["id"]]}).status_code == 403, "rep cannot merge")
    ok(c.post("/api/research/merge", headers=M, json={"primary_id": a["id"], "duplicate_ids": [a["id"]]}).status_code == 422, "self-merge rejected")
    r = c.post("/api/research/merge", headers=M, json={"primary_id": a["id"], "duplicate_ids": [b["id"]]})
    ok(r.status_code == 200 and r.json()["phone"] == "+919000011111" and r.json()["budget"] == "50 L", "merge fills gaps on primary")
    ok(c.get(f"/api/leads/{b['id']}", headers=M).status_code == 404, "duplicate deleted")
    acts = c.get(f"/api/leads/{a['id']}/activities", headers=M).json()
    ok(any("note on duplicate" in (x["content"] or "") for x in acts) and any("Merged duplicate" in (x["content"] or "") for x in acts), "activities moved + merge logged")

    # ---- Lead brief
    ok(c.get(f"/api/leads/{plead['id']}/brief", headers=P).json()["brief"] is None, "no brief yet")
    r = c.post(f"/api/leads/{plead['id']}/brief", headers=P, json={})
    br = r.json()["brief"]["content"]
    ok(r.status_code == 200 and br["fit_score"] == 100 and br["company"] is None, "brief saved, score clamped, no company without website")
    ok("<data>" in prompts[-1] and plead["name"] in prompts[-1] and "Recent activity" in prompts[-1], "brief prompt has lead data")
    ok(c.get(f"/api/leads/{plead['id']}/brief", headers=P).json()["brief"]["content"]["snapshot"] == "Warm buyer.", "brief retrievable")
    for bad in ("http://localhost:8000", "http://localhost", "127.0.0.1", "http://169.254.169.254/latest", "http://10.0.0.5", "ftp://example.com", "file:///etc/passwd"):
        r = c.post(f"/api/leads/{plead['id']}/brief", headers=P, json={"website": bad})
        ok(r.status_code == 422, f"website blocked: {bad} -> {r.json()['detail'][:50]}")
    ok(c.post(f"/api/leads/{klead['id']}/brief", headers=P, json={}).status_code == 404, "rep cannot brief other rep's lead")

    # ---- Copilot
    r = c.post("/api/copilot", headers=P, json={"message": "Price romba adhigam", "lead_id": plead["id"], "language": "tanglish"})
    j = r.json()
    ok(r.status_code == 200 and [x["style"] for x in j["responses"]] == ["empathise", "value", "question"] and len(j["avoid"]) == 3, "copilot ordered + trimmed")
    ok("Tanglish" in prompts[-1] and "Price romba adhigam" in prompts[-1], "copilot prompt has language + message")
    ok(c.post("/api/copilot", headers=P, json={"message": "Too costly", "lead_id": klead["id"]}).status_code == 404, "copilot respects lead access")
    ok(c.post("/api/copilot", headers=P, json={"message": "x"}).status_code == 422, "too-short message rejected")
    ok(c.post("/api/copilot", headers=P, json={"message": "hi", "language": "french"}).status_code == 422, "invalid language rejected")

    # ---- Lost deals
    L = c.get("/api/reports/lost-deals?days=365", headers=M).json()
    ok(L["lost_count"] > 0 and sum(x["count"] for x in L["by_reason"]) == L["lost_count"], f"lost count consistent ({L['lost_count']})")
    ok(sum(x["count"] for x in L["by_stage"]) == L["lost_count"] and sum(x["count"] for x in L["by_owner"]) == L["lost_count"], "stage/owner breakdowns add up")
    ok(abs(sum(x["value"] for x in L["by_reason"]) - L["lost_value"]) < 1, "lost value adds up")
    ok(len(L["trend"]) == 6 and all("month" in t for t in L["trend"]), "6-month trend")
    Lp = c.get("/api/reports/lost-deals?days=365", headers=P).json()
    ok(Lp["lost_count"] <= L["lost_count"] and Lp["by_owner"] == [], "rep lost-deals scoped, no owner breakdown")
    r = c.post("/api/reports/lost-deals/insights?days=365", headers=M)
    ok(r.status_code == 200 and r.json()["content"]["headline"], "lost insights generated")
    ok("+91" not in prompts[-1] and "winback" not in prompts[-1], "no phone numbers / win-back list sent to AI")
    ok(c.get("/api/reports/lost-deals?days=365", headers=M).json()["insights"]["content"]["headline"] == "Price is the top reason.", "insights saved for period")
    ok(c.get("/api/reports/lost-deals?days=1", headers=M).status_code == 422, "days validated")

    # ---- Daily report
    D = c.get("/api/reports/daily", headers=M).json()
    ok(D["is_today"] and D["scope"] == "team" and len(D["people"]) == 4, "team daily report for today (4 reps)")
    ok(D["total"]["calls"] == sum(p["calls"] for p in D["people"]) and D["total"]["calls"] > 0, f"totals add up ({D['total']['calls']} calls)")
    ok(all(p["connected"] <= p["calls"] for p in D["people"]), "connected <= calls")
    Dp = c.get(f"/api/reports/daily?user_id={D['people'][0]['user_id']}", headers=P).json()
    ok(Dp["scope"].startswith("u") and len(Dp["people"]) == 1 and Dp["people"][0]["name"] == "Priya Raman", "rep forced to own report")
    tomorrow = (date.today() + timedelta(days=2)).isoformat()
    ok(c.get(f"/api/reports/daily?date={tomorrow}", headers=M).status_code == 422, "future date rejected")
    ok(c.post("/api/reports/daily/summary?date=2020-01-01", headers=M).status_code == 422, "empty day -> 422")
    r = c.post("/api/reports/daily/summary", headers=P)
    ok(r.status_code == 200 and r.json()["content"]["shoutout"] is None, "rep summary has no shoutout")
    r = c.post("/api/reports/daily/summary", headers=M)
    ok(r.status_code == 200 and r.json()["content"]["shoutout"] == "Priya", "team summary saved")
    ok(c.get("/api/reports/daily", headers=M).json()["summary"]["content"]["headline"] == "Good day.", "summary retrievable")

print("ALL AI FEATURE TESTS PASSED")
