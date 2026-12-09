from sqlalchemy import create_engine, engine_from_config, event, pool
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import DATABASE_URL


def enable_sqlite_foreign_keys(target_engine) -> None:
    """Enforce foreign keys on every SQLite connection of ``target_engine``.

    SQLite defaults to ``PRAGMA foreign_keys=OFF`` on every new connection.
    Without this listener, CASCADE and SET NULL actions are silently ignored,
    so SQLite tests would not exercise the same integrity rules as PostgreSQL.
    """
    if target_engine.dialect.name != "sqlite":
        return

    @event.listens_for(target_engine, "connect")
    def _enable_foreign_keys(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
        finally:
            cursor.close()


connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
enable_sqlite_foreign_keys(engine)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def create_migration_engine(config_section: dict):
    """Build Alembic's engine with the same SQLite connection settings."""
    migration_engine = engine_from_config(
        config_section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    enable_sqlite_foreign_keys(migration_engine)
    return migration_engine

class Base(DeclarativeBase):
    pass

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
