"""AI Accounts step 3: the Tally Connector (bridge key, masters sync, posting vouchers, lost replies, retries).

Safe: temporary database, no network. Tally's replies are canned XML, sent the way the bridge sends them.

    cd backend
    python -m tests.test_tally
"""

import os
import sys
import tempfile
from datetime import timedelta
from urllib.parse import quote
from xml.etree import ElementTree as ET

TMP = tempfile.mkdtemp(prefix="qorvex-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{TMP}/test.db"
os.environ["UPLOAD_DIR"] = f"{TMP}/uploads"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BACKGROUND_JOBS"] = "false"

from app.seed import seed  # noqa: E402

seed(reset=True)
from fastapi.testclient import TestClient  # noqa: E402

from app import tally as T  # noqa: E402
from app.accounts_models import AcctAudit, AcctDraft, AcctItem, AcctParty, AcctTallyTask  # noqa: E402
from app.core.database import SessionLocal, utcnow  # noqa: E402
from app.main import app  # noqa: E402


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        sys.exit(1)


ITEMS_XML = """<ENVELOPE><BODY><DATA><COLLECTION>
<STOCKITEM NAME="Ramco Cement 50kg" RESERVEDNAME=""><GUID>g-ramco</GUID><PARENT>Cement</PARENT><BASEUNITS>Bag</BASEUNITS>
 <CLOSINGBALANCE> 450 Bag</CLOSINGBALANCE>
 <LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>Ramco Cement 50kg</NAME><NAME>Ramco OPC</NAME></NAME.LIST></LANGUAGENAME.LIST>
 <STANDARDPRICELIST.LIST><DATE>20250401</DATE><RATE>380.00/Bag</RATE></STANDARDPRICELIST.LIST>
 <STANDARDPRICELIST.LIST><DATE>20260401</DATE><RATE>395.00/Bag</RATE></STANDARDPRICELIST.LIST>
 <GSTDETAILS.LIST><APPLICABLEFROM>20250401</APPLICABLEFROM><HSNCODE>2523</HSNCODE><STATEWISEDETAILS.LIST>
  <RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATE> 14</GSTRATE></RATEDETAILS.LIST>
  <RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE> 28</GSTRATE></RATEDETAILS.LIST>
 </STATEWISEDETAILS.LIST></GSTDETAILS.LIST>
</STOCKITEM>
<STOCKITEM NAME="Birla Putty 40kg &amp; Primer"><GUID>g-putty</GUID><PARENT>Putty</PARENT><BASEUNITS>Bag</BASEUNITS>
 <CLOSINGBALANCE>-3 Bag</CLOSINGBALANCE><DESCRIPTION>old&#4;note</DESCRIPTION>
 <STANDARDPRICELIST.LIST><RATE>850.00/Bag</RATE></STANDARDPRICELIST.LIST>
 <GSTDETAILS.LIST><HSNCODE>3214</HSNCODE><STATEWISEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD>
  <GSTRATE>18</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>
</STOCKITEM>
</COLLECTION></DATA></BODY></ENVELOPE>"""

PARTIES_XML = """<ENVELOPE><BODY><DATA><COLLECTION>
<LEDGER NAME="Ganesh Hardware"><GUID>l-ganesh</GUID><PARENT>Sundry Debtors</PARENT><CLOSINGBALANCE>-52000.00</CLOSINGBALANCE>
 <LEDGERMOBILE>+91 98400 12345</LEDGERMOBILE><CREDITLIMIT>-200000.00</CREDITLIMIT><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD>
 <LEDSTATENAME>Tamil Nadu</LEDSTATENAME></LEDGER>
<LEDGER NAME="Velan Stores"><GUID>l-velan</GUID><PARENT>Chennai Dealers</PARENT><CLOSINGBALANCE>1500.00</CLOSINGBALANCE>
 <LEDGSTREGDETAILS.LIST><GSTIN>33AAAAA0000A1Z5</GSTIN></LEDGSTREGDETAILS.LIST>
 <LEDMAILINGDETAILS.LIST><STATE>Tamil Nadu</STATE></LEDMAILINGDETAILS.LIST></LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>"""

CREATED = b"<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>812</LASTVCHID><ERRORS>0</ERRORS></RESPONSE>"
REFUSED = (b"<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS>"
           b"<LINEERROR>Ledger 'Sales' does not exist!</LINEERROR></RESPONSE>")


def utf16(text: str) -> bytes:
    return ("\ufeff" + text).encode("utf-16-le")


with TestClient(app) as c:

    def jwt(email):
        r = c.post("/api/auth/login", json={"email": email, "password": "Qorvex@123"})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["access_token"]}

    M, P = jwt("manager@qorvex.demo"), jwt("priya@qorvex.demo")
    s = c.get("/api/accounts/meta", headers=M).json()["settings"]
    c.put("/api/accounts/settings", json={**s, "our_state": "Tamil Nadu"}, headers=M)
    c.post("/api/accounts/import/items", files={"file": ("i.csv", b'Name,Unit,Rate,GST,Stock\nRamco Cement 50kg,Bag,380,28,500\n'
                                                       b'"PVC Elbow 1""",Nos,12,18,2000\nPVC Pipe 2 inch,Length,340,18,300\n')}, headers=M)
    c.post("/api/accounts/import/parties", files={"file": ("p.csv", b"Name,Mobile,State,Credit Limit\nGanesh Hardware,9840012345,Tamil Nadu,200000\n"
                                                         b"Kerala Builders,9447011111,Kerala,\n")}, headers=M)
    parties = {p["name"]: p["id"] for p in c.get("/api/accounts/parties", headers=M).json()}

    # ---------------------------------------------------------------- connecting
    ok(c.get("/api/accounts/tally/status", headers=M).json()["connected"] is False, "not connected at first")
    ok(c.post("/api/accounts/tally/key", headers=P).status_code == 403, "only managers connect Tally")
    r = c.post("/api/accounts/tally/key", headers=M).json()
    KEY = r["key"]
    ok(KEY.startswith("qvx_tb_") and len(KEY) > 40 and r["key_hint"] == KEY[-6:], "a long bridge key is made and shown once")
    with SessionLocal() as db:
        from app.accounts_models import AcctTallyLink

        link = db.query(AcctTallyLink).one()
        ok(link.key_hash != KEY and KEY not in str(link.__dict__), "only a hash of the key is stored")
    st = c.get("/api/accounts/tally/status", headers=M).json()
    ok(st["connected"] and st["online"] is False and "key" not in st, "status: connected, bridge not running yet, key never shown again")

    B = {"X-Bridge-Key": KEY}
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}).status_code == 401, "bridge without a key: refused")
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers={"X-Bridge-Key": "qvx_tb_wrong"}).status_code == 401, "wrong key: refused")
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers=M).status_code == 401, "a user's login is not a bridge key")

    r = c.post("/api/accounts/tally/bridge/poll", json={"version": "1.0", "tally_ok": False, "tally_error": "Tally isn't answering"}, headers=B).json()
    ok(r["tasks"] == [] and r["wait"] == 30, "Tally closed: no work handed out")
    st = c.get("/api/accounts/tally/status", headers=M).json()
    ok(st["online"] and st["tally_ok"] is False and "answering" in st["tally_error"], "status shows bridge running but Tally closed")

    def poll():
        return c.post("/api/accounts/tally/bridge/poll", json={"version": "1.0", "tally_ok": True}, headers=B).json()

    def reply(task, body=b"", error=None):
        h = dict(B)
        if error:
            h["X-Bridge-Error"] = quote(error)
        return c.post(f"/api/accounts/tally/bridge/result/{task['id']}", content=body, headers=h).json()

    # ---------------------------------------------------------------- masters sync
    t = poll()["tasks"][0]
    ok(t["kind"] == "items" and "<TYPE>StockItem</TYPE>" in t["xml"] and t["label"], "first job: read stock items")
    ok(poll()["tasks"] == [], "one job at a time")
    r = reply(t, utf16(ITEMS_XML))
    ok(r["ok"] and "1 new, 1 updated" in r["message"], f"UTF-16 reply with a stray control character read ({r['message']})")
    with SessionLocal() as db:
        items = {i.name: i for i in db.query(AcctItem).all()}
    ram, put = items["Ramco Cement 50kg"], items["Birla Putty 40kg & Primer"]
    ok(ram.tally_guid == "g-ramco" and ram.rate == 395 and ram.stock_qty == 450 and ram.gst_rate == 28 and ram.hsn == "2523",
       "existing item linked by name: latest price, IGST rate, HSN, stock")
    ok(ram.aliases == ["Ramco OPC"] and put.gst_rate == 18 and put.stock_qty == -3 and put.rate == 850, "Tally aliases, 'Integrated Tax', negative stock")
    ok(items["PVC Pipe 2 inch"].active, "items only typed in here (no Tally link) are left alone")

    t = poll()["tasks"][0]
    ok(t["kind"] == "parties" and "$$GroupSundryDebtors" in t["xml"], "then: read customers (Sundry Debtors)")
    r = reply(t, PARTIES_XML.encode())
    ok(r["ok"] and "1 new, 1 updated" in r["message"], r["message"])
    with SessionLocal() as db:
        g = db.get(AcctParty, parties["Ganesh Hardware"])
        v = db.query(AcctParty).filter_by(name="Velan Stores").one()
    ok(g.tally_guid == "l-ganesh" and g.outstanding == 52000 and g.credit_limit == 200000 and g.credit_days == 30 and g.phone == "9840012345",
       "Dr balance → owes ₹52,000; credit limit and days from Tally")
    ok(v.gstin == "33AAAAA0000A1Z5" and v.state == "Tamil Nadu" and v.outstanding == -1500, "GSTIN/state from the newer Tally layout; advance shows as minus")
    st = c.get("/api/accounts/tally/status", headers=M).json()
    ok(st["last_sync_at"] and st["last_sync"]["items"]["added"] == 1 and st["last_sync"]["parties"]["added"] == 1, "last sync counts shown")
    ok(poll()["tasks"] == [], "nothing more to do")

    # an empty reply (wrong company open) must not wipe the masters
    c.post("/api/accounts/tally/sync", headers=M)
    t = poll()["tasks"][0]
    r = reply(t, b"<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>")
    ok(not r["ok"] and "right company" in r["message"], "Tally sent no items → error, nothing removed")
    with SessionLocal() as db:
        ok(db.query(AcctItem).filter_by(name="Ramco Cement 50kg").one().active, "items still there")
    ok(c.get("/api/accounts/tally/status", headers=M).json()["last_sync"]["error"], "sync error shown")

    # an item deleted in Tally is hidden here, not deleted
    c.post("/api/accounts/tally/sync", headers=M)
    t = poll()["tasks"][0]
    only_ramco = ITEMS_XML.split("<STOCKITEM NAME=\"Birla")[0] + "</COLLECTION></DATA></BODY></ENVELOPE>"
    ok("1 removed" in reply(t, only_ramco.encode())["message"], "item gone from Tally → hidden")
    reply(poll()["tasks"][0], PARTIES_XML.encode())
    with SessionLocal() as db:
        ok(db.query(AcctItem).filter_by(tally_guid="g-putty").one().active is False, "kept for old orders, inactive")

    # ---------------------------------------------------------------- posting vouchers
    def approved_order(text, party):
        d = c.post("/api/accounts/drafts", json={"text": text, "party_id": party}, headers=M).json()
        r = c.post(f"/api/accounts/drafts/{d['id']}/approve", json={"acknowledge": True}, headers=M)
        assert r.status_code == 200, r.text
        return r.json()

    d1 = approved_order('10 bag ramco cement\n5 pvc elbow 1"', parties["Ganesh Hardware"])
    ok(c.get("/api/accounts/summary", headers=M).json()["waiting_for_tally"] == 1, "approved order waits for Tally")
    t = poll()["tasks"][0]
    ok(t["kind"] == "post" and d1["code"] in t["label"], "approved order handed to the bridge")
    v = ET.fromstring(t["xml"]).find(".//VOUCHER")
    amounts = [float(a.text) for a in v.findall("LEDGERENTRIES.LIST/AMOUNT")] + [float(a.text) for a in v.findall("ALLINVENTORYENTRIES.LIST/AMOUNT")]
    party_amt = float(v.find("LEDGERENTRIES.LIST/AMOUNT").text)
    ok(v.get("VCHTYPE") == "Sales" and v.findtext("PARTYLEDGERNAME") == "Ganesh Hardware" and party_amt == -d1["total"], "sales voucher: party debited the total")
    ok(abs(sum(amounts)) < 0.005, f"entries add up to zero ({sum(amounts)})")
    led = [e.findtext("LEDGERNAME") for e in v.findall("LEDGERENTRIES.LIST")]
    ok(led[1:] == ["CGST", "SGST"], f"same state → CGST + SGST ledgers ({led})")
    names = [e.findtext("STOCKITEMNAME") for e in v.findall("ALLINVENTORYENTRIES.LIST")]
    ok('PVC Elbow 1"' in names and v.findtext("ALLINVENTORYENTRIES.LIST/ACTUALQTY").strip() == "10 Bag", "item names escaped safely, quantity with unit")
    ok(v.findtext("REFERENCE") == d1["code"] and T.marker(type("D", (), {"number": int(d1["code"][4:])})()) in v.findtext("NARRATION"),
       "order number as reference, Qorvex marker in narration")
    ok(c.get(f"/api/accounts/drafts/{d1['id']}", headers=M).json()["status"] == "posting", "order shows as being posted")
    r = reply(t, CREATED)
    ok(r["ok"] and "is in Tally" in r["message"], r["message"])
    d = c.get(f"/api/accounts/drafts/{d1['id']}", headers=M).json()
    ok(d["status"] == "posted" and d["posted_at"] and any(h["action"] == "posted" for h in d["history"]), "posted, with an audit entry")
    ok(reply(t, CREATED)["message"] == "Already done", "a repeated reply changes nothing")

    # other state → IGST
    d2 = approved_order("4 bag ramco cement", parties["Kerala Builders"])
    t = poll()["tasks"][0]
    led = [e.findtext("LEDGERNAME") for e in ET.fromstring(t["xml"]).findall(".//VOUCHER/LEDGERENTRIES.LIST")]
    ok(led == ["Kerala Builders", "IGST"], f"other state → IGST ({led})")

    # Tally refuses: the user sees Tally's own words and can send it again
    r = reply(t, REFUSED)
    d = c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()
    ok(d["status"] == "failed" and "Ledger 'Sales' does not exist" in d["error"], "Tally's error shown word for word")
    lst = c.get("/api/accounts/drafts", params={"view": "approved"}, headers=M).json()
    ok(any(x["id"] == d2["id"] and "does not exist" in x["tally_error"] for x in lst), "failed order listed with the reason")
    ok(c.get("/api/accounts/summary", headers=M).json()["tally_failed"] == 1, "failed count in the summary")
    ok(poll()["tasks"] == [], "a refused order is not resent by itself")
    ok(c.post(f"/api/accounts/tally/drafts/{d1['id']}/retry", headers=M).status_code == 409, "only refused orders can be retried")
    ok(c.post(f"/api/accounts/tally/drafts/{d2['id']}/retry", headers=M).json()["ok"], "retry after fixing the ledger in Tally")
    t = poll()["tasks"][0]
    ok(t["kind"] == "post" and d2["code"] in t["label"], "sent again")

    # the bridge couldn't reach Tally: nothing happened there, so it simply goes again later
    r = reply(t, b"", error="Couldn't reach Tally: connection refused")
    ok(not r["ok"] and c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()["status"] == "approved", "Tally down mid-way → back in the queue")
    ok(c.get("/api/accounts/tally/status", headers=M).json()["tally_error"].startswith("Couldn't reach"), "and the status says why")

    # ---------------------------------------------------------------- lost replies never double-post
    t = poll()["tasks"][0]
    with SessionLocal() as db:
        db.get(AcctTallyTask, t["id"]).created_at = utcnow() - timedelta(minutes=10)  # bridge went quiet
        db.commit()
    t2 = poll()["tasks"][0]
    ok(t2["kind"] == "verify" and d2["code"] in t2["xml"] and "<FILTER>QvxRef</FILTER>" in t2["xml"], "lost reply → look for it in Tally first, don't resend")
    found = (f"<ENVELOPE><BODY><DATA><COLLECTION><VOUCHER><VOUCHERNUMBER>57</VOUCHERNUMBER><REFERENCE>{d2['code']}</REFERENCE>"
             f"<NARRATION>Qorvex {d2['code']}</NARRATION><MASTERID>900</MASTERID></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>").encode()
    r = reply(t2, found)
    d = c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()
    ok(d["status"] == "posted" and d["tally_voucher_no"] == "57", "it was in Tally → marked posted with Tally's voucher number")
    reply(t, CREATED)  # the lost task's reply turns up late
    d = c.get(f"/api/accounts/drafts/{d2['id']}", headers=M).json()
    ok(d["status"] == "posted" and d["tally_voucher_no"] == "57", "a late reply to the lost task changes nothing")
    with SessionLocal() as db:
        ok(db.query(AcctAudit).filter_by(draft_id=d2["id"], action="posted").count() == 1, "posted exactly once in the audit log")

    d3 = approved_order("2 bag ramco cement", parties["Ganesh Hardware"])
    t = poll()["tasks"][0]
    with SessionLocal() as db:
        db.get(AcctTallyTask, t["id"]).created_at = utcnow() - timedelta(minutes=10)
        db.commit()
    t2 = poll()["tasks"][0]
    other = (f"<ENVELOPE><BODY><DATA><COLLECTION><VOUCHER><VOUCHERNUMBER>12</VOUCHERNUMBER><REFERENCE>{d3['code']}</REFERENCE>"
             "<NARRATION>typed by hand</NARRATION></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>").encode()
    reply(t2, other)
    ok(c.get(f"/api/accounts/drafts/{d3['id']}", headers=M).json()["status"] == "approved", "not ours (same reference, no marker) → sent again")
    t3 = poll()["tasks"][0]
    ok(t3["kind"] == "post" and d3["code"] in t3["label"], "resent as a new post")
    reply(t3, b"<<not xml")
    ok(c.get(f"/api/accounts/drafts/{d3['id']}", headers=M).json()["status"] == "posting", "unreadable reply → stays 'posting'")
    ok(poll()["tasks"][0]["kind"] == "verify", "and is checked in Tally before any resend")

    # ---------------------------------------------------------------- bridge file, key replacement, disconnect
    r = c.get("/api/accounts/tally/bridge-file", headers={**M, "Origin": "https://crm.example.com"})
    body = r.content.decode()
    ok(r.status_code == 200 and "https://crm.example.com" in body and "__SERVER__" not in body and KEY not in body, "bridge file has our address, never a key")
    ok(body.startswith("<# :") and "\r\n" in body, "bridge file is a Windows double-click script")
    ok(c.get("/api/accounts/tally/bridge-file", headers=jwt("arun@qorvex.demo")).status_code == 403, "reps can't download it")
    new = c.post("/api/accounts/tally/key", headers=M).json()["key"]
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers=B).status_code == 401, "old key stops working after a new one")
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers={"X-Bridge-Key": new}).status_code == 200, "new key works")
    ok(c.put("/api/accounts/tally/settings", json={"tally_company": "Sri Ganesh Traders 2026", "sales_ledger": "Sales @ {rate}%"}, headers=P).status_code == 403,
       "only managers change Tally names")
    r = c.put("/api/accounts/tally/settings", json={"tally_company": "Sri Ganesh Traders 2026", "sales_ledger": "Sales @ {rate}%"}, headers=M).json()
    ok(r["tally_company"] == "Sri Ganesh Traders 2026" and r["our_state"] == "Tamil Nadu", "Tally names saved, other settings kept")
    d4 = approved_order("3 bag ramco cement", parties["Ganesh Hardware"])
    with SessionLocal() as db:  # clear the stuck d3 check so d4 is next
        x = db.get(AcctDraft, d3["id"])
        x.status = "posted"
        for tk in db.query(AcctTallyTask).filter_by(status="sent"):
            tk.status = "done"
        db.commit()
    t = c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers={"X-Bridge-Key": new}).json()["tasks"][0]
    ok("<SVCURRENTCOMPANY>Sri Ganesh Traders 2026</SVCURRENTCOMPANY>" in t["xml"] and "Sales @ 28%" in t["xml"], "company and per-rate sales ledger used")
    c.delete("/api/accounts/tally/key", headers=M)
    ok(c.post("/api/accounts/tally/bridge/poll", json={"tally_ok": True}, headers={"X-Bridge-Key": new}).status_code == 401, "disconnect: bridge locked out")
    ok(c.get("/api/accounts/tally/status", headers=M).json()["connected"] is False, "status: not connected")

print("\nAll Tally Connector checks passed.")
