# Frontend — NEO Sales MIS

React 19 + Vite. Structured to match `E:\asset-management-it\frontend`:
`src/pages` + `src/components` with a matching plain-CSS file per component, an
axios instance in `src/api.js` with JWT and dead-session interceptors,
`lucide-react` icons, and oxlint.

See [`../docs/API_CONTRACT.md`](../docs/API_CONTRACT.md) for the endpoints this
talks to.

---

## Running it

```powershell
npm install
npm run dev        # http://localhost:5173
npm run build      # production bundle into dist/
npm run lint
```

The app calls the relative path `/api`, which Vite proxies to the backend. Only
`vite.config.js` knows the backend's port; override it without editing the file:

```powershell
$env:API_PROXY_TARGET = 'http://localhost:8010'; npm run dev
```

---

## Layout

```
src/api.js          axios instance + errorMessage()
src/App.jsx         routes, ProtectedLayout, AdminRoute
src/index.css       design tokens -- the whole theme lives here
src/context/        AuthContext, ThemeContext, DataContext
src/lib/            all the ported dashboard/ageing logic (pure, no React)
src/components/     Sidebar, KpiCard, ChartCard, DataTable, MultiSelect
src/pages/          Login, SetPassword, Dashboard, Ageing, Datasets, UserManagement
```

The split that matters: **`src/lib/` holds the domain logic and knows nothing
about React or the DOM.** Type inference, filtering, KPI construction, chart
configs, the ageing engine and the Excel writer are all pure functions over
plain data. Components render what those return. That is what made porting
10,000 lines of prototype tractable, and it is why a KPI tile can be reasoned
about without mounting anything.

---

## Design system

Everything visual is keyed to the custom properties in `src/index.css`. There
are two blocks — `:root` (dark, the default) and `:root[data-theme='light']` —
and `ThemeContext` writes `data-theme` onto `<html>`.

**A stylesheet that hardcodes a colour instead of using a token is a bug**, because
it will not follow the light theme. The one deliberate exception is
`lib/ageingExcel.js`, whose fills and fonts are the Collections team's house
Excel format, not this app's.

Dark is the default here — the reverse of `asset-management-it` — because the
console this replaces was an obsidian dashboard and its readers are used to it.
With no explicit choice stored the OS setting decides, and keeps deciding if it
changes mid-session.
Dark is the default here — styled as an energy-saving true-black (OLED `#000000`)
theme with zero ambient light bleed and disabled backdrop-filter overhead to minimize
display and GPU power draw during extended MIS console viewing. With no explicit choice
stored the OS setting decides, and keeps deciding if it changes mid-session.

---

## How the dashboard renders

One chain, recomputed by `useMemo` whenever its inputs change:

```
DataContext: rows for the active dataset (fetched once, cached for the session)
      |
  applyFilters()      keyword / status / project / plant  -> a new dataset object
      |                with its own re-profiled columns
      +--> buildKpis(filtered, baseProfiles, unit)   -> tile descriptors
      +--> buildCharts(filtered, baseProfiles, ctx)  -> Chart.js configs
      +--> <DataTable dataset={filtered} />
```

Two details worth keeping:

- **Both builders take the UNFILTERED profiles as their second argument.** The
  numbers come from the filtered rows, but which columns are the dimensions and
  which categories the axes hold come from the unfiltered ones. Otherwise a
  filter would silently renumber the charts: a plant with nothing left would
  vanish from the axis rather than showing an empty bar.
- **Filtering is client-side over rows already loaded.** A filter change costs
  no round trip, and the tiles, all six charts and the table are computed from
  one filtered array on one render — so they cannot disagree with each other.

Row data is cached per dataset in a ref, and the cache is dropped wholesale on
a Refresh, which is exactly when the server's copy has changed underneath it.

---

## Charts

`lib/charts.js` exports pure config builders; `ChartCard.jsx` owns the Chart.js
instance (create on mount, destroy on unmount, rebuild when the config changes
identity). Destroy-and-recreate is cheap at this data volume and keeps the
builders pure.

The on-canvas value labels are a custom plugin in the same file, because
Chart.js has no built-in and `chartjs-plugin-datalabels` does not handle the two
cases that matter here: a vertical bar label rotated 90° to fit a narrow column,
and the running total in a doughnut's hole.

One change from the prototype, which decided a label's format by inspecting the
canvas's DOM id (`chart.canvas.id.includes('area')`): the intent is now passed
explicitly as `options.plugins.customChartDataLabels.valueFormat`
(`'currency' | 'count' | 'area'`). Same output, but renaming a chart can no
longer silently change its numbers.

---

## The Collection Ageing Builder

`pages/AgeingPage.jsx` plus `lib/ageing.js` and `lib/ageingExcel.js`. It calls
no API and stores nothing — workbooks are read, the report computed and the
Excel written entirely in the browser.

`lib/ageing.js` is pure and has no SheetJS import: `extractRows(workbook,
sheetToJson)` takes its sheet reader as a parameter, so the engine can be
exercised without a workbook library.
