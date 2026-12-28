import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import audit  # noqa: F401  (registers soft delete + change log)
from app.ai.pipeline import recover_interrupted
from app.api import attendance, auth, calls, copilot, hr, insights, leads, live, live_stream, monitoring, owner, reports, research, tasks
from app.api import settings as org_settings
from app.api import email as email_api
from app.api import careers, email_broadcast
from app.api import agreements, invoices
from app.api import sla as sla_api
from app.api import integrations
from app.api import duplicates, phone, planning, recovery, silent, telephony, tickets, whatsapp
from app.api import health as health_api
from app.api import recruit
from app.api import recruit_ai as recruit_ai_api
from app.api import accounts as accounts_api
from app.api import ai_support
from app.api import tally as tally_api
from app.core.config import get_settings
from app.core.database import ensure_schema
from app.monitoring import hr_loop

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


def _ensure_initial_owner(log: logging.Logger) -> None:
    s = get_settings()
    email = s.initial_owner_email.strip().lower()
    if not email or not s.initial_owner_password:
        return
    from sqlalchemy import func, select

    from app.core.database import SessionLocal
    from app.core.security import hash_password
    from app.models import PlatformOwner

    with SessionLocal() as db:
        if db.scalar(select(PlatformOwner.id).where(func.lower(PlatformOwner.email) == email)):
            return
        db.add(PlatformOwner(email=email, name=s.initial_owner_name.strip() or "Qorvex Owner", password_hash=hash_password(s.initial_owner_password), is_active=True))
        db.commit()
        log.info("Created initial platform owner: %s", email)


@asynccontextmanager
async def lifespan(_: FastAPI):
    log = logging.getLogger("qorvex")
    s = get_settings()
    if s.skip_schema_check:
        log.info("Skipping schema check (SKIP_SCHEMA_CHECK=true)")
    else:
        log.info("Checking database schema...")
        # Dev convenience. Production schema changes go through Alembic migrations (Phase 6).
        skipped, added = ensure_schema()
        if skipped:
            log.info("Schema fingerprint unchanged; skipped create_all and column inspection")
        elif added:
            log.warning("Database upgraded, added columns: %s", ", ".join(added))
    Path(s.upload_dir).mkdir(parents=True, exist_ok=True)
    if n := recover_interrupted():
        log.warning("Marked %d interrupted call analyses as failed", n)
    _ensure_initial_owner(log)
    log.info("Database ready; starting background workers")
    # Background senders for scheduled / running WhatsApp campaigns and email broadcasts.
    import threading

    from app.whatsapp.service import start_worker

    from app.mail.broadcast import start_worker as start_email_worker

    stop = threading.Event()
    start_worker(stop)
    start_email_worker(stop)  # scheduled / paused email broadcasts
    # Every minute: close forgotten check-outs and verify live monitoring streams.
    job = asyncio.create_task(hr_loop()) if get_settings().background_jobs else None
    # AI Recruitment: score new applicants, interview reminders, missed-interview follow-ups.
    from app.recruit_ai import recruit_loop

    hire_job = asyncio.create_task(recruit_loop()) if get_settings().background_jobs else None
    yield
    stop.set()
    for t in (job, hire_job):
        if t:
            t.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await t


settings = get_settings()
app = FastAPI(title=settings.app_name, version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=settings.cors_origin_regex or None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (ai_support.router, auth.router, leads.router, tasks.router, insights.router, calls.router, research.router, copilot.router, reports.router, live.router, live_stream.router, owner.router, org_settings.router, hr.router, attendance.router, monitoring.router, whatsapp.router, phone.router, telephony.router, tickets.router, tickets.owner_router, email_api.router, email_api.lead_router, email_broadcast.router, email_broadcast.public_router, invoices.router, invoices.billing_router, agreements.router, agreements.public_router, sla_api.router, integrations.router, integrations.capture_router, silent.router, planning.router, recovery.router, duplicates.router, health_api.router, recruit.router, recruit_ai_api.router, recruit_ai_api.public_router, accounts_api.router, tally_api.router, tally_api.bridge_router, careers.router, careers.public_router):
    app.include_router(r)


@app.api_route("/", methods=["GET", "HEAD"])
def root():
    return {"status": "ok", "service": settings.app_name}


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    return {"status": "ok"}
