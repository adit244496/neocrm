import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import api, { errorMessage } from '../api';
import { useAuth } from './AuthContext';
import { deriveColumns, profileColumns } from '../lib/profile';
import { CURRENCY_UNIT_KEY } from '../lib/format';
import { EMPTY_FILTERS } from '../lib/filters';

/*
 * The dashboard's data: which datasets exist, which one is active, its rows,
 * the Plant -> Project map, the shared saved layout, and the active filters.
 *
 * Rows are fetched once per dataset and CACHED for the session. Two reasons:
 * the dashboard re-derives KPIs and six charts on every filter change and
 * must not re-fetch a few thousand rows to do it, and flipping between the
 * two datasets in the sidebar is the single most common thing a user does
 * here. The cache is dropped wholesale on a refresh, because that is exactly
 * when the server's copy has changed underneath it.
 */

const DataContext = createContext(null);

export function DataProvider({ children }) {
  const [datasets, setDatasets] = useState([]);
  const [folder, setFolder] = useState('');
  const [activeId, setActiveId] = useState(null);
  const [active, setActive] = useState(null);      // { columns, rows, profiles, ... }
  const [plantProjectMap, setPlantProjectMap] = useState({});
  const [savedConfig, setSavedConfig] = useState({ payload: {}, updatedBy: '', updatedAt: null });
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [unit, setUnit] = useState(() => {
    try { return localStorage.getItem(CURRENCY_UNIT_KEY) || 'cr'; } catch { return 'cr'; }
  });

  const [loadingList, setLoadingList] = useState(true);
  const [loadingRows, setLoadingRows] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  // dataset id -> prepared dataset. A ref, not state: filling it must not
  // itself trigger a render.
  const rowCache = useRef(new Map());

  const setCurrencyUnit = useCallback((next) => {
    setUnit(next);
    try { localStorage.setItem(CURRENCY_UNIT_KEY, next); } catch { /* non-fatal */ }
  }, []);

  /** Turns the API payload into what the dashboard works with. */
  const prepare = useCallback((meta, payload) => {
    const rows = payload.rows || [];
    const { columns, plantTowerMap } = deriveColumns(rows, payload.columns || []);
    return {
      id: meta.id,
      fileName: meta.fileName,
      displayName: meta.displayName,
      columns,
      rows,
      profiles: profileColumns(rows, columns),
      plantTowerMap,
      isFiltered: false,
      originalTotal: rows.length,
      lastIngestedAt: payload.lastIngestedAt || meta.lastIngestedAt,
    };
  }, []);

  const loadDatasets = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const [listRes, mapRes, cfgRes] = await Promise.all([
        api.get('/datasets'),
        api.get('/datasets/master/plant-project'),
        api.get('/dashboard/config'),
      ]);
      const list = (listRes.data.datasets || []).filter((d) => d.kind === 'data');
      setDatasets(list);
      setFolder(listRes.data.folder || '');
      setPlantProjectMap(mapRes.data.map || {});
      setSavedConfig(cfgRes.data || { payload: {} });

      // Restore the saved active dataset when it is still present.
      const savedActive = cfgRes.data?.payload?.activeFileName;
      const match = savedActive ? list.find((d) => d.fileName === savedActive) : null;
      setActiveId((prev) => {
        if (prev && list.some((d) => d.id === prev)) return prev;
        return match?.id || list[0]?.id || null;
      });
      return list;
    } catch (err) {
      setError(errorMessage(err, 'Could not load the datasets.'));
      setDatasets([]);
      return [];
    } finally {
      setLoadingList(false);
    }
  }, []);

  // Only for a signed-in user whose role reaches the data (the Dashboard, or
  // Data Sources, whose screen shares this state); reloaded when the
  // signed-in user changes, and cleared for anyone else.
  const { user, can } = useAuth();
  const canLoad = Boolean(user) && !user.mustChangePassword && (can('dashboard') || can('datasets'));
  useEffect(() => {
    rowCache.current.clear();
    if (canLoad) {
      loadDatasets();
    } else {
      setDatasets([]);
      setActiveId(null);
      setLoadingList(false);
    }
  }, [canLoad, user?.id, loadDatasets]);

  // Fetch the active dataset's rows (once, then from cache).
  useEffect(() => {
    if (!activeId) { setActive(null); return undefined; }
    const meta = datasets.find((d) => d.id === activeId);
    if (!meta) { setActive(null); return undefined; }

    const cached = rowCache.current.get(activeId);
    if (cached) { setActive(cached); return undefined; }

    let cancelled = false;
    setLoadingRows(true);
    api.get(`/datasets/${activeId}/rows`)
      .then((res) => {
        if (cancelled) return;
        const prepared = prepare(meta, res.data);
        rowCache.current.set(activeId, prepared);
        setActive(prepared);
      })
      .catch((err) => { if (!cancelled) setError(errorMessage(err, 'Could not load that dataset.')); })
      .finally(() => { if (!cancelled) setLoadingRows(false); });

    return () => { cancelled = true; };
  }, [activeId, datasets, prepare]);

  /** Re-read the data folder, then reload everything from scratch. */
  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError('');
    try {
      const res = await api.post('/datasets/refresh');
      // The server's copy has just changed; anything cached is now suspect.
      rowCache.current.clear();
      setActive(null);
      await loadDatasets();
      return res.data;
    } catch (err) {
      setError(errorMessage(err, 'Refresh failed.'));
      throw err;
    } finally {
      setRefreshing(false);
    }
  }, [loadDatasets]);

  const selectDataset = useCallback((id) => {
    setActiveId(id);
    // Filters are per-dataset by nature -- a plant that exists in one file
    // may not in another -- so carrying them across would silently show an
    // empty dashboard.
    setFilters(EMPTY_FILTERS);
  }, []);

  /** Administrators save the shared default; anyone else a personal layout. */
  const saveConfig = useCallback(async (payload) => {
    const res = await api.put('/dashboard/config', { payload });
    setSavedConfig(res.data);
    return res.data;
  }, []);

  /** Drop the personal layout and go back to the shared default. */
  const resetConfig = useCallback(async () => {
    const res = await api.delete('/dashboard/config');
    setSavedConfig(res.data);
    return res.data;
  }, []);

  const value = useMemo(() => ({
    datasets,
    folder,
    activeId,
    active,
    plantProjectMap,
    savedConfig,
    filters,
    setFilters,
    unit,
    setCurrencyUnit,
    loadingList,
    loadingRows,
    refreshing,
    error,
    setError,
    selectDataset,
    refresh,
    reload: loadDatasets,
    saveConfig,
    resetConfig,
  }), [
    datasets, folder, activeId, active, plantProjectMap, savedConfig, filters, unit,
    setCurrencyUnit, loadingList, loadingRows, refreshing, error,
    selectDataset, refresh, loadDatasets, saveConfig, resetConfig,
  ]);

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData() {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used inside a DataProvider');
  return ctx;
}
