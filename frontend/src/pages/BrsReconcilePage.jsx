import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, Check, CheckCircle2, Database, Download, FileText, Landmark, Play, Search, Sparkles,
  Square, X,
} from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import {
  ALL, LAST_PROMPT_KEY, bestPromptFor, buildModel, controlTotals, downloadReconciliationWorkbook, formatINR,
  matchPrompt, readWorkbook, sheetDefs, sheetsToText, uniqueValues, validate,
} from '../lib/brs';
import './BrsPages.css';

/*
 * BRS Automation -- Bank <-> SAP reconciliation, ported from the single-file
 * tool. The workbooks are read and the report is built in the browser
 * (lib/brs.js); only the text extract goes to the server, which makes the AI
 * call with the key an admin set in AI Settings and keeps nothing afterwards.
 */

const STAGES = ['Reading files', 'Sending to engine', 'Analysing & matching', 'Writing report'];
const POLL_MS = 1000;

const fmtElapsed = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function DropZone({ kind, file, error, onFile, onClear }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  const isBank = kind === 'bank';
  const Icon = isBank ? Landmark : Database;
  const pick = () => inputRef.current?.click();
  const prefixOk = file && (isBank ? /^bank/i : /^sap/i).test(file.name);

  return (
    <div
      className={`brs-drop${over ? ' over' : ''}${file ? ' loaded' : ''}`}
      role="button"
      tabIndex={0}
      onClick={pick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); }}
    >
      <div className="brs-drop-icon">{file ? <CheckCircle2 /> : <Icon />}</div>
      <div className="brs-drop-text">
        <div className="brs-drop-title">
          {isBank ? 'Bank statement' : 'SAP extract'} <span className="muted">· File {isBank ? 'B' : 'A'}</span>
        </div>
        <div className="brs-drop-sub">{file ? file.name : 'Drop the file here or click to browse'}</div>
        <div className="brs-chips">
          {file && (file.ctrl
            ? (
              <>
                <span className="brs-chip good"><Check />{file.ctrl.count} {isBank ? 'credits' : 'lines'}</span>
                <span className="brs-chip">₹ {formatINR(file.ctrl.amount)}</span>
              </>
            )
            : <span className="brs-chip warn"><AlertTriangle />“{isBank ? 'Deposit Amt' : 'Amount'}” column not found</span>)}
          {file && !prefixOk && (
            <span className="brs-chip warn"><AlertTriangle />Name doesn&rsquo;t start with “{isBank ? 'Bank' : 'SAP'}”</span>
          )}
          {error && <span className="brs-chip crit"><X />Couldn&rsquo;t read file: {error}</span>}
        </div>
      </div>
      {file && (
        <button type="button" className="brs-drop-clear" title="Remove file" onClick={(e) => { e.stopPropagation(); onClear(); }}>
          <X />
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept=".xls,.xlsx,.csv"
        hidden
        onChange={(e) => { if (e.target.files[0]) onFile(e.target.files[0]); e.target.value = ''; }}
      />
    </div>
  );
}

/** [display text, className] for one preview cell. */
function previewCell(v, c) {
  if (c.t === 'num') {
    if (c.blankZero && !Number(v)) return ['', 'num'];
    const n = Number(v) || 0;
    return [formatINR(n), `num${n < 0 ? ' neg' : ''}`];
  }
  if (c.t === 'int') return [String(v ?? ''), 'num'];
  return [String(v ?? ''), c.t === 'wrap' ? 'wrap' : ''];
}

function SheetView({ def, model }) {
  if (def.summary) {
    return (
      <div className="brs-sheet">
        <div className="brs-sheet-head"><b>{model.title}</b><div>{model.subtitle}</div></div>
        <div className="brs-sheet-body">
          <table className="brs-table">
            <thead><tr><th>Item</th><th className="num">Count</th><th className="num">Amount (INR)</th></tr></thead>
            <tbody>
              {model.summary.map((s) => (s.type === 'section'
                ? <tr key={s.label} className="section"><td colSpan={3}>{s.label}</td></tr>
                : (
                  <tr key={s.label} className={s.label === 'Unexplained balance' ? 'total' : ''}>
                    <td>{s.label}</td>
                    <td className="num">{s.count ?? ''}</td>
                    <td className={`num${s.amount < 0 ? ' neg' : ''}`}>{formatINR(s.amount)}</td>
                  </tr>
                )))}
            </tbody>
          </table>
          <div className="brs-sheet-head brs-sheet-sub"><b>Matching logic</b></div>
          <ol className="brs-logic">{model.logic.map((l) => <li key={l}>{l}</li>)}</ol>
        </div>
      </div>
    );
  }

  return (
    <div className="brs-sheet">
      <div className="brs-sheet-head"><b>{def.title}</b><div>{def.sub}</div></div>
      <div className="brs-sheet-body">
        {!def.rows.length ? (
          <div className="brs-empty"><CheckCircle2 /><div>No records</div></div>
        ) : (
          <table className="brs-table">
            <thead>
              <tr>{def.cols.map((c) => <th key={c.k} className={c.t === 'num' || c.t === 'int' ? 'num' : ''}>{c.h}</th>)}</tr>
            </thead>
            <tbody>
              {def.rows.map((r, ri) => (
                <tr key={ri}>
                  {def.cols.map((c) => { const [v, cls] = previewCell(r[c.k], c); return <td key={c.k} className={cls}>{v}</td>; })}
                </tr>
              ))}
              {def.totals && (
                <tr className="total">
                  {def.cols.map((c, i) => {
                    if (i === 0) return <td key={c.k}>Total</td>;
                    if (!c.total) return <td key={c.k} />;
                    const n = def.rows.reduce((s, r) => s + (Number(r[c.k]) || 0), 0);
                    return <td key={c.k} className={`num${n < -0.004 ? ' neg' : ''}`}>{formatINR(n)}</td>;
                  })}
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const BrsReconcilePage = () => {
  const { can } = useAuth();
  const [files, setFiles] = useState({ bank: null, sap: null });
  const [fileErrors, setFileErrors] = useState({ bank: '', sap: '' });

  const [prompts, setPrompts] = useState([]);
  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(LAST_PROMPT_KEY) || 'default-1');
  const [search, setSearch] = useState('');
  const [fltProject, setFltProject] = useState(ALL);
  const [fltBank, setFltBank] = useState(ALL);
  const [extra, setExtra] = useState('');

  const [engines, setEngines] = useState(null);
  const [provider, setProvider] = useState('claude');

  const [run, setRun] = useState(null);         // last polled status from the server
  const [elapsed, setElapsed] = useState(0);
  const [alert, setAlert] = useState(null);     // { kind: 'ok' | 'err', text }
  const [notice, setNotice] = useState('');
  const [model, setModel] = useState(null);
  const [tab, setTab] = useState(0);
  const runIdRef = useRef(null);
  const startedRef = useRef(0);
  const resultsRef = useRef(null);
  const filesRef = useRef(files);
  filesRef.current = files;

  const running = run?.status === 'running';
  const selected = prompts.find((p) => p.id === selectedId);

  const loadSetup = useCallback(async () => {
    try {
      const [p, e] = await Promise.all([api.get('/brs/prompts'), api.get('/brs/engines')]);
      setPrompts(p.data.prompts || []);
      setEngines(e.data);
      const list = e.data.engines;
      const preferred = e.data.defaultProvider;
      setProvider(list[preferred]?.configured ? preferred
        : (Object.keys(list).find((k) => list[k].configured) || preferred));
    } catch (err) {
      setAlert({ kind: 'err', text: errorMessage(err, 'Could not load the prompts and engines.') });
    }
  }, []);

  useEffect(() => { loadSetup(); }, [loadSetup]);

  // A run left behind by navigating away would hold the user's one run slot
  // for minutes; cancel it on the way out.
  useEffect(() => () => {
    if (runIdRef.current) api.delete(`/brs/runs/${runIdRef.current}`).catch(() => {});
  }, []);

  const choose = (id) => { setSelectedId(id); localStorage.setItem(LAST_PROMPT_KEY, id); };

  const loadFile = async (kind, file) => {
    setFileErrors((e) => ({ ...e, [kind]: '' }));
    try {
      const sheets = readWorkbook(await file.arrayBuffer());
      const next = { ...filesRef.current, [kind]: { name: file.name, sheets, ctrl: controlTotals(sheets, kind) } };
      setFiles(next);
      const best = bestPromptFor(prompts, next);
      if (best && best.id !== selectedId) {
        choose(best.id);
        setNotice(`Prompt “${best.name}” selected for these files.`);
      }
      setSearch(''); setFltProject(ALL); setFltBank(ALL);
    } catch (err) {
      setFiles((f) => ({ ...f, [kind]: null }));
      setFileErrors((e) => ({ ...e, [kind]: err.message }));
    }
  };

  // Poll the run while it is going.
  useEffect(() => {
    if (!running) return undefined;
    const tick = setInterval(() => setElapsed(Math.round((Date.now() - startedRef.current) / 1000)), 500);
    const poll = setInterval(async () => {
      try {
        const res = await api.get(`/brs/runs/${run.id}`);
        if (res.data.status !== 'running') runIdRef.current = null;
        setRun(res.data);
      } catch (err) {
        runIdRef.current = null;
        setRun((r) => ({ ...r, status: 'error', error: errorMessage(err, 'Lost track of the run.') }));
      }
    }, POLL_MS);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [running, run?.id]);

  // React to the run finishing.
  useEffect(() => {
    if (!run || run.status === 'running') return;
    if (run.status === 'done' && run.result) {
      const f = filesRef.current;
      const sapShort = f.sap.name.replace(/\.[^.]+$/, '').replace(/^sap[_\s-]*/i, '') || 'SAP';
      const m = buildModel(run.result, { sapShortName: sapShort, sapFileName: f.sap.name, bankFileName: f.bank.name });
      m.checks = validate(m, f.sap.ctrl, f.bank.ctrl);
      m.raw = run.result;
      setModel(m);
      setTab(0);
      const engineName = engines?.engines[run.provider]?.name || run.provider;
      const servedBy = run.provider === 'claude' && run.servedModel && run.servedModel !== run.model
        ? ` · served by fallback model ${run.servedModel}` : '';
      setAlert({
        kind: 'ok',
        text: `Done in ${run.elapsedSeconds}s with ${engineName} · ${(run.usage?.input || 0).toLocaleString()} input / ${(run.usage?.output || 0).toLocaleString()} output tokens${servedBy}.`,
      });
      setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } else if (run.status === 'error') {
      setAlert({ kind: 'err', text: run.error || 'The reconciliation failed.' });
    } else if (run.status === 'cancelled') {
      setAlert({ kind: 'err', text: 'Cancelled.' });
    }
  }, [run, engines]);

  const onRun = async () => {
    setAlert(null);
    setNotice('');
    const list = engines?.engines || {};
    if (!list.claude?.configured && !list.gemini?.configured) {
      setAlert({ kind: 'err', text: 'No AI engine is set up yet. An administrator needs to add a Claude or Gemini API key in AI Settings.' });
      return;
    }
    if (!files.bank || !files.sap) { setAlert({ kind: 'err', text: 'Upload both the bank statement and the SAP file.' }); return; }
    if (!selected) { setAlert({ kind: 'err', text: 'Select a reconciliation prompt.' }); return; }

    setModel(null);
    startedRef.current = Date.now();
    setElapsed(0);
    try {
      const res = await api.post('/brs/runs', {
        provider,
        promptId: selected.id,
        extraInstructions: extra,
        sapFileName: files.sap.name,
        sapText: sheetsToText(files.sap.sheets),
        bankFileName: files.bank.name,
        bankText: sheetsToText(files.bank.sheets),
      });
      runIdRef.current = res.data.id;
      setRun(res.data);
    } catch (err) {
      setAlert({ kind: 'err', text: errorMessage(err, 'Could not start the reconciliation.') });
    }
  };

  const onCancel = async () => {
    if (!run) return;
    try {
      const res = await api.delete(`/brs/runs/${run.id}`);
      runIdRef.current = null;
      setRun(res.data);
    } catch { /* the poll will report whatever happened */ }
  };

  const projects = useMemo(() => uniqueValues(prompts, 'project'), [prompts]);
  const banks = useMemo(() => uniqueValues(prompts, 'bank'), [prompts]);
  const visible = prompts.filter((p) => matchPrompt(p, search.trim().toLowerCase(), fltProject, fltBank));
  const defs = useMemo(() => (model ? sheetDefs(model) : []), [model]);
  const engineInfo = engines?.engines[provider];
  const stage = running ? run.stage : 0;
  const step1 = files.bank && files.sap;
  const t = model?.totals;
  const allOk = model && Math.abs(t.unexplained) < 0.01 && model.checks.every((c) => c.ok);

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <Sparkles />
          <span className="dash-file">BRS Reconciliation</span>
          <span className="badge">Bank ↔ SAP</span>
        </div>
      </header>

      <div className="dash-body brs-body">
        <p className="brs-intro">
          Upload the bank statement and the SAP extract, pick a prompt, and get the reconciliation report.
          The files are read in your browser; only their text goes to the AI engine, and nothing is stored.
        </p>

        {notice && (
          <div className="banner info">
            <Check /><span>{notice}</span>
            <button type="button" className="banner-dismiss" onClick={() => setNotice('')}>Dismiss</button>
          </div>
        )}

        {/* ---------------------------------------------------------- 1 */}
        <section className="card brs-card">
          <div className="brs-step-head">
            <div className={`brs-step-num${step1 ? ' done' : ''}`}>{step1 ? <Check /> : 1}</div>
            <div>
              <h2>Upload source files</h2>
              <p>.xls, .xlsx or .csv · Bank uses the “Deposit Amt” column, SAP uses the “Amount” column</p>
            </div>
          </div>
          <div className="brs-grid2">
            <DropZone kind="bank" file={files.bank} error={fileErrors.bank}
              onFile={(f) => loadFile('bank', f)} onClear={() => setFiles((x) => ({ ...x, bank: null }))} />
            <DropZone kind="sap" file={files.sap} error={fileErrors.sap}
              onFile={(f) => loadFile('sap', f)} onClear={() => setFiles((x) => ({ ...x, sap: null }))} />
          </div>
        </section>

        {/* ---------------------------------------------------------- 2 */}
        <section className="card brs-card">
          <div className="brs-step-head">
            <div className={`brs-step-num${selected ? ' done' : ''}`}>{selected ? <Check /> : 2}</div>
            <div>
              <h2>Choose a reconciliation prompt</h2>
              <p>
                The best match for your file names is pre-selected.{' '}
                {can('brs_prompts')
                  ? <>Manage prompts in the <Link to="/brs/prompts">Prompt Library</Link>.</>
                  : 'Prompts are managed by an administrator.'}
              </p>
            </div>
          </div>
          <div className="brs-filters">
            <div className="brs-search">
              <Search />
              <input type="text" placeholder="Search prompts…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <select value={fltProject} onChange={(e) => setFltProject(e.target.value)}>
              <option value={ALL}>All projects</option>
              {projects.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
            <select value={fltBank} onChange={(e) => setFltBank(e.target.value)}>
              <option value={ALL}>All banks</option>
              {banks.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </div>
          <div className="brs-pgrid">
            {visible.map((p) => (
              <button key={p.id} type="button" className={`brs-popt${p.id === selectedId ? ' sel' : ''}`} onClick={() => choose(p.id)}>
                <span className="brs-popt-check"><Check /></span>
                <span className="brs-popt-name">{p.name}</span>
                <span className="brs-popt-desc">{p.description}</span>
                <span className="brs-chips">
                  <span className="brs-chip blue">{p.project}</span>
                  <span className="brs-chip">{p.bank}</span>
                </span>
              </button>
            ))}
            {!visible.length && (
              <div className="brs-empty">
                No prompts match. Clear the filters{can('brs_prompts') ? ' or add one in the Prompt Library' : ''}.
              </div>
            )}
          </div>
          <details className="brs-reveal">
            <summary><FileText />{selected ? `View prompt text: ${selected.name}` : 'No prompt selected'}</summary>
            <pre className="brs-ptext">{selected?.text || ''}</pre>
          </details>
          <div className="brs-field">
            <label htmlFor="brs-extra">Additional instructions for this run <span className="muted">(optional)</span></label>
            <textarea
              id="brs-extra"
              className="brs-textarea"
              rows={2}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              placeholder="e.g. Treat cheque 108463 as deposited on 01-12-2026 · Narration format changed: UTR is now the 3rd token"
            />
          </div>
        </section>

        {/* ---------------------------------------------------------- 3 */}
        <section className="card brs-card">
          <div className="brs-step-head">
            <div className={`brs-step-num${model ? ' done' : ''}`}>{model ? <Check /> : 3}</div>
            <div>
              <h2>Run</h2>
              <p>Choose which AI engine to use. A typical month takes 1–3 minutes.</p>
            </div>
          </div>
          <div className="brs-run-bar">
            <div className="segmented brs-engine-seg">
              {engines && Object.entries(engines.engines).map(([key, e]) => (
                <button
                  key={key}
                  type="button"
                  className={provider === key ? 'active' : ''}
                  disabled={!e.configured || running}
                  title={e.configured ? '' : `No ${e.name} API key — ${can('ai_settings') ? 'add one in AI Settings' : 'ask an administrator to add one'}`}
                  onClick={() => setProvider(key)}
                >
                  <Sparkles />{e.name} <small>{e.configured ? e.modelLabel : 'no key'}</small>
                </button>
              ))}
            </div>
            <div className="brs-row">
              {running && <button type="button" className="btn btn-outline" onClick={onCancel}><Square />Cancel</button>}
              <button type="button" className="btn btn-primary brs-run-btn" onClick={onRun} disabled={running || !engines}>
                <Play />Run reconciliation
              </button>
            </div>
          </div>
          {engines && !engines.engines.claude.configured && !engines.engines.gemini.configured && (
            <div className="banner info brs-mt">
              <AlertTriangle />
              <span>
                No AI engine is set up yet.{' '}
                {can('ai_settings')
                  ? <>Add a Claude or Gemini API key in <Link to="/ai-settings">AI Settings</Link>.</>
                  : 'Ask an administrator to add a Claude or Gemini API key in AI Settings.'}
              </span>
            </div>
          )}

          {running && (
            <div className="brs-progress">
              <div className="brs-prog-head">
                <b>Reconciling with {engineInfo?.name} · {engineInfo?.modelLabel}</b>
                <span className="brs-timer mono">{fmtElapsed(elapsed)}</span>
              </div>
              <div className="brs-bar"><div /></div>
              <div className="brs-stages">
                {STAGES.map((s, i) => {
                  const label = i === 1 ? `Sending to ${engineInfo?.name}` : s;
                  const st = i < stage ? 'done' : i === stage ? 'active' : '';
                  return (
                    <div key={s} className={`brs-stage ${st}`}>
                      <div className="b">{i < stage ? <Check /> : i === stage ? <span className="brs-spin" /> : i + 1}</div>
                      {label}
                    </div>
                  );
                })}
              </div>
              <div className="muted brs-prog-detail">
                {stage >= 3 ? `Receiving report… ${run.chars.toLocaleString()} characters`
                  : stage === 2 ? `${engineInfo?.name} is matching transactions. This is usually the longest step.` : ''}
              </div>
            </div>
          )}
          {alert && (
            <div className={`banner ${alert.kind === 'ok' ? 'success' : 'error'} brs-mt`}>
              {alert.kind === 'ok' ? <Check /> : <AlertTriangle />}<span>{alert.text}</span>
            </div>
          )}
        </section>

        {/* ---------------------------------------------------------- results */}
        {model && (
          <div ref={resultsRef} className="brs-results">
            <div className="brs-hero">
              <div>
                <h2>{model.title}</h2>
                <div className="brs-hero-sub">{model.subtitle}</div>
                <div className={`brs-verdict ${allOk ? 'good' : 'warn'}`}>
                  {allOk
                    ? <><Check />Every difference is explained · overall difference ₹ {formatINR(t.overall)}</>
                    : <><AlertTriangle />Needs review · see the checks below</>}
                </div>
              </div>
              <button type="button" className="btn btn-success" onClick={() => downloadReconciliationWorkbook(model)}>
                <Download />Download Excel report
              </button>
            </div>

            <div className="brs-tiles">
              {[
                ['Matched, amounts agree', model.agree.length, `₹ ${formatINR(model.agree.reduce((s, m) => s + m.bank_deposit, 0))}`, 0, 'Agreed'],
                ['Matched, amounts differ', model.differ.length, `Net difference ₹ ${formatINR(t.diffSum)}`, model.differ.length],
                ['Only in SAP (File A)', model.onlyA.length, `₹ ${formatINR(t.onlyASum)}`, model.onlyA.length],
                ['Only in bank (File B)', model.onlyB.length, `₹ ${formatINR(t.onlyBSum)}`, model.onlyB.length],
              ].map(([label, count, amount, review, okText]) => (
                <div key={label} className="card brs-tile">
                  <div className="brs-tile-label">{label}</div>
                  <div className="brs-tile-value mono">{count}</div>
                  <div className="brs-tile-amount mono">{amount}</div>
                  <span className={`brs-chip ${review ? 'warn' : 'good'}`}>
                    {review ? <AlertTriangle /> : <Check />}{review ? 'Needs review' : (okText || 'None')}
                  </span>
                </div>
              ))}
            </div>

            <div className="brs-checks">
              {model.checks.map((c) => (
                <div key={c.text} className={`brs-check ${c.ok ? 'ok' : 'warn'}`}>
                  {c.ok ? <Check /> : <AlertTriangle />}<div>{c.text}</div>
                </div>
              ))}
            </div>

            <div className="brs-tabs">
              {defs.map((d, i) => (
                <button key={d.id} type="button" className={i === tab ? 'active' : ''} onClick={() => setTab(i)}>
                  {d.name}{!d.summary && <span className="n">{d.rows.length}</span>}
                </button>
              ))}
            </div>
            {defs[tab] && <SheetView def={defs[tab]} model={model} />}

            <details className="brs-reveal">
              <summary>Show raw JSON returned by the AI</summary>
              <pre className="brs-raw">{JSON.stringify(model.raw, null, 2)}</pre>
            </details>
          </div>
        )}
      </div>
    </>
  );
};

export default BrsReconcilePage;
