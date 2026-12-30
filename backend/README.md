# Backend — NEO Sales MIS API

Flask + SQLAlchemy + PostgreSQL + JWT. Structured to match
`E:\asset-management-it\backend`: Blueprints under `app/api/`, settings and
security under `app/core/`, and all database work in `crud.py`.

See [`../docs/API_CONTRACT.md`](../docs/API_CONTRACT.md) for every endpoint,
the role rules and the data model. This file covers running and maintaining it.

---

## Layout

```
app/main.py         create_app(): DB create, schema, seed admin, startup ingest, blueprints
app/database.py     engine / SessionLocal / Base / get_db()
app/models.py       User, Dataset, DashboardConfig  -- the FIXED tables only
app/ingest.py       folder scan, encoding & delimiter detection, runtime DDL, row loading
app/crud.py         all reads/writes, refresh orchestration, camelCase serializers
app/core/config.py  settings singleton, from environment + .env
app/core/security.py  bcrypt hashing, JWT create/decode
app/api/            auth.py, datasets.py, dashboard.py, users.py
tests/              pytest, against a real PostgreSQL test database
```

---

## Running it

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env     # then fill it in
.venv\Scripts\python.exe -m flask --app app.main run --port 8000
```

Or use `..\start-dev.ps1`, which does this and health-checks the result.

In production `deploy/install.sh` runs waitress as a service (see
`deploy/README.md`). To run waitress by hand on Windows:

```powershell
.venv\Scripts\waitress-serve.exe --port=8000 --call app.main:create_app
```

`GET /api/health` returns `{ ok, dataFolder, dataFolderExists }` — useful as a
load-balancer probe *and* as a quick way to confirm the API can see the folder.

---

## Schema management

There is no migration tool, matching the reference app. Two mechanisms:

1. `Base.metadata.create_all()` creates any missing table.
2. `_COLUMN_PATCHES` in `main.py` is an idempotent `ALTER TABLE ... ADD COLUMN`
   list for columns added to a table that already exists in a deployment.

`create_all()` only ever CREATES — it will not add a column to an existing
table. **When you add a column to a model, add it to `_COLUMN_PATCHES` too**,
or a deployment that already holds data will start against a table missing that
column and fail on the first query.

This does not apply to the `ds_*` data tables: they are created and rebuilt by
`ingest.py` from whatever the CSV headers turn out to be.

---

## Why the data tables are built at runtime

`models.py` declares only `users`, `datasets` and `dashboard_config`. The sales
data does not have a fixed shape — the folder holds whatever SAP exports get
dropped into it, and a new report next month must work without a code change.
So `ingest.py` issues the DDL itself:

- table name: `ds_` + slugified file stem, truncated to PostgreSQL's 63-byte
  identifier limit and de-duplicated;
- columns: `id SERIAL PK`, `row_no INTEGER`, then one `TEXT` column per header,
  slugified and de-duplicated (SAP's `Car Parking(1)`…`(6)` all slugify to the
  same name, so they become `car_parking_1`…`car_parking_6` rather than
  collapsing into one).

Identifiers reaching the DDL have all been through `slugify()`, so they are
`[a-z0-9_]` and cannot carry an injection; they are double-quoted anyway.

Row loading is `DELETE` + `INSERT` inside **one transaction**, not `TRUNCATE`
then insert: if the load fails halfway the transaction rolls back and the
previous contents are still there. A refresh that goes wrong must not leave the
dashboard staring at an empty table.

---

## Reading the SAP exports

`decode_bytes()` and `sniff_delimiter()` exist because these files are not what
"CSV" suggests. Every export in the reference folder is **UTF-16LE with a BOM,
tab-separated, with bare-CR line endings**.

- **BOM-less UTF-16 is checked explicitly**, not assumed absent. Such a file
  decoded as UTF-8 does not raise — it yields text with a NUL between every
  character, which parses into a table of nonsense column names. The NUL
  density of the first 512 bytes is tested directly.
- **Line endings are normalised before parsing.** Python's `csv` module does not
  treat a bare CR as a row separator, so an un-normalised file arrives as one
  row several hundred thousand characters wide.
- **The delimiter is sniffed from the header row only**, not with
  `csv.Sniffer`. Sniffer inspects the data too, and these files have free-text
  columns (project and tower names) containing commas — exactly the case it
  gets wrong. The header is the one line guaranteed to hold one separator per
  column and no free text.

---

## Tests

```powershell
.venv\Scripts\python.exe -m pytest -q
```

They run against a **real PostgreSQL** database, `neo_sales_mis_test`, created
on demand and cleaned between tests. Not SQLite: the thing under test is
runtime DDL, and the `SERIAL` primary key and identifier rules involved are
PostgreSQL's — testing that against another engine would be testing something
the app never does.

Override the test database with `TEST_DATABASE_URL`. `conftest.py` points
`DATA_FOLDER` at a temp directory before any app module is imported, so the
suite can never touch the real folder.

---

## Operational notes

- **The app never writes to `DATA_FOLDER`.** It opens the CSVs read-only; the
  folder stays the SAP export target it already is.
- **A missing or unreachable `DATA_FOLDER` is logged, not fatal.** The API still
  starts, so someone can sign in and see the error rather than meeting a dead
  server because a network share was slow to mount.
- **One bad file does not abort a refresh.** A file locked mid-sync is recorded
  against its own dataset and reported in the summary; the others still update.
- The seed admin is created **only into an empty `users` table** — guarded on
  the table being empty rather than the username being free, so renaming the
  admin inside the app does not make the next restart helpfully recreate it.
