"""Tally Connector: keeps AI Accounts and the company's Tally in step.

Tally runs on a PC in the office and answers XML on http://localhost:9000; this server can't reach it. So a small
Tally Bridge runs on that PC (app/tally_bridge.cmd). It asks this server for work, hands the XML we give it to Tally
and brings Tally's reply back. All the thinking happens here, so the bridge never needs updating.

Work, one task at a time:
- items / parties: read the stock items and the customer ledgers (Sundry Debtors) and update our copy.
  On "Sync now", the first time, and every SYNC_EVERY after.
- post: send an approved order to Tally as a sales voucher.
- verify: if the bridge went quiet after taking a voucher, Tally may or may not have saved it. Before sending it again
  we look for it in Tally (by its reference), so a lost reply never turns into a double entry.

Rules: nothing goes to Tally unless a person approved it; Tally's own errors are shown to the user word for word;
every post is in the audit log.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import timedelta
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape, quoteattr

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.accounts import AccountsSettings, audit, gst_mode, settings_for
from app.accounts_models import AcctDraft, AcctItem, AcctParty, AcctTallyLink, AcctTallyTask
from app.core.database import utcnow
from app.models import Organization

LEASE = timedelta(minutes=3)  # a task the bridge took and hasn't answered by then is treated as lost
SYNC_EVERY = timedelta(minutes=30)
ONLINE = timedelta(minutes=2)  # bridge counts as running if it asked for work this recently
MAX_REPLY = 40 * 1024 * 1024


class TallyError(Exception):
    pass


# ================================================================ bridge keys
def new_key() -> tuple[str, str, str]:
    """(key shown once, hash we keep, hint)."""
    key = "qvx_tb_" + secrets.token_urlsafe(32)
    return key, hash_key(key), key[-6:]


def hash_key(key: str) -> str:
    return hashlib.sha256(key.strip().encode()).hexdigest()


# ================================================================ requests we send to Tally
def _company_vars(company: str, extra: str = "") -> str:
    comp = f"<SVCURRENTCOMPANY>{escape(company)}</SVCURRENTCOMPANY>" if company.strip() else ""
    return f"<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>{comp}{extra}</STATICVARIABLES>"


def _collection(cid: str, company: str, body: str, extra_vars: str = "", formulae: str = "") -> str:
    return (
        "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>"
        f"<ID>{cid}</ID></HEADER><BODY><DESC>{_company_vars(company, extra_vars)}<TDL><TDLMESSAGE>"
        f'<COLLECTION NAME="{cid}" ISMODIFY="No">{body}</COLLECTION>{formulae}'
        "</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>"
    )


def items_request(company: str) -> str:
    return _collection("QvxItems", company, "<TYPE>StockItem</TYPE>"
                       "<NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>GUID</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD>"
                       "<NATIVEMETHOD>BaseUnits</NATIVEMETHOD><NATIVEMETHOD>ClosingBalance</NATIVEMETHOD>"
                       "<NATIVEMETHOD>LanguageName</NATIVEMETHOD><NATIVEMETHOD>StandardPriceList</NATIVEMETHOD>"
                       "<NATIVEMETHOD>GSTDetails</NATIVEMETHOD><NATIVEMETHOD>HSNDetails</NATIVEMETHOD>")


def parties_request(company: str) -> str:
    return _collection("QvxParties", company, "<TYPE>Ledger</TYPE><CHILDOF>$$GroupSundryDebtors</CHILDOF><BELONGSTO>Yes</BELONGSTO>"
                       "<NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>GUID</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD>"
                       "<NATIVEMETHOD>ClosingBalance</NATIVEMETHOD><NATIVEMETHOD>LedgerPhone</NATIVEMETHOD>"
                       "<NATIVEMETHOD>LedgerMobile</NATIVEMETHOD><NATIVEMETHOD>Email</NATIVEMETHOD><NATIVEMETHOD>PartyGSTIN</NATIVEMETHOD>"
                       "<NATIVEMETHOD>LedStateName</NATIVEMETHOD><NATIVEMETHOD>CreditLimit</NATIVEMETHOD>"
                       "<NATIVEMETHOD>BillCreditPeriod</NATIVEMETHOD><NATIVEMETHOD>LedGSTRegDetails</NATIVEMETHOD>"
                       "<NATIVEMETHOD>LedMailingDetails</NATIVEMETHOD><NATIVEMETHOD>Address</NATIVEMETHOD>")


def ref_of(d: AcctDraft) -> str:
    return f"ORD-{d.number:04d}"


def marker(d: AcctDraft) -> str:
    """Written into the voucher's narration, so we can tell our voucher from one that only shares the reference."""
    return f"Qorvex {ref_of(d)}"


def verify_request(company: str, d: AcctDraft) -> str:
    day = (d.voucher_date or utcnow().date()).strftime("%Y%m%d")
    ref = ref_of(d).replace('"', "")
    return _collection("QvxFind", company, "<TYPE>Voucher</TYPE>"
                       "<NATIVEMETHOD>VoucherNumber</NATIVEMETHOD><NATIVEMETHOD>Reference</NATIVEMETHOD><NATIVEMETHOD>Narration</NATIVEMETHOD>"
                       "<NATIVEMETHOD>MasterId</NATIVEMETHOD><NATIVEMETHOD>Date</NATIVEMETHOD><FILTER>QvxRef</FILTER>",
                       extra_vars=f"<SVFROMDATE>{day}</SVFROMDATE><SVTODATE>{day}</SVTODATE>",
                       formulae=f'<SYSTEM TYPE="Formulae" NAME="QvxRef">$Reference = "{ref}"</SYSTEM>')


def _n(x: float) -> str:
    return f"{x:.2f}"


def _q(x: float) -> str:
    return f"{x:g}"


def voucher_xml(s: AccountsSettings, d: AcctDraft, party: AcctParty, mode: str) -> str:
    """A sales voucher in item-invoice mode. Debits are negative in Tally XML; the entries always add up to zero."""
    if not d.lines:
        raise TallyError("This order has no items")
    day = (d.voucher_date or utcnow().date()).strftime("%Y%m%d")
    ref = ref_of(d)
    vtype = s.sales_voucher_type or "Sales"
    inv, sales_total = [], 0.0
    for ln in d.lines:
        if not ln.get("item_name") or not ln.get("qty"):
            raise TallyError(f"Line \"{ln.get('text', '')}\" has no item or quantity")
        qty, unit, amt = float(ln["qty"]), ln.get("unit") or "Nos", round(float(ln.get("amount") or 0), 2)
        rate = round(amt / qty, 4) if qty else 0
        ledger = (s.sales_ledger or "Sales").replace("{rate}", _q(float(ln.get("gst_rate") or 0)))
        qtxt = f" {_q(qty)} {unit}"
        inv.append(
            "<ALLINVENTORYENTRIES.LIST>"
            f"<STOCKITEMNAME>{escape(ln['item_name'])}</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
            f"<RATE>{rate:g}/{escape(unit)}</RATE><AMOUNT>{_n(amt)}</AMOUNT>"
            f"<ACTUALQTY>{escape(qtxt)}</ACTUALQTY><BILLEDQTY>{escape(qtxt)}</BILLEDQTY>"
            f"<BATCHALLOCATIONS.LIST><GODOWNNAME>{escape(s.godown or 'Main Location')}</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME>"
            f"<AMOUNT>{_n(amt)}</AMOUNT><ACTUALQTY>{escape(qtxt)}</ACTUALQTY><BILLEDQTY>{escape(qtxt)}</BILLEDQTY></BATCHALLOCATIONS.LIST>"
            f"<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>{escape(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
            f"<AMOUNT>{_n(amt)}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST>"
            "</ALLINVENTORYENTRIES.LIST>"
        )
        sales_total += amt
    tax = round(sum(round(float(ln.get("tax") or 0), 2) for ln in d.lines), 2)
    if mode == "igst":
        taxes = [(s.igst_ledger or "IGST", tax)]
    else:
        half = round(tax / 2, 2)
        taxes = [(s.cgst_ledger or "CGST", half), (s.sgst_ledger or "SGST", round(tax - half, 2))]
    taxes = [(name, amt) for name, amt in taxes if amt]
    total = round(sales_total + sum(a for _, a in taxes), 2)
    pname = escape(party.name)
    state = f"<STATENAME>{escape(party.state)}</STATENAME><PLACEOFSUPPLY>{escape(party.state)}</PLACEOFSUPPLY>" if party.state else ""
    gstin = f"<PARTYGSTIN>{escape(party.gstin)}</PARTYGSTIN>" if party.gstin else ""
    narration = " · ".join(x for x in (marker(d), d.narration or "") if x)
    tax_xml = "".join(f"<LEDGERENTRIES.LIST><LEDGERNAME>{escape(n)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
                      f"<AMOUNT>{_n(a)}</AMOUNT></LEDGERENTRIES.LIST>" for n, a in taxes)
    return (
        "<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC>"
        f"<REPORTNAME>Vouchers</REPORTNAME>{_company_vars(s.tally_company).replace('<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>', '')}"
        '</REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">'
        f"<VOUCHER VCHTYPE={quoteattr(vtype)} ACTION=\"Create\" OBJVIEW=\"Invoice Voucher View\">"
        f"<DATE>{day}</DATE><EFFECTIVEDATE>{day}</EFFECTIVEDATE><VOUCHERTYPENAME>{escape(vtype)}</VOUCHERTYPENAME>"
        f"<REFERENCE>{ref}</REFERENCE><REFERENCEDATE>{day}</REFERENCEDATE>"
        f"<PARTYNAME>{pname}</PARTYNAME><PARTYLEDGERNAME>{pname}</PARTYLEDGERNAME><BASICBUYERNAME>{pname}</BASICBUYERNAME>"
        f"{state}{gstin}<NARRATION>{escape(narration[:500])}</NARRATION>"
        "<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW><VCHENTRYMODE>Item Invoice</VCHENTRYMODE><ISINVOICE>Yes</ISINVOICE>"
        f"<LEDGERENTRIES.LIST><LEDGERNAME>{pname}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER>"
        f"<AMOUNT>{_n(-total)}</AMOUNT><BILLALLOCATIONS.LIST><NAME>{ref}</NAME><BILLTYPE>New Ref</BILLTYPE>"
        f"<AMOUNT>{_n(-total)}</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>"
        f"{''.join(inv)}{tax_xml}"
        "</VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>"
    )


# ================================================================ reading Tally's replies
_BAD_REF = re.compile(r"&#(x[0-9a-fA-F]+|\d+);")
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def decode(raw: bytes) -> str:
    """Tally answers in UTF-8 or UTF-16 depending on version and settings."""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16")
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace")
    head = raw[:200]
    if head.count(b"\x00") > len(head) // 4:
        return raw.decode("utf-16-le" if head[1:2] == b"\x00" else "utf-16-be", errors="replace")
    return raw.decode("utf-8", errors="replace")


def _keep_ref(m: re.Match) -> str:
    v = m.group(1)
    n = int(v[1:], 16) if v[0] in "xX" else int(v)
    return "" if n < 32 and n not in (9, 10, 13) else m.group(0)


def parse(raw: bytes) -> ET.Element:
    text = _CTRL.sub("", _BAD_REF.sub(_keep_ref, decode(raw))).strip()
    text = re.sub(r"^<\?xml[^>]*\?>", "", text).strip()
    if not text:
        raise TallyError("Tally sent an empty reply")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        raise TallyError(f"Couldn't read Tally's reply ({e})") from None
    for el in root.iter("LINEERROR"):
        if el.text and "could not find company" in el.text.lower():
            raise TallyError(el.text.strip())
    return root


def _txt(el: ET.Element | None, tag: str) -> str:
    if el is None:
        return ""
    c = el.find(tag)
    return (c.text or "").strip() if c is not None and c.text else ""


_NUM = re.compile(r"-?\d[\d,]*(?:\.\d+)?")


def _num(s: str) -> float | None:
    m = _NUM.search(s or "")
    return float(m.group(0).replace(",", "")) if m else None


def _names(el: ET.Element) -> list[str]:
    out = []
    first = el.get("NAME") or _txt(el, "NAME")
    if first:
        out.append(first.strip())
    for n in el.findall("LANGUAGENAME.LIST/NAME.LIST/NAME"):
        t = (n.text or "").strip()
        if t and t not in out:
            out.append(t)
    return out


def parse_items(root: ET.Element) -> list[dict]:
    rows = []
    for el in root.iter("STOCKITEM"):
        names = _names(el)
        if not names:
            continue
        unit = _txt(el, "BASEUNITS") or "Nos"
        closing = _txt(el, "CLOSINGBALANCE")
        rate = None
        for pl in el.iter("STANDARDPRICELIST.LIST"):  # dated; the last one is the current price
            rate = _num(_txt(pl, "RATE")) if _txt(pl, "RATE") else rate
        gst, hsn = None, None
        for gd in el.iter("GSTDETAILS.LIST"):  # dated too; keep the latest that has a rate
            for rd in gd.iter("RATEDETAILS.LIST"):
                head = _txt(rd, "GSTRATEDUTYHEAD").lower()
                if head in ("igst", "integrated tax") and _num(_txt(rd, "GSTRATE")) is not None:
                    gst = _num(_txt(rd, "GSTRATE"))
            hsn = _txt(gd, "HSNCODE") or hsn
        if hsn is None:
            for h in el.iter("HSNCODE"):
                hsn = (h.text or "").strip() or hsn
        rows.append({"guid": _txt(el, "GUID") or None, "name": names[0][:200], "aliases": names[1:20], "unit": unit[:20],
                     "group": (_txt(el, "PARENT") or None), "rate": abs(rate) if rate is not None else None,
                     "gst_rate": gst, "hsn": (hsn or None) and hsn[:20], "stock_qty": _num(closing) if closing else None})
    return rows


def parse_parties(root: ET.Element) -> list[dict]:
    rows = []
    for el in root.iter("LEDGER"):
        names = _names(el)
        if not names:
            continue
        gstin = _txt(el, "PARTYGSTIN")
        if not gstin:
            for g in el.iter("GSTIN"):
                gstin = (g.text or "").strip() or gstin
        state = _txt(el, "LEDSTATENAME")
        if not state:
            for st in el.iter("STATE"):
                state = (st.text or "").strip() or state
        phone = re.sub(r"\D", "", _txt(el, "LEDGERMOBILE") or _txt(el, "LEDGERPHONE"))[-10:] or None
        closing = _num(_txt(el, "CLOSINGBALANCE"))
        limit = _num(_txt(el, "CREDITLIMIT"))
        days = _num(_txt(el, "BILLCREDITPERIOD"))
        rows.append({"guid": _txt(el, "GUID") or None, "name": names[0][:200], "phone": phone, "email": (_txt(el, "EMAIL") or None),
                     "gstin": (gstin or None) and gstin[:15], "state": (state or None) and state[:60],
                     # Tally exports debit balances as negative: a dealer who owes us shows "-45000.00"
                     "outstanding": round(-closing, 2) if closing is not None else 0.0,
                     "credit_limit": abs(limit) if limit else None, "credit_days": int(days) if days else None})
    return rows


def parse_import(root: ET.Element) -> dict:
    def total(tag: str) -> int:
        return int(sum(_num(e.text or "") or 0 for e in root.iter(tag)))

    errors = [(e.text or "").strip() for e in root.iter("LINEERROR") if (e.text or "").strip()]
    last = next(((e.text or "").strip() for e in root.iter("LASTVCHID") if (e.text or "").strip()), None)
    return {"created": total("CREATED"), "altered": total("ALTERED"), "errors": total("ERRORS") + total("EXCEPTIONS"),
            "messages": errors[:5], "last_id": last}


def parse_vouchers(root: ET.Element) -> list[dict]:
    return [{"number": _txt(v, "VOUCHERNUMBER") or None, "reference": _txt(v, "REFERENCE"), "narration": _txt(v, "NARRATION"),
             "id": _txt(v, "MASTERID") or None} for v in root.iter("VOUCHER")]


# ================================================================ updating our copy of the masters
def apply_items(db: Session, org_id: int, rows: list[dict]) -> dict:
    existing = list(db.scalars(select(AcctItem).where(AcctItem.org_id == org_id)))
    by_guid = {i.tally_guid: i for i in existing if i.tally_guid}
    by_name = {i.name.strip().lower(): i for i in existing}
    if not rows and by_guid:
        raise TallyError("Tally sent no stock items. Is the right company open in Tally?")
    added = updated = 0
    seen: set[int] = set()
    now = utcnow()
    for r in rows:
        it = by_guid.get(r["guid"]) if r["guid"] else None
        it = it or by_name.get(r["name"].lower())
        if it is None:
            it = AcctItem(org_id=org_id, name=r["name"], created_at=now)
            db.add(it)
            added += 1
        else:
            updated += 1
        it.name, it.unit, it.group, it.tally_guid, it.active, it.updated_at = r["name"], r["unit"], r["group"], r["guid"], True, now
        it.aliases = r["aliases"]
        if r["rate"] is not None:
            it.rate = r["rate"]
        if r["gst_rate"] is not None:
            it.gst_rate = r["gst_rate"]
        if r["hsn"]:
            it.hsn = r["hsn"]
        it.stock_qty = r["stock_qty"]
        db.flush()
        seen.add(it.id)
    removed = 0
    for it in existing:  # gone from Tally: hide it, but keep it for old orders
        if it.tally_guid and it.id not in seen and it.active:
            it.active, it.updated_at = False, now
            removed += 1
    return {"added": added, "updated": updated, "removed": removed}


def apply_parties(db: Session, org_id: int, rows: list[dict]) -> dict:
    existing = list(db.scalars(select(AcctParty).where(AcctParty.org_id == org_id)))
    by_guid = {p.tally_guid: p for p in existing if p.tally_guid}
    by_name = {p.name.strip().lower(): p for p in existing}
    if not rows and by_guid:
        raise TallyError("Tally sent no customer ledgers. Is the right company open in Tally?")
    added = updated = 0
    seen: set[int] = set()
    now = utcnow()
    for r in rows:
        p = by_guid.get(r["guid"]) if r["guid"] else None
        p = p or by_name.get(r["name"].lower())
        if p is None:
            p = AcctParty(org_id=org_id, name=r["name"], kind="customer", created_at=now)
            db.add(p)
            added += 1
        else:
            updated += 1
        p.name, p.tally_guid, p.active, p.updated_at, p.outstanding = r["name"], r["guid"], True, now, r["outstanding"]
        for f in ("phone", "email", "gstin", "state", "credit_limit", "credit_days"):
            if r[f] is not None:  # keep what staff typed here when Tally has nothing
                setattr(p, f, r[f])
        db.flush()
        seen.add(p.id)
    removed = 0
    for p in existing:
        if p.tally_guid and p.id not in seen and p.active:
            p.active, p.updated_at = False, now
            removed += 1
    return {"added": added, "updated": updated, "removed": removed}


# ================================================================ handing out work
def _task(db: Session, org_id: int, kind: str, xml: str, draft: AcctDraft | None = None) -> dict:
    t = AcctTallyTask(org_id=org_id, kind=kind, draft_id=draft.id if draft else None, status="sent")
    db.add(t)
    db.flush()
    return {"id": t.id, "kind": kind, "xml": xml}


def next_task(db: Session, org: Organization, link: AcctTallyLink) -> dict | None:
    """The one thing the bridge should do now, or None."""
    now = utcnow()
    s = settings_for(org)
    for t in db.scalars(select(AcctTallyTask).where(AcctTallyTask.org_id == org.id, AcctTallyTask.status == "sent")):
        if t.created_at > now - LEASE:
            return None  # still working on something
        t.status, t.done_at, t.error = "lost", now, "No reply from the bridge"
        # a lost voucher stays "posting": it gets checked in Tally below before anything is sent again
    db.flush()

    pending = (link.last_sync or {}).get("pending")
    due = link.sync_requested or link.last_sync_at is None or link.last_sync_at < now - SYNC_EVERY
    if pending in ("items", "parties"):  # half-way through a sync (or its last step got lost): carry on
        return _task(db, org.id, pending, (items_request if pending == "items" else parties_request)(s.tally_company))
    if due:
        link.sync_requested = False
        link.last_sync = {**(link.last_sync or {}), "pending": "items", "error": None}
        return _task(db, org.id, "items", items_request(s.tally_company))

    lost = db.scalar(select(AcctDraft).where(AcctDraft.org_id == org.id, AcctDraft.status == "posting").order_by(AcctDraft.approved_at).limit(1))
    if lost:
        return _task(db, org.id, "verify", verify_request(s.tally_company, lost), lost)

    d = db.scalar(select(AcctDraft).where(AcctDraft.org_id == org.id, AcctDraft.status == "approved").order_by(AcctDraft.approved_at).limit(1))
    if d:
        party = db.get(AcctParty, d.party_id) if d.party_id else None
        try:
            if not party:
                raise TallyError("No customer on this order")
            xml = voucher_xml(s, d, party, gst_mode(org, party))
        except TallyError as e:
            d.status, d.error, d.updated_at = "failed", str(e), now
            audit(db, org.id, None, "tally_failed", d, error=str(e))
            return None
        d.status, d.error, d.updated_at = "posting", None, now
        return _task(db, org.id, "post", xml, d)
    return None


def _posted(db: Session, d: AcctDraft, number: str | None, how: str, **detail) -> None:
    d.status, d.posted_at, d.error, d.updated_at = "posted", utcnow(), None, utcnow()
    d.tally_voucher_no = (number or None) and number[:60]
    audit(db, d.org_id, None, "posted", d, how=how, voucher_no=d.tally_voucher_no, **detail)


def apply_result(db: Session, link: AcctTallyLink, task: AcctTallyTask, raw: bytes, bridge_error: str | None) -> dict:
    """What the bridge brought back for one task."""
    now = utcnow()
    task.done_at = now
    d = db.get(AcctDraft, task.draft_id) if task.draft_id else None
    if bridge_error:  # the bridge couldn't reach Tally: nothing happened there
        msg = bridge_error[:300]
        task.status, task.error = "failed", msg
        link.tally_ok, link.tally_error = False, msg
        if task.kind == "post" and d and d.status == "posting":
            d.status, d.updated_at = "approved", now  # try again once Tally is back
        elif task.kind in ("items", "parties"):
            link.last_sync, link.last_sync_at = {"error": msg}, now
        return {"ok": False}

    link.tally_ok, link.tally_error = True, None
    try:
        root = parse(raw)
        if task.kind == "items":
            counts = apply_items(db, task.org_id, parse_items(root))
            link.last_sync = {"items": counts, "pending": "parties"}
            task.result = counts
        elif task.kind == "parties":
            counts = apply_parties(db, task.org_id, parse_parties(root))
            link.last_sync = {"items": (link.last_sync or {}).get("items"), "parties": counts}
            link.last_sync_at = now
            task.result = counts
        elif task.kind == "post" and d and d.status == "posting":
            res = parse_import(root)
            task.result = res
            if res["created"] >= 1 and not res["errors"]:
                _posted(db, d, None, "created", tally_id=res["last_id"])
            else:
                d.status, d.updated_at = "failed", now
                d.error = "; ".join(res["messages"]) or "Tally didn't accept this voucher"
                audit(db, d.org_id, None, "tally_failed", d, error=d.error)
        elif task.kind == "verify" and d and d.status == "posting":
            found = [v for v in parse_vouchers(root) if v["reference"] == ref_of(d) and marker(d) in v["narration"]]
            task.result = {"found": len(found)}
            if found:
                _posted(db, d, found[0]["number"], "found_after_lost_reply")
            elif d.status == "posting":
                d.status, d.updated_at = "approved", now  # never reached Tally: send it again
        task.status = "done"
    except TallyError as e:
        task.status, task.error = "failed", str(e)
        if task.kind in ("items", "parties"):
            link.last_sync, link.last_sync_at = {"error": str(e)}, now
        # an unreadable reply to a post leaves the order "posting", so it is checked in Tally before any resend
    return {"ok": task.status == "done"}


def status_counts(db: Session, org_id: int) -> dict:
    rows = dict(db.execute(select(AcctDraft.status, func.count()).where(AcctDraft.org_id == org_id,
                                                                       AcctDraft.status.in_(("approved", "posting", "failed")))
                           .group_by(AcctDraft.status)).all())
    return {"waiting": rows.get("approved", 0), "posting": rows.get("posting", 0), "failed": rows.get("failed", 0)}

