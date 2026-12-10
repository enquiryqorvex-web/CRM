"""Lead integrations: connect sources, see what arrived, and the public capture URL they push to.

Public capture URL: /api/capture/<token>. The token is random and per connection; an unknown token is a 404
(never "some default company"). A paused source still answers 200 so the sender doesn't retry forever,
but the lead is only logged, not created.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import defaultdict, deque
from datetime import timedelta
from typing import Literal
from urllib.parse import parse_qsl

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import utcnow
from app.deps import DB, Manager
from app.integration_models import Integration, IntegrationEvent
from app.integrations import meta, providers, sheets, sync
from app.integrations.intake import PullError
from app.integrations.intake import LABEL, capture
from app.models import User
from app.whatsapp.crypto import decrypt, encrypt

router = APIRouter(prefix="/api/integrations", tags=["integrations"])
capture_router = APIRouter(prefix="/api/capture", tags=["integrations"])

CATALOG = [
    {"provider": "justdial", "label": "JustDial", "group": "Lead marketplaces", "how": "push", "ready": True,
     "blurb": "Enquiries from your JustDial listing arrive as leads within seconds."},
    {"provider": "indiamart", "label": "IndiaMART", "group": "Lead marketplaces", "how": "pull", "ready": True,
     "blurb": "Buyer enquiries, PNS calls and buy leads from IndiaMART Lead Manager, every 10 minutes."},
    {"provider": "google_sheets", "label": "Google Sheets", "group": "Data sync", "how": "both", "ready": True,
     "blurb": "New rows in a sheet or Google Form responses become leads. No Google login needed."},
    {"provider": "meta", "label": "Meta Lead Ads", "group": "Ads & social", "how": "both", "ready": True,
     "blurb": "Facebook and Instagram lead-form submissions, with campaign and ad names."},
    {"provider": "shopify", "label": "Shopify", "group": "E-commerce", "how": "push", "ready": True,
     "blurb": "New customers, orders and abandoned checkouts from your store, signed by Shopify."},
]
READY = {c["provider"] for c in CATALOG if c["ready"]}
SECRETS = {"indiamart": {"crm_key"}, "meta": {"app_secret"}, "shopify": {"webhook_secret"}}
SHOPIFY_KINDS = ("customer", "order", "checkout")  # saved encrypted as <name>_enc, never sent back
SETTINGS: dict[str, set[str]] = {"google_sheets": {"mode", "sheet_url", "import_existing", "tab"}, "shopify": {"kinds"}}  # plain settings


# ---------------------------------------------------------------- schemas
class IntegrationIn(BaseModel):
    provider: Literal["justdial", "indiamart", "google_sheets", "meta", "shopify"]
    name: str | None = Field(None, max_length=120)
    enabled: bool = True
    assign_mode: Literal["round_robin", "owner", "unassigned"] = "round_robin"
    assign_user_ids: list[int] = Field(default_factory=list, max_length=200)
    owner_id: int | None = None
    tags: list[str] = Field(default_factory=list, max_length=10)
    config: dict = Field(default_factory=dict)


class IntegrationUpdate(BaseModel):
    name: str | None = Field(None, max_length=120)
    enabled: bool | None = None
    assign_mode: Literal["round_robin", "owner", "unassigned"] | None = None
    assign_user_ids: list[int] | None = Field(None, max_length=200)
    owner_id: int | None = None
    tags: list[str] | None = Field(None, max_length=10)
    config: dict | None = None


# ---------------------------------------------------------------- helpers
def capture_path(integ: Integration) -> str:
    return f"/api/capture/{integ.token}"


def public_base(request: Request) -> str:
    """PUBLIC_API_URL if set; else empty and the browser shows its own address (fine behind the same domain)."""
    return get_settings().public_api_url.strip().rstrip("/")


def integration_out(db: Session, i: Integration, *, base: str = "") -> dict:
    since = utcnow() - timedelta(days=1)
    today = db.scalar(select(func.count()).select_from(IntegrationEvent).where(
        IntegrationEvent.integration_id == i.id, IntegrationEvent.status == "created", IntegrationEvent.created_at >= since, IntegrationEvent.test.is_(False)))
    failed = db.scalar(select(func.count()).select_from(IntegrationEvent).where(
        IntegrationEvent.integration_id == i.id, IntegrationEvent.status == "failed", IntegrationEvent.created_at >= since))
    return {
        "id": i.id, "provider": i.provider, "label": LABEL.get(i.provider, i.provider), "name": i.name, "enabled": i.enabled,
        "capture_path": capture_path(i), "capture_url": (base + capture_path(i)) if base else None,
        "assign_mode": i.assign_mode, "assign_user_ids": i.assign_user_ids or [], "owner_id": i.owner_id, "tags": i.tags or [],
        "config": {k: v for k, v in (i.config or {}).items() if not k.endswith("_enc")},
        "has_secret": {k[:-4]: True for k in (i.config or {}) if k.endswith("_enc")},
        "leads_created": i.leads_created or 0, "leads_24h": today or 0, "failed_24h": failed or 0,
        "last_event_at": i.last_event_at, "last_sync_at": i.last_sync_at, "last_try_at": i.last_try_at,
        "next_sync_at": sync.next_sync(i), "last_error": i.last_error, "last_error_at": i.last_error_at,
        "created_at": i.created_at,
    }


def apply_config(i: Integration, incoming: dict) -> None:
    """Merge settings. A secret: non-empty string = replace, "" = remove, absent/None = keep."""
    cfg = dict(i.config or {})
    secrets_ = SECRETS.get(i.provider, set())
    for k, v in incoming.items():
        if k in secrets_:
            if v is None:
                continue
            v = str(v).strip()
            if len(v) > 500:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That key looks too long")
            if v:
                cfg[k + "_enc"] = encrypt(v)
            else:
                cfg.pop(k + "_enc", None)
        elif k in SETTINGS.get(i.provider, set()):
            cfg[k] = _setting(k, v)
    if cfg.get("sheet_url") != (i.config or {}).get("sheet_url"):
        cfg["sheet_id"], cfg["gid"] = sheets.parse_url(cfg["sheet_url"]) if cfg.get("sheet_url") else (None, None)
        i.sync_cursor = None  # a different sheet: read its baseline again
    if cfg != (i.config or {}):
        i.config = cfg
        if i.provider in sync.PULLERS:  # new key or sheet: start fresh, and let the first pull run now
            i.last_try_at, i.last_error, i.last_error_at = None, None, None


def _setting(k: str, v):
    bad = HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Invalid {k}")
    if k == "mode":
        if v not in ("script", "link"):
            raise bad
        return v
    if k == "import_existing":
        return bool(v)
    if k == "kinds":
        if not isinstance(v, list) or not set(v) <= set(SHOPIFY_KINDS):
            raise bad
        return [x for x in SHOPIFY_KINDS if x in v]
    v = ("" if v is None else str(v)).strip()
    if k == "sheet_url":
        if v:
            try:
                sheets.parse_url(v)
            except ValueError as e:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
        return v[:500] or None
    return v[:100] or None


def _get(db: Session, user: User, integration_id: int) -> Integration:
    i = db.scalar(select(Integration).where(Integration.id == integration_id, Integration.org_id == user.org_id))
    if not i:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Integration not found")
    return i


def _check_users(db: Session, user: User, ids: list[int], owner_id: int | None) -> None:
    want = set(ids) | ({owner_id} if owner_id else set())
    if not want:
        return
    found = set(db.scalars(select(User.id).where(User.org_id == user.org_id, User.id.in_(want), User.is_active.is_(True))))
    if found != want:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick active people from your team")


def _clean_tags(tags: list[str]) -> list[str]:
    return list(dict.fromkeys(t.strip()[:30] for t in tags if t and t.strip()))


# ---------------------------------------------------------------- staff endpoints
@router.get("/catalog")
def catalog(user: Manager):
    return CATALOG


@router.get("")
def list_integrations(request: Request, db: DB, user: Manager):
    base = public_base(request)
    rows = db.scalars(select(Integration).where(Integration.org_id == user.org_id).order_by(Integration.created_at)).all()
    return [integration_out(db, i, base=base) for i in rows]


@router.post("", status_code=201)
def create(body: IntegrationIn, request: Request, db: DB, user: Manager):
    if body.provider not in READY:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{LABEL[body.provider]} isn't available yet")
    _check_users(db, user, body.assign_user_ids, body.owner_id)
    if body.assign_mode == "owner" and not body.owner_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick who gets these leads")
    i = Integration(org_id=user.org_id, provider=body.provider, name=(body.name or "").strip() or LABEL[body.provider], enabled=body.enabled,
                    token=secrets.token_urlsafe(32), config={}, assign_mode=body.assign_mode, assign_user_ids=body.assign_user_ids,
                    owner_id=body.owner_id, tags=_clean_tags(body.tags), created_by_id=user.id)
    if body.provider == "google_sheets":
        body.config.setdefault("mode", "script")
    apply_config(i, body.config)
    if body.provider == "shopify":
        i.config = {**(i.config or {}), "kinds": list(SHOPIFY_KINDS)}
    if body.provider == "meta":
        i.config = {**(i.config or {}), "verify_token": secrets.token_urlsafe(18)}
    db.add(i)
    db.commit()
    return integration_out(db, i, base=public_base(request))


@router.get("/{integration_id}")
def get_integration(integration_id: int, request: Request, db: DB, user: Manager):
    return integration_out(db, _get(db, user, integration_id), base=public_base(request))


@router.put("/{integration_id}")
def update(integration_id: int, body: IntegrationUpdate, request: Request, db: DB, user: Manager):
    i = _get(db, user, integration_id)
    data = body.model_dump(exclude_unset=True)
    _check_users(db, user, data.get("assign_user_ids") or [], data.get("owner_id"))
    if "name" in data and data["name"]:
        i.name = data["name"].strip()
    for k in ("enabled", "assign_mode", "assign_user_ids"):
        if data.get(k) is not None:
            setattr(i, k, data[k])
    if "owner_id" in data:
        i.owner_id = data["owner_id"]
    if data.get("tags") is not None:
        i.tags = _clean_tags(data["tags"])
    if data.get("config") is not None:
        apply_config(i, data["config"])
    if i.assign_mode == "owner" and not i.owner_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Pick who gets these leads")
    if data.get("enabled"):
        i.last_error = None
    db.commit()
    return integration_out(db, i, base=public_base(request))


@router.delete("/{integration_id}", status_code=204)
def delete(integration_id: int, db: DB, user: Manager):
    """Disconnect. Leads already captured stay; the capture URL stops working."""
    i = _get(db, user, integration_id)
    db.query(IntegrationEvent).filter(IntegrationEvent.integration_id == i.id).delete(synchronize_session=False)
    db.delete(i)
    db.commit()


@router.post("/{integration_id}/regenerate")
def regenerate(integration_id: int, request: Request, db: DB, user: Manager):
    i = _get(db, user, integration_id)
    i.token = secrets.token_urlsafe(32)
    db.commit()
    return integration_out(db, i, base=public_base(request))


def _fill(v, n: int):
    if isinstance(v, str):
        return v.format(n=n)
    if isinstance(v, dict):
        return {k: _fill(x, n) for k, x in v.items()}
    if isinstance(v, list):
        return [_fill(x, n) for x in v]
    return v


@router.post("/{integration_id}/test")
def send_test(integration_id: int, db: DB, user: Manager):
    """Push a sample lead through exactly the path a real one takes."""
    i = _get(db, user, integration_id)
    sample = providers.SAMPLES.get(i.provider)
    if not sample:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "No test available for this source")
    n = int(time.time()) % 1000
    payload = _fill(sample, n)
    res = capture(db, i, providers.READERS[i.provider](payload), test=True)
    db.commit()
    return {"status": res.status, "lead_id": res.lead_id, "error": res.error}


class MetaPageIn(BaseModel):
    token: str = Field(min_length=20, max_length=1000)
    page_id: str | None = Field(None, max_length=40)


@router.post("/{integration_id}/meta/page")
def meta_page(integration_id: int, body: MetaPageIn, request: Request, db: DB, user: Manager):
    """Connect a Facebook Page by token (a Page token, or a user token of a Page admin)."""
    i = _get(db, user, integration_id)
    if i.provider != "meta":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Not a Meta connection")
    try:
        page = meta.resolve_page(body.token.strip(), (body.page_id or "").strip() or None)
    except PullError as e:
        raise HTTPException(e.status, str(e)) from e
    cfg = dict(i.config or {})
    if cfg.get("page_id") != page["id"]:
        i.last_sync_at = None  # another Page: look back again
    cfg.update(page_id=page["id"], page_name=page["name"], page_token_enc=encrypt(page["token"]))
    i.config = cfg
    i.last_try_at, i.last_error, i.last_error_at = None, None, None
    if i.name == LABEL["meta"]:
        i.name = page["name"][:120]
    db.commit()
    return integration_out(db, i, base=public_base(request))


@router.delete("/{integration_id}/meta/page")
def meta_page_remove(integration_id: int, request: Request, db: DB, user: Manager):
    i = _get(db, user, integration_id)
    i.config = {k: v for k, v in (i.config or {}).items() if k not in ("page_id", "page_name", "page_token_enc")}
    db.commit()
    return integration_out(db, i, base=public_base(request))


@router.post("/{integration_id}/meta/subscribe")
def meta_subscribe(integration_id: int, db: DB, user: Manager):
    """Ask Meta to send this Page's leads to the app the token belongs to (instant delivery)."""
    i = _get(db, user, integration_id)
    if i.provider != "meta" or meta.not_ready(i):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Connect your Facebook Page first")
    try:
        res = meta.post(f"{i.config['page_id']}/subscribed_apps", {"subscribed_fields": "leadgen"}, meta.token(i))
    except PullError as e:
        raise HTTPException(e.status, str(e)) from e
    return {"ok": bool(res.get("success", True))}


@router.post("/{integration_id}/sync")
def sync_now(integration_id: int, request: Request, db: DB, user: Manager):
    """Pull now (IndiaMART, a sheet by link). Errors come back with the source's reason, in plain words."""
    i = _get(db, user, integration_id)
    if i.provider not in sync.PULLERS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "This source sends leads itself; nothing to pull")
    if not i.enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "Switch it on first")
    try:
        result = sync.run(db, i)
    except PullError as e:
        raise HTTPException(e.status, str(e)) from e
    return {"result": result, "integration": integration_out(db, db.get(Integration, integration_id), base=public_base(request))}


@router.get("/{integration_id}/events")
def events(integration_id: int, db: DB, user: Manager, status_: str | None = None, limit: int = 50):
    i = _get(db, user, integration_id)
    q = select(IntegrationEvent).where(IntegrationEvent.integration_id == i.id)
    q = q.where(IntegrationEvent.status == status_) if status_ else q.where(IntegrationEvent.status != "baseline")
    rows = db.scalars(q.order_by(IntegrationEvent.created_at.desc()).limit(max(1, min(limit, 200)))).all()
    return [{"id": e.id, "external_id": e.external_id, "status": e.status, "lead_id": e.lead_id, "summary": e.summary, "error": e.error,
             "payload": e.payload, "test": e.test, "created_at": e.created_at} for e in rows]


# ---------------------------------------------------------------- public capture
_hits: dict[str, deque] = defaultdict(deque)
RATE = 120  # per token per minute


def _rate_ok(token: str) -> bool:
    now = time.monotonic()
    q = _hits[token]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE:
        return False
    q.append(now)
    return True


async def read_payload(request: Request) -> dict:
    """Query params + JSON or form body, whatever the sender used."""
    data: dict = dict(request.query_params)
    raw = await request.body()
    if len(raw) > 256_000:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Payload too large")
    if raw:
        ctype = request.headers.get("content-type", "")
        try:
            if "json" in ctype or raw.lstrip()[:1] in (b"{", b"["):
                body = json.loads(raw)
                if isinstance(body, list):
                    body = body[0] if body and isinstance(body[0], dict) else {}
                if isinstance(body, dict):
                    data.update(body)
            else:
                data.update(dict(parse_qsl(raw.decode("utf-8", "replace"), keep_blank_values=True)))
        except (ValueError, UnicodeDecodeError) as e:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Couldn't read the request body") from e
    data.pop("token", None)
    return data


def _capture_logged(db: Session, i: Integration, make, payload: dict):
    """capture() and commit; on any error log a failed event (so nothing is lost silently) and answer 500."""
    try:
        res = capture(db, i, make())
        db.commit()
        return res
    except Exception as e:
        db.rollback()
        i = db.get(Integration, i.id)
        i.last_error, i.last_error_at = f"Couldn't save a lead: {type(e).__name__}", utcnow()
        db.add(IntegrationEvent(org_id=i.org_id, integration_id=i.id, external_id=f"err:{secrets.token_hex(8)}", status="failed",
                                error=str(e)[:1000], payload=payload if len(json.dumps(payload, default=str)) < 8000 else None))
        db.commit()
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Couldn't save the lead; it was logged") from e


@capture_router.api_route("/{token}", methods=["GET", "POST"])
async def capture_endpoint(token: str, request: Request, db: DB):
    i = db.scalar(select(Integration).where(Integration.token == token)) if 20 <= len(token) <= 64 else None
    if not i:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown capture URL")
    if not _rate_ok(token):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many requests")
    if i.provider == "meta":
        return await meta_webhook(request, i, db)
    if i.provider == "shopify":
        return await shopify_webhook(request, i, db)
    payload = await read_payload(request)
    if not payload:  # a GET with no data: the sender checking the URL works
        return {"ok": True, "message": f"Qorvex is ready to receive {LABEL.get(i.provider, i.provider)} leads"}
    reader = providers.READERS.get(i.provider)
    if not reader:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown capture URL")
    res = _capture_logged(db, i, lambda: reader(payload), payload)
    return {"ok": res.status in ("created", "matched", "duplicate"), "status": res.status, **({"error": res.error} if res.error else {})}


async def meta_webhook(request: Request, i: Integration, db: Session):
    """Meta: GET = subscription check (hub.challenge); POST = leadgen changes, signed with the app secret."""
    if request.method == "GET":
        q = request.query_params
        if not q:
            return {"ok": True, "message": "Qorvex is ready to receive Meta leads"}
        if q.get("hub.mode") == "subscribe" and secrets.compare_digest(q.get("hub.verify_token", ""), (i.config or {}).get("verify_token") or "\0"):
            return PlainTextResponse(q.get("hub.challenge", ""))
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Verify token doesn't match")
    raw = await request.body()
    if len(raw) > 256_000:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Payload too large")
    if not meta.signature_ok(i, raw, request.headers.get("x-hub-signature-256")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Bad or missing signature (save your Meta app secret in Qorvex)")
    try:
        payload = json.loads(raw)
    except ValueError as e:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Couldn't read the request body") from e
    results = meta.capture_webhook(db, i, payload if isinstance(payload, dict) else {})
    for r in results:
        if r.status == "failed" and r.event_id is None:
            i.last_error, i.last_error_at = (r.error or "Couldn't fetch a lead from Meta")[:500], utcnow()
    db.commit()
    return {"ok": True, "results": [r.status for r in results]}


async def shopify_webhook(request: Request, i: Integration, db: Session):
    """Shopify store webhooks. Every POST must carry X-Shopify-Hmac-Sha256 made with the store's signing key."""
    if request.method == "GET":
        return {"ok": True, "message": "Qorvex is ready to receive Shopify webhooks"}
    raw = await request.body()
    if len(raw) > 512_000:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Payload too large")
    secret = decrypt((i.config or {}).get("webhook_secret_enc"))
    if not secret:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Save the Shopify webhook signing key in Qorvex first")
    want = base64.b64encode(hmac.new(secret.encode(), raw, hashlib.sha256).digest()).decode()
    if not hmac.compare_digest(want, request.headers.get("x-shopify-hmac-sha256", "")):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bad or missing Shopify signature")
    shop = (request.headers.get("x-shopify-shop-domain") or "").lower()[:200]
    cfg = dict(i.config or {})
    if shop and cfg.get("shop_domain") and shop != cfg["shop_domain"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This URL belongs to another store")
    if shop and not cfg.get("shop_domain"):
        cfg["shop_domain"] = shop
        i.config = cfg
    try:
        payload = json.loads(raw)
    except ValueError as e:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Couldn't read the request body") from e
    payload = payload if isinstance(payload, dict) else {}
    topic = request.headers.get("x-shopify-topic", "")
    kind = providers.shopify_kind(topic, payload)
    if not kind or kind not in (cfg.get("kinds") or SHOPIFY_KINDS):
        db.commit()
        return {"ok": True, "status": "ignored"}
    inc = providers.shopify(payload, topic)
    if kind == "checkout" and (payload.get("completed_at") or not (inc.phone or inc.email)):
        db.commit()  # finished (it becomes an order) or no contact yet (a later update brings it)
        return {"ok": True, "status": "waiting" if not payload.get("completed_at") else "ignored"}
    res = _capture_logged(db, i, lambda: inc, payload)
    return {"ok": res.status in ("created", "matched", "duplicate"), "status": res.status, **({"error": res.error} if res.error else {})}
