from collections.abc import Iterator
from datetime import UTC, datetime
import hashlib

from sqlalchemy import DateTime, Engine, create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import TypeDecorator

from app.core.config import get_settings

settings = get_settings()

def normalize_db_url(url: str) -> str:
    """Hosts like Render hand out postgres:// or postgresql:// URLs; we ship psycopg 3, not psycopg2."""
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url.removeprefix(prefix)
    return url


DATABASE_URL = normalize_db_url(settings.database_url)
_connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {"connect_timeout": 10}
engine = create_engine(DATABASE_URL, connect_args=_connect_args, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator):
    """Stores naive UTC, always returns timezone-aware UTC (works the same on SQLite and Postgres)."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=UTC)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def add_missing_columns(target_engine: Engine = engine) -> list[str]:
    """Tiny forward-only migration: add model columns that an older database doesn't have yet.

    Only adds columns (never drops/changes), and only ones that are nullable or have a server default,
    so it's safe on existing data. Works on SQLite and PostgreSQL. Use Alembic for anything bigger.
    """
    from sqlalchemy import inspect

    insp = inspect(target_engine)
    existing_tables = set(insp.get_table_names())
    added: list[str] = []
    with target_engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if table.name not in existing_tables:
                continue  # create_all makes new tables
            have = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name in have or not (col.nullable or col.server_default is not None):
                    continue
                ddl = f'ALTER TABLE {table.name} ADD COLUMN {col.name} {col.type.compile(target_engine.dialect)}'
                if col.server_default is not None:
                    ddl += f" DEFAULT '{col.server_default.arg}'"
                conn.execute(text(ddl))
                added.append(f"{table.name}.{col.name}")
    return added


def schema_fingerprint(metadata=Base.metadata) -> str:
    """Return a stable SHA-256 hash of all table names, column names, and column types."""
    parts: list[str] = []
    for table_name in sorted(metadata.tables):
        table = metadata.tables[table_name]
        cols = sorted(table.columns, key=lambda c: c.name)
        parts.append(table_name + ":" + ",".join(f"{c.name}={c.type!r}" for c in cols))
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()


def ensure_schema(target_engine: Engine = engine, metadata=Base.metadata) -> tuple[bool, list[str]]:
    """Run create_all + add_missing_columns only when the schema fingerprint changed.

    Returns (skipped, added_columns).
    """
    fp = schema_fingerprint(metadata)
    with target_engine.begin() as conn:
        conn.execute(text("CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT)"))
        stored = conn.execute(text("SELECT value FROM schema_meta WHERE key = 'schema_hash'")).scalar()
    if stored == fp:
        return True, []

    metadata.create_all(target_engine)
    added = add_missing_columns(target_engine) if metadata is Base.metadata else []
    with target_engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO schema_meta (key, value) VALUES ('schema_hash', :v) "
                "ON CONFLICT (key) DO UPDATE SET value = excluded.value"
            ),
            {"v": fp},
        )
    return False, added
