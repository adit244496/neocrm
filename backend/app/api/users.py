"""
User management -- docs/API_CONTRACT.md section 7. Needs the User Management
page, every route.

Holding that page must not be a way to raise your own access, so for anyone
who is not an Administrator two rules apply on top:

  * you can only assign a role whose pages are all pages you have yourself,
    so you cannot hand out -- or give an account you then sign in as --
    access you lack; the Administrator role is therefore Administrator-only;
  * you can only edit, reset or delete accounts whose CURRENT role is within
    your pages, so you cannot take over (password reset) or remove an
    account that has more access than you.

And for everyone: you cannot change your own role, deactivate yourself or
delete yourself, and no change may leave the app without an active
Administrator.
"""
from flask import Blueprint, jsonify, request

from app import crud
from app.api.auth import current_permissions, permission_required, token_required
from app.core.config import settings
from app.core.security import get_password_hash
from app.database import get_db
from app.permissions import ADMIN_ROLE_ID, VIEWER_ROLE_ID

bp = Blueprint("users", __name__, url_prefix="/api/users")


def _within_my_access(db, current_user, role_id: str) -> bool:
    """Can `current_user` manage accounts holding `role_id`?"""
    if current_user.role == ADMIN_ROLE_ID:
        return True
    if role_id == ADMIN_ROLE_ID:
        return False
    return crud.role_permissions(crud.get_role(db, role_id)) <= current_permissions(current_user)


def _beyond_access(action: str):
    return jsonify({
        "detail": f"You can only {action} accounts whose role is within your own pages. "
                  "Ask an Administrator.",
    }), 403


@bp.route("", methods=["GET"])
@token_required
@permission_required("users")
def list_users(current_user):
    with get_db() as db:
        return jsonify([crud.user_dict(db, u) for u in crud.list_users(db)])


@bp.route("", methods=["POST"])
@token_required
@permission_required("users")
def create_user(current_user):
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    if not username:
        return jsonify({"detail": "username is required"}), 422

    role = data.get("role") or VIEWER_ROLE_ID

    # Optional. Omitted means the shared starting password, which forces a
    # change on first sign-in (see api/auth.py token_required).
    password = data.get("password") or settings.NEW_USER_DEFAULT_PASSWORD
    must_change = not data.get("password")

    with get_db() as db:
        if crud.get_role(db, role) is None:
            return jsonify({"detail": "Choose a role that exists."}), 422
        if not _within_my_access(db, current_user, role):
            return _beyond_access("create")
        if crud.get_user_by_username(db, username) is not None:
            return jsonify({"detail": f"A user named {username!r} already exists."}), 409
        user = crud.create_user(
            db, username, password, data.get("fullName") or "", role,
            must_change_password=must_change,
        )
        payload = crud.user_dict(db, user)
        if must_change:
            # Echoed so the admin can tell the person what to sign in with,
            # and so it is obvious this is a shared value rather than
            # something generated for them.
            payload["defaultPassword"] = settings.NEW_USER_DEFAULT_PASSWORD
        return jsonify(payload), 201


@bp.route("/<user_id>", methods=["PATCH"])
@token_required
@permission_required("users")
def update_user(current_user, user_id):
    data = request.get_json(silent=True) or {}
    with get_db() as db:
        user = crud.get_user(db, user_id)
        if user is None:
            return jsonify({"detail": "No such user."}), 404
        if user.id != current_user.id and not _within_my_access(db, current_user, user.role):
            return _beyond_access("change")

        if "fullName" in data:
            user.full_name = (data.get("fullName") or "").strip()

        if "role" in data:
            role = data.get("role")
            if crud.get_role(db, role) is None:
                return jsonify({"detail": "Choose a role that exists."}), 422
            # Your own role is out of bounds in both directions: lowering it
            # locks you out of the screen you would need to undo it, and
            # raising it is exactly what this module exists to prevent.
            if user.id == current_user.id and role != user.role:
                return jsonify({"detail": "You cannot change your own role."}), 422
            if not _within_my_access(db, current_user, role):
                return _beyond_access("assign roles to")
            user.role = role

        if "isActive" in data:
            is_active = bool(data.get("isActive"))
            if user.id == current_user.id and not is_active:
                return jsonify({"detail": "You cannot deactivate your own account."}), 422
            user.is_active = is_active

        if data.get("password"):
            user.password_hash = get_password_hash(data["password"])
            # An admin setting a password for someone hands it over out of
            # band, so it is shared by definition and must be replaced.
            user.must_change_password = True

        # Whatever the change was, it must not leave the app with no way in.
        if not _has_other_active_admin(db, user):
            return jsonify({
                "detail": "That would leave no active Administrator. Make another user an Administrator first.",
            }), 422

        db.commit()
        return jsonify(crud.user_dict(db, user))


@bp.route("/<user_id>", methods=["DELETE"])
@token_required
@permission_required("users")
def delete_user(current_user, user_id):
    with get_db() as db:
        user = crud.get_user(db, user_id)
        if user is None:
            return jsonify({"detail": "No such user."}), 404
        if user.id == current_user.id:
            return jsonify({"detail": "You cannot delete your own account."}), 422
        if not _within_my_access(db, current_user, user.role):
            return _beyond_access("delete")
        crud.delete_personal_layout(db, user.id)
        db.delete(user)
        db.commit()
        return jsonify({"ok": True})


def _has_other_active_admin(db, pending) -> bool:
    """Is there at least one active Administrator once `pending`'s edits are
    applied?

    `pending` is already mutated but not committed, so it is counted from its
    in-memory state -- which is the whole point: the question is about the
    state we are ABOUT to save, not the one on disk.
    """
    for user in crud.list_users(db):
        candidate = pending if user.id == pending.id else user
        if candidate.role == ADMIN_ROLE_ID and candidate.is_active:
            return True
    return False
