"""Runner for pull-based sources (IndiaMART, Google Sheets link): one place for the gap between tries,
saving errors on the connection, and the background tick."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal, utcnow
from app.integration_models import Integration
from app.integrations import indiamart, meta, sheets
from app.integrations.intake import PullError

log = logging.getLogger(__name__)

PULLERS = {"indiamart": indiamart, "google_sheets": sheets, "meta": meta}


def puller(integ: Integration):
    mod = PULLERS.get(integ.provider)
    return mod if mod and mod.not_ready(integ) is None else None


def next_sync(integ: Integration) -> datetime | None:
    mod = puller(integ)
    if not mod or not integ.enabled:
        return None
    tries = [x for x in (integ.last_sync_at, integ.last_try_at) if x]
    return max(tries) + mod.AUTO_EVERY if tries else utcnow()


def due(integ: Integration, now: datetime) -> bool:
    nxt = next_sync(integ)
    return nxt is not None and nxt <= now


def run(db: Session, integ: Integration, now: datetime | None = None) -> dict:
    """Pull now. Commits. Raises PullError (also saved as last_error)."""
    now = now or utcnow()
    mod = PULLERS.get(integ.provider)
    if not mod:
        raise PullError("This source sends leads itself; nothing to pull", 422)
    problem = mod.not_ready(integ)
    if problem:
        raise PullError(problem)
    if integ.last_try_at and now - integ.last_try_at < mod.MIN_GAP:
        left = integ.last_try_at + mod.MIN_GAP - now
        raise PullError(mod.TOO_SOON.format(mins=max(1, round(left / timedelta(minutes=1)))), 429)
    integ.last_try_at = now
    db.commit()
    iid = integ.id
    try:
        result = mod.pull(db, integ, now)
        integ.last_sync_at, integ.last_error, integ.last_error_at = now, None, None
        db.commit()
        return result
    except Exception as e:
        db.rollback()
        integ = db.get(Integration, iid)
        msg = str(e) if isinstance(e, PullError) else f"Sync failed ({type(e).__name__}). We'll try again shortly."
        integ.last_error, integ.last_error_at = msg[:500], now
        db.commit()
        raise


def tick(now: datetime | None = None) -> None:
    """Background: pull every switched-on, set-up, due connection. Own session; blocking IO (run in a thread)."""
    now = now or utcnow()
    with SessionLocal() as db:
        ids = list(db.scalars(select(Integration.id).where(Integration.provider.in_(PULLERS), Integration.enabled.is_(True))))
        for iid in ids:
            integ = db.get(Integration, iid)
            if not integ or not due(integ, now):
                continue
            try:
                run(db, integ, now)
            except PullError as e:
                log.info("Pull for integration %s: %s", iid, e)
            except Exception:
                log.exception("Pull failed for integration %s", iid)
