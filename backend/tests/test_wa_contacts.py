"""Tests for WhatsApp Contacts: everyone you message or who messages you is saved as a contact, plus contacts added by
hand or imported (tags, email, notes, block, search, filters).
Safe: temp DB, Meta and Gemini are faked.

    cd backend
    python -m tests.test_wa_contacts
"""

import os
import sys
import tempfile

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.whatsapp import service as svc  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


svc.get_llm = lambda: None  # no AI needed here

W = "/api/whatsapp"

with TestClient(app) as c:
    r = c.post("/api/auth/signup", json={"org_name": "Sky Homes", "industry": "Real Estate", "name": "Anu", "email": "anu@sky.in", "password": "Sky@12345"})
    U = {"Authorization": "Bearer " + r.json()["access_token"]}
    c.post("/api/users", headers=U, json={"name": "Rep", "email": "rep@sky.in", "password": "Rep@12345", "role": "rep"})
    R = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": "rep@sky.in", "password": "Rep@12345"}).json()["access_token"]}

    # someone messages you → contact
    conv = c.post(f"{W}/simulate", headers=U, json={"phone": "9840011111", "name": "Ravi", "text": "Hi"}).json()
    lst = c.get(f"{W}/contacts", headers=U).json()
    ok(lst["total"] == 1 and lst["items"][0]["source"] == "Messaged you" and lst["items"][0]["messages"] == 1 and lst["items"][0]["lead_id"],
       "a customer who messages you is a contact (with how they came in)")

    # added by hand
    a = c.post(f"{W}/contacts", headers=U, json={"name": "Meena", "phone": "98400 22222", "email": "meena@x.in", "tags": ["VIP", " vip ", "Plot"], "notes": "Met at expo"})
    ok(a.status_code == 201 and a.json()["wa_id"] == "919840022222" and a.json()["tags"] == ["vip", "plot"] and a.json()["source"] == "Added", "contact added by hand")
    ok(c.post(f"{W}/contacts", headers=U, json={"phone": "+91 98400 22222"}).status_code == 409, "same number can't be added twice")
    ok(c.post(f"{W}/contacts", headers=U, json={"phone": "call me pls"}).status_code == 422, "bad number refused")
    inbox = c.get(f"{W}/conversations", headers=U).json()
    ok([x["name"] for x in inbox["items"]] == ["Ravi"] and inbox["counts"]["all"] == 1, "a contact with no messages doesn't clutter the inbox")

    # import a list
    imp = c.post(f"{W}/contacts/import", headers=U, json={"contacts": [{"name": "Kavi", "phone": "9840033333"}, {"name": "Meena K", "phone": "9840022222"},
                                                                        {"name": "Bad", "phone": "12"}, {"name": "Kavi again", "phone": "+919840033333"}],
                                                          "tags": ["Expo 2026"]}).json()
    ok(imp == {"added": 1, "updated": 1, "invalid": 1}, f"import adds new, updates existing, skips bad ({imp})")
    meena = next(x for x in c.get(f"{W}/contacts", headers=U).json()["items"] if x["wa_id"] == "919840022222")
    ok(meena["name"] == "Meena" and meena["tags"] == ["vip", "plot", "expo 2026"], "import keeps the name and adds the tag")

    # filters and search
    ok(c.get(f"{W}/contacts?tag=expo 2026", headers=U).json()["total"] == 2, "filter by tag")
    ok(c.get(f"{W}/contacts?q=expo", headers=U).json()["total"] == 1, "search covers notes")
    ok(c.get(f"{W}/contacts?q=22222", headers=U).json()["total"] == 1, "search by number")
    ok(c.get(f"{W}/contacts?show=never_messaged", headers=U).json()["total"] == 2, "contacts never messaged")
    ok(c.get(f"{W}/contacts?show=leads", headers=U).json()["total"] == 1, "contacts that are leads")
    ok(set(c.get(f"{W}/contacts", headers=U).json()["tags"]) == {"vip", "plot", "expo 2026"}, "tag list for the filter")

    # broadcast / template messages create contacts too
    s = c.post(f"{W}/conversations/start", headers=U, json={"phone": "9840044444", "name": "Arun"}).json()
    tpl = c.post(f"{W}/templates", headers=U, json={"name": "hello", "category": "UTILITY", "body": "Hi {{1}}, thanks for your interest.", "examples": ["Ravi"]}).json()
    c.post(f"{W}/conversations/{s['id']}/template", headers=U, json={"template_id": tpl["id"], "params": ["Arun"]})
    arun = next(x for x in c.get(f"{W}/contacts", headers=U).json()["items"] if x["wa_id"] == "919840044444")
    ok(arun["source"] == "You messaged" and arun["messages"] == 1, "a number you message is a contact")

    # edit, block
    e = c.patch(f"{W}/contacts/{a.json()['id']}", headers=U, json={"name": "Meena R", "tags": ["vip"], "notes": "", "opted_out": True}).json()
    ok(e["name"] == "Meena R" and e["tags"] == ["vip"] and e["notes"] is None and e["opted_out"], "contact edited and blocked")
    ok(c.post(f"{W}/conversations/{a.json()['id']}/template", headers=U, json={"template_id": tpl["id"], "params": ["x"]}).status_code >= 400,
       "blocked contact gets no messages")
    ok(c.get(f"{W}/contacts?show=opted_out", headers=U).json()["total"] == 1, "blocked contacts filter")

    # reps: only their own contacts; can't block
    ok(c.get(f"{W}/contacts", headers=R).json()["total"] == 0, "rep sees only their own contacts")
    mine = c.post(f"{W}/contacts", headers=R, json={"name": "Rep's", "phone": "9840055555"}).json()
    ok(c.get(f"{W}/contacts", headers=R).json()["total"] == 1, "rep sees contacts they add")
    ok(c.patch(f"{W}/contacts/{mine['id']}", headers=R, json={"opted_out": True}).status_code == 403, "rep can't block")
    ok(c.patch(f"{W}/contacts/{conv['id']}", headers=R, json={"name": "x"}).status_code == 404, "rep can't edit others' contacts")

    # delete only when there's no chat
    ok(c.delete(f"{W}/contacts/{conv['id']}", headers=U).status_code == 409, "a contact with chat history can't be deleted")
    ok(c.delete(f"{W}/contacts/{mine['id']}", headers=U).status_code == 204, "a contact with no messages can be deleted")

    csv = c.get(f"{W}/tools/export?kind=contacts", headers=U).text
    ok("Email" in csv.splitlines()[0] and "meena@x.in" in csv and "vip" in csv, "export includes email and tags")

print("\nAll contacts tests passed.")
