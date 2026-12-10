"""Meta (Facebook / Instagram) Lead Ads.

Set-up without a Qorvex Meta app: the customer pastes a Page access token (with leads_retrieval).
- Pull (always): every 5 minutes, every lead form on the Page, leads created since the last sync
  minus 10 minutes (repeats are caught by the lead id). The first pull looks back 3 days.
- Webhook (optional, instant): their own Meta app posts "leadgen" changes to the capture URL. We
  answer the hub.challenge with the verify token, and accept a POST only when its X-Hub-Signature-256
  matches their app secret. The webhook only carries the lead id; the details come from the Graph API.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import datetime, timedelta

import httpx
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.integration_models import Integration
from app.integrations.intake import PullError, Result, capture
from app.integrations.providers import meta_lead
from app.whatsapp.crypto import decrypt

MIN_GAP = timedelta(minutes=1)
AUTO_EVERY = timedelta(minutes=5)
TOO_SOON = "Checked a moment ago. Try again in {mins} min."
FIRST_LOOKBACK = timedelta(days=3)
OVERLAP = timedelta(minutes=10)
MAX_PAGES = 20  # per form per pull (100 leads a page)
LEAD_FIELDS = "id,created_time,field_data,ad_id,ad_name,adset_name,campaign_name,form_id,platform,is_organic"


def url(path: str) -> str:
    return f"https://graph.facebook.com/{get_settings().meta_graph_version}/{path.lstrip('/')}"


def get(path_or_url: str, params: dict, token: str) -> dict:
    """One Graph GET. Replaced in tests. path_or_url may be a full paging.next URL."""
    target = path_or_url if path_or_url.startswith("https://") else url(path_or_url)
    try:
        r = httpx.get(target, params={**params, "access_token": token} if not path_or_url.startswith("https://") else None, timeout=30)
    except httpx.HTTPError as e:
        raise PullError(f"Couldn't reach Meta ({type(e).__name__}). We'll try again shortly.", 502) from e
    try:
        data = r.json()
    except ValueError:
        data = {}
    if r.status_code >= 400 or "error" in data:
        raise graph_error(data.get("error") or {}, r.status_code)
    return data


def post(path: str, params: dict, token: str) -> dict:
    try:
        r = httpx.post(url(path), params={**params, "access_token": token}, timeout=30)
    except httpx.HTTPError as e:
        raise PullError(f"Couldn't reach Meta ({type(e).__name__}).", 502) from e
    data = r.json() if r.content else {}
    if r.status_code >= 400 or "error" in data:
        raise graph_error(data.get("error") or {}, r.status_code)
    return data


def graph_error(err: dict, http_status: int = 400) -> PullError:
    code, msg = err.get("code"), str(err.get("message") or "unknown error")
    if code == 190:
        return PullError("The Meta access token expired or was revoked. Paste a new Page access token.", 400)
    if code in (10, 200, 294) or (isinstance(code, int) and 200 <= code < 300):
        return PullError("Meta refused: the token is missing a permission. It needs leads_retrieval, pages_show_list, "
                         "pages_read_engagement and pages_manage_ads (and you must be an admin of the Page).", 400)
    if code in (4, 17, 32, 613):
        return PullError("Meta is rate-limiting this Page for a while. We'll try again shortly.", 429)
    return PullError(f"Meta: {msg[:300]}", 502 if http_status >= 500 else 400)


# ---------------------------------------------------------------- set-up
def token(integ: Integration) -> str | None:
    return decrypt((integ.config or {}).get("page_token_enc"))


def app_secret(integ: Integration) -> str | None:
    return decrypt((integ.config or {}).get("app_secret_enc"))


def not_ready(integ: Integration) -> str | None:
    cfg = integ.config or {}
    return None if token(integ) and cfg.get("page_id") else "Connect your Facebook Page first"


def resolve_page(tok: str, page_id: str | None = None) -> dict:
    """Which Page is this token for? A Page token answers /me as the Page. A user token: pick from its Pages.
    Returns {id, name, token} (token = the Page token to keep)."""
    try:
        me = get("me", {"fields": "id,name,category"}, tok)
        if me.get("category") is not None or "category" in me:
            if page_id and page_id != me.get("id"):
                raise PullError("That token is for a different Page.", 400)
            return {"id": me["id"], "name": me.get("name") or me["id"], "token": tok}
    except PullError as e:
        if "expired" in str(e):
            raise
    pages = get("me/accounts", {"fields": "id,name,access_token,tasks", "limit": 100}, tok).get("data") or []
    if not pages:
        raise PullError("This token can't see any Facebook Page. Use a Page access token, or a token of a Page admin.", 400)
    if page_id:
        pages = [p for p in pages if p.get("id") == page_id]
        if not pages:
            raise PullError("This token can't see that Page.", 400)
    if len(pages) > 1:
        raise PullError("This token can see several Pages: " + ", ".join(f"{p.get('name')} ({p.get('id')})" for p in pages[:10])
                        + ". Pick one.", 409)
    p = pages[0]
    return {"id": p["id"], "name": p.get("name") or p["id"], "token": p.get("access_token") or tok}


# ---------------------------------------------------------------- pull
def _forms(page_id: str, tok: str) -> list[dict]:
    out, nxt, params = [], f"{page_id}/leadgen_forms", {"fields": "id,name,status", "limit": 100}
    for _ in range(10):
        data = get(nxt, params, tok)
        out += [f for f in data.get("data") or [] if isinstance(f, dict) and f.get("id")]
        nxt = (data.get("paging") or {}).get("next")
        if not nxt:
            break
    return out


def pull(db: Session, integ: Integration, now: datetime) -> dict:
    cfg, tok = integ.config or {}, token(integ)
    since = (integ.last_sync_at - OVERLAP) if integ.last_sync_at else now - FIRST_LOOKBACK
    counts = {"created": 0, "matched": 0, "duplicate": 0, "failed": 0, "skipped": 0, "fetched": 0, "forms": 0}
    flt = json.dumps([{"field": "time_created", "operator": "GREATER_THAN", "value": int(since.timestamp())}])
    for form in _forms(cfg["page_id"], tok):
        counts["forms"] += 1
        nxt, params = f"{form['id']}/leads", {"fields": LEAD_FIELDS, "filtering": flt, "limit": 100}
        for _ in range(MAX_PAGES):
            data = get(nxt, params, tok)
            for lead in data.get("data") or []:
                if isinstance(lead, dict) and lead.get("id"):
                    counts["fetched"] += 1
                    res = capture(db, integ, meta_lead(lead, form.get("name")))
                    counts[res.status] = counts.get(res.status, 0) + 1
            nxt = (data.get("paging") or {}).get("next")
            if not nxt:
                break
    return counts


# ---------------------------------------------------------------- webhook
def signature_ok(integ: Integration, body: bytes, header: str | None) -> bool:
    secret = app_secret(integ)
    if not secret or not header or not header.startswith("sha256="):
        return False
    want = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, header[7:].strip())


def leadgen_changes(payload: dict) -> list[dict]:
    out = []
    for entry in payload.get("entry") or []:
        for ch in (entry or {}).get("changes") or []:
            if (ch or {}).get("field") == "leadgen" and isinstance(ch.get("value"), dict) and ch["value"].get("leadgen_id"):
                out.append(ch["value"])
    return out


def capture_webhook(db: Session, integ: Integration, payload: dict) -> list[Result]:
    """Fetch and capture each lead the webhook names. A lead we can't fetch now is left for the next pull."""
    results, tok, page = [], token(integ), (integ.config or {}).get("page_id")
    for v in leadgen_changes(payload):
        if page and str(v.get("page_id") or page) != str(page):
            results.append(Result("skipped", error="Lead for a different Page"))
            continue
        if not tok:
            results.append(Result("failed", error="No Page token saved"))
            continue
        try:
            lead = get(str(v["leadgen_id"]), {"fields": LEAD_FIELDS}, tok)
        except PullError as e:
            results.append(Result("failed", error=str(e)))
            continue
        results.append(capture(db, integ, meta_lead(lead)))
    return results
