import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, Database, FolderOpen, RefreshCw, RotateCcw, Save, Trash2,
} from 'lucide-react';
import api, { errorMessage } from '../api';
import { useData } from '../context/DataContext';
import './DatasetsPage.css';

/*
 * Admin view of what the backend has ingested from the data folder: which
 * file became which table, how it was decoded, when it was last read, and
 * anything that went wrong.
 *
 * It exists because the ingestion is automatic. When a dashboard looks
 * wrong the question is always "what did the server actually read?", and
 * without this the answer is only in the server log.
 */
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN') : '—');

const DatasetsPage = () => {
  const { folder, refresh, refreshing, reload } = useData();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState(null);
  // The data folder setting (GET/PUT /api/settings/data-folder, admin-only on
  // the server -- this page is also behind AdminRoute).
  const [folderInfo, setFolderInfo] = useState(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [savingFolder, setSavingFolder] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // includeInactive: an admin needs to SEE the files that have gone
      // missing -- that is the state this page exists to explain.
      const res = await api.get('/datasets', { params: { includeInactive: 1 } });
      setRows(res.data.datasets || []);
      setError('');
    } catch (err) {
      setError(errorMessage(err, 'Could not load the dataset registry.'));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadFolder = useCallback(async () => {
    try {
      const res = await api.get('/settings/data-folder');
      setFolderInfo(res.data);
      setFolderDraft(res.data.path || '');
    } catch (err) {
      setError(errorMessage(err, 'Could not load the data folder setting.'));
    }
  }, []);

  useEffect(() => { load(); loadFolder(); }, [load, loadFolder]);

  const onRefresh = async () => {
    setError('');
    try {
      const res = await refresh();
      setSummary(res);
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Refresh failed.'));
    }
  };

  // Saving a new folder refreshes straight away: otherwise the dashboard
  // keeps showing the old folder's data under the new folder's name.
  const saveFolder = async (path) => {
    setError('');
    setSummary(null);
    setSavingFolder(true);
    try {
      const res = await api.put('/settings/data-folder', { path });
      setFolderInfo(res.data);
      setFolderDraft(res.data.path || '');
    } catch (err) {
      setError(errorMessage(err, 'Could not save the data folder.'));
      setSavingFolder(false);
      return;
    }
    setSavingFolder(false);
    await onRefresh();
  };

  const onPurge = async (dataset) => {
    setError('');
    try {
      await api.delete(`/datasets/${dataset.id}`);
      await load();
      await reload();
    } catch (err) {
      setError(errorMessage(err, 'Could not remove that dataset.'));
    }
  };

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <Database />
          <span className="dash-file">Data Sources</span>
          <span className="badge">{rows.length} registered</span>
        </div>
        <div className="dash-actions">
          <button type="button" className="btn btn-primary" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? 'spinning' : ''} />
            {refreshing ? 'Refreshing…' : 'Refresh from folder'}
          </button>
        </div>
      </header>

      <div className="dash-body">
        <div className="banner info">
          <span>
            The backend reads every <code>*.CSV</code> directly inside <code>{folder}</code>. A file it has
            never seen gets its own table built from that file&rsquo;s own header row; an unchanged file is
            skipped by content hash; a changed header rebuilds the table.
          </span>
        </div>

        <section className="card ds-folder-card">
          <form
            className="ds-folder-form"
            onSubmit={(e) => { e.preventDefault(); saveFolder(folderDraft.trim()); }}
          >
            <label htmlFor="ds-folder"><FolderOpen />Data folder</label>
            <div className="ds-folder-row">
              <input
                id="ds-folder"
                type="text"
                className="mono"
                value={folderDraft}
                onChange={(e) => setFolderDraft(e.target.value)}
                placeholder={String.raw`e.g. E:\SAP TABLEAU\NEO_SALES_MIS  or  \\server\share\folder`}
                spellCheck={false}
                disabled={!folderInfo || savingFolder || refreshing}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  !folderInfo || savingFolder || refreshing
                  || !folderDraft.trim() || folderDraft.trim() === folderInfo.path
                }
              >
                <Save />{savingFolder ? 'Saving…' : 'Save & refresh'}
              </button>
              {folderInfo?.source === 'settings' && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => saveFolder('')}
                  disabled={savingFolder || refreshing}
                  title={`Go back to the backend/.env default: ${folderInfo.envDefault}`}
                >
                  <RotateCcw />Use .env default
                </button>
              )}
            </div>
            {folderInfo && (
              <p className="ds-folder-meta">
                {folderInfo.source === 'settings'
                  ? `Set by ${folderInfo.updatedBy || 'an admin'} on ${when(folderInfo.updatedAt)}.`
                  : 'Using the default from backend/.env.'}
                {' '}
                {folderInfo.exists
                  ? <span className="ds-status ok">reachable</span>
                  : <span className="ds-status error">not reachable</span>}
                {' '}The path is read by the <strong>server</strong>, so it must be reachable from the machine
                running the backend. Only admins can see or change this.
              </p>
            )}
          </form>
        </section>

        {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}

        {summary && (
          <div className="banner success">
            <span>
              {summary.filesFound} file(s) found.{' '}
              {summary.results.map((r) => `${r.fileName}: ${r.status}`).join(' • ') || 'Nothing to do.'}
            </span>
            <button type="button" className="banner-dismiss" onClick={() => setSummary(null)}>Dismiss</button>
          </div>
        )}

        <section className="card ds-table-card">
          <div className="ds-scroll">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Table</th>
                  <th>Kind</th>
                  <th className="num">Rows</th>
                  <th className="num">Cols</th>
                  <th>Encoding</th>
                  <th>Delimiter</th>
                  <th>Last ingested</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {loading && <tr><td colSpan={10} className="ds-none">Loading&hellip;</td></tr>}
                {!loading && rows.length === 0 && (
                  <tr><td colSpan={10} className="ds-none">Nothing ingested yet. Press “Refresh from folder”.</td></tr>
                )}
                {rows.map((d) => (
                  <tr key={d.id} className={d.isActive ? '' : 'inactive'}>
                    <td title={d.fileName}>{d.fileName}</td>
                    <td className="mono">{d.tableName}</td>
                    <td>{d.kind === 'master' ? <span className="badge">master</span> : 'data'}</td>
                    <td className="num mono">{d.rowCount.toLocaleString('en-IN')}</td>
                    <td className="num mono">{d.columns.length}</td>
                    <td className="mono">{d.encoding || '—'}</td>
                    <td>{d.delimiter || '—'}</td>
                    <td>{when(d.lastIngestedAt)}</td>
                    <td>
                      {d.lastError
                        ? <span className="ds-status error" title={d.lastError}>error</span>
                        : (d.isActive
                          ? <span className="ds-status ok">in folder</span>
                          : <span className="ds-status gone">missing</span>)}
                    </td>
                    <td className="ds-actions">
                      {!d.isActive && (
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => onPurge(d)}
                          title="Forget this dataset and drop its table"
                        >
                          <Trash2 />Purge
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="ds-foot">
            A file that disappears from the folder is marked <strong>missing</strong> and hidden from the
            dashboard, but its table is kept — a file absent for one refresh is far more often a sync in
            progress than a decision to delete data. Purge drops it for good.
          </p>
        </section>
      </div>
    </>
  );
};

export default DatasetsPage;
