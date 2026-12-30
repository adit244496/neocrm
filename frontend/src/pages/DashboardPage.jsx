import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, BarChart2, Building2, Download, FileSpreadsheet, FolderX, Layers,
  RefreshCw, RotateCcw, Save, Table2,
} from 'lucide-react';
import ChartCard from '../components/ChartCard';
import DataTable from '../components/DataTable';
import KpiCard from '../components/KpiCard';
import MultiSelect from '../components/MultiSelect';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useTheme } from '../context/ThemeContext';
import { errorMessage } from '../api';
import { buildCharts } from '../lib/charts';
import { exportDatasetCsv } from '../lib/exporters';
import { applyFilters, EMPTY_FILTERS, plantOptions, projectOptions } from '../lib/filters';
import { buildKpis } from '../lib/kpis';
import './DashboardPage.css';

/*
 * The dashboard: KPI tiles, the chart grid, and a table view of the same
 * filtered rows.
 *
 * Everything below the filters is derived, never stored. The active dataset
 * plus the filters plus the theme and unit fully determine what is on
 * screen, so there is no way for a tile to disagree with the chart beside
 * it -- they are computed from the same filtered array on the same render.
 */
const DashboardPage = () => {
  const {
    active, datasets, folder, plantProjectMap, savedConfig, saveConfig, resetConfig,
    filters, setFilters, unit, setCurrencyUnit,
    loadingList, loadingRows, refreshing, refresh, error, setError,
  } = useData();
  const { isAdmin } = useAuth();
  // Everyone on this page can Refresh and Save. An Administrator's Save sets
  // the shared default; anyone else's is a personal layout only they see.
  const personal = !isAdmin && savedConfig?.scope === 'personal';
  const { isDark } = useTheme();

  const [view, setView] = useState('graphs');   // 'graphs' | 'details'
  const [notice, setNotice] = useState('');
  // Chart type overrides, seeded from the saved layout (personal, else the
  // shared default) and edited locally until Save.
  const [chartTypes, setChartTypes] = useState({});
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setChartTypes(savedConfig?.payload?.chartTypes || {});
    setDirty(false);
  }, [savedConfig]);

  const filtered = useMemo(
    () => (active ? applyFilters(active, filters, plantProjectMap) : null),
    [active, filters, plantProjectMap],
  );

  const chartCtx = useMemo(() => ({
    unit,
    isDark,
    plantTowerMap: active?.plantTowerMap,
    plantProjectMap,
  }), [unit, isDark, active, plantProjectMap]);

  // Both builders get the UNFILTERED profiles as their second argument, so
  // filtering changes the numbers without changing which columns are the
  // dimensions or which categories the axes hold.
  const kpis = useMemo(
    () => (filtered ? buildKpis(filtered, active.profiles, unit) : []),
    [filtered, active, unit],
  );
  const charts = useMemo(
    () => (filtered ? buildCharts(filtered, active.profiles, chartCtx) : []),
    [filtered, active, chartCtx],
  );

  const plants = useMemo(() => (active ? plantOptions(active) : []), [active]);
  const projects = useMemo(
    () => (active ? projectOptions(active, plantProjectMap, filters.plants) : []),
    [active, plantProjectMap, filters.plants],
  );

  const onChangeType = useCallback((chartId, type) => {
    setChartTypes((prev) => ({ ...prev, [chartId]: type }));
    setDirty(true);
  }, []);

  const onRefresh = async () => {
    setNotice('');
    try {
      const summary = await refresh();
      const changed = summary.results.filter((r) => r.status !== 'unchanged');
      if (!summary.folderExists) {
        setNotice(`The data folder could not be reached: ${summary.folder}`);
      } else if (changed.length === 0) {
        setNotice(`Up to date — all ${summary.filesFound} file(s) unchanged.`);
      } else {
        setNotice(changed.map((r) => `${r.fileName}: ${r.status}`).join(' • '));
      }
    } catch {
      /* the context already surfaced the error */
    }
  };

  const onSave = async () => {
    try {
      await saveConfig({
        ...savedConfig?.payload,
        chartTypes,
        activeFileName: active?.fileName || null,
      });
      setDirty(false);
      setNotice(isAdmin
        ? 'Default layout saved for everyone who hasn’t saved their own.'
        : 'Your layout is saved. Only you see it.');
    } catch (err) {
      setError(errorMessage(err, 'Could not save the layout.'));
    }
  };

  const onReset = async () => {
    try {
      await resetConfig();
      setNotice('Back to the default layout.');
    } catch (err) {
      setError(errorMessage(err, 'Could not reset the layout.'));
    }
  };

  const onExport = () => {
    if (!filtered) return;
    setNotice(`Downloaded ${exportDatasetCsv(filtered, filters)}`);
  };

  // ---------------------------------------------------------------- states
  if (loadingList) {
    return <div className="dash-loading"><div className="spinner" /><p>Loading datasets&hellip;</p></div>;
  }

  if (datasets.length === 0) {
    return (
      <div className="dash-empty">
        <div className="empty-state">
          <div className="empty-icon"><FolderX /></div>
          <h2>No CSV reports in the data folder</h2>
          <p>Drop the SAP exports into the folder below, then refresh — a file the app has never seen gets its own table automatically.</p>
          <code className="dash-folder">{folder}</code>
          <button type="button" className="btn btn-primary" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw />{refreshing ? 'Refreshing…' : 'Refresh Data'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <FileSpreadsheet />
          <span className="dash-file">{active?.displayName || 'Select a dataset'}</span>
          {filtered && (
            <span className="badge">
              {filtered.isFiltered
                ? `${filtered.rows.length.toLocaleString('en-IN')} of ${filtered.originalTotal.toLocaleString('en-IN')} rows`
                : `${filtered.rows.length.toLocaleString('en-IN')} rows`}
            </span>
          )}
        </div>

        <div className="dash-actions">
          <MultiSelect
            icon={Layers}
            label="Project"
            options={projects}
            selected={filters.projects}
            onChange={(v) => setFilters((f) => ({ ...f, projects: v }))}
          />
          <MultiSelect
            icon={Building2}
            label="Plant"
            options={plants}
            selected={filters.plants}
            onChange={(v) => setFilters((f) => ({ ...f, plants: v }))}
          />

          <div className="segmented" role="group" aria-label="Filter by status">
            {['ALL', 'Sold', 'Unsold'].map((s) => (
              <button
                key={s}
                type="button"
                className={filters.status === s ? 'active' : ''}
                onClick={() => setFilters((f) => ({ ...f, status: s }))}
              >
                {s === 'ALL' ? 'All' : s}
              </button>
            ))}
          </div>

          <div className="segmented" role="group" aria-label="Currency scale">
            <button type="button" className={unit === 'cr' ? 'active' : ''} onClick={() => setCurrencyUnit('cr')}>Cr</button>
            <button type="button" className={unit === 'lakh' ? 'active' : ''} onClick={() => setCurrencyUnit('lakh')}>Lakh</button>
          </div>

          <button
            type="button"
            className={`btn ${dirty ? 'btn-success' : 'btn-outline'}`}
            onClick={onSave}
            title={isAdmin
              ? 'Save chart types and the active dataset as the default for everyone'
              : 'Save chart types and the active dataset as your own layout'}
          >
            <Save />{dirty ? 'Save *' : 'Save'}
          </button>
          {personal && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={onReset}
              title="Drop your saved layout and use the default one"
            >
              <RotateCcw />Reset to default
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? 'spinning' : ''} />{refreshing ? 'Refreshing…' : 'Refresh Data'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => setView((v) => (v === 'graphs' ? 'details' : 'graphs'))}
          >
            {view === 'graphs' ? <Table2 /> : <BarChart2 />}
            {view === 'graphs' ? 'Details' : 'Graphs'}
          </button>
          <button type="button" className="btn btn-outline" onClick={onExport} disabled={!filtered}>
            <Download />Export CSV
          </button>
        </div>
      </header>

      <div className="dash-body">
        {error && (
          <div className="banner error"><AlertTriangle /><span>{error}</span></div>
        )}
        {notice && !error && (
          <div className="banner info">
            <span>{notice}</span>
            <button type="button" className="banner-dismiss" onClick={() => setNotice('')}>Dismiss</button>
          </div>
        )}

        {loadingRows && <div className="dash-loading"><div className="spinner" /><p>Loading rows&hellip;</p></div>}

        {!loadingRows && filtered && filtered.rows.length === 0 && (
          <div className="empty-state">
            <div className="empty-icon"><FolderX /></div>
            <h2>No rows match these filters</h2>
            <p>Clear a filter to bring the dashboard back.</p>
            <button type="button" className="btn btn-outline" onClick={() => setFilters(EMPTY_FILTERS)}>
              Clear all filters
            </button>
          </div>
        )}

        {!loadingRows && filtered && filtered.rows.length > 0 && (
          <>
            <section className="kpi-grid">
              {kpis.map((card) => <KpiCard key={card.id} card={card} />)}
            </section>

            {view === 'graphs' ? (
              <section className="charts-grid">
                {charts.map((spec) => (
                  <ChartCard
                    key={spec.id}
                    spec={spec}
                    chartType={chartTypes[spec.id]}
                    onChangeType={onChangeType}
                    canEdit
                    ctx={chartCtx}
                  />
                ))}
              </section>
            ) : (
              <DataTable dataset={filtered} />
            )}
          </>
        )}
      </div>
    </>
  );
};

export default DashboardPage;
