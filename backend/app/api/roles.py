"""
Roles -- named sets of sidebar pages (app/permissions.py).

Creating, editing and deleting roles is Administrator-only: whoever can edit
roles can give themselves anything, which is why the Roles page is not itself
a grantable page. Reading the list is also open to holders of User
Management, who need it to fill the role picker; that screen only offers the
roles they are allowed to assign (enforced in api/users.py).
"""
import logging

from flask import Blueprint, jsonify, request

from app import crud
from app.api.auth import current_permissions, require_admin, token_required
from app.database import get_db
from app.permissions import ADMIN_ROLE_ID, PAGES, clean_keys

logger = logging.getLogger("app.api.roles")

bp = Blueprint("roles", __name__, url_prefix="/api/roles")


def _payload(db, current_user) -> dict:
    mine = current_permissions(current_user)
    is_admin = current_user.role == ADMIN_ROLE_ID
    roles = []
    for role in crud.list_roles(db):
        item = crud.role_dict(db, role)
        # Whether this user may give the role to someone (api/users.py rule).
        item["assignable"] = is_admin or (role.id != ADMIN_ROLE_ID and set(item["permissions"]) <= mine)
        roles.append(item)
    return {"pages": PAGES, "roles": roles}


@bp.route("", methods=["GET"])
@token_required
def list_roles(current_user):
    if current_user.role != ADMIN_ROLE_ID and "users" not in current_permissions(current_user):
        return jsonify({"detail": "Your role does not include this page. Ask an administrator for access."}), 403
    with get_db() as db:
        return jsonify(_payload(db, current_user))


def _validated(db, data: dict, role=None):
    name = str(data.get("name") or "").strip()
    if not name:
        return None, (jsonify({"detail": "Give the role a name."}), 422)
    if len(name) > 100:
        return None, (jsonify({"detail": "Keep the name under 100 characters."}), 422)
    clash = crud.get_role_by_name(db, name)
    if clash is not None and (role is None or clash.id != role.id):
        return None, (jsonify({"detail": f"A role named {clash.name!r} already exists."}), 409)
    permissions = data.get("permissions")
    if not isinstance(permissions, list):
        return None, (jsonify({"detail": "permissions must be a list of page keys."}), 422)
    unknown = sorted({str(p) for p in permissions} - set(clean_keys(permissions)))
    if unknown:
        return None, (jsonify({"detail": f"Unknown page(s): {', '.join(unknown)}."}), 422)
    return {"name": name, "description": str(data.get("description") or ""), "permissions": permissions}, None


@bp.route("", methods=["POST"])
@token_required
@require_admin
def create_role(current_user):
    with get_db() as db:
        fields, error = _validated(db, request.get_json(silent=True) or {})
        if error:
            return error
        role = crud.save_role(db, None, **fields)
        logger.warning("Role %r created by %s: %s", role.name, current_user.username, fields["permissions"])
        return jsonify(crud.role_dict(db, role)), 201


@bp.route("/<role_id>", methods=["PUT"])
@token_required
@require_admin
def update_role(current_user, role_id):
    with get_db() as db:
        role = crud.get_role(db, role_id)
        if role is None:
            return jsonify({"detail": "No such role."}), 404
        if role.is_system:
            return jsonify({"detail": "The Administrator role is built in and always has every page."}), 422
        fields, error = _validated(db, request.get_json(silent=True) or {}, role)
        if error:
            return error
        role = crud.save_role(db, role, **fields)
        logger.warning("Role %r updated by %s: %s", role.name, current_user.username, fields["permissions"])
        return jsonify(crud.role_dict(db, role))


@bp.route("/<role_id>", methods=["DELETE"])
@token_required
@require_admin
def delete_role(current_user, role_id):
    with get_db() as db:
        role = crud.get_role(db, role_id)
        if role is None:
            return jsonify({"detail": "No such role."}), 404
        if role.is_system:
            return jsonify({"detail": "The Administrator role is built in and cannot be deleted."}), 422
        count = crud.role_user_count(db, role.id)
        if count:
            return jsonify({
                "detail": f"{count} user(s) still have the {role.name!r} role. "
                          "Give them another role in User Management first.",
            }), 422
        name = role.name
        db.delete(role)
        db.commit()
        logger.warning("Role %r deleted by %s.", name, current_user.username)
        return jsonify({"ok": True})
