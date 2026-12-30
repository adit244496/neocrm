"""
Dashboard layout endpoints -- docs/API_CONTRACT.md section 6.

The prototype's Save button wrote chart customisations to localStorage, so
every person had their own copy. Here there is a shared DEFAULT layout in the
database, which Administrators save and everyone starts from, and anyone
else with the Dashboard can save a PERSONAL layout on top of it that only
they see (and drop again with "Reset to default").

The payload is opaque to the backend -- see models.DashboardConfig.
"""
from flask import Blueprint, jsonify, request

from app import crud
from app.api.auth import permission_required, token_required
from app.database import get_db

bp = Blueprint("dashboard", __name__, url_prefix="/api/dashboard")


@bp.route("/config", methods=["GET"])
@token_required
@permission_required("dashboard", "datasets")
def get_config(current_user):
    with get_db() as db:
        return jsonify(crud.get_dashboard_config(db, current_user))


@bp.route("/config", methods=["PUT"])
@token_required
@permission_required("dashboard")
def put_config(current_user):
    """Save the layout. An Administrator saves the shared default everyone
    starts from; anyone else saves a personal layout only they see."""
    data = request.get_json(silent=True) or {}
    payload = data.get("payload")
    if not isinstance(payload, dict):
        return jsonify({"detail": "payload must be an object"}), 422
    with get_db() as db:
        return jsonify(crud.save_dashboard_config(db, payload, current_user))


@bp.route("/config", methods=["DELETE"])
@token_required
@permission_required("dashboard")
def reset_config(current_user):
    """Drop the caller's personal layout and go back to the shared default.
    (An Administrator has no personal layout, so this is a no-op for them.)"""
    with get_db() as db:
        crud.delete_personal_layout(db, current_user.id)
        return jsonify(crud.get_dashboard_config(db, current_user))
