/*
 * filters.js
 * -----------------------------------------------------------------------
 * The dashboard's universal filters -- keyword, Status (Sold/Unsold),
 * multi-select Project and multi-select Plant -- ported from the
 * prototype's getUniversallyFilteredData().
 *
 * Filtering happens here, in the browser, over rows already loaded. That is
 * deliberate: a filter change then costs no round trip, and the KPIs, all
 * six charts and the table all recompute from one filtered array rather
 * than each asking the server its own question and risking four answers
 * that disagree.
 * -----------------------------------------------------------------------
 */
import { profileColumns } from './profile';

export const EMPTY_FILTERS = { keyword: '', status: 'ALL', projects: [], plants: [] };

export function hasActiveFilters(filters) {
  if (!filters) return false;
  return Boolean(
    (filters.keyword || '').trim()
    || (filters.status && filters.status !== 'ALL')
    || (filters.projects || []).length
    || (filters.plants || []).length,
  );
}

/** The Status of one row, whether the file carries `Status` or the raw flags. */
export function rowStatus(row, statusCol) {
  if (statusCol) return String(row[statusCol] || '').trim().toLowerCase();
  const isSold = String(row.Sold || '').trim().toUpperCase() === 'X';
  return isSold ? 'sold' : 'unsold';
}

/**
 * The project a row belongs to.
 *
 * Two routes, in priority order: a Project column on the file itself, or --
 * far more common, because SAP's exports carry the plant code and nothing
 * else -- the plant looked up in Master.CSV. That lookup is the entire
 * reason the master file exists.
 */
export function rowProject(row, projectCol, plantCol, plantProjectMap) {
  if (projectCol && row[projectCol]) return String(row[projectCol]).trim().toLowerCase();
  if (plantCol && plantProjectMap) {
    const plant = String(row[plantCol] ?? '').trim();
    const project = plantProjectMap instanceof Map ? plantProjectMap.get(plant) : plantProjectMap[plant];
    if (project) return String(project).trim().toLowerCase();
  }
  return '';
}

/**
 * Applies the active filters to a loaded dataset.
 *
 * Returns a NEW dataset object with its own re-computed profiles. Re-profiling
 * the filtered rows (rather than reusing the unfiltered ones) is what makes
 * the KPI tiles honest: "Total Records" and every sum must describe what is
 * on screen. The unfiltered profiles are still passed to the builders
 * separately as `baseProfiles`, because the AXES must not move when a filter
 * is applied -- a plant with nothing left after filtering should show an
 * empty bar, not vanish and renumber the chart.
 */
export function applyFilters(dataset, filters, plantProjectMap) {
  if (!dataset) return null;
  const active = filters || EMPTY_FILTERS;
  const keyword = (active.keyword || '').trim().toLowerCase();
  const status = (active.status || 'ALL').trim().toLowerCase();
  const projects = (active.projects || []).map((p) => String(p).trim().toLowerCase());
  const plants = (active.plants || []).map((p) => String(p).trim().toLowerCase());

  if (!hasActiveFilters(active)) {
    return { ...dataset, isFiltered: false, originalTotal: dataset.rows.length };
  }

  const statusCol = dataset.columns.find((c) => /^status$/i.test(c)) || null;
  const plantCol = dataset.columns.find((c) => /^plant$/i.test(c)) || null;
  const projectCol = dataset.columns.find((c) => /^project$/i.test(c)) || null;

  const rows = dataset.rows.filter((row) => {
    if (keyword) {
      const hit = dataset.columns.some((col) => String(row[col] ?? '').toLowerCase().includes(keyword));
      if (!hit) return false;
    }

    if (status && status !== 'all') {
      if (rowStatus(row, statusCol) !== status) return false;
    }

    if (projects.length) {
      const project = rowProject(row, projectCol, plantCol, plantProjectMap);
      if (!project || !projects.includes(project)) return false;
    }

    if (plants.length) {
      if (!plantCol) return true;
      const plant = String(row[plantCol] ?? '').trim().toLowerCase();
      if (!plants.includes(plant)) return false;
    }

    return true;
  });

  return {
    ...dataset,
    rows,
    profiles: profileColumns(rows, dataset.columns),
    isFiltered: true,
    originalTotal: dataset.rows.length,
  };
}

/** Distinct plants in a dataset, in natural numeric order. */
export function plantOptions(dataset) {
  if (!dataset) return [];
  const plantCol = dataset.columns.find((c) => /^plant$/i.test(c));
  if (!plantCol) return [];
  const seen = new Set();
  dataset.rows.forEach((r) => {
    const v = String(r[plantCol] ?? '').trim();
    if (v) seen.add(v);
  });
  return Array.from(seen).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Distinct projects available for a dataset, honouring the plants already
 * selected -- picking a plant narrows the project list to the ones that
 * plant belongs to, rather than offering projects that would return nothing.
 */
export function projectOptions(dataset, plantProjectMap, selectedPlants = []) {
  if (!dataset) return [];
  const plantCol = dataset.columns.find((c) => /^plant$/i.test(c));
  const projectCol = dataset.columns.find((c) => /^project$/i.test(c));
  const limitTo = selectedPlants.map((p) => String(p).trim().toLowerCase());

  const seen = new Set();
  dataset.rows.forEach((r) => {
    if (limitTo.length && plantCol) {
      const plant = String(r[plantCol] ?? '').trim().toLowerCase();
      if (!limitTo.includes(plant)) return;
    }
    let project = '';
    if (projectCol && r[projectCol]) {
      project = String(r[projectCol]).trim();
    } else if (plantCol && plantProjectMap) {
      const plant = String(r[plantCol] ?? '').trim();
      const mapped = plantProjectMap instanceof Map ? plantProjectMap.get(plant) : plantProjectMap[plant];
      if (mapped) project = String(mapped).trim();
    }
    if (project) seen.add(project);
  });
  return Array.from(seen).sort((a, b) => a.localeCompare(b));
}
