"""IndiaMART Lead Manager pull (CRM Listing API v2).

One key (the "CRM key" from Lead Manager -> Import/Export -> IM Leads API), a window of at most 7 days,
times in IST as DD-Mon-YYYYHH:MM:SS. IndiaMART answers HTTP 200 with its own CODE:
200 leads, 204 none, 401 bad key, 429 asked again within 5 minutes.

We pull from the last good sync minus 10 minutes (repeats are caught by UNIQUE_QUERY_ID), never more
than 7 days back. The runner in sync.py keeps 5 minutes between tries and saves errors.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy.orm import Session

from app.integration_models import Integration
from app.integrations.intake import PullError, capture
from app.integrations.providers import indiamart as read
from app.whatsapp.crypto import decrypt

PULL_URL = "https://mapi.indiamart.com/wservce/crm/crmListing/v2/"
MAX_WINDOW = timedelta(days=7) - timedelta(minutes=1)
OVERLAP = timedelta(minutes=10)
MIN_GAP = timedelta(minutes=5)  # IndiaMART's own limit
AUTO_EVERY = timedelta(minutes=10)
TOO_SOON = "IndiaMART allows one pull every 5 minutes. Try again in {mins} min."
IST = timezone(timedelta(hours=5, minutes=30))
_MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def ist(dt: datetime) -> str:
    d = dt.astimezone(IST)
    return f"{d.day:02d}-{_MONTHS[d.month - 1]}-{d.year}{d:%H:%M:%S}"


def fetch(key: str, start: datetime, end: datetime) -> dict:
    """One call to IndiaMART. Replaced in tests."""
    r = httpx.get(PULL_URL, params={"glusr_crm_key": key, "start_time": ist(start), "end_time": ist(end)}, timeout=30)
    r.raise_for_status()
    return r.json()


def crm_key(integ: Integration) -> str | None:
    return decrypt((integ.config or {}).get("crm_key_enc"))


def not_ready(integ: Integration) -> str | None:
    return None if crm_key(integ) else "Add your IndiaMART CRM key first"


def window(integ: Integration, now: datetime) -> tuple[datetime, datetime]:
    earliest = now - MAX_WINDOW
    start = max(earliest, integ.last_sync_at - OVERLAP) if integ.last_sync_at else earliest
    return start, now


def pull(db: Session, integ: Integration, now: datetime) -> dict:
    start, end = window(integ, now)
    try:
        data = fetch(crm_key(integ), start, end)
    except (httpx.HTTPError, ValueError) as e:
        raise PullError(f"Couldn't reach IndiaMART ({type(e).__name__}). We'll try again shortly.", 502) from e
    data = data if isinstance(data, dict) else {}
    raw_code = str(data.get("CODE", "")).strip()
    code = int(raw_code) if raw_code.isdigit() else 0
    if code == 401 or (code not in (200, 204) and "key" in str(data.get("MESSAGE", "")).lower()):
        raise PullError("IndiaMART says the CRM key is wrong or expired. Copy a fresh key from Lead Manager.", 400)
    if code == 429:
        raise PullError("IndiaMART asked us to wait (only one pull per 5 minutes). We'll try again shortly.", 429)
    if code not in (200, 204):
        raise PullError("IndiaMART: " + (data.get("MESSAGE") or f"unexpected reply (code {raw_code or 'none'})"), 400)
    rows = data.get("RESPONSE") if code == 200 else []
    rows = [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []
    counts = {"created": 0, "matched": 0, "duplicate": 0, "failed": 0, "skipped": 0}
    for rec in rows:
        res = capture(db, integ, read(rec))
        counts[res.status] = counts.get(res.status, 0) + 1
    return {**counts, "fetched": len(rows), "from": start, "to": end}
