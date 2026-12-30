"""
Dataset endpoints -- docs/API_CONTRACT.md section 5.

These replace the prototype's File System Access API folder read. The browser
no longer touches the data folder at all: it lists datasets, pulls one
dataset's rows, and asks an admin-triggered refresh to re-read the folder.

Reads need the Dashboard page (or Data Sources, whose screen lists the same
registry), and so does Refresh: it only re-reads the folder -- unchanged files
are skipped by content hash -- so anyone looking at the data may bring it up
to date. Reordering, purging, and listing files that have gone missing need
the Data Sources page.
"""
import logging

from flask import Blueprint, jsonify, request

from app import crud
from app.api.auth import current_permissions, permission_required, token_required
from app.database import get_db

logger = logging.getLogger("app.api.datasets")

bp = Blueprint("datasets", __name__, url_prefix="/api/datasets")


@bp.route("", methods=["GET"])
@token_required
@permission_required("dashboard", "datasets")
def list_datasets(current_user):
    """The datasets the dashboard can show, in sidebar order.

    `includeInactive=1` additionally returns files that have gone missing
    from the folder, so an admin can see what happened and purge them. The
    dashboard itself never asks for those.
    """
    include_inactive = request.args.get("includeInactive") in ("1", "true", "yes")
    if include_inactive and "datasets" not in current_permissions(current_user):
        include_inactive = False
    with get_db() as db:
        datasets = crud.list_datasets(db, include_inactive=include_inactive)
        return jsonify({
            "folder": crud.get_data_folder(db),
            "datasets": [crud.dataset_dict(d) for d in datasets],
        })


@bp.route("/<dataset_id>/rows", methods=["GET"])
@token_required
@permission_required("dashboard")
def dataset_rows(current_user, dataset_id):
    """One dataset in full: its columns, and every row keyed by header name.

    The whole table is returned rather than a page of it. That is a
    deliberate choice, not an oversight: the dashboard's KPIs, charts and
    filters are computed across ALL rows (a "Total Booked Net Value" tile is
    wrong if it only saw page one), and the logic that does it was ported
    from the prototype where it already worked on the complete file. These
    exports run to a few thousand rows, which is a JSON payload of a couple
    of megabytes -- fine for a LAN-hosted MIS, and it keeps filtering instant
    once loaded because no filter change costs a round trip.
    """
    with get_db() as db:
        dataset = crud.get_dataset(db, dataset_id)
        if dataset is None:
            return jsonify({"detail": "No such dataset."}), 404
        return jsonify({
            "id": dataset.id,
            "fileName": dataset.file_name,
            "displayName": dataset.display_name,
            "columns": [c.get("name") for c in crud.dataset_columns(dataset)],
            "rows": crud.dataset_rows(dataset),
            "rowCount": dataset.row_count,
            "lastIngestedAt": crud.dataset_dict(dataset)["lastIngestedAt"],
        })


@bp.route("/refresh", methods=["POST"])
@token_required
@permission_required("dashboard", "datasets")
def refresh(current_user):
    """Re-read the data folder: the Refresh button.

    Registers files nobody has seen before (building a table for each from
    its own header row), reloads the ones whose bytes changed, rebuilds the
    ones whose header changed, skips the rest, and marks vanished files
    inactive. See crud.refresh_datasets.
    """
    with get_db() as db:
        summary = crud.refresh_datasets(db)
        summary["datasets"] = [crud.dataset_dict(d) for d in crud.list_datasets(db)]
        logger.warning(
            "Refresh by %s: %d file(s) in %s -- %s",
            current_user.username, summary["filesFound"], summary["folder"],
            ", ".join(f"{r['fileName']}: {r['status']}" for r in summary["results"]) or "nothing",
        )
        return jsonify(summary)


@bp.route("/order", methods=["PUT"])
@token_required
@permission_required("datasets")
def reorder(current_user):
    """Persist the sidebar order -- the prototype's drag-to-reorder list."""
    data = request.get_json(silent=True) or {}
    ordered = data.get("datasetIds")
    if not isinstance(ordered, list):
        return jsonify({"detail": "datasetIds must be a list of dataset ids"}), 422
    with get_db() as db:
        crud.reorder_datasets(db, [str(i) for i in ordered])
        return jsonify({"datasets": [crud.dataset_dict(d) for d in crud.list_datasets(db)]})


@bp.route("/<dataset_id>", methods=["DELETE"])
@token_required
@permission_required("datasets")
def delete_dataset(current_user, dataset_id):
    """Forget a dataset and drop the table holding its rows.

    Only reachable for a dataset whose file is gone from the folder. Deleting
    one that is still there would be undone by the very next refresh, so the
    422 says what to do instead rather than pretending to work.
    """
    with get_db() as db:
        dataset = crud.get_dataset(db, dataset_id)
        if dataset is None:
            return jsonify({"detail": "No such dataset."}), 404
        if dataset.is_active:
            return jsonify({
                "detail": "That file is still in the data folder. Remove it from the "
                          "folder first, then refresh -- otherwise the next refresh "
                          "would simply load it again.",
            }), 422
        name = dataset.file_name
        crud.delete_dataset(db, dataset)
        logger.warning("Dataset %r purged by %s.", name, current_user.username)
        return jsonify({"ok": True})


@bp.route("/master/plant-project", methods=["GET"])
@token_required
@permission_required("dashboard", "datasets")
def plant_project(current_user):
    """{plant: project} from Master.CSV, for the dashboard's Project filter."""
    with get_db() as db:
        return jsonify({"map": crud.plant_project_map(db)})
