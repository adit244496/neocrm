"""
BRS Automation -- Bank <-> SAP reconciliation, ported from the single-file
tool into the app (docs/API_CONTRACT.md section 5.2).

What runs where:
  * The browser reads the two Excel files, turns them into the row-numbered
    text extract, computes the control totals, and -- once the model has
    answered -- builds the report and the Excel workbook (src/lib/brs.js).
  * This blueprint holds the shared prompt library and makes the AI call
    with the admin-configured key, so no user ever sees a key.

Permissions: running reconciliations needs the BRS Reconciliation page, which
also reads the prompt library (choosing a prompt is part of a run). Changing
the library -- add, edit, import, delete, restore the starters -- needs the
BRS Prompt Library page. Engine keys and models are set in AI Settings
(api/settings.py), which needs the AI Settings page.
"""
import logging

from flask import Blueprint, jsonify, request

from app import brs_engine, crud
from app.api.auth import permission_required, token_required
from app.brs_prompts import SYSTEM_PROMPT, build_user_message
from app.database import get_db

logger = logging.getLogger("app.api.brs")

bp = Blueprint("brs", __name__, url_prefix="/api/brs")

# The two extracts together. A month of statement plus SAP lines is a few
# hundred KB of text; this only stops something absurd being forwarded.
MAX_EXTRACT_CHARS = 4_000_000


@bp.route("/engines", methods=["GET"])
@token_required
@permission_required("brs")
def engines(current_user):
    """Which engines can be used right now. No keys, only whether one is set."""
    with get_db() as db:
        config = crud.ai_config(db)
        return jsonify({
            "defaultProvider": config["defaultProvider"],
            "engines": {
                "claude": {
                    "name": "Claude",
                    "configured": crud.get_ai_key(db, "claude") is not None,
                    "model": config["claudeModel"],
                    "modelLabel": brs_engine.CLAUDE_MODELS.get(config["claudeModel"], config["claudeModel"]),
                },
                "gemini": {
                    "name": "Gemini",
                    "configured": crud.get_ai_key(db, "gemini") is not None,
                    "model": config["geminiModel"],
                    "modelLabel": config["geminiModel"],
                },
            },
        })


@bp.route("/core-prompt", methods=["GET"])
@token_required
@permission_required("brs", "brs_prompts")
def core_prompt(current_user):
    return jsonify({"text": SYSTEM_PROMPT})


# ---------------------------------------------------------------- prompts

@bp.route("/prompts", methods=["GET"])
@token_required
@permission_required("brs", "brs_prompts")
def list_prompts(current_user):
    with get_db() as db:
        crud.seed_brs_prompts(db)
        return jsonify({"prompts": [crud.brs_prompt_dict(p) for p in crud.list_brs_prompts(db)]})


def _validated(data: dict):
    fields = crud.clean_prompt_fields(data)
    if not fields["name"] or not fields["text"]:
        return None, (jsonify({"detail": "Name and prompt text are required."}), 422)
    return fields, None


@bp.route("/prompts", methods=["POST"])
@token_required
@permission_required("brs_prompts")
def create_prompt(current_user):
    fields, error = _validated(request.get_json(silent=True) or {})
    if error:
        return error
    with get_db() as db:
        prompt = crud.save_brs_prompt(db, fields, current_user.username)
        return jsonify(crud.brs_prompt_dict(prompt)), 201


@bp.route("/prompts/<prompt_id>", methods=["PUT"])
@token_required
@permission_required("brs_prompts")
def update_prompt(current_user, prompt_id):
    fields, error = _validated(request.get_json(silent=True) or {})
    if error:
        return error
    with get_db() as db:
        prompt = crud.get_brs_prompt(db, prompt_id)
        if prompt is None:
            return jsonify({"detail": "No such prompt."}), 404
        prompt = crud.save_brs_prompt(db, fields, current_user.username, prompt=prompt)
        return jsonify(crud.brs_prompt_dict(prompt))


@bp.route("/prompts/<prompt_id>", methods=["DELETE"])
@token_required
@permission_required("brs_prompts")
def delete_prompt(current_user, prompt_id):
    with get_db() as db:
        prompt = crud.get_brs_prompt(db, prompt_id)
        if prompt is None:
            return jsonify({"detail": "No such prompt."}), 404
        crud.delete_brs_prompt(db, prompt)
        logger.warning("BRS prompt %r deleted by %s.", prompt_id, current_user.username)
        return jsonify({"ok": True})


@bp.route("/prompts/import", methods=["POST"])
@token_required
@permission_required("brs_prompts")
def import_prompts(current_user):
    """A JSON array as written by Export (or by the single-file tool).
    Same id -> updated; otherwise added."""
    data = request.get_json(silent=True)
    if not isinstance(data, list):
        return jsonify({"detail": "Expected a JSON array of prompts."}), 422
    added = updated = skipped = 0
    with get_db() as db:
        for item in data:
            if not isinstance(item, dict):
                skipped += 1
                continue
            fields = crud.clean_prompt_fields(item)
            if not fields["name"] or not fields["text"]:
                skipped += 1
                continue
            prompt_id = str(item.get("id") or "").strip()[:36] or None
            existing = crud.get_brs_prompt(db, prompt_id) if prompt_id else None
            if existing is not None:
                crud.save_brs_prompt(db, fields, current_user.username, prompt=existing)
                updated += 1
            else:
                crud.save_brs_prompt(db, fields, current_user.username, prompt_id=prompt_id)
                added += 1
        return jsonify({
            "added": added, "updated": updated, "skipped": skipped,
            "prompts": [crud.brs_prompt_dict(p) for p in crud.list_brs_prompts(db)],
        })


@bp.route("/prompts/restore-defaults", methods=["POST"])
@token_required
@permission_required("brs_prompts")
def restore_defaults(current_user):
    with get_db() as db:
        crud.restore_brs_prompts(db, current_user.username)
        return jsonify({"prompts": [crud.brs_prompt_dict(p) for p in crud.list_brs_prompts(db)]})


# ---------------------------------------------------------------- runs

@bp.route("/runs", methods=["POST"])
@token_required
@permission_required("brs")
def start_run(current_user):
    data = request.get_json(silent=True) or {}
    provider = data.get("provider")
    if provider not in brs_engine.ENGINES:
        return jsonify({"detail": "Choose Claude or Gemini."}), 422

    sap_text, bank_text = str(data.get("sapText") or ""), str(data.get("bankText") or "")
    if not sap_text.strip() or not bank_text.strip():
        return jsonify({"detail": "Upload both the bank statement and the SAP file."}), 422
    if len(sap_text) + len(bank_text) > MAX_EXTRACT_CHARS:
        return jsonify({"detail": "These files are too large to reconcile in one run. "
                                  "Split the period into smaller files."}), 413

    if brs_engine.active_run_for(current_user.id) is not None:
        return jsonify({"detail": "You already have a reconciliation running. "
                                  "Wait for it to finish or cancel it."}), 409

    with get_db() as db:
        prompt = crud.get_brs_prompt(db, str(data.get("promptId") or ""))
        if prompt is None:
            return jsonify({"detail": "Select a reconciliation prompt."}), 422
        key = crud.get_ai_key(db, provider)
        if not key:
            return jsonify({"detail": f"No {brs_engine.ENGINES[provider]} API key is set. "
                                      "An administrator can add one in AI Settings."}), 422
        config = crud.ai_config(db)
        prompt_payload = crud.brs_prompt_dict(prompt)

    if provider == "claude":
        engine_config = {"key": key, "model": config["claudeModel"],
                         "effort": config["claudeEffort"], "fallback": config["claudeFallback"]}
    else:
        engine_config = {"key": key, "model": config["geminiModel"]}

    user_message = build_user_message(
        prompt_payload, str(data.get("extraInstructions") or ""),
        str(data.get("sapFileName") or "SAP extract"), sap_text,
        str(data.get("bankFileName") or "Bank statement"), bank_text,
    )
    run = brs_engine.start_run(user_id=current_user.id, provider=provider,
                               config=engine_config, user_message=user_message)
    logger.warning("BRS run %s started by %s on %s (%s), prompt %r.",
                   run.id, current_user.username, provider, run.model, prompt_payload["name"])
    return jsonify(run.to_dict()), 202


def _own_run(current_user, run_id):
    run = brs_engine.get_run(run_id)
    # Someone else's run is reported as missing, not forbidden: its existence
    # is nobody else's business.
    if run is None or run.user_id != current_user.id:
        return None
    return run


@bp.route("/runs/<run_id>", methods=["GET"])
@token_required
@permission_required("brs")
def run_status(current_user, run_id):
    run = _own_run(current_user, run_id)
    if run is None:
        return jsonify({"detail": "That run has expired or does not exist."}), 404
    return jsonify(run.to_dict())


@bp.route("/runs/<run_id>", methods=["DELETE"])
@token_required
@permission_required("brs")
def cancel(current_user, run_id):
    run = _own_run(current_user, run_id)
    if run is None:
        return jsonify({"detail": "That run has expired or does not exist."}), 404
    brs_engine.cancel_run(run)
    return jsonify(run.to_dict(include_result=False))
