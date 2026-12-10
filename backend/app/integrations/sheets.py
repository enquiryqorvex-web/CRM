"""Google Sheets by link: read the sheet as CSV every 5 minutes. Works when the sheet is shared
"Anyone with the link can view". (The private way is the Apps Script, which pushes rows to the capture URL.)

Rows already seen are known by their key (who + when, see providers.row_key), so sorting, inserting rows
or a teammate typing remarks into a row never makes a repeat lead. "Only new rows": the rows present
at the first read are the baseline and are skipped.
"""

from __future__ import annotations

import csv
import io
import re

import httpx
from datetime import timedelta
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.integration_models import Integration, IntegrationEvent
from app.integrations.intake import PullError, capture
from app.integrations.providers import map_headers, sheet_row

MIN_GAP = timedelta(seconds=30)
AUTO_EVERY = timedelta(minutes=5)
TOO_SOON = "Checked a moment ago. Try again in {mins} min."
MAX_BYTES = 5_000_000
PER_RUN = 300  # leads per pull; the rest come next time

_ID = re.compile(r"/spreadsheets/d/([a-zA-Z0-9_-]{20,})")
_GID = re.compile(r"[#?&]gid=(\d+)")


def parse_url(url: str) -> tuple[str, str | None]:
    m = _ID.search(url or "")
    if not m:
        raise ValueError("That isn't a Google Sheets link. Open the sheet and copy the address from the browser.")
    g = _GID.search(url)
    return m.group(1), g.group(1) if g else None


def csv_url(sheet_id: str, gid: str | None) -> str:
    return f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv" + (f"&gid={gid}" if gid else "")


def fetch(url: str) -> tuple[int, str, str, bytes]:
    """GET the CSV. Returns (status, final url, content type, body). Replaced in tests."""
    with httpx.Client(follow_redirects=True, timeout=30) as c, c.stream("GET", url) as r:
        body = b""
        for chunk in r.iter_bytes():
            body += chunk
            if len(body) > MAX_BYTES:
                raise PullError("The sheet is too big to read (over 5 MB). Use a tab with just the leads.", 413)
        return r.status_code, str(r.url), r.headers.get("content-type", ""), body


def not_ready(integ: Integration) -> str | None:
    cfg = integ.config or {}
    if cfg.get("mode") != "link":
        return "This sheet sends its rows through the Apps Script; nothing to pull"
    return None if cfg.get("sheet_id") else "Paste the sheet link first"


def read_rows(integ: Integration) -> list[dict]:
    cfg = integ.config or {}
    try:
        status, final, ctype, body = fetch(csv_url(cfg["sheet_id"], cfg.get("gid")))
    except httpx.HTTPError as e:
        raise PullError(f"Couldn't reach Google ({type(e).__name__}). We'll try again shortly.", 502) from e
    if "accounts.google.com" in final or (status == 200 and "html" in ctype.lower()) or status in (401, 403):
        raise PullError("Google won't share this sheet with us. Set Share → General access → \"Anyone with the link\" (Viewer), "
                        "or use the Apps Script option, which keeps the sheet private.", 400)
    if status == 404 or status == 400:
        raise PullError("Google can't find this sheet or tab. Check the link, or paste it again.", 400)
    if status != 200:
        raise PullError(f"Google answered {status}. We'll try again shortly.", 502)
    text = body.decode("utf-8-sig", "replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return []
    headers = [h.strip() for h in rows[0]]
    if not any(headers):
        raise PullError("Row 1 must have column names (like Name, Phone, Email).", 400)
    m = map_headers(headers)
    if not ({"phone", "email"} & set(m)):
        raise PullError("We couldn't find a Phone or Email column. Name one of the columns in row 1 \"Phone\" or \"Email\".", 400)
    out = []
    for vals in rows[1:]:
        if any(v.strip() for v in vals):
            out.append({h: (vals[i] if i < len(vals) else "") for i, h in enumerate(headers) if h})
    return out


def pull(db: Session, integ: Integration, now) -> dict:
    cfg = integ.config or {}
    rows = read_rows(integ)
    m = map_headers(list(rows[0])) if rows else {}
    incs = [sheet_row(r, m) for r in rows]
    counts = {"created": 0, "matched": 0, "duplicate": 0, "failed": 0, "skipped": 0, "fetched": len(rows), "baseline": 0, "left": 0}
    seen = set(db.scalars(select(IntegrationEvent.external_id).where(IntegrationEvent.integration_id == integ.id)))
    if integ.sync_cursor is None:  # first read of this sheet
        integ.sync_cursor = "all" if cfg.get("import_existing") else "new"
        if not cfg.get("import_existing"):
            # Rows already there are remembered by key (hidden "baseline" events), so moving them later changes nothing.
            for inc in incs:
                if inc.external_id not in seen:
                    seen.add(inc.external_id)
                    db.add(IntegrationEvent(org_id=integ.org_id, integration_id=integ.id, external_id=inc.external_id, status="baseline",
                                            summary="Already in the sheet when connected"))
                    counts["baseline"] += 1
            return counts
    todo = []
    for inc in incs:
        if inc.external_id not in seen:  # also drops a row repeated within the sheet
            seen.add(inc.external_id)
            todo.append(inc)
    for inc in todo[:PER_RUN]:
        res = capture(db, integ, inc)
        counts[res.status] = counts.get(res.status, 0) + 1
    counts["left"] = max(0, len(todo) - PER_RUN)
    return counts
