"""Tally Connector API. People: connect (bridge key), status, sync now, retry, download the bridge.
The bridge (X-Bridge-Key header): ask for work, bring back Tally's reply. Rules live in app/tally.py."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select

from app import accounts as A
from app import tally as T
from app.accounts_models import AcctDraft, AcctTallyLink, AcctTallyTask
from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, CurrentUser, Manager
from app.models import Organization

router = APIRouter(prefix="/api/accounts/tally", tags=["ai-accounts"])
bridge_router = APIRouter(prefix="/api/accounts/tally/bridge", tags=["ai-accounts"])

BRIDGE_FILE = Path(__file__).resolve().parent.parent / "tally_bridge.cmd"
LABELS = {"items": "Reading stock items", "parties": "Reading customers", "post": "Posting", "verify": "Checking"}


def _iso(t: datetime | None) -> str | None:
    return None if t is None else (t if t.tzinfo else t.replace(tzinfo=UTC)).isoformat()


def _aware(t: datetime | None) -> datetime | None:
    return None if t is None else (t if t.tzinfo else t.replace(tzinfo=UTC))


def _link(db, org_id: int) -> AcctTallyLink | None:
    return db.scalar(select(AcctTallyLink).where(AcctTallyLink.org_id == org_id))


# ================================================================ people
@router.get("/status")
def tally_status(db: DB, user: CurrentUser):
    A.require_user(user)
    link = _link(db, user.org_id)
    out = {"connected": bool(link), **T.status_counts(db, user.org_id)}
    if link:
        seen = _aware(link.last_seen_at)
        out.update({
            "key_hint": link.key_hint, "created_at": _iso(link.created_at), "last_seen_at": _iso(seen),
            "online": bool(seen and seen > _aware(utcnow()) - T.ONLINE), "bridge_version": link.bridge_version,
            "tally_ok": link.tally_ok, "tally_error": link.tally_error, "last_sync_at": _iso(link.last_sync_at),
            "last_sync": link.last_sync, "sync_requested": link.sync_requested,
        })
        tasks = db.scalars(select(AcctTallyTask).where(AcctTallyTask.org_id == user.org_id).order_by(AcctTallyTask.id.desc()).limit(8))
        out["recent"] = [{"kind": t.kind, "status": t.status, "error": t.error, "at": _iso(t.done_at or t.created_at)} for t in tasks]
    return out


@router.post("/key")
def make_key(db: DB, user: Manager):
    """Connect Tally, or replace the key (the old bridge stops working)."""
    key, digest, hint = T.new_key()
    link = _link(db, user.org_id)
    if link:
        link.key_hash, link.key_hint, link.created_by_id, link.created_at = digest, hint, user.id, utcnow()
        link.last_seen_at = None
        A.audit(db, user.org_id, user, "tally_key_replaced")
    else:
        db.add(AcctTallyLink(org_id=user.org_id, key_hash=digest, key_hint=hint, created_by_id=user.id, sync_requested=True))
        A.audit(db, user.org_id, user, "tally_connected")
    db.commit()
    return {"key": key, "key_hint": hint}


@router.delete("/key", status_code=204)
def disconnect(db: DB, user: Manager):
    link = _link(db, user.org_id)
    if link:
        db.delete(link)
        A.audit(db, user.org_id, user, "tally_disconnected")
        db.commit()


@router.post("/sync")
def sync_now(db: DB, user: CurrentUser):
    A.require_user(user)
    link = _link(db, user.org_id)
    if not link:
        raise HTTPException(status.HTTP_409_CONFLICT, "Connect Tally first")
    link.sync_requested = True
    db.commit()
    return {"ok": True}


@router.post("/drafts/{did}/retry")
def retry(did: int, db: DB, user: CurrentUser):
    """Send a voucher Tally turned down again (after fixing the ledger / item in Tally)."""
    A.require_user(user)
    d = db.get(AcctDraft, did)
    if not d or d.org_id != user.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    if d.status != "failed":
        raise HTTPException(status.HTTP_409_CONFLICT, "Only orders Tally turned down can be sent again")
    d.status, d.error, d.updated_at = "approved", None, utcnow()
    A.audit(db, user.org_id, user, "tally_retry", d)
    db.commit()
    return {"ok": True}


class SettingsIn(BaseModel):
    tally_company: str = Field("", max_length=200)
    sales_voucher_type: str = Field("Sales", min_length=1, max_length=100)
    sales_ledger: str = Field("Sales", min_length=1, max_length=200)
    cgst_ledger: str = Field("CGST", min_length=1, max_length=200)
    sgst_ledger: str = Field("SGST", min_length=1, max_length=200)
    igst_ledger: str = Field("IGST", min_length=1, max_length=200)
    godown: str = Field("Main Location", min_length=1, max_length=200)


@router.put("/settings")
def save_tally_settings(body: SettingsIn, db: DB, user: Manager):
    """Only the Tally names; the rest of the AI Accounts settings stay as they are."""
    cur = dict(user.org.accounts_settings or {})
    cur.update({k: v.strip() for k, v in body.model_dump().items()})
    user.org.accounts_settings = A.AccountsSettings(**cur).model_dump()
    db.commit()
    return user.org.accounts_settings


@router.get("/bridge-file")
def bridge_file(request: Request, user: CurrentUser):
    A.require_user(user)
    base = (get_settings().public_api_url.strip().rstrip("/") or (request.headers.get("origin") or "").rstrip("/")
            or str(request.base_url).rstrip("/"))
    # bytes, not read_text: cmd.exe needs the CRLF line ends kept
    body = BRIDGE_FILE.read_bytes().decode("utf-8").replace("__SERVER__", base.replace("'", ""))
    return Response(body.encode("utf-8"), media_type="application/octet-stream",
                    headers={"Content-Disposition": 'attachment; filename="Qorvex Tally Bridge.cmd"'})


# ================================================================ the bridge
def bridge_link(db: DB, x_bridge_key: Annotated[str | None, Header()] = None) -> AcctTallyLink:
    link = db.scalar(select(AcctTallyLink).where(AcctTallyLink.key_hash == T.hash_key(x_bridge_key))) if x_bridge_key else None
    if not link:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bridge key not recognised")
    org = db.get(Organization, link.org_id)
    if not org or not org.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Company account suspended")
    return link


Bridge = Annotated[AcctTallyLink, Depends(bridge_link)]


class PollIn(BaseModel):
    version: str | None = Field(None, max_length=20)
    tally_ok: bool = False
    tally_error: str | None = Field(None, max_length=300)


@bridge_router.post("/poll")
def poll(body: PollIn, db: DB, link: Bridge):
    link.last_seen_at, link.bridge_version = utcnow(), body.version
    link.tally_ok, link.tally_error = body.tally_ok, (None if body.tally_ok else body.tally_error)
    task = T.next_task(db, db.get(Organization, link.org_id), link) if body.tally_ok else None
    db.commit()
    if not task:
        return {"tasks": [], "wait": 15 if body.tally_ok else 30}
    label = LABELS[task["kind"]]
    if task["kind"] in ("post", "verify"):
        t = db.get(AcctTallyTask, task["id"])
        d = db.get(AcctDraft, t.draft_id)
        label = f"{label} ORD-{d.number:04d}"
    return {"tasks": [{**task, "label": label}], "wait": 1}


@bridge_router.post("/result/{tid}")
async def result(tid: int, request: Request, db: DB, link: Bridge, x_bridge_error: Annotated[str | None, Header()] = None):
    t = db.get(AcctTallyTask, tid)
    if not t or t.org_id != link.org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    if t.status not in ("sent", "lost"):
        return {"ok": False, "message": "Already done"}
    size = int(request.headers.get("content-length") or 0)
    if size > T.MAX_REPLY:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Reply too large")
    raw = await request.body()
    if len(raw) > T.MAX_REPLY:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Reply too large")
    out = T.apply_result(db, link, t, raw, unquote(x_bridge_error) if x_bridge_error else None)
    db.commit()
    return {**out, "message": _message(db, t)}


def _message(db, t: AcctTallyTask) -> str:
    """One line for the bridge window."""
    if t.status != "done":
        return f"Not done: {t.error}"
    r = t.result or {}
    if t.kind in ("items", "parties"):
        what = "items" if t.kind == "items" else "customers"
        return f"{what.capitalize()}: {r.get('added', 0)} new, {r.get('updated', 0)} updated, {r.get('removed', 0)} removed"
    d = db.get(AcctDraft, t.draft_id) if t.draft_id else None
    code = f"ORD-{d.number:04d}" if d else "Order"
    if d and d.status == "posted":
        return f"{code} is in Tally"
    if d and d.status == "failed":
        return f"Tally turned down {code}: {d.error}"
    return f"{code}: will send again"
