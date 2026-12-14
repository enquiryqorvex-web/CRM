import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import audit  # noqa: F401  (registers soft delete + change log)
from app.ai.pipeline import recover_interrupted
from app.api import attendance, auth, calls, copilot, hr, insights, leads, live, monitoring, owner, reports, research, tasks
from app.api import settings as org_settings
from app.api import email as email_api
from app.api import careers, email_broadcast
from app.api import agreements, invoices
from app.api import sla as sla_api
from app.api import integrations
from app.api import duplicates, phone, planning, recovery, silent, telephony, tickets, whatsapp
from app.api import health as health_api
from app.api import recruit
from app.core.config import get_settings
from app.core.database import Base, add_missing_columns, engine
from app.monitoring import hr_loop

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Dev convenience. Production schema changes go through Alembic migrations (Phase 6).
    Base.metadata.create_all(engine)
    if added := add_missing_columns():
        logging.getLogger("qorvex").warning("Database upgraded, added columns: %s", ", ".join(added))
    Path(get_settings().upload_dir).mkdir(parents=True, exist_ok=True)
    if n := recover_interrupted():
        logging.getLogger("qorvex").warning("Marked %d interrupted call analyses as failed", n)
    # Background senders for scheduled / running WhatsApp campaigns and email broadcasts.
    import threading

    from app.whatsapp.service import start_worker

    from app.mail.broadcast import start_worker as start_email_worker

    stop = threading.Event()
    start_worker(stop)
    start_email_worker(stop)  # scheduled / paused email broadcasts
    # Every minute: close forgotten check-outs and verify live monitoring streams.
    job = asyncio.create_task(hr_loop()) if get_settings().background_jobs else None
    yield
    stop.set()
    if job:
        job.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await job


settings = get_settings()
app = FastAPI(title=settings.app_name, version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (auth.router, leads.router, tasks.router, insights.router, calls.router, research.router, copilot.router, reports.router, live.router, owner.router, org_settings.router, hr.router, attendance.router, monitoring.router, whatsapp.router, phone.router, telephony.router, tickets.router, tickets.owner_router, email_api.router, email_api.lead_router, email_broadcast.router, email_broadcast.public_router, invoices.router, invoices.billing_router, agreements.router, agreements.public_router, sla_api.router, integrations.router, integrations.capture_router, silent.router, planning.router, recovery.router, duplicates.router, health_api.router, recruit.router, careers.router, careers.public_router):
    app.include_router(r)


@app.get("/api/health")
def health():
    return {"status": "ok"}
