import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Download, FileUp, Play, Search, X,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  bucketLabel, bucketsEqual, compute, defaultBuckets, extractRows, grandTotal,
  isCritical, needsOtherColumn, remarkKey, sortBuckets, visibleLabels,
} from '../lib/ageing';
import { downloadAgeingWorkbook } from '../lib/ageingExcel';
import './AgeingPage.css';

/*
 * SC Collection — Ageing Builder.
 *
 * This page talks to no API and stores nothing: workbooks are read in the
 * browser, the report is computed in the browser, and the Excel file is
 * written in the browser. Nothing is uploaded anywhere, which is the point
 * -- these are customer open-items dumps.
 *
 * All the arithmetic lives in lib/ageing.js; this file is the screen around
 * it.
 */

const todayISO = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

const fmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const num = (v) => (v && Math.abs(v) >= 0.005 ? fmt.format(Math.round(v)) : '');
const baseName = (n) => String(n).replace(/\.[^.]+$/, '');

const BUCKET_COLORS = ['#38bdf8', '#10b981', '#f59e0b', '#fb923c', '#f43f5e', '#8b5cf6', '#06b6d4', '#ec4899', '#6366f1', '#a855f7'];

const AgeingPage = () => {
  const [projects, setProjects] = useState([]);   // { fileName, label, sheetName, parsed, report, gt, remarks }
  const [activeIdx, setActiveIdx] = useState(-1);
  const [buckets, setBuckets] = useState(defaultBuckets);
  const [showOther, setShowOther] = useState(false);
  const [asOf, setAsOf] = useState(todayISO);
  const [built, setBuilt] = useState(false);
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState(null);   // { kind, text }
  const [loadSummary, setLoadSummary] = useState(null);
  const [query, setQuery] = useState('');
  const [critOnly, setCritOnly] = useState(false);
  const [sort, setSort] = useState({ key: 'total', dir: -1 });
  const [newParam, setNewParam] = useState({ type: 'range', min: '', max: '' });
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  const active = projects[activeIdx] || null;
  const labels = useMemo(() => visibleLabels(buckets, showOther), [buckets, showOther]);

  // --------------------------------------------------------------- upload
  const readFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList);
    const loaded = [];
    const errors = [];

    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true });
        const parsed = extractRows(wb, (ws) => XLSX.utils.sheet_to_json(ws, { header: 1, defval: null }));
        loaded.push({ file, parsed });
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
    }

    setProjects((prev) => {
      const next = [...prev];
      loaded.forEach(({ file, parsed }) => {
        // Re-uploading the same filename REPLACES that project rather than
        // adding a duplicate, and keeps the remarks already typed against it.
        const existing = next.findIndex((p) => p.fileName === file.name);
        const taken = next
          .filter((_, i) => i !== existing)
          .map((p) => p.sheetName.toLowerCase());
        let sheetName = String(parsed.project || 'PROJECT').substring(0, 28);
        let k = 2;
        while (taken.includes(sheetName.toLowerCase())) {
          sheetName = `${String(parsed.project).substring(0, 28)} ${k}`;
          k += 1;
        }
        const project = {
          fileName: file.name,
          label: baseName(file.name),
          sheetName,
          parsed,
          report: null,
          gt: null,
          remarks: existing > -1 ? next[existing].remarks : {},
        };
        if (existing > -1) next[existing] = project;
        else next.push(project);
      });
      return next;
    });

    setBuilt(false);
    setLoadSummary({
      ok: loaded.map(({ file, parsed }) => `${baseName(file.name)} · ${parsed.rows.length} items`),
      errors,
    });
    if (errors.length && !loaded.length) setMessage({ kind: 'error', text: errors.join(' | ') });
    else setMessage(null);
  }, []);

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) readFiles(e.dataTransfer.files);
  };

  // ---------------------------------------------------------------- build
  const build = useCallback(() => {
    if (!projects.length) {
      setMessage({ kind: 'error', text: 'Upload at least one SAP open-items file first.' });
      return;
    }
    if (!asOf) {
      setMessage({ kind: 'error', text: 'Pick an as-of date first.' });
      return;
    }
    const [y, m, d] = asOf.split('-').map(Number);
    const asofDate = new Date(Date.UTC(y, m - 1, d));

    const reports = projects.map((p) => compute(p.parsed.rows, asofDate, buckets));
    const other = needsOtherColumn(reports, buckets.length);

    setProjects((prev) => prev.map((p, i) => ({
      ...p,
      report: reports[i],
      gt: grandTotal(reports[i], buckets.length),
    })));
    setShowOther(other);
    setBuilt(true);
    setStale(false);
    setSort({ key: 'total', dir: -1 });
    setActiveIdx((prev) => (prev >= 0 && prev < projects.length ? prev : 0));

    const combined = reports.reduce((sum, r) => sum + r.reduce((s, row) => s + row.total, 0), 0);
    setMessage({
      kind: 'ok',
      text: `${projects.length} project(s) built as of ${asOf}. Combined dues Rs ${num(combined)}.`,
    });
  }, [projects, asOf, buckets]);

  // Editing the parameters re-runs the report, so the table on screen can
  // never be describing a bucket set the chips no longer show.
  const paramsChanged = useCallback((next, note) => {
    setBuckets(next);
    setMessage({ kind: 'ok', text: built ? `${note} Report recalculated.` : note });
  }, [built]);

  useEffect(() => {
    if (built) build();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buckets]);

  const addParam = () => {
    const { type } = newParam;
    const mn = parseInt(newParam.min, 10);
    const mx = parseInt(newParam.max, 10);
    let b = null;
    if (type === 'notdue') b = { type: 'notdue' };
    else if (type === 'above') {
      if (!Number.isFinite(mn) || mn < 0) return setMessage({ kind: 'error', text: 'Enter a valid "From (days)" value.' });
      b = { type: 'above', min: mn };
    } else if (type === 'below') {
      if (!Number.isFinite(mx) || mx < 0) return setMessage({ kind: 'error', text: 'Enter a valid "To (days)" value.' });
      b = { type: 'below', max: mx };
    } else {
      if (!Number.isFinite(mn) || !Number.isFinite(mx) || mn < 0 || mx < mn) {
        return setMessage({ kind: 'error', text: 'Enter a valid day range (From ≤ To).' });
      }
      b = { type: 'range', min: mn, max: mx };
    }
    if (buckets.some((o) => bucketsEqual(o, b))) {
      return setMessage({ kind: 'error', text: 'That parameter already exists.' });
    }
    setNewParam((p) => ({ ...p, min: '', max: '' }));
    return paramsChanged(sortBuckets([...buckets, b]), `Parameter added: ${bucketLabel(b)}.`);
  };

  const removeParam = (i) => {
    if (buckets.length <= 1) {
      setMessage({ kind: 'error', text: 'At least one parameter is required.' });
      return;
    }
    const removed = bucketLabel(buckets[i]);
    paramsChanged(sortBuckets(buckets.filter((_, idx) => idx !== i)), `Parameter removed: ${removed}.`);
  };

  const setRemark = (row, text) => {
    setProjects((prev) => prev.map((p, i) => (
      i === activeIdx ? { ...p, remarks: { ...p.remarks, [remarkKey(row)]: text } } : p
    )));
  };

  const removeProject = (i) => {
    setProjects((prev) => prev.filter((_, idx) => idx !== i));
    setActiveIdx((prev) => Math.max(0, prev >= i ? prev - 1 : prev));
  };

  // ----------------------------------------------------------------- view
  const rows = useMemo(() => {
    if (!active?.report) return [];
    const q = query.trim().toLowerCase();
    let out = active.report.filter((r) => !critOnly || isCritical(r));
    if (q) out = out.filter((r) => `${r.assign} ${r.cust}`.toLowerCase().includes(q));
    const { key, dir } = sort;
    return [...out].sort((x, y) => {
      if (key === 'assign' || key === 'cust') return dir * String(x[key] || '').localeCompare(String(y[key] || ''));
      const a = key === 'total' ? x.total : x.b[parseInt(key.slice(1), 10)];
      const b = key === 'total' ? y.total : y.b[parseInt(key.slice(1), 10)];
      return dir * (a - b);
    });
  }, [active, query, critOnly, sort]);

  const critCount = useMemo(
    () => (active?.report ? active.report.filter(isCritical).length : 0),
    [active],
  );

  const toggleSort = (key) => {
    setSort((prev) => (prev.key === key
      ? { key, dir: -prev.dir }
      : { key, dir: (key === 'assign' || key === 'cust') ? 1 : -1 }));
  };

  const download = async () => {
    try {
      const name = await downloadAgeingWorkbook(projects, buckets, showOther, asOf);
      setMessage({ kind: 'ok', text: `Excel downloaded: ${name}` });
    } catch (err) {
      setMessage({ kind: 'error', text: `Excel export failed: ${err.message}` });
    }
  };

  const gt = active?.gt;
  const step = !projects.length ? 1 : (!built ? 2 : 4);

  return (
    <>
      <header className="ageing-hero">
        <div className="ageing-hero-inner">
          <span className="ageing-eyebrow">Customer Service &amp; Collections</span>
          <h1>SC <em>Collection</em> Ageing Builder</h1>
          <p>
            Upload the SAP customer open-items dumps — one per project — set the ageing date, and get
            milestone-wise collection ageing per project, ready to download as one interlinked SC
            Collection workbook. Everything happens in your browser; nothing is uploaded or stored.
          </p>
          <ol className="ageing-steps">
            {['Upload SAP file', 'Set ageing date', 'Build report', 'Download Excel'].map((s, i) => (
              <li key={s} className={`${i + 1 < step ? 'done' : ''}${i + 1 === step ? ' active' : ''}`}>
                <span className="n">{i + 1}</span>{s}
              </li>
            ))}
          </ol>
        </div>
      </header>

      <div className="ageing-body">
        {message && (
          <div className={`banner ${message.kind === 'error' ? 'error' : 'success'}`}>
            {message.kind === 'error' && <AlertTriangle />}
            <span>{message.text}</span>
            <button type="button" className="banner-dismiss" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}

        <section className="ageing-panel card">
          <div
            className={`ageing-dropzone${dragging ? ' dragging' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div className="ageing-dz-icon"><FileUp /></div>
            <div className="ageing-dz-title">Drop SAP open-items files here — one per project</div>
            <div className="ageing-dz-hint">
              or click to browse · .xlsx / .xls / .csv · select multiple files at once
              <br />
              Every sheet is auto-scanned — any layout works if it contains a unit/assignment, amount and due-date column
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.xlsm,.csv"
              multiple
              hidden
              onChange={(e) => { if (e.target.files.length) { readFiles(e.target.files); e.target.value = ''; } }}
            />
            {loadSummary && (
              <div className={`ageing-dz-file${loadSummary.errors.length && !loadSummary.ok.length ? ' err' : ''}`}>
                {loadSummary.ok.length > 0 && (
                  <>
                    <strong>{projects.length} project{projects.length > 1 ? 's' : ''} loaded:</strong>{' '}
                    {loadSummary.ok.map((t) => <span className="ageing-chip" key={t}>{t}</span>)}
                  </>
                )}
                {loadSummary.errors.map((e) => <div className="ageing-dz-err" key={e}>{e}</div>)}
              </div>
            )}
          </div>

          <div className="ageing-controls">
            <div>
              <label htmlFor="asof">Ageing as-of date</label>
              <input
                id="asof"
                type="date"
                value={asOf}
                onChange={(e) => { setAsOf(e.target.value); if (built) setStale(true); }}
              />
            </div>
            {stale && (
              <p className="ageing-stale"><AlertTriangle />Date changed — press “Build report” to recalculate</p>
            )}
            <button type="button" className="btn btn-primary" onClick={build} disabled={!projects.length}>
              <Play />Build report
            </button>
            <button type="button" className="btn btn-success" onClick={download} disabled={!built}>
              <Download />Download Excel
            </button>
          </div>
        </section>

        <section className="ageing-params card">
          <div className="ageing-params-head">
            <span>Ageing parameters</span>
            <span className="ageing-params-hint">
              Each line item goes into the first matching bucket (left to right). Deleting or adding a
              parameter recalculates the report.
            </span>
          </div>
          <div className="ageing-chips">
            {buckets.map((b, i) => (
              <span className="ageing-param-chip" key={`${b.type}-${b.min}-${b.max}`}>
                {bucketLabel(b)}
                {buckets.length > 1 && (
                  <button type="button" onClick={() => removeParam(i)} title="Delete parameter"><X /></button>
                )}
              </span>
            ))}
          </div>
          <div className="ageing-param-add">
            <select value={newParam.type} onChange={(e) => setNewParam((p) => ({ ...p, type: e.target.value }))}>
              <option value="range">Days between</option>
              <option value="above">Days and above</option>
              <option value="below">Days and below</option>
              <option value="notdue">Not due (future)</option>
            </select>
            {(newParam.type === 'range' || newParam.type === 'above') && (
              <input type="number" min="0" placeholder="From (days)" value={newParam.min}
                onChange={(e) => setNewParam((p) => ({ ...p, min: e.target.value }))} />
            )}
            {newParam.type === 'range' && <span className="ageing-dash">–</span>}
            {(newParam.type === 'range' || newParam.type === 'below') && (
              <input type="number" min="0" placeholder="To (days)" value={newParam.max}
                onChange={(e) => setNewParam((p) => ({ ...p, max: e.target.value }))} />
            )}
            <button type="button" className="btn btn-primary" onClick={addParam}>+ Add custom parameter</button>
            <button
              type="button"
              className="ageing-reset"
              onClick={() => paramsChanged(defaultBuckets(), 'Parameters reset to default.')}
            >
              Reset to default
            </button>
          </div>
        </section>

        {built && projects.length > 0 && (
          <>
            <div className="ageing-tabs">
              <span className="ageing-tabs-label">Projects:</span>
              {projects.map((p, i) => (
                <button
                  key={p.fileName}
                  type="button"
                  className={`ageing-tab${i === activeIdx ? ' on' : ''}`}
                  onClick={() => setActiveIdx(i)}
                >
                  {p.label}
                  <span className="cnt">({p.report ? p.report.length : '-'})</span>
                  <span
                    className="x"
                    role="button"
                    tabIndex={-1}
                    title="Remove project"
                    onClick={(e) => { e.stopPropagation(); removeProject(i); }}
                  >
                    ×
                  </span>
                </button>
              ))}
            </div>

            {gt && (
              <section className="ageing-kpis">
                <div className="ageing-kpi card">
                  <span className="k">Customers with dues</span>
                  <span className="v mono">{active.report.length.toLocaleString('en-IN')}</span>
                  <span className="s">units with net receivable</span>
                </div>
                <div className="ageing-kpi card">
                  <span className="k">Total due</span>
                  <span className="v mono">{fmt.format(Math.round(gt.total))}</span>
                  <span className="s">Rupees</span>
                </div>
                <div className="ageing-kpi card">
                  <span className="k">Total due (lakh)</span>
                  <span className="v mono">{(gt.total / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
                  <span className="s">Rs in lakh</span>
                </div>
                <div className="ageing-kpi card alert">
                  <span className="k">Overdue 91+ days</span>
                  <span className="v mono">{fmt.format(Math.round(gt.d91))}</span>
                  <span className="s">oldest bucket — priority follow-up</span>
                </div>
              </section>
            )}

            {gt && (
              <section className="ageing-dist card">
                <h3>Ageing distribution</h3>
                <div className="ageing-bar">
                  {labels.map((lb, i) => {
                    const share = gt.total > 0 ? (gt.arr[i] / gt.total) * 100 : 0;
                    return (
                      <span
                        key={lb}
                        style={{ width: `${share}%`, background: BUCKET_COLORS[i % BUCKET_COLORS.length] }}
                        title={`${lb}: Rs ${num(gt.arr[i])} (${share.toFixed(1)}%)`}
                      />
                    );
                  })}
                </div>
                <div className="ageing-legend">
                  {labels.map((lb, i) => {
                    const share = gt.total > 0 ? (gt.arr[i] / gt.total) * 100 : 0;
                    return (
                      <span key={lb}>
                        <i style={{ background: BUCKET_COLORS[i % BUCKET_COLORS.length] }} />
                        {lb} · {share.toFixed(1)}%
                      </span>
                    );
                  })}
                </div>
              </section>
            )}

            <section className="ageing-table-card card">
              <div className="ageing-table-head">
                <div>
                  <h2>{active.label} — collection ageing as of {asOf}</h2>
                  <p>CSD Remarks cells are editable — notes typed here are included in the Excel download.</p>
                </div>
                <div className="ageing-table-tools">
                  <button
                    type="button"
                    className={`ageing-crit-btn${critOnly ? ' on' : ''}`}
                    onClick={() => setCritOnly((v) => !v)}
                    title="Overdue beyond 60 days exceeding Rs 10 lakh"
                  >
                    <span className="dot" />Critical only ({critCount})
                  </button>
                  <div className="ageing-search">
                    <Search />
                    <input
                      type="text"
                      value={query}
                      placeholder="Filter unit or customer…"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="ageing-scroller">
                <table>
                  <thead>
                    <tr>
                      <th>Sl. No.</th>
                      <th className="sortable" onClick={() => toggleSort('assign')}>
                        Assignment{sort.key === 'assign' ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                      </th>
                      <th className="sortable" onClick={() => toggleSort('cust')}>
                        Customer Name{sort.key === 'cust' ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                      </th>
                      {labels.map((lb, i) => (
                        <th key={lb} className="sortable num" onClick={() => toggleSort(`b${i}`)}>
                          {lb}{sort.key === `b${i}` ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                        </th>
                      ))}
                      <th className="sortable num" onClick={() => toggleSort('total')}>
                        Total Due Amount{sort.key === 'total' ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                      </th>
                      <th>CSD Remarks (For Due above 0 day)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const crit = isCritical(r);
                      return (
                        <tr key={remarkKey(r)} className={crit ? 'crit' : ''}>
                          <td className="ctr">{i + 1}</td>
                          <td className="assign">{r.assign}</td>
                          <td>{r.cust}</td>
                          {labels.map((lb, bi) => (
                            <td className="num" key={lb}>
                              {buckets[bi]?.type === 'above' && r.b[bi] > 0.005
                                ? <span className="pill hot">{num(r.b[bi])}</span>
                                : num(r.b[bi])}
                            </td>
                          ))}
                          <td className="num"><strong>{num(r.total)}</strong></td>
                          <td
                            className="remarks"
                            contentEditable
                            suppressContentEditableWarning
                            onBlur={(e) => setRemark(r, e.currentTarget.textContent.trim())}
                          >
                            {active.remarks[remarkKey(r)] || ''}
                          </td>
                        </tr>
                      );
                    })}
                    {gt && (
                      <tr className="total">
                        <td /><td>Grand Total</td><td />
                        {labels.map((lb, i) => <td className="num" key={lb}>{num(gt.arr[i])}</td>)}
                        <td className="num">{num(gt.total)}</td>
                        <td />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <footer className="ageing-method">
              <strong>Method (milestone-wise):</strong> line items are grouped by unit <em>and</em> customer, so
              resold or cancelled units keep each customer&rsquo;s ledger separate. Every item — demands
              (positive) and receipts (negative) — falls into the ageing bucket of its own Net Due Date
              against the as-of date. Receipts settle their own most recent demands first, so old unpaid
              shortfalls (e.g. TDS differences) remain in their original ageing bucket and no column shows a
              negative. Total Due = net outstanding. Only ledgers with net dues above Rs 0.50 are listed,
              sorted by Total Due. If the export includes SAP&rsquo;s Document Number and Invoice Reference
              columns, each receipt is matched to its exact referenced demand. All processing happens in your
              browser; nothing is uploaded anywhere.
            </footer>
          </>
        )}
      </div>
    </>
  );
};

export default AgeingPage;
