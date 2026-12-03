"""Tests for the sample Excel sheet on the Leads / Import pages. Safe: temp DB.

    cd backend
    python -m tests.test_import_template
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
from openpyxl import load_workbook  # noqa: E402

from app.main import app  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


with TestClient(app) as c:
    ok(c.get("/api/leads/import/template").status_code == 401, "sample sheet needs login")

    r = c.post("/api/auth/signup", json={"org_name": "Acme", "industry": "Retail", "name": "Anu", "email": "anu@acme.in", "password": "Acme@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}

    r = c.get("/api/leads/import/template", headers=U)
    ok(r.status_code == 200 and "spreadsheetml" in r.headers["content-type"], "sample sheet downloads as .xlsx")
    ok("qorvex-leads-sample.xlsx" in r.headers.get("content-disposition", ""), "file name is qorvex-leads-sample.xlsx")

    wb = load_workbook(io.BytesIO(r.content))
    ok(wb.sheetnames == ["Leads", "How to fill"], "has Leads and How to fill sheets")
    ws = wb["Leads"]
    ok([c.value for c in ws[1]][:9] == ["Name", "Phone", "Email", "Company", "City", "Source", "Requirement", "Budget", "Deal Value"], "standard header row first")
    ok([c.value for c in ws[1]][9:] == ["Product Category", "Quantity", "Customer Type", "Delivery Location", "Expected Purchase Date"], "retail company fields follow")
    ok(all(isinstance(ws[f"B{i}"].value, str) for i in range(2, 10)), "phones stored as text (no 9.84E+09)")

    # The sheet as downloaded must import cleanly: every column matched, every sample row a lead.
    r = c.post("/api/leads/import", headers=U, files={"file": ("qorvex-leads-sample.xlsx", r.content)}, params={"assign": "me"})
    res = r.json()
    ok(r.status_code == 200 and res["created"] == 8 and res["invalid"] == 0, f"all 8 sample rows import ({res})")
    ok(len(res["column_mapping"]) == 9 and len(res["custom_columns"]) == 5, "all 9 standard + 5 company columns recognised")
    lead = next(x for x in c.get("/api/leads", headers=U, params={"q": "Arun"}).json()["items"])
    ok(lead["phone"] == "+919840012345" and lead["deal_value"] == 5500000 and lead["source"] == "Website", "values land in the right fields")

print("\nAll import-template tests passed.")
