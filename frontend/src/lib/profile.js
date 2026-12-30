/*
 * profile.js
 * -----------------------------------------------------------------------
 * Column type inference, ported from the prototype's profileColumns().
 *
 * This is what lets the dashboard chart a file nobody wrote code for: it
 * decides, per column, whether it holds numbers worth summing, a category
 * worth grouping by, a date, or an identifier that must never be treated as
 * a measure. The KPI and chart builders then pick their dimensions and
 * metrics out of the profile rather than out of a hardcoded schema.
 *
 * It runs on the frontend for the same reason it did in the prototype: the
 * rows arrive as text (see backend/app/ingest.py), and this is the single
 * place that decides what they mean. Duplicating it server-side would mean
 * two inferences that can disagree.
 * -----------------------------------------------------------------------
 */
import { sanitizeNumber } from './format';

// Only the first N rows are inspected. A column's type does not change
// three thousand rows in, and profiling is re-run on every filter change.
const SAMPLE_SIZE = 500;

// Columns whose NAME says they are an identifier, however numeric they look.
// Plant, SO Number and Material are the ones that matter here: they are
// digits, and summing them would produce a confident, meaningless total.
const ID_NAME = /\b(id|code|pin|zip|phone|plant|fiscal|year|sr|sno|serial|uuid|so|no|num|number|doc|ref|material)\b/i;
const NUMERIC_LOOKING = /^[+-]?[\d,]+(\.\d+)?$/;
const STATUS_NAME = /\b(status|sold|unsold|allot|avail|type|stage|flag|mode|condition)\b/i;

export function profileColumns(rows, columns) {
  const profiles = {};
  const sampleSize = Math.min(rows.length, SAMPLE_SIZE);

  columns.forEach((col) => {
    let numericCount = 0;
    let nonZeroCount = 0;
    let dateCount = 0;
    let nonNullCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    const uniqueValues = new Set();
    const valueFrequency = new Map();
    const parsedNumbers = [];

    for (let i = 0; i < sampleSize; i += 1) {
      const val = rows[i][col];
      if (val === null || val === undefined || val === '') continue;

      nonNullCount += 1;
      uniqueValues.add(val);
      valueFrequency.set(val, (valueFrequency.get(val) || 0) + 1);

      const cleanNum = sanitizeNumber(val);
      const isNumRep = typeof val === 'number'
        || (typeof val === 'string' && NUMERIC_LOOKING.test(val.replace(/[$,€,£,₹,% ]/g, '')));

      if (isNumRep) {
        numericCount += 1;
        if (cleanNum !== 0) nonZeroCount += 1;
        sum += cleanNum;
        parsedNumbers.push(cleanNum);
        if (cleanNum < min) min = cleanNum;
        if (cleanNum > max) max = cleanNum;
      }

      if (typeof val === 'string') {
        const isDatePattern = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(val)
          || /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(val)
          || /^\d{4}-\d{2}-\d{2}T/.test(val);
        if (isDatePattern && !Number.isNaN(Date.parse(val))) dateCount += 1;
      } else if (val instanceof Date) {
        dateCount += 1;
      }
    }

    const numRatio = numericCount / (nonNullCount || 1);
    const dateRatio = dateCount / (nonNullCount || 1);
    const uniquenessRatio = uniqueValues.size / (nonNullCount || 1);
    const isIdName = ID_NAME.test(col) || /^so\b/i.test(col) || /\b(so\s*no|so\s*number)\b/i.test(col);

    let detectedType;
    if (dateRatio > 0.6) detectedType = 'datetime';
    else if (numRatio > 0.7 && !isIdName) detectedType = 'numeric';
    else if (uniquenessRatio < 0.4 || uniqueValues.size <= 30) detectedType = 'categorical';
    else detectedType = isIdName ? 'identifier' : 'string';

    const avg = numericCount ? sum / numericCount : 0;
    let variance = 0;
    if (parsedNumbers.length > 1) {
      variance = parsedNumbers.reduce((acc, v) => acc + (v - avg) ** 2, 0) / parsedNumbers.length;
    }
    const nonZeroRatio = nonNullCount ? nonZeroCount / nonNullCount : 0;

    // "Worth charting": numeric, not all zeros, and it actually varies. A
    // column of identical values makes a flat bar chart that says nothing.
    const isMeaningfulMetric = detectedType === 'numeric'
      && nonZeroCount > 0 && nonZeroRatio >= 0.05 && variance > 0.001;

    const isStatus = (detectedType === 'categorical' || detectedType === 'string')
      && uniqueValues.size >= 2 && uniqueValues.size <= 6
      && STATUS_NAME.test(col);

    profiles[col] = {
      name: col,
      type: detectedType,
      uniqueCount: uniqueValues.size,
      samples: Array.from(uniqueValues).slice(0, 10),
      valueFrequency,
      isMeaningfulMetric,
      nonZeroRatio,
      isStatus,
      stats: {
        min: min === Infinity ? 0 : min,
        max: max === -Infinity ? 0 : max,
        avg,
        sum,
        variance,
        stdDev: Math.sqrt(variance),
        nonZeroCount,
      },
    };
  });

  return profiles;
}

/**
 * Adds the derived columns the prototype synthesized at parse time.
 *
 * `Status` is the important one: SAP does not export a status column, it
 * exports two flag columns ("Sold" / "Un-Sold", each holding "X" or blank).
 * Every KPI, chart and filter in the dashboard is written against a single
 * `Status` of "Sold" | "Unsold" | "Available", so it is derived once here,
 * on load, rather than re-deriving the same rule in a dozen places.
 *
 * Also returns the Plant -> Tower names map, which the chart axis labels use.
 */
export function deriveColumns(rows, columns) {
  const cols = [...columns];
  const soldKey = cols.find((c) => /^sold$/i.test(c));
  const unsoldKey = cols.find((c) => /^un-?sold$/i.test(c));

  if (soldKey && unsoldKey) {
    rows.forEach((r) => {
      const isSold = String(r[soldKey] || '').trim().toUpperCase() === 'X';
      const isUnsold = String(r[unsoldKey] || '').trim().toUpperCase() === 'X';
      r.Status = isSold ? 'Sold' : (isUnsold ? 'Unsold' : 'Available');
    });
    if (!cols.includes('Status')) cols.push('Status');
  }

  const plantTowerMap = new Map();
  const plantCol = cols.find((c) => /^plant$/i.test(c));
  const towerCol = cols.find((c) => /tower\s*name/i.test(c));
  if (plantCol && towerCol) {
    rows.forEach((r) => {
      const plant = String(r[plantCol] ?? '').trim();
      const tower = String(r[towerCol] ?? '').trim();
      if (!plant || !tower) return;
      if (!plantTowerMap.has(plant)) plantTowerMap.set(plant, new Set());
      plantTowerMap.get(plant).add(tower);
    });
  }

  return { rows, columns: cols, plantTowerMap };
}
