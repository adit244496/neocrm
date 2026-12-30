"""
SQLAlchemy ORM models for the app's FIXED tables: User, Dataset and
DashboardConfig.

What is deliberately NOT here: the tables holding the actual sales data. The
folder's contents decide those -- a file dropped into it next week gets its
own table, built from that file's own headers -- so they are created at
runtime with raw DDL instead of being declared as classes. `Dataset` below is
the registry that keeps track of them. See app/ingest.py.

Column names on the Python side are snake_case (idiomatic SQLAlchemy); the
camelCase JSON keys the API contract requires are produced by the
`*_dict` serialization helpers in crud.py, not here.
"""
import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    username: Mapped[str] = mapped_column(String(150), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    # The id of this account's Role (see Role below). "admin" is the built-in
    # Administrator and "user" the seeded Viewer role -- the two values this
    # column held before custom roles existed, so old rows need no rewrite.
    # A plain string, not a foreign key, so deleting a role is guarded in
    # the API (refused while anyone holds it) rather than by a constraint.
    role: Mapped[str] = mapped_column(String(36), nullable=False, default="user")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Set on an account created with the shared starting password. While it is
    # true the account can do nothing but change that password (api/auth.py).
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class Role(Base):
    """A named set of sidebar pages a user may see. See app/permissions.py."""
    __tablename__ = "roles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # JSON list of page keys, e.g. ["dashboard", "brs"]. Ignored for the
    # Administrator role, which always has every page.
    permissions_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    # True for the built-in Administrator: not editable, not deletable.
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class Dataset(Base):
    """One row per CSV file the folder has ever held.

    This is the registry that makes "a new file gets its own table" work: the
    data tables themselves have no fixed names or shapes, so something has to
    record which table belongs to which file, what columns it turned out to
    have, and what the file looked like last time we read it.

    `content_hash` is what makes Refresh cheap. It is a SHA-256 of the file's
    bytes, so an unchanged file is recognised as unchanged and skipped
    entirely -- no re-parse, no reload, no churn on the table. Size and mtime
    are stored too, but only as diagnostics shown in the UI: mtime is not
    trustworthy on its own (OneDrive rewrites it on sync without the contents
    changing, which would mean re-ingesting several thousand rows for nothing).
    """
    __tablename__ = "datasets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)

    # Exactly as it appears on disk, e.g. "Car Parking Details (Sold_Unsold).CSV".
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    # Lowercased file_name. The real identity of a dataset: Windows paths are
    # case-insensitive, so "MASTER.CSV" and "Master.CSV" are one file and must
    # not become two datasets.
    file_key: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    # Friendly name for the sidebar, derived from file_name.
    display_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")

    # The runtime-created table holding this file's rows, e.g. "ds_car_parking_details_sold_unsold".
    table_name: Mapped[str] = mapped_column(String(63), unique=True, nullable=False)

    # JSON: [{"name": "Net Value", "column": "net_value"}, ...] in file order.
    # Stored because the data table's own column names are sanitized, and the
    # UI must show the header the user recognises from the export.
    columns_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")

    # "data" (chartable) | "master" (the Plant -> Project lookup).
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="data")

    row_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    file_size: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    file_modified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_ingested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # The encoding and delimiter the file turned out to use, recorded so a
    # misread file can be diagnosed from the UI without opening it in an editor.
    encoding: Mapped[str] = mapped_column(String(20), nullable=False, default="")
    delimiter: Mapped[str] = mapped_column(String(10), nullable=False, default="")

    # False once a file that used to be in the folder is no longer there. The
    # dataset and its table are KEPT rather than dropped -- a file missing for
    # one refresh is far more often a sync hiccup or a rename in progress than
    # a decision to delete data. It stops appearing in the dashboard, and an
    # admin can purge it deliberately (DELETE /api/datasets/<id>).
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Sidebar order, mirroring the prototype's drag-to-reorder file list.
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    # Set when the last ingest of this file failed, cleared when one succeeds.
    last_error: Mapped[str] = mapped_column(Text, nullable=False, default="")

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class AppSetting(Base):
    """Server-side settings an admin can change from inside the app.

    Key/value rather than one column per setting, so adding the next one is
    a data change and not a migration. Currently holds just `data_folder` --
    the "set path" -- which, when present, overrides DATA_FOLDER from .env.
    Writes are admin-only (api/settings.py).
    """
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_by: Mapped[str] = mapped_column(String(150), nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class BrsPrompt(Base):
    """One reconciliation playbook in the BRS Prompt Library.

    Shared by everyone, unlike the single-file tool where each browser kept
    its own copy in localStorage. The five starters are seeded on first use
    with fixed ids ("default-1".."default-5") so "Restore starters" can find
    and overwrite exactly those.
    """
    __tablename__ = "brs_prompts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    project: Mapped[str] = mapped_column(String(255), nullable=False, default="All projects")
    bank: Mapped[str] = mapped_column(String(255), nullable=False, default="Any bank")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[str] = mapped_column(String(150), nullable=False, default="")
    updated_by: Mapped[str] = mapped_column(String(150), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class DashboardConfig(Base):
    """The saved dashboard layout -- the prototype's Save button.

    In the single-file version this lived in one browser's localStorage plus a
    JSON file in the data folder, so each person had their own and nobody
    else's. Here there is one shared row (`scope` = 'global') that an admin
    writes and everyone reads, which is the whole reason for moving it into
    the database.

    The payload is stored as one JSON blob rather than shredded into columns
    because it is opaque to the backend: chart type overrides, renamed titles
    and subtitles, removed chart ids, dataset order. The frontend owns its
    shape, and a new kind of customisation should not need a migration here.
    """
    __tablename__ = "dashboard_config"
    __table_args__ = (UniqueConstraint("scope", name="uq_dashboard_config_scope"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    scope: Mapped[str] = mapped_column(String(50), nullable=False, default="global")
    payload_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    updated_by: Mapped[str] = mapped_column(String(150), nullable=False, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
