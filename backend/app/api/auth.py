"""
Auth endpoints -- docs/API_CONTRACT.md section 4.

Structured like asset-management-it/backend/app/api/auth.py: a Blueprint plus
the decorators that are the ONE place permissions are enforced on this
backend -- `token_required`, then either `permission_required(<page>...)`
(the role must include one of those sidebar pages, see app/permissions.py)
or `require_admin` (the built-in Administrator role only: the Roles page and
saving the shared dashboard layout). The frontend hiding a page is a UX
nicety only; it is never trusted here.

JSON field names are camelCase (accessToken, fullName, isActive, ...) to
match the frontend's api.js/AuthContext.
"""
from functools import wraps

from flask import Blueprint, g, jsonify, request

from app import crud
from app.core.config import settings
from app.core.security import create_access_token, decode_access_token, get_password_hash, verify_password
from app.database import get_db
from app.permissions import ADMIN_ROLE_ID

bp = Blueprint("auth", __name__, url_prefix="/api/auth")


# Marker on the 401s that mean "this session is no longer valid", as opposed
# to a 401 a route raises for its own reasons -- a re-entered password that
# didn't match, say. The frontend drops the stored token and returns to the
# login screen on a dead session, and must NOT do that when the user simply
# mistyped a confirmation password.
INVALID_TOKEN_CODE = "invalid_token"

# Marker on the 403 that means "you are signed in, but you must set your own
# password before anything else".
MUST_CHANGE_PASSWORD_CODE = "must_change_password"

# The only endpoints reachable while that flag is set.
_PASSWORD_CHANGE_ALLOWED = frozenset({"auth.read_me", "auth.change_my_password"})


def _session_expired(detail: str):
    return jsonify({"detail": detail, "code": INVALID_TOKEN_CODE}), 401


def token_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        token = None
        auth_header = request.headers.get("Authorization", "")
        parts = auth_header.split(" ")
        if len(parts) == 2 and parts[0] == "Bearer":
            token = parts[1]

        if not token:
            return _session_expired("Not authenticated")

        try:
            payload = decode_access_token(token)
        except Exception:
            return _session_expired("Could not validate credentials")

        user_id = payload.get("sub")
        if not user_id:
            return _session_expired("Could not validate credentials")

        with get_db() as db:
            current_user = crud.get_user(db, user_id)
            if current_user is None or not current_user.is_active:
                return _session_expired("Could not validate credentials")

            # An account created by an admin starts on a shared password.
            # Until its owner replaces it, the account can reach nothing but
            # the change-password endpoint. Enforced HERE, not in the
            # frontend, because a hidden screen is not a permission.
            if getattr(current_user, "must_change_password", False) \
                    and request.endpoint not in _PASSWORD_CHANGE_ALLOWED:
                return jsonify({
                    "detail": "Set your own password before using the app.",
                    "code": MUST_CHANGE_PASSWORD_CODE,
                }), 403

            g.current_user_id = current_user.id
            return f(current_user, *args, **kwargs)

    return decorated


def role_required(*roles):
    def decorator(f):
        @wraps(f)
        def decorated(current_user, *args, **kwargs):
            if current_user.role not in roles:
                return jsonify({"detail": "This action requires the Administrator role."}), 403
            return f(current_user, *args, **kwargs)
        return decorated
    return decorator


require_admin = role_required(ADMIN_ROLE_ID)


def current_permissions(current_user) -> set[str]:
    """The pages the signed-in user's role grants, looked up once per request."""
    if getattr(g, "permissions_for", None) != current_user.id:
        with get_db() as db:
            g.permissions = crud.user_permissions(db, current_user)
        g.permissions_for = current_user.id
    return g.permissions


def permission_required(*pages):
    """Allow the request if the user's role includes ANY of `pages`."""
    def decorator(f):
        @wraps(f)
        def decorated(current_user, *args, **kwargs):
            if not current_permissions(current_user) & set(pages):
                return jsonify({"detail": "Your role does not include this page. Ask an administrator for access."}), 403
            return f(current_user, *args, **kwargs)
        return decorated
    return decorator


@bp.route("/login", methods=["POST"])
def login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    if not username or not password:
        return jsonify({"detail": "username and password are required"}), 400

    with get_db() as db:
        user = crud.get_user_by_username(db, username)
        if user is None or not user.is_active or not verify_password(password, user.password_hash):
            return jsonify({"detail": "Invalid username or password"}), 401

        token = create_access_token({"sub": user.id, "username": user.username, "role": user.role})
        return jsonify({
            "accessToken": token,
            "tokenType": "bearer",
            "user": crud.auth_user_dict(db, user),
        })


@bp.route("/me", methods=["GET"])
@token_required
def read_me(current_user):
    with get_db() as db:
        return jsonify(crud.me_dict(db, current_user))


@bp.route("/me/password", methods=["PATCH"])
@token_required
def change_my_password(current_user):
    data = request.get_json(silent=True) or {}
    current_password = data.get("currentPassword") or ""
    new_password = data.get("newPassword") or ""
    if not new_password:
        return jsonify({"detail": "newPassword is required"}), 400

    with get_db() as db:
        # Re-fetch in this route's own session -- token_required's session is
        # already closed by the time this route body runs.
        user = crud.get_user(db, current_user.id)
        if user is None or not verify_password(current_password, user.password_hash):
            return jsonify({"detail": "Current password is incorrect"}), 401
        # Refusing the shared default as the NEW password: otherwise "change
        # your password" could be satisfied by re-entering the one everybody
        # already knows, and the flag would clear having achieved nothing.
        if new_password == settings.NEW_USER_DEFAULT_PASSWORD:
            return jsonify({
                "detail": "Choose a password of your own -- that is the shared "
                          "one this account was created with.",
            }), 400
        user.password_hash = get_password_hash(new_password)
        user.must_change_password = False
        db.commit()
        return jsonify({"ok": True})
