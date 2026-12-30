# NEO Sales MIS — API Contract & Architecture Spec

The source of truth for this app: the stack, the data model, every endpoint,
the role rules, and the directory layout on both sides. If the code and this
document disagree, that is a bug in one of them.

---

## 1. Stack decisions (already made — do not change)

Both halves are structured to match `E:\asset-management-it`, the user's other
project, so the two are maintained the same way.

| | |
|---|---|
| Backend | Python **Flask** + Blueprints, `app/api/` + `app/core/` + `crud.py` / `models.py` / `database.py` |
| ORM / DB | **SQLAlchemy 2.x** against **PostgreSQL** via the pure-Python **pg8000** driver |
| Auth | **JWT** (PyJWT, HS256) + **passlib/bcrypt** password hashing |
| Schema | `Base.metadata.create_all()` + an idempotent ALTER list in `main.py`. No migration tool. |
| Frontend | **React 19** + **Vite**, `src/pages` + `src/components` with a plain-CSS file per component |
| HTTP | **axios** instance in `src/api.js` with JWT and dead-session interceptors |
| Charts | **chart.js** (config builders in `src/lib/charts.js`, instance lifecycle in `ChartCard.jsx`) |
| Icons | **lucide-react** |
| Server (prod) | **waitress** on Ubuntu behind nginx, see `deploy/README.md` |

The browser only ever talks to one origin: the app calls the relative path
`/api`, forwarded to Flask by Vite's dev proxy or by nginx/IIS in production.
No backend host or port is compiled into the bundle, and CORS is not involved
in the normal setup.

---

## 2. Roles & permissions

A **role is a set of sidebar pages** (`backend/app/permissions.py`). Each user
has one role and sees — and can call the API behind — only those pages.
Enforced in one place per side: `@token_required` plus
`@permission_required(<page>...)` or `@require_admin` in `app/api/auth.py`,
and `useAuth().can(page)` / `isAdmin` on the frontend (`src/lib/pages.js`).
**The frontend check is a UX nicety only**; every rule is enforced by the API.

| Page key | Sidebar page | What it allows on the API |
|---|---|---|
| `dashboard` | Dashboard (the dataset list) | List datasets, read rows, Plant→Project map, **refresh** the data folder, read and **save a personal layout** |
| `ageing` | Collection Ageing Builder | Nothing — the tool runs entirely in the browser |
| `brs` | BRS Reconciliation | Engines, runs, and reading the prompt library |
| `datasets` | Data Sources | Data folder path, refresh, reorder, purge, list missing files (and the dashboard reads its screen shares) |
| `users` | User Management | `/api/users`, within the limits in section 7 |
| `brs_prompts` | BRS Prompt Library | Add, edit, import, delete prompts; restore starters |
| `ai_settings` | AI Settings | `/api/settings/ai*` |

Built-in roles:

- **Administrator** (id `admin`): every page, plus what is deliberately *not*
  grantable — the **Roles** page (whoever edits roles can give themselves
  anything) — and its dashboard Save sets the **shared default layout**.
  Cannot be edited or deleted; there must always be one active Administrator.
- **Viewer** (id `user`): seeded with `dashboard`, `ageing`, `brs` — what plain
  users had before roles existed. An ordinary, editable role; it keeps the id
  `user` so older accounts needed no migration.

### 2.1 Roles — `/api/roles`

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `` | Administrator or `users` | `{ pages[], roles[{ id, name, description, permissions[], isSystem, userCount, assignable }] }` — `assignable`: may the caller give this role to someone |
| POST | `` | **Administrator** | `{ name, description?, permissions[] }`. `409` on a duplicate name (case-insensitive). |
| PUT | `/<id>` | **Administrator** | Same body. `422` for the Administrator role. |
| DELETE | `/<id>` | **Administrator** | `422` for the Administrator role, or while any user holds it. |

`GET /api/auth/me` and the login payload carry `role`, `roleName`, `isAdmin`
and `permissions[]`; the frontend re-reads `/me` when the window regains
focus, so role edits apply without signing out.

---

## 3. Data model

### 3.1 Fixed tables

| Table | Purpose |
|---|---|
| `users` | Login accounts. `role` is a plain string, not a DB enum, so adding a role later is a data change. |
| `datasets` | The registry: one row per CSV the folder has ever held. |
| `dashboard_config` | Saved layouts as JSON blobs: the shared default (`scope = 'global'`) and one optional personal layout per non-admin user (`scope = 'user:<id>'`, removed with the account). |
| `app_settings` | Key/value settings an admin changes in the app. `data_folder` overrides `DATA_FOLDER` from `.env`; `ai.*` hold the BRS engine settings, with API keys encrypted (Fernet, key derived from `SECRET_KEY`). |
| `brs_prompts` | The shared BRS Prompt Library. Starters seeded with ids `default-1`..`default-5`. |

### 3.2 The per-file data tables — `ds_*`

**The shape of the sales data is not known in advance.** The folder holds
whatever SAP exports get dropped into it, so each file gets its **own table**,
created at runtime from that file's **own header row** (`app/ingest.py`). They
are therefore not declared as models.

- Table name: `ds_` + the slugified file stem, e.g.
  `Car Parking Details (Sold_Unsold).CSV` → `ds_car_parking_details_sold_unsold`.
- Columns: `id SERIAL PK`, `row_no INTEGER` (the file's own row order), then one
  `TEXT` column per header, slugified and de-duplicated (`Car Parking(1)`…`(6)`
  → `car_parking_1`…`car_parking_6`).
- **Every value is TEXT.** SAP formats numbers for humans (`"13224881.88 "`,
  blank for zero, `"X"` for a boolean), and the dashboard already infers types
  from the raw strings in `src/lib/profile.js`. Guessing a type at ingest would
  mean two inferences that can disagree, and one unexpected value in row 4000
  would fail the whole load.

`datasets.columns_json` maps the file's original header (`"Net Value"`) to its
sanitized column (`net_value`), which is how the API can return rows keyed by
the header the user recognises from the export.

### 3.3 Refresh semantics

`POST /api/datasets/refresh` reconciles the database with the folder:

| Situation | What happens |
|---|---|
| File never seen before | Registered; a table is **created** from its header row; rows loaded. → `created` |
| Seen before, bytes identical | **Skipped entirely.** The test is a SHA-256 of the file. → `unchanged` |
| Seen before, contents changed | Rows reloaded (DELETE + INSERT in one transaction). → `updated` |
| Seen before, **header** changed | Table **dropped and rebuilt** to match, then reloaded. → `rebuilt` |
| File no longer in the folder | Dataset marked `is_active = false`; the table is **kept**. → `missing` |
| File unreadable (locked mid-sync) | Error recorded against that dataset; **other files still process**. → `error` |

Two deliberate choices:

- **A changed header rebuilds rather than ALTERs.** A changed export layout can
  rename, reorder, add and drop columns at once, and reconstructing which is
  which from two header lists is guesswork. The file is the source of truth and
  re-reading it is cheap.
- **A missing file is deactivated, not dropped.** A file absent for one refresh
  is far more often a OneDrive sync in progress or a rename than a decision to
  delete data. It stops appearing in the dashboard; an admin purges it
  deliberately via `DELETE /api/datasets/<id>`.

`mtime` is recorded but **not** used to decide whether a file changed — OneDrive
rewrites it on sync without the contents changing, which would mean re-ingesting
thousands of rows for nothing.

### 3.4 The master file

The file named by `MASTER_FILE` (default `Master.CSV`) is ingested like any
other but flagged `kind = 'master'`. It is not offered as a dataset to chart;
it feeds the Plant → Project lookup behind the Project filter.

---

## 4. Auth endpoints — `/api/auth`

| Method | Path | Role | Body / Notes |
|---|---|---|---|
| POST | `/login` | — | `{ username, password }` → `{ accessToken, tokenType, user }` |
| GET | `/me` | any | The signed-in user |
| PATCH | `/me/password` | any | `{ currentPassword, newPassword }` |

JSON keys are **camelCase** (`accessToken`, `fullName`, `isActive`,
`mustChangePassword`).

**Two error markers matter to the client:**

- `401 { code: "invalid_token" }` — the session is dead. Only `token_required`
  sets this. The frontend drops the token and returns to the login screen.
  A 401 raised *inside* a route (a wrong current password) has no marker and
  must **not** end the session — see `src/lib/sessionExpiry.js`.
- `403 { code: "must_change_password" }` — signed in, but the account is still
  on the shared starting password. Every endpoint except `/auth/me` and
  `/auth/me/password` refuses until it is replaced.

---

## 5. Dataset endpoints — `/api/datasets`

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `` | any | `?includeInactive=1` also returns vanished files. → `{ folder, datasets[] }` |
| GET | `/<id>/rows` | any | `{ id, fileName, displayName, columns[], rows[], rowCount }` |
| POST | `/refresh` | **admin** | Re-reads the folder. → `{ folder, folderExists, filesFound, results[], datasets[] }` |
| PUT | `/order` | **admin** | `{ datasetIds: [...] }` — sidebar order |
| DELETE | `/<id>` | **admin** | Purge. `422` if the file is still in the folder. |
| GET | `/master/plant-project` | any | `{ map: { "1109": "Urvisha", ... } }` |

`/rows` returns the **whole** table, not a page. The KPIs, charts and filters
are computed across all rows (a "Total Booked Net Value" tile is wrong if it
only saw page one), these exports run to a few thousand rows, and it makes
every filter change instant because no filter costs a round trip.

### 5.1 Data folder setting — `/api/settings` (admin only, every route)

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/data-folder` | **admin** | → `{ path, source: "settings"\|"env", envDefault, exists, updatedBy, updatedAt }` |
| PUT | `/data-folder` | **admin** | `{ path }`. `422` if the server cannot see that folder. `""` clears it back to the `.env` default. |

The folder ingestion reads is the saved `data_folder` setting if one exists,
otherwise `DATA_FOLDER` from `backend/.env`. Saving does not refresh by itself;
the Data Sources screen calls `/datasets/refresh` right after saving.

AI Settings, same blueprint, admin only. No endpoint ever returns a saved key.

| Method | Path | Notes |
|---|---|---|
| GET | `/ai` | → `{ defaultProvider, claudeModel, claudeEffort, claudeFallback, geminiModel, keys: { claude, gemini: { saved, readable, updatedBy, updatedAt } } }` |
| PUT | `/ai` | Any subset of the fields above except `keys`. Values are validated. |
| PUT / DELETE | `/ai/keys/<claude\|gemini>` | `{ key }` — save (encrypted) or remove. |
| POST | `/ai/test/<claude\|gemini>` | Checks the saved key. Gemini also returns `models[]` and may switch to the best one. |

### 5.2 BRS reconciliation — `/api/brs`

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/engines` | any | Which engines have a key, and their models. No keys. |
| GET | `/core-prompt` | any | The fixed system prompt, for display. |
| GET | `/prompts` | any | List (seeds the starters into an empty library). |
| POST | `/prompts` | **admin** | Create. |
| PUT | `/prompts/<id>` | **admin** | Edit. |
| DELETE | `/prompts/<id>` | **admin** | |
| POST | `/prompts/import` | **admin** | JSON array; same id → updated, else added. |
| POST | `/prompts/restore-defaults` | **admin** | Overwrites the five starters. |
| POST | `/runs` | any | `{ provider, promptId, extraInstructions, sapFileName, sapText, bankFileName, bankText }` → `202 { id, status, stage, ... }`. One running run per user (`409`). |
| GET | `/runs/<id>` | owner | `{ status: running\|done\|error\|cancelled, stage 1-4, chars, elapsedSeconds, error, result?, usage?, servedModel? }` |
| DELETE | `/runs/<id>` | owner | Cancel. |

A run is a background thread polled by the page, because a 1–3 minute
request would be cut by the reverse proxy. Runs live in memory only and are
forgotten an hour after finishing; nothing from the files or the report is
written to the database or disk. The browser reads the workbooks, sends only
their text extract, and builds every total and the Excel file itself
(`frontend/src/lib/brs.js`).

---

## 6. Dashboard layout — `/api/dashboard`

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/config` | `dashboard` or `datasets` | `{ payload, updatedBy, updatedAt, scope: "personal"\|"default" }` — the caller's personal layout if they saved one, else the shared default |
| PUT | `/config` | `dashboard` | `{ payload: {...} }`. An Administrator saves the shared default; anyone else saves a personal layout only they see. |
| DELETE | `/config` | `dashboard` | Drop the caller's personal layout ("Reset to default") → the default. |

`payload` is **opaque to the backend** — currently `{ chartTypes, activeFileName }`.
It is one JSON blob rather than shredded into columns so a new kind of
customisation does not need a migration. Everyone starts from the shared
default an Administrator saved; any user can then save their own version on
top without changing anyone else's dashboard, and reset back to the default.

---

## 7. User management — `/api/users` (`users` page, every route)

| Method | Path | Notes |
|---|---|---|
| GET | `` | All accounts |
| POST | `` | `{ username, fullName?, role?, password? }`. Omitting `password` uses the shared starting password and sets `mustChangePassword`. `409` on a duplicate username. |
| PATCH | `/<id>` | `{ fullName?, role?, isActive?, password? }` |
| DELETE | `/<id>` | |

`role` is a role id from `/api/roles` (`422` if it doesn't exist).

Guard rails, enforced server-side: you cannot change your own role, deactivate
yourself, or delete your own account, and no change may leave the app with no
active Administrator (`422`). For anyone who is not an Administrator, holding
User Management cannot raise access (`403`): you may only assign roles whose
pages are all pages you have (so never Administrator), and only edit, reset or
delete accounts whose current role is within your pages.

---

## 8. Frontend layout — `frontend/`

```
src/api.js                  axios instance: JWT + dead-session interceptors
src/App.jsx                 routes + ProtectedLayout / AdminRoute guards
src/index.css               design tokens (the whole theme)
src/context/
  AuthContext.jsx           session, roles
  ThemeContext.jsx          dark/light, written to <html data-theme>
  DataContext.jsx           datasets, active rows (cached), filters, unit, saved layout
src/lib/
  format.js                 Cr/Lakh formatting, sanitizeNumber, plant axis labels
  profile.js                column type inference + derived Status column
  filters.js                the universal filters
  kpis.js                   KPI tile builders (units / parking / generic)
  charts.js                 Chart.js config builders + on-canvas value labels
  exporters.js              CSV of the current view
  ageing.js                 the ageing engine (pure)
  ageingExcel.js            the SC Collection workbook writer
  sessionExpiry.js          "is this 401 a dead session?"
src/components/             Sidebar, KpiCard, ChartCard, DataTable, MultiSelect
src/pages/                  Login, SetPassword, Dashboard, Ageing, Datasets, UserManagement
```

---

## 9. Backend layout — `backend/`

```
app/main.py                 create_app(): DB create, schema, seed admin, startup ingest, blueprints
app/database.py             engine / SessionLocal / Base / get_db()
app/models.py               User, Dataset, DashboardConfig  (the FIXED tables only)
app/ingest.py               folder scan, encoding/delimiter detection, runtime DDL, row loading
app/crud.py                 all reads/writes + refresh orchestration + camelCase serializers
app/core/config.py          settings singleton from env/.env
app/core/security.py        bcrypt hashing, JWT create/decode
app/api/auth.py             login, me, change password + the auth decorators
app/api/datasets.py         list, rows, refresh, order, purge, plant→project
app/api/dashboard.py        layout get/put/reset (shared default + personal)
app/api/users.py            user CRUD
tests/                      pytest, against a real PostgreSQL test database
```

---

## 10. Non-functional requirements

- **The ageing tool never touches the network or the database.** Workbooks are
  read, the report computed and the Excel written entirely in the browser.
- **Nothing in the app writes to the data folder.** The backend opens the CSVs
  read-only; the folder stays the SAP export target it already is.
- **One bad file must not stop a refresh.** A file locked mid-sync is reported
  against its own dataset and the others still update.
- **The app must come up even when the data folder is unreachable**, so someone
  can sign in and see the error rather than meeting a dead server.
- Tests run against real PostgreSQL, not SQLite: the thing under test is
  runtime DDL, and `SERIAL` and the identifier rules are PostgreSQL's.
