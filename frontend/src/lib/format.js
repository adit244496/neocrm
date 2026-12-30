/*
 * format.js
 * -----------------------------------------------------------------------
 * Number and label formatting, ported verbatim in behaviour from the
 * single-file prototype (index.html: formatCompactNumber, sanitizeNumber,
 * cleanLabel, getPlantChartLabel).
 *
 * The one structural change: the prototype's helpers reached into a global
 * `state` object for the Cr/Lakh setting and the Plant->Project/Tower maps.
 * Here they are parameters. That is what lets the same functions be called
 * from a React render, a memo and the chart builders without a module-level
 * mutable global deciding what they return.
 * -----------------------------------------------------------------------
 */

export const CURRENCY_UNIT_KEY = 'neo_mis_currency_unit';

/**
 * Indian-notation compact number: crores by default, lakhs on request.
 *
 * The cascading thresholds are the prototype's and are kept exactly: a value
 * that would render as "0.00 Cr" falls back to lakhs rather than showing a
 * meaningless zero, and one that would render as "0.00 Lakh" falls back to
 * thousands. The unit itself is NOT appended here -- the dashboard puts it
 * in the tile's label, so a KPI reads "Booked Net Value (Cr) / 412.37"
 * rather than repeating the unit on every number.
 */
export function formatCompactNumber(val, unit = 'cr') {
  if (typeof val !== 'number' || Number.isNaN(val)) return val;
  if (val === 0) return '0';
  const abs = Math.abs(val);
  const inr = (n, max = 2) => n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: max });

  if (unit === 'lakh') {
    if (abs >= 1e5) return inr(parseFloat((val / 1e5).toFixed(2)));
    if (abs >= 1e3) {
      const lakhs = parseFloat((val / 1e5).toFixed(2));
      if (Math.abs(lakhs) >= 0.01) return inr(lakhs);
      return inr(parseFloat((val / 1e3).toFixed(1)));
    }
    return Number.isInteger(val) ? inr(val) : inr(parseFloat(val.toFixed(2)));
  }

  // Default: crores.
  if (abs >= 1e7) return inr(parseFloat((val / 1e7).toFixed(2)));
  if (abs >= 1e5) {
    const crores = parseFloat((val / 1e7).toFixed(2));
    if (Math.abs(crores) >= 0.01) return inr(crores);
    return inr(parseFloat((val / 1e5).toFixed(2)));
  }
  if (abs >= 1e3) return inr(parseFloat((val / 1e3).toFixed(1)));
  return Number.isInteger(val) ? inr(val) : inr(parseFloat(val.toFixed(2)));
}

/**
 * A cell to a number, or 0.
 *
 * Everything arrives from the API as a string (the data tables are all TEXT
 * -- see backend/app/ingest.py for why), and SAP pads its figures: "13224881.88 ",
 * "1,225", "₹0.00". Stripping every character that cannot be part of a
 * number handles all of those, and a blank cell means zero rather than NaN,
 * because in these exports a blank amount IS zero.
 */
export function sanitizeNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isNaN(val) ? 0 : val;
  if (typeof val === 'string') {
    const parsed = parseFloat(val.replace(/[^0-9.-]/g, '').trim());
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/** "SuperBuiltup(Sq.ft)" -> "Super Builtup(Sq.ft)"; "net_value" -> "Net Value". */
export function cleanLabel(str) {
  if (!str) return '';
  return String(str)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/** Formats an integer count with Indian digit grouping. */
export function formatCount(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

/**
 * A plant's axis label: a plant code on its own means nothing to a reader,
 * so the tower and project names are stacked under it.
 *
 * Returns an ARRAY for multi-line, which is Chart.js's own convention for a
 * wrapped tick label -- not a string with newlines, which it would render as
 * one line containing a stray character.
 *
 * @param plantTowerMap  Map<plant, Set<tower> | string[] | string>
 * @param plantProjectMap Map<plant, string> | plain object
 */
export function getPlantChartLabel(plant, plantTowerMap, plantProjectMap) {
  const plantStr = String(plant ?? '').trim();
  if (!plantStr) return '';

  let towerStr = '';
  const towers = plantTowerMap instanceof Map ? plantTowerMap.get(plantStr) : plantTowerMap?.[plantStr];
  if (towers instanceof Set) towerStr = Array.from(towers).join(', ');
  else if (Array.isArray(towers)) towerStr = towers.join(', ');
  else if (towers) towerStr = String(towers).trim();

  const project = plantProjectMap instanceof Map
    ? (plantProjectMap.get(plantStr) || '')
    : (plantProjectMap?.[plantStr] || '');

  if (towerStr && project) return [plantStr, towerStr, project];
  if (towerStr) return [plantStr, towerStr];
  if (project) return [plantStr, project];
  return plantStr;
}

/** The suffix the dashboard shows beside a money figure, e.g. "₹ Cr". */
export function currencySuffix(unit) {
  return unit === 'lakh' ? 'Lakh' : 'Cr';
}
