"""Tests for custom lead fields (per-business lead details). Safe: temp DB.

    cd backend
    python -m tests.test_lead_fields
"""

import io
import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import Workbook, load_workbook  # noqa: E402

from app.main import app  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


def xlsx(rows) -> bytes:
    wb = Workbook()
    for r in rows:
        wb.active.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    defs = r.json()["user"]["org"]["lead_field_defs"]
    ok([d["label"] for d in defs][:2] == ["Property Type", "BHK"], "real estate company starts with the real estate preset")

    s = c.get("/api/settings/lead-fields", headers=U).json()
    ok(s["is_custom"] is False and "Education" in s["presets"], "settings show preset + all industry presets")

    # ---- sample sheet carries the company's fields
    wb = load_workbook(io.BytesIO(c.get("/api/leads/import/template", headers=U).content))
    head = [x.value for x in wb["Leads"][1]]
    ok(head[9:11] == ["Property Type", "BHK"], "sample Excel adds Property Type, BHK columns")
    ok(wb["Leads"]["J2"].value == "Flat", "sample rows have example values")

    # ---- import: company fields + unknown columns are kept
    sheet = xlsx([
        ["S.No", "Customer Name", "Mobile", "Property Type", "BHK", "Preferred Location", "Site Visit By", "Empty col"],
        [1, "Ravi", "9840011111", "Villa", "3 BHK", "ECR", "Suresh", None],
        [2, "Meena", "9840022222", "Flat", "2 BHK", "Porur", "", None],
    ])
    res = c.post("/api/leads/import", headers=U, files={"file": ("leads.xlsx", sheet)}, params={"assign": "me"}).json()
    ok(res["created"] == 2, "2 leads imported")
    ok("requirement" not in res["column_mapping"] and "city" not in res["column_mapping"], "Property Type / Preferred Location not swallowed by Requirement / City")
    ok(res["custom_columns"] == ["Property Type", "BHK", "Preferred Location", "Site Visit By"], f"custom columns kept ({res['custom_columns']})")
    ravi = c.get("/api/leads", headers=U, params={"q": "Ravi"}).json()["items"][0]
    ok(ravi["custom_fields"] == {"property_type": "Villa", "bhk": "3 BHK", "preferred_location": "ECR", "site_visit_by": "Suresh"}, "values saved on the lead")
    s = c.get("/api/settings/lead-fields", headers=U).json()
    ok(s["is_custom"] and s["fields"][-1]["label"] == "Site Visit By", "unknown column added as a new company field")
    ok(not any(f["label"] in ("S.No", "Empty col") for f in s["fields"]), "serial-number and empty columns ignored")

    # ---- create / edit a lead with details
    r = c.post("/api/leads", headers=U, json={"name": "Kumar", "phone": "9840033333", "custom_fields": {"bhk": "4+ BHK", "purpose": "  ", "loan_needed": "Yes"}})
    ok(r.status_code == 201 and r.json()["custom_fields"] == {"bhk": "4+ BHK", "loan_needed": "Yes"}, "create keeps filled values, drops blanks")
    lid = r.json()["id"]
    r = c.patch(f"/api/leads/{lid}", headers=U, json={"custom_fields": {"bhk": "3 BHK"}})
    ok(r.json()["custom_fields"] == {"bhk": "3 BHK"}, "edit replaces details")
    r = c.patch(f"/api/leads/{lid}", headers=U, json={"name": "Kumar S"})
    ok(r.json()["custom_fields"] == {"bhk": "3 BHK"}, "editing other fields leaves details alone")

    # ---- admin edits the field list
    new = [{"key": "course", "label": "Course", "type": "select", "options": ["MBA", "MCA"]}, {"key": "batch_year", "label": "Batch Year", "type": "number"}]
    r = c.put("/api/settings/lead-fields", headers=U, json=new)
    ok(r.status_code == 200 and [f["key"] for f in r.json()["fields"]] == ["course", "batch_year"], "admin saves own field list")
    ok(c.get("/api/auth/me", headers=U).json()["org"]["lead_field_defs"][0]["label"] == "Course", "/me returns the saved fields")
    bad = c.put("/api/settings/lead-fields", headers=U, json=[{"key": "a", "label": "Course", "type": "select", "options": []}])
    ok(bad.status_code == 422, "select field without options rejected")
    dup = c.put("/api/settings/lead-fields", headers=U, json=[{"key": "a", "label": "X"}, {"key": "b", "label": "x"}])
    ok(dup.status_code == 422, "duplicate labels rejected")
    ok(c.put("/api/settings/lead-fields", headers=U, json=[{"key": "Bad Key", "label": "X"}]).status_code == 422, "bad key rejected")
    ok(c.get(f"/api/leads/{lid}", headers=U).json()["custom_fields"] == {"bhk": "3 BHK"}, "removing a field keeps old values on leads")

    # ---- reps can't change the field list
    c.post("/api/users", headers=U, json={"name": "Rep", "email": "rep@sky.in", "password": "Rep@12345", "role": "rep"})
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "rep@sky.in", "password": "Rep@12345"}).json()["access_token"]}
    ok(c.put("/api/settings/lead-fields", headers=R, json=new).status_code == 403, "rep cannot edit fields")
    ok(c.get("/api/settings/lead-fields", headers=R).status_code == 200, "rep can read fields")

    r = c.delete("/api/settings/lead-fields", headers=U)
    ok(r.json()["is_custom"] is False and r.json()["fields"][0]["key"] == "property_type", "reset goes back to the industry preset")

    # ---- AI context includes the details
    from app.core.database import SessionLocal
    from app.lead_fields import lead_details
    from app.models import Lead

    with SessionLocal() as db:
        line = lead_details(db.get(Lead, ravi["id"]))
    ok("Property Type: Villa" in line and "Site Visit By: Suresh" in line, f"AI prompt line: {line}")

print("\nAll lead-field tests passed.")
