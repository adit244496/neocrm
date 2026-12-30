/*
 * exporters.js
 * -----------------------------------------------------------------------
 * CSV download of whatever the dashboard is currently showing -- the
 * prototype's Export CSV button.
 *
 * It exports the FILTERED rows, not the whole dataset: the button sits
 * beside the filters, so "export" plainly means "what I am looking at". The
 * filename records the filter state so two exports taken minutes apart are
 * still tellable apart on disk.
 * -----------------------------------------------------------------------
 */

/** RFC 4180 quoting: wrap in quotes when the value could break a row. */
function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(columns, rows) {
  const lines = [columns.map(csvCell).join(',')];
  rows.forEach((row) => {
    lines.push(columns.map((col) => csvCell(row[col])).join(','));
  });
  return lines.join('\r\n');
}

export function downloadCsv(filename, text) {
  // The BOM is what makes Excel open a UTF-8 CSV as UTF-8. Without it,
  // Excel on Windows assumes the local codepage and mangles the rupee sign
  // and any non-ASCII name in the export.
  const blob = new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

/** Exports the active view, returning the filename used. */
export function exportDatasetCsv(dataset, filters) {
  const stamp = new Date().toISOString().slice(0, 10);
  const parts = [(dataset.displayName || dataset.fileName || 'dataset').replace(/[^A-Za-z0-9]+/g, '_')];
  if (filters?.status && filters.status !== 'ALL') parts.push(filters.status);
  if (filters?.plants?.length) parts.push(`${filters.plants.length}plants`);
  if (filters?.projects?.length) parts.push(`${filters.projects.length}projects`);
  if (dataset.isFiltered) parts.push('filtered');
  parts.push(stamp);

  const filename = `${parts.join('_')}.csv`;
  downloadCsv(filename, toCsv(dataset.columns, dataset.rows));
  return filename;
}
