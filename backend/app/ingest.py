"""
Folder scanning and ingestion: the "set path" feature from the single-file
prototype, moved to the server.

The prototype read the CSV folder in the browser via the File System Access
API, which meant every user had to have the folder, grant permission, and
re-read several megabytes on every refresh. Here the backend reads it once
into PostgreSQL and every user queries the database instead.

The shape of the data is NOT known in advance. The folder holds whatever SAP
exports get dropped into it, so:

  * each file gets its OWN table, created from that file's own header row;
  * a file nobody has seen before is registered and a table built for it on
    the next refresh -- no code change, no migration;
  * a file whose header changes has its table rebuilt to match.

That is why these tables are created with raw DDL here rather than declared
as models in app/models.py. app/models.Dataset is the registry that ties a
file name to the table that currently holds it.

Every value lands in the table as TEXT. This is deliberate. SAP's exports are
full of numbers formatted for humans ("13224881.88 " with a trailing space,
blank cells for zero, "X" as a boolean), and the dashboard already has type
inference that reads the raw strings -- ported verbatim from the prototype's
profileColumns(). Guessing a column type at ingest would mean two different
type inferences that can disagree, and a single unexpected value in row 4000
would fail the whole load. Text in, inference where it was already happening.
"""
import csv
import hashlib
import io
import logging
import os
import re
from datetime import datetime, timezone

from sqlalchemy import inspect, text

from app.core.config import settings
from app.database import engine

logger = logging.getLogger("app.ingest")

# PostgreSQL truncates identifiers at 63 bytes; staying under it ourselves
# means two long file names cannot silently collide after truncation.
MAX_IDENTIFIER = 63

# Rows per executemany batch. Large enough that a 3,500-row file is a couple
# of round trips, small enough not to build a giant parameter list in memory.
BATCH_SIZE = 500

# Delimiters worth considering, most specific first. SAP's "CSV" exports are
# tab-separated in practice (see README), so tab is tried before comma.
CANDIDATE_DELIMITERS = ["\t", ",", ";", "|"]

# Every data table gets these two columns in front of the file's own.
ROW_PK = "id"
ROW_ORDER = "row_no"


# --------------------------------------------------------------------------
# Reading files
# --------------------------------------------------------------------------

def decode_bytes(raw: bytes) -> tuple[str, str]:
    """Decode a CSV export to text, returning (text, encoding_used).

    A port of the prototype's readSmartFileText(). The BOM-less UTF-16 check
    is the part that matters: SAP writes UTF-16LE, and while these particular
    exports do carry a BOM, sibling reports from the same system do not. Such
    a file decoded as UTF-8 does not raise -- it yields text with a NUL
    between every character, which parses into a garbage header and a table of
    nonsense column names. So the NUL density is checked directly rather than
    trusting the absence of a BOM.
    """
    if raw[:2] == b"\xff\xfe":
        return raw.decode("utf-16-le", errors="replace").lstrip("﻿"), "utf-16-le"
    if raw[:2] == b"\xfe\xff":
        return raw.decode("utf-16-be", errors="replace").lstrip("﻿"), "utf-16-be"
    if raw[:3] == b"\xef\xbb\xbf":
        return raw[3:].decode("utf-8", errors="replace"), "utf-8-sig"

    sample = raw[:512]
    if len(sample) >= 10:
        odd_nulls = sum(1 for i, b in enumerate(sample) if b == 0 and i % 2 == 1)
        even_nulls = sum(1 for i, b in enumerate(sample) if b == 0 and i % 2 == 0)
        if odd_nulls > len(sample) * 0.3:
            return raw.decode("utf-16-le", errors="replace").lstrip("﻿"), "utf-16-le"
        if even_nulls > len(sample) * 0.3:
            return raw.decode("utf-16-be", errors="replace").lstrip("﻿"), "utf-16-be"

    try:
        return raw.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        # Windows-1252 decodes any byte sequence, so this cannot fail -- it is
        # the last resort for a legacy export that is neither UTF-8 nor UTF-16.
        return raw.decode("cp1252", errors="replace"), "cp1252"


def normalize_newlines(value: str) -> str:
    """CR-only, CRLF and LF all become LF.

    Not incidental tidying: two of the three exports in the reference folder
    terminate lines with a bare CR, which Python's csv module does not treat
    as a row separator. Left alone, such a file parses as ONE row several
    hundred thousand characters wide.
    """
    return value.replace("\r\n", "\n").replace("\r", "\n")


def sniff_delimiter(header_line: str) -> str:
    """Pick the delimiter by counting candidates in the header row.

    csv.Sniffer is deliberately not used: it inspects a sample of the data as
    well, and these exports contain free-text columns (project and tower
    names) with commas in them, which is exactly the case it gets wrong.
    The header row is the reliable signal -- it is the one line guaranteed to
    hold one separator per column and no free text.
    """
    best, best_count = ",", 0
    for candidate in CANDIDATE_DELIMITERS:
        count = header_line.count(candidate)
        if count > best_count:
            best, best_count = candidate, count
    return best


def read_csv_file(path: str) -> dict:
    """Read one export into {columns, rows, encoding, delimiter, hash, ...}.

    `rows` are lists of strings, already padded/truncated to the header width
    so every row matches the table being built.
    """
    with open(path, "rb") as fh:
        raw = fh.read()

    content_hash = hashlib.sha256(raw).hexdigest()
    body, encoding = decode_bytes(raw)
    body = normalize_newlines(body)

    first_newline = body.find("\n")
    header_line = body if first_newline < 0 else body[:first_newline]
    delimiter = sniff_delimiter(header_line)

    reader = csv.reader(io.StringIO(body), delimiter=delimiter)
    try:
        header = next(reader)
    except StopIteration:
        header = []

    headers = [h.strip().lstrip("﻿") for h in header]
    # Trailing empty header cells are an artefact of a trailing delimiter on
    # the header line; dropping them keeps the table free of a phantom column.
    while headers and not headers[-1]:
        headers.pop()

    width = len(headers)
    rows: list[list[str]] = []
    for record in reader:
        if not any((cell or "").strip() for cell in record):
            continue  # blank line
        if len(record) < width:
            record = record + [""] * (width - len(record))
        elif len(record) > width:
            record = record[:width]
        rows.append([(cell or "").strip() for cell in record])

    stat = os.stat(path)
    return {
        "headers": headers,
        "rows": rows,
        "encoding": encoding,
        "delimiter": delimiter,
        "content_hash": content_hash,
        "file_size": stat.st_size,
        "file_modified_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc),
    }


# --------------------------------------------------------------------------
# Naming
# --------------------------------------------------------------------------

def slugify(value: str, fallback: str = "col") -> str:
    """Lowercase ASCII identifier safe to use unquoted in DDL."""
    slug = re.sub(r"[^a-z0-9]+", "_", (value or "").strip().lower()).strip("_")
    if not slug:
        slug = fallback
    if slug[0].isdigit():
        slug = f"c_{slug}"
    return slug[:MAX_IDENTIFIER]


def column_names_for(headers: list[str]) -> list[dict]:
    """Map the file's headers to unique column identifiers, in file order.

    Duplicate and blank headers are both real: SAP emits "Car Parking(1)"
    through "Car Parking(6)", which all slugify to the same thing, and a
    trailing tab yields an unnamed column. Both get a numeric suffix rather
    than being dropped, so no column of the export is silently lost.
    """
    used: set[str] = {ROW_PK, ROW_ORDER}
    out: list[dict] = []
    for index, header in enumerate(headers):
        base = slugify(header, fallback=f"col_{index + 1}")
        name = base
        suffix = 2
        while name in used:
            tail = f"_{suffix}"
            name = f"{base[:MAX_IDENTIFIER - len(tail)]}{tail}"
            suffix += 1
        used.add(name)
        out.append({"name": header, "column": name})
    return out


def table_name_for(file_name: str, taken: set[str]) -> str:
    """A unique table name for a file, e.g. "ds_master".

    The ds_ prefix keeps the runtime-created data tables visibly apart from
    the app's own fixed tables in psql and in any backup, and guarantees the
    name cannot collide with `users`, `datasets` or `dashboard_config`.
    """
    stem = os.path.splitext(file_name)[0]
    base = f"ds_{slugify(stem, fallback='dataset')}"[:MAX_IDENTIFIER]
    name = base
    suffix = 2
    while name in taken:
        tail = f"_{suffix}"
        name = f"{base[:MAX_IDENTIFIER - len(tail)]}{tail}"
        suffix += 1
    return name


def display_name_for(file_name: str) -> str:
    """"Unit Details with Car Parkings (Sold_Unsold).CSV" -> "Unit Details with Car Parkings"."""
    stem = os.path.splitext(file_name)[0]
    stem = re.sub(r"\s*\([^)]*\)\s*$", "", stem).strip()
    return stem or os.path.splitext(file_name)[0]


def is_master_file(file_name: str) -> bool:
    configured = os.path.splitext(settings.MASTER_FILE or "")[0].strip().lower()
    stem = os.path.splitext(file_name)[0].strip().lower()
    return bool(configured) and stem == configured


# --------------------------------------------------------------------------
# Table lifecycle
# --------------------------------------------------------------------------

def _quote(identifier: str) -> str:
    """Double-quote an identifier for DDL.

    Everything reaching here has been through slugify(), so it is already
    [a-z0-9_] and cannot carry an injection. The quoting is belt-and-braces
    and keeps a name that happens to be a reserved word working.
    """
    return '"' + identifier.replace('"', '""') + '"'


def existing_table_columns(table: str) -> list[str] | None:
    """The file's own columns currently in `table`, or None if it is absent."""
    inspector = inspect(engine)
    if table not in inspector.get_table_names():
        return None
    return [
        col["name"] for col in inspector.get_columns(table)
        if col["name"] not in (ROW_PK, ROW_ORDER)
    ]


def create_data_table(table: str, columns: list[dict]) -> None:
    cols_ddl = ",\n  ".join(f"{_quote(c['column'])} TEXT" for c in columns)
    ddl = (
        f"CREATE TABLE {_quote(table)} (\n"
        f"  {_quote(ROW_PK)} SERIAL PRIMARY KEY,\n"
        f"  {_quote(ROW_ORDER)} INTEGER NOT NULL"
        + (f",\n  {cols_ddl}" if cols_ddl else "")
        + "\n)"
    )
    with engine.begin() as conn:
        conn.execute(text(ddl))
    logger.warning("Created data table %s with %d columns.", table, len(columns))


def drop_data_table(table: str) -> None:
    with engine.begin() as conn:
        conn.execute(text(f"DROP TABLE IF EXISTS {_quote(table)}"))


def load_rows(table: str, columns: list[dict], rows: list[list[str]]) -> int:
    """Replace the table's contents with `rows`.

    DELETE + INSERT inside ONE transaction, not TRUNCATE then INSERT: if the
    insert fails halfway (a disk full, a killed connection), the transaction
    rolls back and the previous contents are still there. A refresh that goes
    wrong must not leave the dashboard with an empty table.
    """
    col_idents = ", ".join(_quote(c["column"]) for c in columns)
    placeholders = ", ".join(f":{c['column']}" for c in columns)
    insert_sql = text(
        f"INSERT INTO {_quote(table)} ({_quote(ROW_ORDER)}"
        + (f", {col_idents}" if col_idents else "")
        + f") VALUES (:{ROW_ORDER}"
        + (f", {placeholders}" if placeholders else "")
        + ")"
    )

    written = 0
    with engine.begin() as conn:
        conn.execute(text(f"DELETE FROM {_quote(table)}"))
        batch: list[dict] = []
        for index, row in enumerate(rows):
            record = {ROW_ORDER: index}
            for position, col in enumerate(columns):
                value = row[position] if position < len(row) else ""
                record[col["column"]] = value
            batch.append(record)
            if len(batch) >= BATCH_SIZE:
                conn.execute(insert_sql, batch)
                written += len(batch)
                batch = []
        if batch:
            conn.execute(insert_sql, batch)
            written += len(batch)
    return written


def fetch_rows(table: str, columns: list[dict]) -> list[dict]:
    """Every row of a data table, keyed by the file's ORIGINAL header names.

    Keying on the original header (not the sanitized column) is what lets the
    ported dashboard logic keep working unchanged: it looks for 'Net Value'
    and 'Un-Sold' by the names the export uses, exactly as the prototype did
    against PapaParse's output.
    """
    if not columns:
        return []
    selects = ", ".join(_quote(c["column"]) for c in columns)
    sql = text(f"SELECT {selects} FROM {_quote(table)} ORDER BY {_quote(ROW_ORDER)}")
    with engine.connect() as conn:
        result = conn.execute(sql)
        return [
            {columns[i]["name"]: ("" if value is None else value) for i, value in enumerate(row)}
            for row in result
        ]


def count_rows(table: str) -> int:
    with engine.connect() as conn:
        return int(conn.execute(text(f"SELECT COUNT(*) FROM {_quote(table)}")).scalar() or 0)


# --------------------------------------------------------------------------
# Scanning the folder
# --------------------------------------------------------------------------

def scan_folder(folder: str | None = None) -> list[dict]:
    """Every *.csv directly inside the data folder, sorted by name.

    Not recursive, and hidden/temporary files are skipped: OneDrive leaves
    ".~lock" and partial "~$" files behind mid-sync, and ingesting one of
    those produces a dataset that vanishes on the next refresh.
    """
    folder = folder or settings.DATA_FOLDER
    if not folder or not os.path.isdir(folder):
        return []

    found = []
    for entry in sorted(os.listdir(folder), key=str.lower):
        if entry.startswith((".", "~$")):
            continue
        path = os.path.join(folder, entry)
        if not os.path.isfile(path):
            continue
        if not entry.lower().endswith(".csv"):
            continue
        found.append({"file_name": entry, "path": path})
    return found
