"""
SQLAlchemy engine / session / declarative base.

Structured to match asset-management-it/backend/app/database.py: a plain
`@contextmanager get_db()` (used both inside Flask routes and by main.py's
startup seeding) rather than a generator-based dependency. Schema is created
directly via Base.metadata.create_all() at app startup (see main.py) instead
of a migration tool.

Note that only the FIXED tables (users, datasets, dashboard_config) live on
this Base. The per-file data tables are created at runtime from whatever
columns a CSV turns out to have, so they cannot be declared here -- see
app/ingest.py.
"""
from contextlib import contextmanager

from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

from app.core.config import settings

engine = create_engine(settings.DATABASE_URL)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


@contextmanager
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
