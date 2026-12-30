"""
The refresh contract: what happens to the database when the data folder
changes underneath it.

This is the behaviour the app was asked for -- "when there are changes in the
files those should be correctly reflected in the db, and when any new file is
dropped in the folder a new table with those file details should be made" --
so it is tested directly rather than inferred from the ingest helpers.
"""
from sqlalchemy import inspect, text

from app import crud, ingest
from app.database import engine
from tests.conftest import write_csv


def _status(summary, file_name):
    for result in summary["results"]:
        if result["fileName"] == file_name:
            return result["status"]
    return None


def _table_exists(table: str) -> bool:
    return table in inspect(engine).get_table_names()


def _dataset(db, file_name):
    for dataset in crud.list_datasets(db, include_inactive=True):
        if dataset.file_name == file_name:
            return dataset
    return None


# --------------------------------------------------------------------------
# A file nobody has seen before
# --------------------------------------------------------------------------

def test_new_file_gets_its_own_table_built_from_its_own_headers(db, data_folder):
    write_csv(data_folder, "Sales Report.CSV",
              ["Plant", "Unit Name", "Net Value"],
              [["1109", "URV0302D", "13224881.88"],
               ["1115", "PKZ0101A", "9100000.00"]])

    summary = crud.refresh_datasets(db)

    assert _status(summary, "Sales Report.CSV") == "created"
    dataset = _dataset(db, "Sales Report.CSV")
    assert dataset is not None
    assert dataset.table_name == "ds_sales_report"
    assert _table_exists("ds_sales_report")
    assert dataset.row_count == 2
    # The file's own headers, in the file's own order.
    assert [c["name"] for c in crud.dataset_columns(dataset)] == ["Plant", "Unit Name", "Net Value"]
    # ...mapped to sanitized identifiers on the table itself.
    assert ingest.existing_table_columns("ds_sales_report") == ["plant", "unit_name", "net_value"]


def test_second_new_file_gets_a_separate_table(db, data_folder):
    write_csv(data_folder, "One.CSV", ["A"], [["1"]])
    write_csv(data_folder, "Two.CSV", ["B"], [["2"]])

    crud.refresh_datasets(db)

    assert _table_exists("ds_one")
    assert _table_exists("ds_two")
    assert _dataset(db, "One.CSV").table_name != _dataset(db, "Two.CSV").table_name


def test_a_file_added_later_is_picked_up_without_disturbing_the_others(db, data_folder):
    write_csv(data_folder, "Existing.CSV", ["A"], [["1"]])
    crud.refresh_datasets(db)
    first_ingest = _dataset(db, "Existing.CSV").last_ingested_at

    write_csv(data_folder, "Brand New.CSV", ["X", "Y"], [["7", "8"]])
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Brand New.CSV") == "created"
    # The untouched file is recognised as untouched and left entirely alone.
    assert _status(summary, "Existing.CSV") == "unchanged"
    assert _dataset(db, "Existing.CSV").last_ingested_at == first_ingest
    assert _table_exists("ds_brand_new")


# --------------------------------------------------------------------------
# A file whose contents changed
# --------------------------------------------------------------------------

def test_changed_rows_are_reflected_in_the_table(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant", "Net Value"], [["1109", "100"]])
    crud.refresh_datasets(db)

    write_csv(data_folder, "Units.CSV", ["Plant", "Net Value"],
              [["1109", "250"], ["1115", "999"]])
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Units.CSV") == "updated"
    dataset = _dataset(db, "Units.CSV")
    assert dataset.row_count == 2
    rows = crud.dataset_rows(dataset)
    assert rows == [{"Plant": "1109", "Net Value": "250"},
                    {"Plant": "1115", "Net Value": "999"}]


def test_rows_removed_from_the_file_are_removed_from_the_table(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"], ["1115"], ["1117"]])
    crud.refresh_datasets(db)
    assert _dataset(db, "Units.CSV").row_count == 3

    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)

    dataset = _dataset(db, "Units.CSV")
    assert dataset.row_count == 1
    assert crud.dataset_rows(dataset) == [{"Plant": "1109"}]


def test_an_unchanged_file_is_skipped_entirely(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)
    before = _dataset(db, "Units.CSV").last_ingested_at

    summary = crud.refresh_datasets(db)

    assert _status(summary, "Units.CSV") == "unchanged"
    # Not re-ingested, not just re-ingested to the same values: the timestamp
    # proves no write happened.
    assert _dataset(db, "Units.CSV").last_ingested_at == before


# --------------------------------------------------------------------------
# A file whose header changed
# --------------------------------------------------------------------------

def test_added_column_rebuilds_the_table(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant", "Net Value"], [["1109", "100"]])
    crud.refresh_datasets(db)
    assert ingest.existing_table_columns("ds_units") == ["plant", "net_value"]

    write_csv(data_folder, "Units.CSV", ["Plant", "Net Value", "Tax Value"],
              [["1109", "100", "18"]])
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Units.CSV") == "rebuilt"
    assert ingest.existing_table_columns("ds_units") == ["plant", "net_value", "tax_value"]
    assert crud.dataset_rows(_dataset(db, "Units.CSV")) == [
        {"Plant": "1109", "Net Value": "100", "Tax Value": "18"},
    ]


def test_removed_column_rebuilds_the_table(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant", "Net Value", "Tax Value"],
              [["1109", "100", "18"]])
    crud.refresh_datasets(db)

    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Units.CSV") == "rebuilt"
    assert ingest.existing_table_columns("ds_units") == ["plant"]


# --------------------------------------------------------------------------
# A file that went away
# --------------------------------------------------------------------------

def test_missing_file_is_deactivated_but_its_data_is_kept(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)

    (data_folder / "Units.CSV").unlink()
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Units.CSV") == "missing"
    dataset = _dataset(db, "Units.CSV")
    assert dataset.is_active is False
    # Not dropped: a file absent for one refresh is usually a sync in
    # progress, not a decision to throw the data away.
    assert _table_exists("ds_units")
    # ...and it is no longer offered to the dashboard.
    assert all(d.file_name != "Units.CSV" for d in crud.list_datasets(db))


def test_a_returning_file_is_reactivated(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)
    (data_folder / "Units.CSV").unlink()
    crud.refresh_datasets(db)
    assert _dataset(db, "Units.CSV").is_active is False

    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"], ["1115"]])
    crud.refresh_datasets(db)

    dataset = _dataset(db, "Units.CSV")
    assert dataset.is_active is True
    assert dataset.row_count == 2


def test_purging_an_inactive_dataset_drops_its_table(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)
    (data_folder / "Units.CSV").unlink()
    crud.refresh_datasets(db)

    crud.delete_dataset(db, _dataset(db, "Units.CSV"))

    assert _dataset(db, "Units.CSV") is None
    assert not _table_exists("ds_units")


# --------------------------------------------------------------------------
# Reading the exports SAP actually produces
# --------------------------------------------------------------------------

def test_reads_utf16le_tab_separated_with_cr_line_endings(db, data_folder):
    """The shape of every file in the reference folder."""
    write_csv(data_folder, "Sap.CSV", ["Plant", "Unit Name"],
              [["1109", "URV0302D"], ["1115", "PKZ0101A"]],
              encoding="utf-16-le", newline="\r", delimiter="\t")

    crud.refresh_datasets(db)

    dataset = _dataset(db, "Sap.CSV")
    assert dataset.encoding == "utf-16-le"
    assert dataset.delimiter == "\t"
    # CR-only endings really were treated as row separators, rather than the
    # whole file arriving as a single row.
    assert dataset.row_count == 2


def test_reads_plain_utf8_comma_separated(db, data_folder):
    write_csv(data_folder, "Plain.CSV", ["Plant", "Project"],
              [["1109", "Urvisha"]],
              encoding="utf-8", newline="\n", delimiter=",")

    crud.refresh_datasets(db)

    dataset = _dataset(db, "Plain.CSV")
    assert dataset.encoding == "utf-8"
    assert dataset.delimiter == ","
    assert crud.dataset_rows(dataset) == [{"Plant": "1109", "Project": "Urvisha"}]


def test_utf16_without_a_bom_is_still_read_correctly(db, data_folder):
    body = "Plant\tProject\r1109\tUrvisha\r"
    (data_folder / "NoBom.CSV").write_bytes(body.encode("utf-16-le"))

    crud.refresh_datasets(db)

    dataset = _dataset(db, "NoBom.CSV")
    assert dataset.encoding == "utf-16-le"
    assert crud.dataset_rows(dataset) == [{"Plant": "1109", "Project": "Urvisha"}]


def test_duplicate_headers_each_get_their_own_column(db, data_folder):
    """SAP emits Car Parking(1)..(6), which all sanitize to the same name."""
    write_csv(data_folder, "Parkings.CSV",
              ["Car Parking(1)", "Car Parking(2)", "Car Parking(3)"],
              [["CPB-145", "CPB-146", ""]])

    crud.refresh_datasets(db)

    dataset = _dataset(db, "Parkings.CSV")
    assert ingest.existing_table_columns(dataset.table_name) == [
        "car_parking_1", "car_parking_2", "car_parking_3",
    ]
    assert crud.dataset_rows(dataset) == [
        {"Car Parking(1)": "CPB-145", "Car Parking(2)": "CPB-146", "Car Parking(3)": ""},
    ]


def test_row_order_from_the_file_is_preserved(db, data_folder):
    write_csv(data_folder, "Ordered.CSV", ["N"], [[str(i)] for i in range(50)])

    crud.refresh_datasets(db)

    rows = crud.dataset_rows(_dataset(db, "Ordered.CSV"))
    assert [r["N"] for r in rows] == [str(i) for i in range(50)]


def test_master_file_is_flagged_and_feeds_the_plant_project_map(db, data_folder):
    write_csv(data_folder, "Master.CSV", ["Plant", "Project"],
              [["1109", "Urvisha"], ["1115", "Park UNIZEN"]])
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])

    crud.refresh_datasets(db)

    assert _dataset(db, "Master.CSV").kind == "master"
    assert _dataset(db, "Units.CSV").kind == "data"
    assert crud.plant_project_map(db) == {"1109": "Urvisha", "1115": "Park UNIZEN"}


def test_an_empty_folder_deactivates_everything(db, data_folder):
    write_csv(data_folder, "Units.CSV", ["Plant"], [["1109"]])
    crud.refresh_datasets(db)

    (data_folder / "Units.CSV").unlink()
    summary = crud.refresh_datasets(db)

    assert summary["filesFound"] == 0
    assert summary["folderExists"] is True
    assert crud.list_datasets(db) == []


def test_a_missing_folder_is_reported_rather_than_raising(db, data_folder, monkeypatch):
    from app.core.config import settings as live_settings
    monkeypatch.setattr(live_settings, "DATA_FOLDER", str(data_folder / "nope"))

    summary = crud.refresh_datasets(db)

    assert summary["folderExists"] is False
    assert summary["filesFound"] == 0


def test_a_broken_file_does_not_stop_the_others(db, data_folder, monkeypatch):
    write_csv(data_folder, "Good.CSV", ["A"], [["1"]])
    write_csv(data_folder, "Bad.CSV", ["B"], [["2"]])

    real_read = ingest.read_csv_file

    def explode(path):
        if path.lower().endswith("bad.csv"):
            raise OSError("The process cannot access the file being used by another process")
        return real_read(path)

    monkeypatch.setattr(ingest, "read_csv_file", explode)
    summary = crud.refresh_datasets(db)

    assert _status(summary, "Bad.CSV") == "error"
    assert _status(summary, "Good.CSV") == "created"
    assert _table_exists("ds_good")


def test_non_csv_and_temporary_files_are_ignored(db, data_folder):
    write_csv(data_folder, "Real.CSV", ["A"], [["1"]])
    (data_folder / "notes.txt").write_text("ignore me")
    (data_folder / "Book.xlsx").write_bytes(b"PK\x03\x04")
    (data_folder / "~$Real.CSV").write_text("half-synced")

    summary = crud.refresh_datasets(db)

    assert summary["filesFound"] == 1
    assert [d.file_name for d in crud.list_datasets(db)] == ["Real.CSV"]
