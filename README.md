# NEO Sales MIS

A production system for AmbujaNeotia's sales MIS, replacing the single-file
`index.html` dashboard that lived in the OneDrive folder with a real
client/server application: a **PostgreSQL-backed Python (Flask) API** and a
**React + Vite frontend**, with required login and configurable page-based roles.

Both halves are structured to match `E:\asset-management-it` — the other app in
this portfolio — so this repo is maintained the same way: Flask + Blueprints +
`app/api/` + `app/core/` on the backend, React + Vite + `src/pages` +
`src/components` + plain CSS per component on the frontend. The visual design
language is carried over from the prototype unchanged: obsidian surfaces,
indigo/cyan accents, Plus Jakarta Sans and JetBrains Mono, with a light theme
toggle.

```
docs/API_CONTRACT.md   Source of truth: data model, every endpoint, role
                       permissions, directory layout for both sides.
backend/               Flask + PostgreSQL + JWT auth. See backend/README.md.
frontend/              React + Vite SPA. See frontend/README.md.
deploy/                Production install on Ubuntu, at neocrm.ambujaneotia.com.
                       See deploy/README.md.
start-dev.ps1          Starts backend + frontend and health-checks both.
stop-dev.ps1           Stops just this repo's dev servers.
```

---

## What changed from the prototype, and why

The prototype was one 10,000-line HTML file sitting **inside the OneDrive data
folder**, reading the CSVs next to it through the browser's File System Access
API. That meant every user needed the folder synced locally, had to grant the
browser permission on every machine, and re-parsed several megabytes on every
refresh. Saved chart customisations went to that one browser's `localStorage`,
so nobody saw anyone else's.

This system replaces that with:

- **The backend reads the folder, once.** The "set path" is now a server-side
  setting: an admin sets it on the Data Sources screen, with `DATA_FOLDER` in
  `backend/.env` as the default. The machine running the API needs access to the
  folder; nobody else does. Users query PostgreSQL.
- **A table per file, built from that file's own headers.** A CSV nobody has
  seen before is picked up on the next Refresh and given its own table — no
  code change, no migration. See "How ingestion works" below.
- **Login with roles.** A role is a set of sidebar pages, created on the
  **Administration → Roles** page by ticking the pages it may open; users see
  only those pages and the API refuses the rest. The built-in Administrator
  has everything (including Roles, and its Save sets the default layout); the
  seeded Viewer role starts with the Dashboard, Collection Ageing Builder and
  BRS Reconciliation. See `docs/API_CONTRACT.md` section 2.
- **Dashboard layouts in the database** instead of per-browser
  `localStorage`: a shared default an Administrator saves, and a personal
  layout any user can save on top of it (and reset). Every user with the
  Dashboard can also press **Refresh Data**.
- **The app lives outside OneDrive**, so a sync conflict can no longer rewrite
  the application itself.

Everything else was ported deliberately unchanged in behaviour: the KPI tiles
and their drill-down breakdowns, the six-chart layout and its on-canvas value
labels, the Cr/Lakh toggle, the Project / Plant / Sold-Unsold filters, the data
table, CSV export, and the whole Collection Ageing Builder.

---

## How the frontend reaches the API

The browser only ever talks to one origin. The app calls the relative path
`/api`, forwarded to Flask by Vite's dev-server proxy (`frontend/vite.config.js`)
and by nginx or IIS in production.

That rules out a class of problems: no backend host or port is compiled into the
JS bundle, so moving the backend never means rebuilding the frontend, and CORS
is not involved at all — no preflights, and a stale `CORS_ORIGINS` cannot break
the app. In development exactly one place knows the backend's port: the proxy
target in `vite.config.js`, overridable with `API_PROXY_TARGET` (and
`start-dev.ps1 -BackendPort <n>` sets it for you).

---

## How ingestion works

The dashboard's data is whatever SAP exports are sitting in `DATA_FOLDER`. On
**Refresh** (and on startup), the backend scans it and reconciles:

| Situation | Result |
|---|---|
| A file it has never seen | Registered, a table **created** from its header row, rows loaded |
| Bytes identical to last time | **Skipped entirely** — the test is a SHA-256 of the file |
| Contents changed | Rows reloaded |
| **Header** changed | Table dropped and **rebuilt** to match, then reloaded |
| File gone from the folder | Marked missing and hidden; its table is **kept** |
| File unreadable (locked mid-sync) | Reported against that dataset; the others still update |

`Master.CSV` is ingested like any other file but flagged as the master: it feeds
the Plant → Project lookup behind the Project filter rather than appearing as a
dataset to chart.

Two things worth knowing:

- **Everything lands as TEXT.** SAP formats numbers for humans, and the
  dashboard already infers types from the raw strings. Guessing at ingest would
  mean two inferences that can disagree.
- **File modification time is recorded but never used to decide if a file
  changed.** OneDrive rewrites `mtime` on sync without the contents changing;
  trusting it would re-ingest thousands of rows for nothing.

The **Data Sources** screen (admin) shows exactly what the server read: which
file became which table, the encoding and delimiter it detected, row and column
counts, when it was last ingested, and any error.

Reading these exports correctly is not trivial and the code carries the scars:
they are **UTF-16LE with a BOM, tab-separated, with bare-CR line endings**. A
CR-only file parsed naively arrives as a single row several hundred thousand
characters wide, and a BOM-less UTF-16 file decoded as UTF-8 does not raise —
it silently produces garbage column names. Both cases are handled explicitly in
`app/ingest.py` and covered by tests.

---

## First run

Prerequisites: **Python 3.11+**, **Node 20+**, and a running **PostgreSQL** with
a role allowed to create databases.

```powershell
# 1. Backend
cd backend
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env      # then edit: DATABASE_URL, DATA_FOLDER, ADMIN_PASSWORD, SECRET_KEY

# 2. Frontend
cd ..\frontend
npm install

# 3. Start both
cd ..
.\start-dev.ps1
```

Then open <http://localhost:5173> and sign in with the `ADMIN_USERNAME` /
`ADMIN_PASSWORD` from `backend/.env`.

The database is created automatically on first start if it does not exist, the
schema is built, the admin is seeded (only into an empty `users` table), and the
data folder is ingested — so the dashboard has data before anyone presses
Refresh.

**Change the seeded admin password from inside the app after first sign-in.**
Until you do, the password is sitting in `backend/.env` in plain text.

### Settings that matter

All in `backend/.env` (see `.env.example` for the rest):

| Variable | What it does |
|---|---|
| `DATA_FOLDER` | The default "set path" the backend reads. A UNC path works. An admin can override it from the Data Sources screen; the saved value wins until they click "Use .env default". |
| `MASTER_FILE` | Filename of the Plant → Project lookup. Default `Master.CSV`. |
| `DATABASE_URL` | `postgresql+pg8000://user:pass@host:5432/neo_sales_mis`. Percent-encode `@` in the password as `%40`. |
| `SECRET_KEY` | Signs the JWTs. Changing it signs everyone out. |
| `INGEST_ON_STARTUP` | Set `false` to skip the startup scan on a very large folder. |

---

## Tests

```powershell
cd backend
.venv\Scripts\python.exe -m pytest -q
```

The suite covers the refresh contract directly — new file → new table, content
changes, added and removed columns, deleted and returning files, the SAP
encodings, duplicate headers, and a locked file not stopping the others. It runs
against a **real PostgreSQL** database (`neo_sales_mis_test`, created on demand),
not SQLite: the thing under test is runtime DDL, and `SERIAL` and the identifier
rules are PostgreSQL's.

---

## The Collection Ageing Builder

The second tool from the prototype, ported as its own page. It **talks to no API
and stores nothing**: workbooks are read in the browser, the report is computed
in the browser, and the Excel file is written in the browser. These are customer
open-items dumps, and nothing about them leaves the machine.

The method is unchanged — line items grouped by unit *and* customer, each aged
by its own Net Due Date, receipts matched to their referenced demand where SAP's
Document Number and Invoice Reference columns are present, and receipt surpluses
settling the newest dues first so old unpaid shortfalls stay in their original
bucket. The engine is in `frontend/src/lib/ageing.js`; the SC Collection workbook
writer is in `ageingExcel.js` and keeps the Collections team's house Excel
format rather than the app's design tokens.

---

## BRS Reconciliation (Bank ↔ SAP)

The former single-file "BRS Automation" tool. **Tools → BRS Reconciliation**
is for every user: upload the bank statement and the SAP extract, pick a
prompt, run, download the 6-sheet `Reconciliation_Report_*.xlsx`. Its two
management pages are under **Administration**: **BRS Prompt Library** (the
shared project/bank matching rules) and **AI Settings** (formerly "Settings &
API keys").

What changed from the single-file version, and why:

- **API keys live on the server, set by an admin.** They are encrypted in the
  database under a key derived from `SECRET_KEY` and never returned by any
  endpoint. The AI call is made by the backend, so users never hold a key.
  Changing `SECRET_KEY` makes saved keys unreadable; AI Settings then asks for
  them again.
- **One shared prompt library** instead of one per browser, managed by
  admins. Users pick from it on the Reconcile page but cannot change it.
- **The files are still read in the browser.** Only their text extract goes to
  the backend and on to Claude or Gemini; every total, the control-total checks
  and the Excel report are computed in the browser from the rows the model
  returns. Nothing from a run is stored.
- The backend host needs outbound HTTPS to `api.anthropic.com` and/or
  `generativelanguage.googleapis.com`.

---

## Production notes

To deploy to the Ubuntu server at `https://neocrm.ambujaneotia.com`, follow
[deploy/README.md](deploy/README.md). To host it on Windows by hand instead:

- Serve the backend with **waitress**, not the Flask dev server:
  `.venv\Scripts\waitress-serve.exe --port=8000 --call app.main:create_app`
- Build the frontend with `npm run build` and serve `frontend/dist` from nginx
  or IIS, proxying `/api` to the backend.
- The app needs **read** access to `DATA_FOLDER` and nothing more. It never
  writes there.
