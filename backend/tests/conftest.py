"""
Test fixtures.

These tests run against a REAL PostgreSQL database (`..._test`, created on
demand and dropped between runs), not SQLite. That is deliberate: the thing
under test is runtime DDL -- CREATE TABLE from a CSV header, DROP and rebuild
when the header changes -- and the SERIAL primary key and identifier rules
involved are PostgreSQL's. Testing that against a different engine would be
testing something the app never does.

The environment is set BEFORE app modules are imported, because
app.core.config reads it at import time and app.database builds its engine
from it at import time too.
"""
import os
import sys
import tempfile

import pytest
from dotenv import load_dotenv
from sqlalchemy.engine import make_url

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

# A scratch folder for the fake exports each test writes; the real DATA_FOLDER
# must never be touched by the suite.
_TMP_DATA = tempfile.mkdtemp(prefix="neo_mis_test_data_")

os.environ["DATA_FOLDER"] = _TMP_DATA
os.environ["INGEST_ON_STARTUP"] = "false"
if not os.environ.get("TEST_DATABASE_URL"):
    # Same server and login as backend/.env, but always the separate test
    # database: the suite drops tables, so it must never see the real one.
    load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"))
    _url = make_url(os.environ.get(
        "DATABASE_URL", "postgresql+pg8000://postgres:postgres@localhost:5432/postgres"))
    os.environ["TEST_DATABASE_URL"] = _url.set(
        database="neo_sales_mis_test").render_as_string(hide_password=False)
os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]

from sqlalchemy import inspect, text  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import ensure_database_exists  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def _database():
    ensure_database_exists()
    import app.models  # noqa: F401
    Base.metadata.create_all(bind=engine)
    yield
    engine.dispose()


@pytest.fixture()
def data_folder(tmp_path, monkeypatch):
    """An empty folder that IS the app's DATA_FOLDER for this one test."""
    folder = tmp_path / "data"
    folder.mkdir()
    monkeypatch.setattr(settings, "DATA_FOLDER", str(folder))
    return folder


@pytest.fixture()
def db(_database):
    """A session with every dataset (and its data table) cleared first.

    Dropping the data tables as well as the registry rows matters: a leftover
    ds_* table from a previous test would make "was this table just created?"
    unanswerable.
    """
    session = SessionLocal()
    _drop_all_data_tables(session)
    try:
        yield session
    finally:
        _drop_all_data_tables(session)
        session.close()


def _drop_all_data_tables(session):
    import json

    from app.models import AppSetting, BrsPrompt, DashboardConfig, Dataset, Role
    from app.permissions import ADMIN_ROLE_ID, VIEWER_DEFAULT, VIEWER_ROLE_ID

    for dataset in session.query(Dataset).all():
        session.delete(dataset)
    # A data folder saved by one test would otherwise override the
    # `data_folder` fixture in every test after it.
    session.query(AppSetting).delete()
    session.query(BrsPrompt).delete()
    session.query(DashboardConfig).delete()
    # Custom roles from one test must not leak into the next; the two
    # built-in roles go back to their seeded state.
    session.query(Role).filter(Role.id.notin_([ADMIN_ROLE_ID, VIEWER_ROLE_ID])).delete(synchronize_session=False)
    viewer = session.get(Role, VIEWER_ROLE_ID)
    if viewer is not None:
        viewer.permissions_json = json.dumps(VIEWER_DEFAULT)
    session.commit()

    inspector = inspect(engine)
    with engine.begin() as conn:
        for table in inspector.get_table_names():
            if table.startswith("ds_"):
                conn.execute(text(f'DROP TABLE IF EXISTS "{table}"'))


def write_csv(folder, name: str, header: list[str], rows: list[list[str]],
              encoding: str = "utf-16-le", newline: str = "\r", delimiter: str = "\t") -> None:
    """Write an export the way SAP does: UTF-16LE with a BOM, tab-separated,
    CR-only line endings. Every parameter is overridable so a test can prove
    the reader copes with a different shape."""
    lines = [delimiter.join(header)] + [delimiter.join(r) for r in rows]
    body = newline.join(lines) + newline
    raw = body.encode(encoding)
    if encoding == "utf-16-le":
        raw = b"\xff\xfe" + raw
    elif encoding == "utf-16-be":
        raw = b"\xfe\xff" + raw
    (folder / name).write_bytes(raw)


@pytest.fixture()
def client_for(db):
    """client_for("admin" | "user") -> a Flask test client signed in as a
    fresh account with that role. The accounts are removed afterwards."""
    import uuid

    from app.core.security import create_access_token
    from app.main import app
    from app.models import User

    created = []

    def make(role):
        user = User(username=f"t_{role}_{uuid.uuid4().hex[:8]}", password_hash="x", role=role)
        db.add(user)
        db.commit()
        created.append(user.id)
        token = create_access_token({"sub": user.id, "username": user.username, "role": role})
        client = app.test_client()
        client.environ_base["HTTP_AUTHORIZATION"] = f"Bearer {token}"
        client.user_id = user.id
        return client

    yield make
    # A test may have deleted an account through the API already.
    db.expire_all()
    for user_id in created:
        existing = db.get(User, user_id)
        if existing is not None:
            db.delete(existing)
    db.commit()
