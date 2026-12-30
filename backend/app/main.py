"""
create_app() factory: creates the PostgreSQL database if it's missing, builds
the schema, seeds the initial admin user, ingests whatever is in the data
folder, sets up CORS, and registers the auth/datasets/dashboard/users
Blueprints -- the same shape as asset-management-it/backend/app/main.py.

Schema is created with Base.metadata.create_all() plus the idempotent ALTER
step below, rather than a migration tool. create_all() only ever CREATES
missing tables: it will not add a column to a table that is already there, so
a deployment that already holds data would otherwise start up against a table
missing its newest column and fail on the first query.

Note this covers the FIXED tables only. The per-file data tables are created
and rebuilt by app/ingest.py as the folder's contents dictate.
"""
import os
import sys

# Ensure the parent directory is on sys.path so 'app.x' imports work whether
# this module is run directly (`python app/main.py`), via `flask run`, or via
# a production WSGI server (waitress on Windows).
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import logging

from flask import Flask, jsonify
from flask_cors import CORS
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app.core.config import settings
from app.database import Base, SessionLocal, engine, get_db

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("app.main")


def ensure_database_exists() -> None:
    """Create the application's PostgreSQL database if it isn't there yet.

    Saves a manual `CREATE DATABASE` step on a fresh machine. No-op when the
    database already exists, so this is safe to run on every start.

    Needs a role allowed to create databases; if the configured role isn't,
    the original error is re-raised with the manual command to run instead.
    """
    url = make_url(settings.DATABASE_URL)
    if not url.get_backend_name().startswith("postgresql"):
        return

    try:
        with engine.connect():
            return  # already reachable
    except DBAPIError as exc:
        # "database does not exist" is SQLSTATE 3D000, but drivers disagree on
        # which exception class carries it, so match on the error itself.
        detail = str(exc).lower()
        if "does not exist" not in detail and "3d000" not in detail:
            # Server down, wrong host/port, bad password -- not ours to fix.
            raise

    logger.warning("Database %r does not exist yet -- creating it.", url.database)
    # CREATE DATABASE cannot run inside a transaction, hence AUTOCOMMIT, and
    # it has to be issued from a different database on the same server.
    admin_engine = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    try:
        with admin_engine.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{url.database}"'))
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            f"Could not create database {url.database!r}. Create it by hand and start again:\n"
            f'  psql -U {url.username} -h {url.host} -c \'CREATE DATABASE "{url.database}";\''
        ) from exc
    finally:
        admin_engine.dispose()
    logger.warning("Created database %r.", url.database)


# Columns added to a fixed table after it was first created.
# (table, column name, DDL type, index DDL or None)
_COLUMN_PATCHES = [
    ("users", "must_change_password", "BOOLEAN NOT NULL DEFAULT FALSE", None),
    ("datasets", "last_error", "TEXT NOT NULL DEFAULT ''", None),
    ("datasets", "encoding", "VARCHAR(20) NOT NULL DEFAULT ''", None),
    ("datasets", "delimiter", "VARCHAR(10) NOT NULL DEFAULT ''", None),
    ("datasets", "file_size", "INTEGER NOT NULL DEFAULT 0", None),
    ("datasets", "sort_order", "INTEGER NOT NULL DEFAULT 0", None),
]


def _add_missing_columns() -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    for table, name, ddl_type, index_ddl in _COLUMN_PATCHES:
        if table not in tables:
            continue
        existing = {col["name"] for col in inspector.get_columns(table)}
        if name in existing:
            continue
        logger.warning("Adding missing column %s.%s", table, name)
        with engine.begin() as conn:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl_type}"))
            if index_ddl:
                conn.execute(text(index_ddl))


# Columns whose type grew after the table was first created: (table, column,
# new VARCHAR length). users.role held "admin"/"user" in VARCHAR(20); it now
# holds a role id, which can be a 36-character UUID.
_COLUMN_WIDENINGS = [
    ("users", "role", 36),
]


def _widen_columns() -> None:
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    for table, name, length in _COLUMN_WIDENINGS:
        if table not in tables:
            continue
        column = next((c for c in inspector.get_columns(table) if c["name"] == name), None)
        current = getattr(column["type"], "length", None) if column else None
        if current is not None and current < length:
            logger.warning("Widening %s.%s to VARCHAR(%d)", table, name, length)
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ALTER COLUMN {name} TYPE VARCHAR({length})"))


def create_app() -> Flask:
    import app.models  # noqa: F401  (registers the fixed tables on Base.metadata)
    from app import crud

    ensure_database_exists()
    Base.metadata.create_all(bind=engine)
    _add_missing_columns()
    _widen_columns()

    db = SessionLocal()
    try:
        crud.seed_roles(db)
        crud.seed_admin(db, settings.ADMIN_USERNAME, settings.ADMIN_PASSWORD, settings.ADMIN_FULL_NAME)
        crud.seed_brs_prompts(db)

        # Load the data folder on startup so a fresh install has something to
        # show before anyone presses Refresh. Unchanged files are recognised
        # by content hash and skipped, so on every subsequent start this
        # costs one read per file and no database writes.
        if settings.INGEST_ON_STARTUP:
            data_folder = crud.get_data_folder(db)
            if not os.path.isdir(data_folder):
                # Not fatal. The API must still come up so someone can sign in
                # and see the error, rather than the whole app refusing to
                # start because a network share is slow to mount.
                logger.error(
                    "Data folder %r does not exist -- no datasets will load. "
                    "Fix the path on the Data Sources screen (or in backend/.env) "
                    "and press Refresh.",
                    data_folder,
                )
            else:
                summary = crud.refresh_datasets(db, data_folder)
                logger.warning(
                    "Startup ingest: %d file(s) in %s -- %s",
                    summary["filesFound"], summary["folder"],
                    ", ".join(f"{r['fileName']}: {r['status']}" for r in summary["results"]) or "nothing",
                )
    finally:
        db.close()

    app = Flask(__name__)
    app.config["SECRET_KEY"] = settings.SECRET_KEY

    cors_origins = settings.CORS_ORIGINS.strip()
    origins = "*" if cors_origins in ("", "*") else [o.strip() for o in cors_origins.split(",") if o.strip()]
    CORS(app, resources={r"/api/*": {"origins": origins}})

    from app.api.auth import bp as auth_bp
    from app.api.brs import bp as brs_bp
    from app.api.dashboard import bp as dashboard_bp
    from app.api.roles import bp as roles_bp
    from app.api.datasets import bp as datasets_bp
    from app.api.settings import bp as settings_bp
    from app.api.users import bp as users_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(datasets_bp)
    app.register_blueprint(dashboard_bp)
    app.register_blueprint(users_bp)
    app.register_blueprint(settings_bp)
    app.register_blueprint(brs_bp)
    app.register_blueprint(roles_bp)

    @app.route("/api/health")
    def health():
        # Unauthenticated, so it reports only whether the folder is reachable,
        # not the path itself.
        with get_db() as db:
            data_folder = crud.get_data_folder(db)
        return jsonify({"ok": True, "dataFolderExists": os.path.isdir(data_folder)})

    return app


app = create_app()

if __name__ == "__main__":
    app.run(debug=True, port=8000)
