import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import './DuplicateValues.css';

/*
 * The columns in which some value occurs on more than one row, each with the
 * repeated values and how often they appear. Shown inside the Data Records
 * Explorer behind its "Repeated" toggle, over the same filtered rows.
 *
 * Values are compared as trimmed text, case-sensitively. Blank cells are not
 * counted -- a mostly-empty column would otherwise top the list with "".
 */
const VALUE_LIMIT = 50;

export const findRepeats = (dataset) => dataset.columns
  .map((column) => {
    const counts = new Map();
    for (const row of dataset.rows) {
      const value = String(row[column] ?? '').trim();
      if (value) counts.set(value, (counts.get(value) || 0) + 1);
    }
    const repeated = [...counts]
      .filter(([, n]) => n > 1)
      .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { numeric: true }));
    const rows = repeated.reduce((sum, [, n]) => sum + n, 0);
    return { column, repeated, rows };
  })
  .filter((c) => c.repeated.length > 0);

const DuplicateValues = ({ repeats, totalColumns }) => {
  const [open, setOpen] = useState(() => new Set());

  const toggle = (column) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(column)) next.delete(column); else next.add(column);
    return next;
  });

  return (
    <div className="dup-panel">
      <p className="dup-hint">
        {repeats.length} of {totalColumns} columns have an entry on more than one row. Blank cells are ignored.
      </p>

      {repeats.length === 0 ? (
        <p className="dup-none">No column has an entry that appears more than once.</p>
      ) : (
        <ul className="dup-list">
          {repeats.map(({ column, repeated, rows }) => {
            const isOpen = open.has(column);
            return (
              <li key={column} className={isOpen ? 'open' : ''}>
                <button type="button" className="dup-row" onClick={() => toggle(column)} aria-expanded={isOpen}>
                  <ChevronRight className="dup-chevron" />
                  <span className="dup-column">{column}</span>
                  <span className="dup-stats">
                    {repeated.length.toLocaleString('en-IN')} repeated {repeated.length === 1 ? 'entry' : 'entries'}
                    {' · '}
                    {rows.toLocaleString('en-IN')} rows
                  </span>
                </button>
                {isOpen && (
                  <div className="dup-values">
                    {repeated.slice(0, VALUE_LIMIT).map(([value, n]) => (
                      <span key={value} className="dup-chip" title={value}>
                        <span className="dup-chip-value">{value}</span>
                        <span className="dup-chip-count mono">×{n}</span>
                      </span>
                    ))}
                    {repeated.length > VALUE_LIMIT && (
                      <span className="dup-more">+{(repeated.length - VALUE_LIMIT).toLocaleString('en-IN')} more</span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default DuplicateValues;
