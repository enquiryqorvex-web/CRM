"""AI Accounts API: item & party masters (Excel import until the Tally Connector syncs them), the Order Taker,
the Approve Inbox (edit, approve, reject), the learning memory and the audit log. See app/accounts.py for the rules."""

from __future__ import annotations

import csv
import io
from datetime import date, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select

from app import accounts as A
from app import accounts_wa
from app.accounts_models import OPEN_DRAFT, AcctAlias, AcctAudit, AcctDraft, AcctItem, AcctParty
from app.ai.billing import NoCredits
from app.ai.llm import get_llm
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.models import User
from app.services import org_tz

router = APIRouter(prefix="/api/accounts", tags=["ai-accounts"])

IMPORT_MAX_ROWS = 20000
DONE = ("approved", "posting", "posted", "failed")  # approved by a person, whatever Tally did since


def _iso(t: datetime | None) -> str | None:
    if t is None:
        return None
    from datetime import UTC

    return (t if t.tzinfo else t.replace(tzinfo=UTC)).isoformat()


def code(d: AcctDraft) -> str:
    return f"ORD-{d.number:04d}"


# ================================================================ meta & settings
@router.get("/meta")
def meta(db: DB, user: CurrentUser):
    ok = A.can_use(user)
    out = {"can_use": ok, "ai_ready": get_llm() is not None}
    if ok:
        org = user.org_id
        out["items"] = db.scalar(select(func.count()).select_from(AcctItem).where(AcctItem.org_id == org, AcctItem.active.is_(True))) or 0
        out["parties"] = db.scalar(select(func.count()).select_from(AcctParty).where(AcctParty.org_id == org, AcctParty.active.is_(True))) or 0
        out["settings"] = A.settings_for(user.org).model_dump()
    return out


@router.put("/settings")
def save_settings(body: A.AccountsSettings, db: DB, user: Manager):
    ok = set(db.scalars(select(User.id).where(User.org_id == user.org_id, User.id.in_(body.user_ids))))
    body.user_ids = [i for i in body.user_ids if i in ok]
    user.org.accounts_settings = body.model_dump()
    db.commit()
    return body.model_dump()


# ================================================================ items
class ItemIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    code: str | None = Field(None, max_length=60)
    unit: str = Field("Nos", min_length=1, max_length=20)
    rate: float | None = Field(None, ge=0)
    gst_rate: float = Field(18, ge=0, le=28)
    hsn: str | None = Field(None, max_length=20)
    stock_qty: float | None = None
    group: str | None = Field(None, max_length=120)
    active: bool = True

    @field_validator("aliases")
    @classmethod
    def _aliases(cls, v):
        return [x.strip()[:100] for x in v if x and x.strip()]


def _item_out(i: AcctItem) -> dict:
    return {"id": i.id, "name": i.name, "aliases": i.aliases or [], "code": i.code, "unit": i.unit, "rate": i.rate, "gst_rate": i.gst_rate,
            "hsn": i.hsn, "stock_qty": i.stock_qty, "group": i.group, "active": i.active, "from_tally": bool(i.tally_guid)}


def _item_or_404(db, user, iid: int) -> AcctItem:
    i = db.get(AcctItem, iid)
    if not i or i.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Item not found")
    return i


def _name_taken(db, model, org_id: int, name: str, exclude: int | None = None) -> bool:
    q = select(model.id).where(model.org_id == org_id, func.lower(model.name) == name.strip().lower())
    if exclude:
        q = q.where(model.id != exclude)
    return db.scalar(q) is not None


@router.get("/items")
def list_items(db: DB, user: CurrentUser, q: str | None = None, include_inactive: bool = False, limit: int = Query(500, le=5000)):
    A.require_user(user)
    query = select(AcctItem).where(AcctItem.org_id == user.org_id)
    if not include_inactive:
        query = query.where(AcctItem.active.is_(True))
    if q and q.strip():
        t = f"%{q.strip().lower()}%"
        query = query.where(or_(func.lower(AcctItem.name).like(t), func.lower(AcctItem.code).like(t), func.lower(AcctItem.group).like(t)))
    return [_item_out(i) for i in db.scalars(query.order_by(AcctItem.name).limit(limit))]


@router.post("/items", status_code=201)
def create_item(body: ItemIn, db: DB, user: CurrentUser):
    A.require_user(user)
    if _name_taken(db, AcctItem, user.org_id, body.name):
        raise HTTPException(status.HTTP_409_CONFLICT, "An item with this name already exists")
    i = AcctItem(org_id=user.org_id, **{**body.model_dump(), "name": body.name.strip()})
    db.add(i)
    db.flush()
    A.audit(db, user.org_id, user, "item_added", item=i.name)
    db.commit()
    return _item_out(i)


@router.put("/items/{iid}")
def update_item(iid: int, body: ItemIn, db: DB, user: CurrentUser):
    A.require_user(user)
    i = _item_or_404(db, user, iid)
    if _name_taken(db, AcctItem, user.org_id, body.name, exclude=i.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "An item with this name already exists")
    if i.tally_guid and body.name.strip() != i.name:
        raise HTTPException(status.HTTP_409_CONFLICT, "This item comes from Tally. Rename it in Tally; it syncs here.")
    before = {k: getattr(i, k) for k in ("name", "rate", "gst_rate", "unit")}
    for k, v in body.model_dump().items():
        setattr(i, k, v.strip() if k == "name" else v)
    i.updated_at = utcnow()
    A.audit(db, user.org_id, user, "item_changed", item=i.name, before=before)
    db.commit()
    return _item_out(i)


# ================================================================ parties
class PartyIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["customer", "supplier"] = "customer"
    phone: str | None = Field(None, max_length=30)
    email: str | None = Field(None, max_length=255)
    gstin: str | None = Field(None, max_length=15)
    state: str | None = Field(None, max_length=60)
    city: str | None = Field(None, max_length=80)
    credit_limit: float | None = Field(None, ge=0)
    credit_days: int | None = Field(None, ge=0, le=365)
    outstanding: float = 0
    active: bool = True

    @field_validator("phone")
    @classmethod
    def _phone(cls, v):
        d = "".join(ch for ch in (v or "") if ch.isdigit())[-10:]
        if v and v.strip() and len(d) < 10:
            raise ValueError("Check the phone number")
        return d or None

    @field_validator("gstin")
    @classmethod
    def _gstin(cls, v):
        v = (v or "").strip().upper() or None
        if v and len(v) != 15:
            raise ValueError("GSTIN has 15 characters")
        return v


def _party_out(p: AcctParty) -> dict:
    return {"id": p.id, "name": p.name, "kind": p.kind, "phone": p.phone, "email": p.email, "gstin": p.gstin, "state": p.state, "city": p.city,
            "credit_limit": p.credit_limit, "credit_days": p.credit_days, "outstanding": p.outstanding, "active": p.active, "from_tally": bool(p.tally_guid)}


def _party_or_404(db, user, pid: int) -> AcctParty:
    p = db.get(AcctParty, pid)
    if not p or p.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Party not found")
    return p


def _phone_taken(db, org_id: int, phone: str | None, exclude: int | None = None) -> AcctParty | None:
    if not phone:
        return None
    q = select(AcctParty).where(AcctParty.org_id == org_id, AcctParty.phone == phone)
    if exclude:
        q = q.where(AcctParty.id != exclude)
    return db.scalar(q)


@router.get("/parties")
def list_parties(db: DB, user: CurrentUser, q: str | None = None, kind: str | None = None, include_inactive: bool = False,
                 limit: int = Query(500, le=5000)):
    A.require_user(user)
    query = select(AcctParty).where(AcctParty.org_id == user.org_id)
    if not include_inactive:
        query = query.where(AcctParty.active.is_(True))
    if kind:
        query = query.where(AcctParty.kind == kind)
    if q and q.strip():
        t = f"%{q.strip().lower()}%"
        query = query.where(or_(func.lower(AcctParty.name).like(t), AcctParty.phone.like(t), func.lower(AcctParty.city).like(t)))
    return [_party_out(p) for p in db.scalars(query.order_by(AcctParty.name).limit(limit))]


@router.post("/parties", status_code=201)
def create_party(body: PartyIn, db: DB, user: CurrentUser):
    A.require_user(user)
    if _name_taken(db, AcctParty, user.org_id, body.name):
        raise HTTPException(status.HTTP_409_CONFLICT, "A party with this name already exists")
    if (o := _phone_taken(db, user.org_id, body.phone)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{o.name} already has this phone number. Orders from it go to one party.")
    p = AcctParty(org_id=user.org_id, **{**body.model_dump(), "name": body.name.strip()})
    db.add(p)
    db.flush()
    A.audit(db, user.org_id, user, "party_added", party=p.name)
    db.commit()
    return _party_out(p)


@router.put("/parties/{pid}")
def update_party(pid: int, body: PartyIn, db: DB, user: CurrentUser):
    A.require_user(user)
    p = _party_or_404(db, user, pid)
    if _name_taken(db, AcctParty, user.org_id, body.name, exclude=p.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "A party with this name already exists")
    if p.tally_guid and body.name.strip() != p.name:
        raise HTTPException(status.HTTP_409_CONFLICT, "This party comes from Tally. Rename the ledger in Tally; it syncs here.")
    if (o := _phone_taken(db, user.org_id, body.phone, exclude=p.id)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{o.name} already has this phone number")
    before = {k: getattr(p, k) for k in ("name", "phone", "credit_limit", "state")}
    for k, v in body.model_dump().items():
        setattr(p, k, v.strip() if k == "name" else v)
    p.updated_at = utcnow()
    A.audit(db, user.org_id, user, "party_changed", party=p.name, before=before)
    db.commit()
    return _party_out(p)


# ================================================================ Excel / CSV import of masters
ITEM_COLS = {"name": ("name", "item", "item name", "stock item"), "unit": ("unit", "uom", "units"), "rate": ("rate", "price", "selling price", "mrp"),
             "gst_rate": ("gst", "gst %", "gst rate", "tax %"), "hsn": ("hsn", "hsn code", "hsn/sac"), "stock_qty": ("stock", "closing stock", "qty", "stock qty"),
             "code": ("code", "item code", "part no"), "group": ("group", "category", "stock group"), "aliases": ("aliases", "alias", "other names")}
PARTY_COLS = {"name": ("name", "party", "party name", "ledger", "ledger name", "customer"), "kind": ("type", "kind"), "phone": ("phone", "mobile", "whatsapp"),
              "email": ("email",), "gstin": ("gstin", "gst no", "gst number"), "state": ("state",), "city": ("city", "place"),
              "credit_limit": ("credit limit", "limit"), "credit_days": ("credit days", "days"), "outstanding": ("outstanding", "balance", "due")}


def _rows(file: UploadFile, raw: bytes) -> list[list]:
    name = (file.filename or "").lower()
    if name.endswith(".csv"):
        return list(csv.reader(io.StringIO(raw.decode("utf-8-sig", errors="replace"))))
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        return [list(r) for r in wb.active.iter_rows(values_only=True)]
    raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "Upload a .xlsx or .csv file")


def _num(v) -> float | None:
    if v in (None, ""):
        return None
    try:
        return float(str(v).replace(",", "").replace("₹", "").replace("%", "").strip())
    except ValueError:
        raise ValueError(f"'{v}' is not a number") from None


@router.post("/import/{kind}")
async def import_masters(kind: Literal["items", "parties"], file: UploadFile, db: DB, user: CurrentUser):
    """Add or update items / parties from an Excel or CSV export (matched by name). Use until the Tally Connector syncs."""
    A.require_user(user)
    raw = await file.read(10 * 1024 * 1024 + 1)
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "File can be up to 10 MB")
    rows = [r for r in _rows(file, raw) if any(c not in (None, "") for c in r)]
    if len(rows) < 2:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The file has no rows below the header")
    if len(rows) > IMPORT_MAX_ROWS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Up to {IMPORT_MAX_ROWS} rows at a time")
    cols = ITEM_COLS if kind == "items" else PARTY_COLS
    head = [str(h or "").strip().lower() for h in rows[0]]
    idx = {f: next((i for i, h in enumerate(head) if h in names), None) for f, names in cols.items()}
    if idx["name"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Couldn't find a Name column. Download the template to see the columns.")
    model = AcctItem if kind == "items" else AcctParty
    existing = {o.name.strip().lower(): o for o in db.scalars(select(model).where(model.org_id == user.org_id))}
    phones = {p.phone: p for p in existing.values() if kind == "parties" and p.phone}
    created = updated = 0
    errors: list[dict] = []
    seen: set[str] = set()
    for n, r in enumerate(rows[1:], start=2):
        get = lambda f: (r[idx[f]] if idx[f] is not None and idx[f] < len(r) else None)  # noqa: E731
        name = str(get("name") or "").strip()
        if not name:
            errors.append({"row": n, "error": "Name is empty"})
            continue
        if name.lower() in seen:
            errors.append({"row": n, "error": f"{name} appears twice in the file"})
            continue
        seen.add(name.lower())
        try:
            if kind == "items":
                data = {"name": name[:200], "unit": str(get("unit") or "").strip()[:20] or None, "rate": _num(get("rate")),
                        "gst_rate": _num(get("gst_rate")), "hsn": str(get("hsn") or "").strip()[:20] or None, "stock_qty": _num(get("stock_qty")),
                        "code": str(get("code") or "").strip()[:60] or None, "group": str(get("group") or "").strip()[:120] or None,
                        "aliases": [a.strip() for a in str(get("aliases") or "").replace(",", ";").split(";") if a.strip()][:20] or None}
                if data["gst_rate"] is not None and not 0 <= data["gst_rate"] <= 28:
                    raise ValueError("GST % must be 0 to 28")
                body = ItemIn(**{k: v for k, v in data.items() if v is not None})
            else:
                kind_v = str(get("kind") or "customer").strip().lower()
                data = {"name": name[:200], "kind": "supplier" if kind_v.startswith(("sup", "vendor", "creditor")) else "customer",
                        "phone": str(get("phone") or "").strip() or None, "email": str(get("email") or "").strip() or None,
                        "gstin": str(get("gstin") or "").strip() or None, "state": str(get("state") or "").strip()[:60] or None,
                        "city": str(get("city") or "").strip()[:80] or None, "credit_limit": _num(get("credit_limit")),
                        "credit_days": int(_num(get("credit_days"))) if _num(get("credit_days")) is not None else None,
                        "outstanding": _num(get("outstanding")) or 0}
                body = PartyIn(**{k: v for k, v in data.items() if v is not None})
        except (ValueError, TypeError) as e:
            msg = e.errors()[0]["msg"] if hasattr(e, "errors") else str(e)
            errors.append({"row": n, "error": f"{name}: {msg.removeprefix('Value error, ')}"})
            continue
        values = body.model_dump(exclude_unset=True)
        o = existing.get(name.lower())
        if kind == "parties" and body.phone and (other := phones.get(body.phone)) and other is not o:
            errors.append({"row": n, "error": f"{name}: phone already used by {other.name}"})
            continue
        if o is None:
            o = model(org_id=user.org_id, **values)
            db.add(o)
            existing[name.lower()] = o
            created += 1
        else:
            for k, v in values.items():
                if k != "name":
                    setattr(o, k, v)
            o.updated_at = utcnow()
            updated += 1
        if kind == "parties" and body.phone:
            phones[body.phone] = o
    A.audit(db, user.org_id, user, f"{kind}_imported", file=(file.filename or "")[:100], created=created, updated=updated, errors=len(errors))
    db.commit()
    return {"created": created, "updated": updated, "errors": errors[:200], "error_count": len(errors)}


@router.get("/import/{kind}/template")
def import_template(kind: Literal["items", "parties"], user: CurrentUser):
    A.require_user(user)
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    if kind == "items":
        ws.append(["Name", "Unit", "Rate", "GST %", "HSN", "Stock", "Code", "Group", "Aliases"])
        ws.append(["Ramco Cement 50kg", "Bag", 380, 28, "2523", 500, "CEM01", "Cement", "ramco; cement"])
        ws.append(['PVC Elbow 1"', "Nos", 12, 18, "3917", 2000, "", "Fittings", "1 inch elbow"])
    else:
        ws.append(["Name", "Type", "Phone", "Email", "GSTIN", "State", "City", "Credit limit", "Credit days", "Outstanding"])
        ws.append(["Ganesh Hardware", "Customer", "9840012345", "", "33ABCDE1234F1Z5", "Tamil Nadu", "Madurai", 200000, 30, 45000])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="qorvex-{kind}-template.xlsx"'})


# ================================================================ drafts (Approve Inbox)
def _draft_or_404(db, user, did: int) -> AcctDraft:
    d = db.get(AcctDraft, did)
    if not d or d.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    return d


def _draft_out(db, user, d: AcctDraft, full: bool = False) -> dict:
    party = db.get(AcctParty, d.party_id) if d.party_id else None
    mode = A.gst_mode(user.org, party)
    out = {
        "id": d.id, "code": code(d), "status": d.status, "source": d.source, "sender": d.sender, "created_at": _iso(d.created_at),
        "party": _party_out(party) if party else None, "party_text": d.party_text, "party_confidence": d.party_confidence,
        "subtotal": d.subtotal, "tax": d.tax, "total": d.total, "confidence": d.confidence, "flags": d.flags or [],
        "line_count": len(d.lines or []), "needs": sum(1 for ln in d.lines or [] if ln.get("issue")),
        "gst_mode": mode, "approved_at": _iso(d.approved_at), "tally_voucher_no": d.tally_voucher_no, "engine": d.engine,
        "tally_error": d.error if d.status == "failed" else None, "confirm_status": d.confirm_status,
    }
    if full:
        names = dict(db.execute(select(User.id, User.name).where(User.id.in_([x for x in (d.approved_by_id, d.created_by_id) if x]))).all())
        out.update({
            "raw_text": d.raw_text, "lines": d.lines or [], "narration": d.narration, "voucher_date": d.voucher_date.isoformat() if d.voucher_date else None,
            "cgst": round(d.tax / 2, 2) if mode == "cgst_sgst" else 0, "sgst": round(d.tax / 2, 2) if mode == "cgst_sgst" else 0,
            "igst": d.tax if mode == "igst" else 0, "reject_reason": d.reject_reason, "error": d.error, "posted_at": _iso(d.posted_at),
            "approved_by": names.get(d.approved_by_id), "created_by": names.get(d.created_by_id),
            "history": [{"action": a.action, "user": a.user_id and db.get(User, a.user_id).name, "detail": a.detail, "at": _iso(a.created_at)}
                        for a in db.scalars(select(AcctAudit).where(AcctAudit.draft_id == d.id).order_by(AcctAudit.id))],
        })
    return out


@router.get("/drafts")
def list_drafts(db: DB, user: CurrentUser, view: Literal["inbox", "approved", "rejected", "all"] = "inbox", limit: int = Query(200, le=1000)):
    A.require_user(user)
    q = select(AcctDraft).where(AcctDraft.org_id == user.org_id)
    if view == "inbox":
        q = q.where(AcctDraft.status.in_(OPEN_DRAFT)).order_by(AcctDraft.status == "ready", AcctDraft.created_at)  # yellow first, oldest first
    elif view == "approved":
        q = q.where(AcctDraft.status.in_(("approved", "posting", "posted", "failed"))).order_by(AcctDraft.approved_at.desc())
    elif view == "rejected":
        q = q.where(AcctDraft.status == "rejected").order_by(AcctDraft.updated_at.desc())
    else:
        q = q.order_by(AcctDraft.created_at.desc())
    return [_draft_out(db, user, d) for d in db.scalars(q.limit(limit))]


class OrderIn(BaseModel):
    text: str = Field(min_length=2, max_length=20000)
    party_id: int | None = None


@router.post("/drafts", status_code=201)
def create_draft(body: OrderIn, db: DB, user: CurrentUser):
    """Paste an order (or forward it here): the AI reads it and prepares the sales entry."""
    A.require_user(user)
    if body.party_id:
        _party_or_404(db, user, body.party_id)
    if not db.scalar(select(AcctItem.id).where(AcctItem.org_id == user.org_id, AcctItem.active.is_(True)).limit(1)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Add your items first (Items → Import from Excel, or connect Tally)")
    try:
        d = A.build_draft(db, user.org, body.text.strip(), user=user, party_id=body.party_id)
    except NoCredits as e:
        raise HTTPException(status.HTTP_402_PAYMENT_REQUIRED, e.message) from e
    db.commit()
    return _draft_out(db, user, d, full=True)


@router.get("/drafts/{did}")
def get_draft(did: int, db: DB, user: CurrentUser):
    A.require_user(user)
    return _draft_out(db, user, _draft_or_404(db, user, did), full=True)


class LineIn(BaseModel):
    id: str | None = None  # existing line; empty = a new line
    text: str | None = Field(None, max_length=200)
    item_id: int | None = None
    qty: float | None = Field(None, ge=0, le=10_000_000)
    rate: float | None = Field(None, ge=0)


class DraftPatch(BaseModel):
    party_id: int | None = None
    lines: list[LineIn] | None = Field(None, max_length=100)
    narration: str | None = Field(None, max_length=500)
    voucher_date: date | None = None


@router.patch("/drafts/{did}")
def edit_draft(did: int, body: DraftPatch, db: DB, user: CurrentUser):
    """Fix what the AI got wrong. Picking the right item teaches the AI for this customer."""
    A.require_user(user)
    d = _draft_or_404(db, user, did)
    if d.status not in OPEN_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only orders waiting in the inbox can be changed")
    changes: list[str] = []
    if body.party_id is not None:
        p = _party_or_404(db, user, body.party_id)
        if p.id != d.party_id or (d.party_confidence or 0) < 1:
            changes.append(f"customer → {p.name}")
        d.party_id, d.party_confidence = p.id, 1.0
    learned = 0
    if body.lines is not None:
        items = {i.id: i for i in db.scalars(select(AcctItem).where(AcctItem.org_id == user.org_id, AcctItem.id.in_(
            [ln.item_id for ln in body.lines if ln.item_id])))}
        if any(ln.item_id and ln.item_id not in items for ln in body.lines):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown item")
        old = {ln["id"]: ln for ln in d.lines or []}
        cat = None
        new_lines = []
        for li in body.lines:
            if li.id and li.id in old:
                ln = dict(old[li.id])
                if li.item_id and (li.item_id != ln.get("item_id") or not ln.get("sure")):
                    if li.item_id != ln.get("item_id"):
                        changes.append(f"'{ln['text']}' → {items[li.item_id].name}")
                    ln.update(item_id=li.item_id, sure=True, confidence=1.0, rate_set=False)
                    if A.learn(db, user.org_id, d.party_id, ln["text"], li.item_id, user):
                        learned += 1
            else:
                text = (li.text or (items[li.item_id].name if li.item_id else "")).strip()
                if not text:
                    raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "A new line needs an item")
                if li.item_id:
                    ln = {"id": A._line_id(), "text": text[:200], "qty": None, "unit": None, "item_id": li.item_id, "confidence": 1.0, "sure": True,
                          "learned": False, "options": [], "rate": None, "rate_set": False}
                else:
                    cat = cat or A.Catalog(db, user.org_id, d.party_id)
                    ln = A.make_line(cat, text, None, None)
                changes.append(f"added {text[:60]}")
            if li.qty is not None and li.qty != ln.get("qty"):
                changes.append(f"qty {ln.get('qty')} → {li.qty:g} for {ln['text'][:40]}")
                ln["qty"] = li.qty
            if li.rate is not None and li.rate != ln.get("rate"):
                changes.append(f"rate {ln.get('rate')} → {li.rate:g} for {ln['text'][:40]}")
                ln["rate"], ln["rate_set"] = li.rate, True
            new_lines.append(ln)
        removed = [old[k]["text"] for k in old if k not in {ln["id"] for ln in new_lines}]
        changes += [f"removed {t[:60]}" for t in removed]
        d.lines = new_lines
    if body.narration is not None:
        d.narration = body.narration.strip() or None
    if body.voucher_date is not None:
        d.voucher_date = body.voucher_date
    A.recompute(db, user.org, d)
    if changes or learned:
        A.audit(db, user.org_id, user, "edited", d, changes=changes[:30], learned=learned, status=d.status)
    db.commit()
    return _draft_out(db, user, d, full=True)


class ApproveIn(BaseModel):
    acknowledge: bool = False  # "yes, I've seen the credit / stock warnings"


@router.post("/drafts/{did}/approve")
def approve(did: int, body: ApproveIn, bg: BackgroundTasks, db: DB, user: CurrentUser):
    A.require_user(user)
    d = _draft_or_404(db, user, did)
    if d.status not in OPEN_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "This order isn't waiting for approval")
    A.recompute(db, user.org, d)  # prices / stock / credit as of now
    if not d.party_id or (d.party_confidence or 0) < 1 and any(f["code"] == "party" for f in d.flags):
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "party", "message": "Confirm the customer first"})
    bad = [ln for ln in d.lines if ln.get("issue") and not ln["issue"].startswith("Only ")]
    if not d.lines or bad:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "lines", "message": f"Fix {len(bad) or 'the'} line(s) first: "
                                                       + "; ".join(f"{ln['text']}: {ln['issue']}" for ln in bad[:3])})
    warn = [f for f in d.flags if f["code"] in ("credit", "stock", "duplicate")]
    if warn and not body.acknowledge:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "confirm", "message": "Please confirm these warnings", "flags": warn})
    d.status, d.approved_by_id, d.approved_at = "approved", user.id, utcnow()
    A.audit(db, user.org_id, user, "approved", d, total=d.total, warnings=[f["text"] for f in warn] or None)
    db.commit()
    if A.settings_for(user.org).confirm_to_dealer:
        bg.add_task(accounts_wa.confirm, d.id)  # the confirmed bill back to the dealer on WhatsApp
    return _draft_out(db, user, d, full=True)


@router.post("/drafts/{did}/confirm")
def send_confirmation(did: int, db: DB, user: CurrentUser):
    """Send (again) the confirmed bill to the dealer on WhatsApp."""
    A.require_user(user)
    d = _draft_or_404(db, user, did)
    if d.status not in ("approved", "posting", "posted"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Approve the order first")
    if d.confirm_status == "sent":
        raise HTTPException(status.HTTP_409_CONFLICT, "Already sent")
    d.confirm_status = None
    db.commit()
    res = accounts_wa.confirm(d.id, force=True)
    db.refresh(d)
    if res != "sent":
        why = "No WhatsApp chat with this dealer yet" if res == "no_chat" else res[8:] if res and res.startswith("failed: ") else "Couldn't send"
        raise HTTPException(status.HTTP_409_CONFLICT, why)
    return _draft_out(db, user, d, full=True)


class RejectIn(BaseModel):
    reason: str = Field(min_length=2, max_length=300)


@router.post("/drafts/{did}/reject")
def reject(did: int, body: RejectIn, db: DB, user: CurrentUser):
    A.require_user(user)
    d = _draft_or_404(db, user, did)
    if d.status not in OPEN_DRAFT:
        raise HTTPException(status.HTTP_409_CONFLICT, "This order isn't waiting for approval")
    d.status, d.reject_reason, d.updated_at = "rejected", body.reason.strip(), utcnow()
    A.audit(db, user.org_id, user, "rejected", d, reason=d.reject_reason)
    db.commit()
    return _draft_out(db, user, d, full=True)


# ================================================================ learning memory & summary
@router.get("/memory")
def memory(db: DB, user: CurrentUser):
    A.require_user(user)
    rows = db.execute(select(AcctAlias, AcctItem.name, AcctParty.name).join(AcctItem, AcctItem.id == AcctAlias.item_id)
                      .outerjoin(AcctParty, AcctParty.id == AcctAlias.party_id).where(AcctAlias.org_id == user.org_id)
                      .order_by(AcctAlias.updated_at.desc()).limit(500)).all()
    return [{"id": a.id, "phrase": a.phrase, "item": i, "party": p, "uses": a.uses, "updated_at": _iso(a.updated_at)} for a, i, p in rows]


@router.delete("/memory/{aid}", status_code=204)
def forget(aid: int, db: DB, user: CurrentUser):
    A.require_user(user)
    a = db.get(AcctAlias, aid)
    if not a or a.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    A.audit(db, user.org_id, user, "forgot", phrase=a.phrase)
    db.delete(a)
    db.commit()


@router.get("/summary")
def summary(db: DB, user: CurrentUser):
    A.require_user(user)
    org = user.org_id
    tz = org_tz(user.org.timezone)
    lo = datetime.combine(datetime.now(tz).date(), datetime.min.time(), tz)
    count = lambda *w: db.scalar(select(func.count()).select_from(AcctDraft).where(AcctDraft.org_id == org, *w)) or 0  # noqa: E731
    created = db.scalars(select(AcctAudit.detail).where(AcctAudit.org_id == org, AcctAudit.action == "created",
                                                        AcctAudit.created_at >= utcnow() - timedelta(days=30))).all()
    green = sum(1 for x in created if (x or {}).get("status") == "ready")
    return {
        "ready": count(AcctDraft.status == "ready"), "needs_review": count(AcctDraft.status == "needs_review"),
        "approved_today": count(AcctDraft.status.in_(DONE), AcctDraft.approved_at >= lo),
        "approved_today_value": round(db.scalar(select(func.coalesce(func.sum(AcctDraft.total), 0)).where(
            AcctDraft.org_id == org, AcctDraft.status.in_(DONE), AcctDraft.approved_at >= lo)) or 0, 2),
        "waiting_for_tally": count(AcctDraft.status.in_(("approved", "posting"))),
        "tally_failed": count(AcctDraft.status == "failed"),
        "in_tally_today": count(AcctDraft.status == "posted", AcctDraft.posted_at >= lo),
        "green_rate": round(100 * green / len(created)) if created else None, "orders_30d": len(created),
        "learned": db.scalar(select(func.count()).select_from(AcctAlias).where(AcctAlias.org_id == org)) or 0,
    }
