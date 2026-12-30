"""
Server settings an admin can change from inside the app.

* The data folder (the "set path") that ingestion reads. It used to live only
  in backend/.env, which meant changing it took a server login and a
  restart. Now an admin sets it from the Data Sources screen; .env's
  DATA_FOLDER remains the default whenever nothing has been saved.
* The AI engines behind the BRS reconciliation tool: API keys, models,
  effort, refusal fallback and the default engine (the AI Settings screen).

The data folder needs the Data Sources page; the AI settings need the AI
Settings page (enforced with @permission_required -- the frontend hiding the
field from other roles is a UX nicety only).
"""
import logging
import os

from flask import Blueprint, jsonify, request

from app import crud
from app.api.auth import permission_required, token_required
from app.database import get_db

logger = logging.getLogger("app.api.settings")

bp = Blueprint("settings", __name__, url_prefix="/api/settings")


@bp.route("/data-folder", methods=["GET"])
@token_required
@permission_required("datasets")
def get_data_folder(current_user):
    with get_db() as db:
        return jsonify(crud.data_folder_dict(db))


@bp.route("/data-folder", methods=["PUT"])
@token_required
@permission_required("datasets")
def put_data_folder(current_user):
    """Set the folder. `{"path": ""}` clears it back to the .env default.

    A path the server cannot see as a directory is rejected rather than
    saved: the next Refresh would otherwise mark every dataset missing.
    """
    data = request.get_json(silent=True) or {}
    raw = data.get("path")
    if raw is not None and not isinstance(raw, str):
        return jsonify({"detail": "path must be a string"}), 422

    # Tolerate a path pasted from Explorer's "Copy as path", which wraps it
    # in double quotes.
    path = (raw or "").strip().strip('"').strip()

    if path and not os.path.isdir(path):
        return jsonify({
            "detail": f"The server cannot find a folder at {path!r}. Check the path, "
                      "and that the account running the backend can access it "
                      "(for a network share, use the full \\\\server\\share path).",
        }), 422

    with get_db() as db:
        result = crud.set_data_folder(db, path, current_user.username)
        logger.warning(
            "Data folder %s by %s: %s",
            "set" if path else "reset to .env default", current_user.username, result["path"],
        )
        return jsonify(result)


# ---------------------------------------------------------------------------
# AI settings for the BRS reconciliation tool (the single-file tool's
# "Settings & API keys" page). Keys are encrypted at rest (core/secrets.py)
# and are never returned by any endpoint -- not even masked.
# ---------------------------------------------------------------------------

def _provider_or_404(provider: str):
    from app.brs_engine import ENGINES
    if provider not in ENGINES:
        return jsonify({"detail": "Unknown AI engine."}), 404
    return None


@bp.route("/ai", methods=["GET"])
@token_required
@permission_required("ai_settings")
def get_ai_settings(current_user):
    with get_db() as db:
        return jsonify(crud.ai_settings_dict(db))


@bp.route("/ai", methods=["PUT"])
@token_required
@permission_required("ai_settings")
def put_ai_settings(current_user):
    from app.brs_engine import CLAUDE_EFFORTS, CLAUDE_MODELS, ENGINES

    data = request.get_json(silent=True) or {}
    values: dict = {}
    if "defaultProvider" in data:
        if data["defaultProvider"] not in ENGINES:
            return jsonify({"detail": "defaultProvider must be claude or gemini."}), 422
        values["defaultProvider"] = data["defaultProvider"]
    if "claudeModel" in data:
        if data["claudeModel"] not in CLAUDE_MODELS:
            return jsonify({"detail": "Unsupported Claude model."}), 422
        values["claudeModel"] = data["claudeModel"]
    if "claudeEffort" in data:
        if data["claudeEffort"] not in CLAUDE_EFFORTS:
            return jsonify({"detail": "Unsupported effort level."}), 422
        values["claudeEffort"] = data["claudeEffort"]
    if "claudeFallback" in data:
        values["claudeFallback"] = bool(data["claudeFallback"])
    if "geminiModel" in data:
        model = str(data["geminiModel"] or "").strip().removeprefix("models/")
        if not model or "/" in model or len(model) > 100:
            return jsonify({"detail": "Enter a Gemini model id such as gemini-2.5-pro."}), 422
        values["geminiModel"] = model
    with get_db() as db:
        crud.save_ai_config(db, values, current_user.username)
        return jsonify(crud.ai_settings_dict(db))


_KEY_SHAPES = {"claude": ("sk-ant-", "AIza", "Gemini"), "gemini": ("AIza", "sk-ant-", "Claude")}


@bp.route("/ai/keys/<provider>", methods=["PUT"])
@token_required
@permission_required("ai_settings")
def put_ai_key(current_user, provider):
    if (missing := _provider_or_404(provider)) is not None:
        return missing
    data = request.get_json(silent=True) or {}
    key = "".join(str(data.get("key") or "").split())
    if not key:
        return jsonify({"detail": "Paste a key first."}), 422
    _, other_prefix, other_name = _KEY_SHAPES[provider]
    if key.startswith(other_prefix):
        return jsonify({"detail": f"That looks like a {other_name} key. Paste it into the {other_name} card instead."}), 422
    with get_db() as db:
        crud.save_ai_key(db, provider, key, current_user.username)
        logger.warning("%s API key saved by %s.", provider, current_user.username)
        return jsonify(crud.ai_settings_dict(db))


@bp.route("/ai/keys/<provider>", methods=["DELETE"])
@token_required
@permission_required("ai_settings")
def delete_ai_key(current_user, provider):
    if (missing := _provider_or_404(provider)) is not None:
        return missing
    with get_db() as db:
        crud.delete_ai_key(db, provider)
        logger.warning("%s API key removed by %s.", provider, current_user.username)
        return jsonify(crud.ai_settings_dict(db))


@bp.route("/ai/test/<provider>", methods=["POST"])
@token_required
@permission_required("ai_settings")
def test_ai_key(current_user, provider):
    """Check the saved key works. For Gemini, also returns the model list and
    switches to the best available model when the saved one isn't offered."""
    from app import brs_engine

    if (missing := _provider_or_404(provider)) is not None:
        return missing
    with get_db() as db:
        key = crud.get_ai_key(db, provider)
        if not key:
            return jsonify({"detail": "No readable key is saved. Save the key again."}), 422
        try:
            if provider == "claude":
                return jsonify({"ok": True, "message": brs_engine.test_claude(key)})
            models = brs_engine.gemini_list_models(key)
            current = crud.ai_config(db)["geminiModel"]
            if models and current not in models:
                current = max(models, key=brs_engine.rank_gemini)
                crud.save_ai_config(db, {"geminiModel": current}, current_user.username)
            return jsonify({
                "ok": True, "models": models, "geminiModel": current,
                "message": f"Connected. {len(models)} Gemini models available. Using {current}.",
            })
        except Exception as exc:  # noqa: BLE001
            return jsonify({"detail": brs_engine.friendly_error(exc, provider)}), 502
