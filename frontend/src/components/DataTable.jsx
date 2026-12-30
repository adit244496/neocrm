import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Search, Table2 } from 'lucide-react';
import { sanitizeNumber } from '../lib/format';
import DuplicateValues, { findRepeats } from './DuplicateValues';
import './DataTable.css';

/*
 * The Data Records Explorer from the prototype: the filtered rows, with a
 * per-column search, sortable headers and paging.
 *
 * Sorting compares numerically when BOTH values look numeric and
 * alphabetically otherwise. Sorting a column of amounts as text puts "9" after
 * "10000", which is the single most misleading thing a table like this can do.
 */
const PAGE_SIZE = 25;

const DataTable = ({ dataset }) => {
  const [query, setQuery] = useState('');
  const [column, setColumn] = useState('ALL');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState({ key: null, dir: 'asc' });
  const [showRepeats, setShowRepeats] = useState(false);

  // Over the dashboard-filtered rows, not the search box: the button's count
  // should not jump around while someone is typing a filter.
  const repeats = useMemo(() => findRepeats(dataset), [dataset]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let out = dataset.rows;

    if (q) {
      const cols = column === 'ALL' ? dataset.columns : [column];
      out = out.filter((r) => cols.some((c) => String(r[c] ?? '').toLowerCase().includes(q)));
    }

    if (sort.key) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      out = [...out].sort((a, b) => {
        const av = a[sort.key];
        const bv = b[sort.key];
        const aNum = /^[\s₹$]*-?[\d,]+(\.\d+)?\s*$/.test(String(av ?? ''));
        const bNum = /^[\s₹$]*-?[\d,]+(\.\d+)?\s*$/.test(String(bv ?? ''));
        if (aNum && bNum) return (sanitizeNumber(av) - sanitizeNumber(bv)) * dir;
        return String(av ?? '').localeCompare(String(bv ?? ''), undefined, { numeric: true }) * dir;
      });
    }
    return out;
  }, [dataset, query, column, sort]);

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const start = (current - 1) * PAGE_SIZE;
  const visible = rows.slice(start, start + PAGE_SIZE);

  const toggleSort = (key) => {
    setSort((prev) => (prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' }));
    setPage(1);
  };

  return (
    <section className="data-table-card card">
      <div className="data-table-toolbar">
        <div className="data-table-title">
          <Table2 />
          <h2>Data Records Explorer</h2>
          <span className="badge">{rows.length.toLocaleString('en-IN')} rows</span>
        </div>
        <div className="data-table-tools">
          <button
            type="button"
            className={`btn ${showRepeats ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setShowRepeats((v) => !v)}
            aria-expanded={showRepeats}
            title="Columns where the same entry appears more than once"
          >
            <Copy />Repeated Columns ({repeats.length})
          </button>
          <select
            value={column}
            onChange={(e) => { setColumn(e.target.value); setPage(1); }}
            aria-label="Column to search in"
          >
            <option value="ALL">All Columns</option>
            {dataset.columns.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <div className="data-table-search">
            <Search />
            <input
              type="text"
              value={query}
              placeholder="Filter rows…"
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
            />
          </div>
        </div>
      </div>

      {showRepeats && <DuplicateValues repeats={repeats} totalColumns={dataset.columns.length} />}

      <div className="data-table-scroll">
        <table>
          <thead>
            <tr>
              {dataset.columns.map((c) => (
                <th key={c} onClick={() => toggleSort(c)} title={`Sort by ${c}`}>
                  <span>{c}</span>
                  {sort.key === c && (sort.dir === 'asc' ? <ArrowUp /> : <ArrowDown />)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => (
              <tr key={start + i}>
                {dataset.columns.map((c) => <td key={c}>{row[c]}</td>)}
              </tr>
            ))}
            {visible.length === 0 && (
              <tr><td className="data-table-none" colSpan={dataset.columns.length}>No rows match that search.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="data-table-pagination">
        <span>
          {rows.length === 0
            ? 'Showing 0 of 0 entries'
            : `Showing ${(start + 1).toLocaleString('en-IN')} to ${Math.min(start + PAGE_SIZE, rows.length).toLocaleString('en-IN')} of ${rows.length.toLocaleString('en-IN')} entries`}
        </span>
        <div className="data-table-pager">
          <button type="button" className="btn btn-outline" disabled={current <= 1} onClick={() => setPage(current - 1)}>Previous</button>
          <span className="data-table-page mono">{current} / {totalPages}</span>
          <button type="button" className="btn btn-outline" disabled={current >= totalPages} onClick={() => setPage(current + 1)}>Next</button>
        </div>
      </div>
    </section>
  );
};

export default DataTable;
