"""
All database reads/writes, plus the refresh orchestration that turns the
contents of the data folder into tables.

Serialization to the camelCase JSON the API contract specifies happens in the
`*_dict` helpers here, not in the models -- same split as
asset-management-it/backend/app/crud.py.
"""
import json
import logging
import os
from datetime import datetime, timezone

from sqlalchemy import select

from app import ingest
from app.brs_prompts import DEFAULT_PROMPTS
from app.core import secrets
from app.core.config import settings
from app.core.security import get_password_hash
from app.models import AppSetting, BrsPrompt, DashboardConfig, Dataset, Role, User
from app.permissions import ADMIN_ROLE_ID, PAGE_KEYS, VIEWER_DEFAULT, VIEWER_ROLE_ID, clean_keys

logger = logging.getLogger("app.crud")

GLOBAL_SCOPE = "global"
DATA_FOLDER_KEY = "data_folder"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


# --------------------------------------------------------------------------
# Users
# --------------------------------------------------------------------------

def get_user(db, user_id: str) -> User | None:
    return db.get(User, user_id)


def get_user_by_username(db, username: str) -> User | None:
    return db.scalar(select(User).where(User.username == username))


def list_users(db) -> list[User]:
    return list(db.scalars(select(User).order_by(User.username)))


def create_user(db, username: str, password: str, full_name: str, role: str,
                must_change_password: bool = False) -> User:
    """`role` is a role id; the caller has checked it exists."""
    user = User(
        username=username.strip(),
        password_hash=get_password_hash(password),
        full_name=(full_name or "").strip(),
        role=role or VIEWER_ROLE_ID,
        must_change_password=must_change_password,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def seed_admin(db, username: str, password: str, full_name: str) -> bool:
    """Create the first admin, but only into an empty users table.

    Guarded on the table being empty rather than on the username being free:
    otherwise renaming the seeded admin inside the app would make the next
    restart helpfully recreate it, restoring a login whose password is sitting
    in .env.
    """
    if db.scalar(select(User).limit(1)) is not None:
        return False
    create_user(db, username, password, full_name, ADMIN_ROLE_ID)
    logger.warning("Seeded initial admin user %r.", username)
    return True


def _user_base(user: User, role: Role | None) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "fullName": user.full_name,
        "role": user.role,
        "roleName": role.name if role else "(no role)",
        "isActive": user.is_active,
        "mustChangePassword": bool(user.must_change_password),
    }


def auth_user_dict(db, user: User) -> dict:
    """The signed-in user, with the pages they may open. The frontend builds
    the sidebar and its route guards from `permissions`; the API enforces the
    same set independently (api/auth.py permission_required)."""
    payload = _user_base(user, db.get(Role, user.role))
    payload["isAdmin"] = user.role == ADMIN_ROLE_ID
    payload["permissions"] = sorted(user_permissions(db, user), key=PAGE_KEYS.index)
    return payload


# `me` and the login payload carry the same fields; kept as two names so a
# future difference between them does not mean touching every call site.
me_dict = auth_user_dict


def user_dict(db, user: User) -> dict:
    payload = _user_base(user, db.get(Role, user.role))
    payload["createdAt"] = _iso(user.created_at)
    return payload


# --------------------------------------------------------------------------
# Roles
# --------------------------------------------------------------------------

def seed_roles(db) -> None:
    """The Administrator role always exists. The Viewer role -- today's
    plain-user access -- is seeded only into an empty roles table, so an
    admin who deletes it does not see it come back on the next restart."""
    empty = db.scalar(select(Role).limit(1)) is None
    if db.get(Role, ADMIN_ROLE_ID) is None:
        db.add(Role(id=ADMIN_ROLE_ID, name="Administrator", is_system=True,
                    description="Every page, including Roles. Built in; cannot be changed.",
                    permissions_json=json.dumps(PAGE_KEYS)))
    if empty and db.get(Role, VIEWER_ROLE_ID) is None:
        db.add(Role(id=VIEWER_ROLE_ID, name="Viewer",
                    description="The dashboard and the everyday tools.",
                    permissions_json=json.dumps(VIEWER_DEFAULT)))
    db.commit()


def list_roles(db) -> list[Role]:
    return list(db.scalars(select(Role).order_by(Role.is_system.desc(), Role.name)))


def get_role(db, role_id: str) -> Role | None:
    return db.get(Role, role_id) if role_id else None


def get_role_by_name(db, name: str) -> Role | None:
    return next((r for r in list_roles(db) if r.name.strip().lower() == name.strip().lower()), None)


def role_permissions(role: Role | None) -> set[str]:
    if role is None:
        return set()
    if role.id == ADMIN_ROLE_ID:
        return set(PAGE_KEYS)
    try:
        return set(clean_keys(json.loads(role.permissions_json or "[]")))
    except (ValueError, TypeError):
        return set()


def user_permissions(db, user: User) -> set[str]:
    return role_permissions(db.get(Role, user.role))


def role_user_count(db, role_id: str) -> int:
    return sum(1 for u in list_users(db) if u.role == role_id)


def role_dict(db, role: Role) -> dict:
    return {
        "id": role.id,
        "name": role.name,
        "description": role.description,
        "permissions": sorted(role_permissions(role), key=PAGE_KEYS.index),
        "isSystem": bool(role.is_system),
        "userCount": role_user_count(db, role.id),
        "updatedAt": _iso(role.updated_at),
    }


def save_role(db, role: Role | None, name: str, description: str, permissions: list[str]) -> Role:
    if role is None:
        role = Role()
        db.add(role)
    role.name = name.strip()
    role.description = (description or "").strip()
    role.permissions_json = json.dumps(clean_keys(permissions))
    role.updated_at = _utcnow()
    db.commit()
    db.refresh(role)
    return role


# --------------------------------------------------------------------------
# Data folder setting
# --------------------------------------------------------------------------

def get_data_folder(db) -> str:
    """The folder ingestion reads: the admin-set path if there is one,
    otherwise DATA_FOLDER from .env."""
    row = db.get(AppSetting, DATA_FOLDER_KEY)
    if row is not None and row.value.strip():
        return row.value
    return settings.DATA_FOLDER


def data_folder_dict(db) -> dict:
    row = db.get(AppSetting, DATA_FOLDER_KEY)
    overridden = row is not None and bool(row.value.strip())
    path = row.value if overridden else settings.DATA_FOLDER
    return {
        "path": path,
        # "settings" = set by an admin in the app; "env" = backend/.env default.
        "source": "settings" if overridden else "env",
        "envDefault": settings.DATA_FOLDER,
        "exists": bool(path) and os.path.isdir(path),
        "updatedBy": row.updated_by if overridden else "",
        "updatedAt": _iso(row.updated_at) if overridden else None,
    }


def set_data_folder(db, path: str, username: str) -> dict:
    """Save the admin-set folder. An empty path removes the override, so the
    .env default applies again."""
    row = db.get(AppSetting, DATA_FOLDER_KEY)
    if not path:
        if row is not None:
            db.delete(row)
            db.commit()
        return data_folder_dict(db)
    if row is None:
        row = AppSetting(key=DATA_FOLDER_KEY)
        db.add(row)
    row.value = path
    row.updated_by = username or ""
    row.updated_at = _utcnow()
    db.commit()
    return data_folder_dict(db)


# --------------------------------------------------------------------------
# Datasets
# --------------------------------------------------------------------------

def get_dataset(db, dataset_id: str) -> Dataset | None:
    return db.get(Dataset, dataset_id)


def list_datasets(db, include_inactive: bool = False) -> list[Dataset]:
    stmt = select(Dataset)
    if not include_inactive:
        stmt = stmt.where(Dataset.is_active.is_(True))
    return list(db.scalars(stmt.order_by(Dataset.sort_order, Dataset.file_name)))


def dataset_columns(dataset: Dataset) -> list[dict]:
    try:
        parsed = json.loads(dataset.columns_json or "[]")
        return parsed if isinstance(parsed, list) else []
    except (ValueError, TypeError):
        return []


def dataset_dict(dataset: Dataset) -> dict:
    return {
        "id": dataset.id,
        "fileName": dataset.file_name,
        "displayName": dataset.display_name,
        "tableName": dataset.table_name,
        "kind": dataset.kind,
        "columns": [c.get("name") for c in dataset_columns(dataset)],
        "rowCount": dataset.row_count,
        "isActive": dataset.is_active,
        "sortOrder": dataset.sort_order,
        "encoding": dataset.encoding,
        "delimiter": {"\t": "tab", ",": "comma", ";": "semicolon", "|": "pipe"}.get(
            dataset.delimiter, dataset.delimiter
        ),
        "fileSize": dataset.file_size,
        "fileModifiedAt": _iso(dataset.file_modified_at),
        "lastIngestedAt": _iso(dataset.last_ingested_at),
        "lastError": dataset.last_error or "",
    }


def dataset_rows(dataset: Dataset) -> list[dict]:
    return ingest.fetch_rows(dataset.table_name, dataset_columns(dataset))


def plant_project_map(db) -> dict:
    """{plant: project} from whichever dataset is flagged as the master.

    Returns {} when there is no master file, which is the honest answer --
    the dashboard then falls back to a Project column on the dataset itself,
    exactly as the prototype did.
    """
    master = db.scalar(
        select(Dataset).where(Dataset.kind == "master", Dataset.is_active.is_(True))
    )
    if master is None:
        return {}

    columns = dataset_columns(master)
    plant_key = next((c["name"] for c in columns if c["name"].strip().lower() == "plant"), None)
    project_key = next((c["name"] for c in columns if c["name"].strip().lower() == "project"), None)
    if not plant_key or not project_key:
        return {}

    mapping: dict[str, str] = {}
    for row in ingest.fetch_rows(master.table_name, columns):
        plant = (row.get(plant_key) or "").strip()
        project = (row.get(project_key) or "").strip()
        if plant and project:
            mapping[plant] = project
    return mapping


def delete_dataset(db, dataset: Dataset) -> None:
    """Forget a dataset entirely, dropping the table that held its rows."""
    ingest.drop_data_table(dataset.table_name)
    db.delete(dataset)
    db.commit()


def reorder_datasets(db, ordered_ids: list[str]) -> None:
    position = {dataset_id: index for index, dataset_id in enumerate(ordered_ids)}
    for dataset in db.scalars(select(Dataset)):
        if dataset.id in position:
            dataset.sort_order = position[dataset.id]
    db.commit()


# --------------------------------------------------------------------------
# Refresh: folder -> tables
# --------------------------------------------------------------------------

def refresh_datasets(db, folder: str | None = None) -> dict:
    """Bring the database in line with what is currently in the data folder.

    This is the Refresh button. For each *.csv found:

      * never seen before -> register it, CREATE a table from its header row,
        load it;
      * seen before, bytes identical -> skipped without being re-read into
        the database at all (the SHA-256 of the file is the test);
      * seen before, contents changed -> rows reloaded;
      * seen before, HEADER changed -> table dropped and rebuilt, then
        reloaded. There is no attempt to ALTER an existing table into the new
        shape: a changed export layout can rename, reorder, add and drop
        columns at once, and reconstructing which is which from two header
        lists is guesswork. The file is the source of truth and re-reading it
        is cheap, so the table is simply rebuilt to match.

    A file that has disappeared is marked inactive, not dropped -- see
    models.Dataset.is_active for why.

    One file's failure does not abort the others: a half-written export being
    synced is a normal thing to catch mid-refresh, and it must not stop the
    other datasets from updating. The error is recorded against that dataset
    and reported in the summary.
    """
    folder = folder or get_data_folder(db)
    found = ingest.scan_folder(folder)

    existing = {d.file_key: d for d in db.scalars(select(Dataset))}
    taken_tables = {d.table_name for d in existing.values()}

    results: list[dict] = []
    seen_keys: set[str] = set()

    for index, item in enumerate(found):
        file_name = item["file_name"]
        file_key = file_name.lower()
        seen_keys.add(file_key)
        dataset = existing.get(file_key)

        try:
            parsed = ingest.read_csv_file(item["path"])
        except OSError as exc:
            # Being unable to open the file is the common in-flight case
            # (OneDrive holds a lock while syncing). Report it and move on.
            logger.warning("Could not read %s: %s", file_name, exc)
            if dataset is not None:
                dataset.last_error = f"Could not read the file: {exc}"
                db.commit()
            results.append({"fileName": file_name, "status": "error", "detail": str(exc)})
            continue

        columns = ingest.column_names_for(parsed["headers"])
        unchanged = (
            dataset is not None
            and dataset.content_hash == parsed["content_hash"]
            and dataset.is_active
            and ingest.existing_table_columns(dataset.table_name) is not None
        )
        if unchanged:
            results.append({
                "fileName": file_name,
                "status": "unchanged",
                "rowCount": dataset.row_count,
            })
            continue

        if dataset is None:
            table = ingest.table_name_for(file_name, taken_tables)
            taken_tables.add(table)
            dataset = Dataset(
                file_name=file_name,
                file_key=file_key,
                display_name=ingest.display_name_for(file_name),
                table_name=table,
                kind="master" if ingest.is_master_file(file_name) else "data",
                sort_order=index,
            )
            db.add(dataset)
            status = "created"
        else:
            status = "updated"
            # A file renamed only in case is the same file; keep the name on
            # disk so the UI shows what is actually there.
            dataset.file_name = file_name
            dataset.display_name = ingest.display_name_for(file_name)
            dataset.kind = "master" if ingest.is_master_file(file_name) else dataset.kind

        try:
            wanted = [c["column"] for c in columns]
            current = ingest.existing_table_columns(dataset.table_name)
            if current is None:
                ingest.create_data_table(dataset.table_name, columns)
            elif current != wanted:
                logger.warning(
                    "Header of %s changed (%d cols -> %d cols); rebuilding %s.",
                    file_name, len(current), len(wanted), dataset.table_name,
                )
                ingest.drop_data_table(dataset.table_name)
                ingest.create_data_table(dataset.table_name, columns)
                if status == "updated":
                    status = "rebuilt"

            written = ingest.load_rows(dataset.table_name, columns, parsed["rows"])
        except Exception as exc:  # noqa: BLE001 -- one bad file must not stop the rest
            logger.exception("Ingest failed for %s", file_name)
            dataset.last_error = str(exc)
            db.commit()
            results.append({"fileName": file_name, "status": "error", "detail": str(exc)})
            continue

        dataset.columns_json = json.dumps(columns)
        dataset.row_count = written
        dataset.content_hash = parsed["content_hash"]
        dataset.file_size = parsed["file_size"]
        dataset.file_modified_at = parsed["file_modified_at"]
        dataset.encoding = parsed["encoding"]
        dataset.delimiter = parsed["delimiter"]
        dataset.last_ingested_at = _utcnow()
        dataset.last_error = ""
        dataset.is_active = True
        db.commit()

        results.append({
            "fileName": file_name,
            "status": status,
            "rowCount": written,
            "columnCount": len(columns),
        })

    # Files that used to be there and are not any more.
    for file_key, dataset in existing.items():
        if file_key in seen_keys or not dataset.is_active:
            continue
        dataset.is_active = False
        db.commit()
        results.append({"fileName": dataset.file_name, "status": "missing"})

    target = folder
    return {
        "folder": target,
        # Reported separately from filesFound so the UI can tell "the folder
        # is there and empty" apart from "the path is wrong or unreachable" --
        # two very different things to tell someone.
        "folderExists": bool(target) and os.path.isdir(target),
        "filesFound": len(found),
        "results": results,
        "refreshedAt": _iso(_utcnow()),
    }


# --------------------------------------------------------------------------
# Dashboard layout
# --------------------------------------------------------------------------

# Layouts: one shared default (scope "global"), set by Administrators, plus
# an optional personal layout per non-admin user (scope "user:<id>") that
# only they see. A user without a personal layout sees the default.

def _personal_scope(user_id: str) -> str:
    return f"user:{user_id}"


def _layout_scope(user: User) -> str:
    """Where `user`'s Save goes: Administrators edit the shared default."""
    return GLOBAL_SCOPE if user.role == ADMIN_ROLE_ID else _personal_scope(user.id)


def _layout_row(db, scope: str) -> DashboardConfig | None:
    return db.scalar(select(DashboardConfig).where(DashboardConfig.scope == scope))


def _layout_dict(row: DashboardConfig | None, kind: str) -> dict:
    if row is None:
        return {"payload": {}, "updatedBy": "", "updatedAt": None, "scope": kind}
    try:
        payload = json.loads(row.payload_json or "{}")
    except (ValueError, TypeError):
        payload = {}
    return {
        "payload": payload if isinstance(payload, dict) else {},
        "updatedBy": row.updated_by,
        "updatedAt": _iso(row.updated_at),
        # "personal" = this user's own saved layout; "default" = the shared one.
        "scope": kind,
    }


def get_dashboard_config(db, user: User | None = None) -> dict:
    """The layout `user` should see: their personal one if they saved one,
    otherwise the shared default."""
    if user is not None and user.role != ADMIN_ROLE_ID:
        personal = _layout_row(db, _personal_scope(user.id))
        if personal is not None:
            return _layout_dict(personal, "personal")
    return _layout_dict(_layout_row(db, GLOBAL_SCOPE), "default")


def save_dashboard_config(db, payload: dict, user: User) -> dict:
    scope = _layout_scope(user)
    row = _layout_row(db, scope)
    if row is None:
        row = DashboardConfig(scope=scope)
        db.add(row)
    row.payload_json = json.dumps(payload or {})
    row.updated_by = user.username or ""
    row.updated_at = _utcnow()
    db.commit()
    return get_dashboard_config(db, user)


def delete_personal_layout(db, user_id: str) -> None:
    row = _layout_row(db, _personal_scope(user_id))
    if row is not None:
        db.delete(row)
        db.commit()


# --------------------------------------------------------------------------
# AI settings (BRS reconciliation engines) -- admin-managed
# --------------------------------------------------------------------------

AI_PROVIDERS = ("claude", "gemini")
AI_DEFAULTS = {
    "ai.default_provider": "claude",
    "ai.claude_model": "claude-opus-5-5",
    "ai.claude_effort": "high",
    "ai.claude_fallback": "on",
    "ai.gemini_model": "gemini-2.5-pro",
}


def _key_name(provider: str) -> str:
    return f"ai.{provider}_api_key"


def _setting(db, key: str) -> str:
    row = db.get(AppSetting, key)
    if row is not None and row.value.strip():
        return row.value
    return AI_DEFAULTS.get(key, "")


def _put_setting(db, key: str, value: str, username: str) -> None:
    row = db.get(AppSetting, key)
    if row is None:
        row = AppSetting(key=key)
        db.add(row)
    row.value = value
    row.updated_by = username or ""
    row.updated_at = _utcnow()


def get_ai_key(db, provider: str) -> str | None:
    """The decrypted key, or None when unset or unreadable."""
    row = db.get(AppSetting, _key_name(provider))
    return secrets.decrypt(row.value) if row is not None else None


def ai_config(db) -> dict:
    return {
        "defaultProvider": _setting(db, "ai.default_provider"),
        "claudeModel": _setting(db, "ai.claude_model"),
        "claudeEffort": _setting(db, "ai.claude_effort"),
        "claudeFallback": _setting(db, "ai.claude_fallback") != "off",
        "geminiModel": _setting(db, "ai.gemini_model"),
    }


def ai_settings_dict(db) -> dict:
    """What the admin screen shows. Never includes a key, not even masked."""
    keys = {}
    for provider in AI_PROVIDERS:
        row = db.get(AppSetting, _key_name(provider))
        saved = row is not None and bool(row.value)
        keys[provider] = {
            "saved": saved,
            # False when the key was saved under a different SECRET_KEY and
            # can no longer be decrypted -- it has to be entered again.
            "readable": saved and secrets.decrypt(row.value) is not None,
            "updatedBy": row.updated_by if saved else "",
            "updatedAt": _iso(row.updated_at) if saved else None,
        }
    return {**ai_config(db), "keys": keys}


def save_ai_config(db, values: dict, username: str) -> None:
    mapping = {
        "defaultProvider": "ai.default_provider",
        "claudeModel": "ai.claude_model",
        "claudeEffort": "ai.claude_effort",
        "geminiModel": "ai.gemini_model",
    }
    for field, key in mapping.items():
        if field in values:
            _put_setting(db, key, str(values[field]), username)
    if "claudeFallback" in values:
        _put_setting(db, "ai.claude_fallback", "on" if values["claudeFallback"] else "off", username)
    db.commit()


def save_ai_key(db, provider: str, plain: str, username: str) -> None:
    _put_setting(db, _key_name(provider), secrets.encrypt(plain), username)
    db.commit()


def delete_ai_key(db, provider: str) -> None:
    row = db.get(AppSetting, _key_name(provider))
    if row is not None:
        db.delete(row)
        db.commit()


# --------------------------------------------------------------------------
# BRS prompt library
# --------------------------------------------------------------------------

PROMPT_FIELDS = ("name", "project", "bank", "description", "text")


def seed_brs_prompts(db) -> None:
    """Put the five starters in an empty library. Guarded on the table being
    empty, so deleting a starter is not undone by the next restart."""
    if db.scalar(select(BrsPrompt).limit(1)) is not None:
        return
    for prompt in DEFAULT_PROMPTS:
        db.add(BrsPrompt(**prompt, is_default=True, created_by="system", updated_by="system"))
    db.commit()


def restore_brs_prompts(db, username: str) -> None:
    for prompt in DEFAULT_PROMPTS:
        row = db.get(BrsPrompt, prompt["id"])
        if row is None:
            row = BrsPrompt(id=prompt["id"], created_by=username)
            db.add(row)
        for key in PROMPT_FIELDS:
            setattr(row, key, prompt[key])
        row.is_default = True
        row.updated_by = username
        row.updated_at = _utcnow()
    db.commit()


def list_brs_prompts(db) -> list[BrsPrompt]:
    # Ties on created_at are normal: the starters are inserted together, and
    # the Windows clock is coarse. The id breaks them, which keeps the
    # starters in their default-1..default-5 order.
    return list(db.scalars(select(BrsPrompt).order_by(BrsPrompt.is_default.desc(), BrsPrompt.created_at, BrsPrompt.id)))


def get_brs_prompt(db, prompt_id: str) -> BrsPrompt | None:
    return db.get(BrsPrompt, prompt_id)


def clean_prompt_fields(data: dict) -> dict:
    cleaned = {key: str(data.get(key) or "").strip() for key in PROMPT_FIELDS}
    cleaned["project"] = cleaned["project"] or "All projects"
    cleaned["bank"] = cleaned["bank"] or "Any bank"
    return cleaned


def save_brs_prompt(db, data: dict, username: str, prompt: BrsPrompt | None = None,
                    prompt_id: str | None = None) -> BrsPrompt:
    if prompt is None:
        prompt = BrsPrompt(created_by=username)
        if prompt_id:
            prompt.id = prompt_id
        db.add(prompt)
    for key, value in clean_prompt_fields(data).items():
        setattr(prompt, key, value)
    prompt.updated_by = username
    prompt.updated_at = _utcnow()
    db.commit()
    db.refresh(prompt)
    return prompt


def delete_brs_prompt(db, prompt: BrsPrompt) -> None:
    db.delete(prompt)
    db.commit()


def brs_prompt_dict(prompt: BrsPrompt) -> dict:
    return {
        "id": prompt.id,
        "name": prompt.name,
        "project": prompt.project,
        "bank": prompt.bank,
        "description": prompt.description,
        "text": prompt.text,
        "isDefault": bool(prompt.is_default),
        "createdBy": prompt.created_by,
        "updatedBy": prompt.updated_by,
        "updatedAt": _iso(prompt.updated_at),
    }
