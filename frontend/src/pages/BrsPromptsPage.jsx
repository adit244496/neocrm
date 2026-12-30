import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle, BookOpen, Check, Copy, Download, Lock, Pencil, Play, Plus, RotateCcw, Search, Trash2, Upload,
} from 'lucide-react';
import api, { errorMessage } from '../api';
import { ALL, LAST_PROMPT_KEY, downloadBlob, matchPrompt, uniqueValues } from '../lib/brs';
import './BrsPages.css';

/*
 * The BRS Prompt Library (Administration): project- and bank-specific
 * matching rules, added on top of the fixed core instructions. One shared
 * library behind every user's reconciliations (it was per-browser
 * localStorage in the single-file tool), so only admins manage it -- the
 * route is behind AdminRoute and the backend 403s every change from anyone
 * else. Users still read it on the Reconcile page to pick a prompt.
 */

const EMPTY = { name: '', project: '', bank: '', description: '', text: '' };

function PromptEditor({ initial, projects, banks, onSave, onClose }) {
  const [draft, setDraft] = useState({ ...EMPTY, ...initial });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const nameRef = useRef(null);
  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  useEffect(() => {
    nameRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.text.trim()) { setError('Name and prompt text are required.'); return; }
    setSaving(true);
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the prompt.'));
      setSaving(false);
    }
  };

  return (
    <div className="brs-modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="brs-modal card" onSubmit={submit}>
        <h2>{initial?.id ? 'Edit prompt' : 'New prompt'}</h2>
        <div className="brs-field">
          <label htmlFor="pe-name">Name</label>
          <input id="pe-name" ref={nameRef} type="text" value={draft.name} onChange={set('name')} />
        </div>
        <div className="brs-grid2">
          <div className="brs-field">
            <label htmlFor="pe-project">Project <span className="muted">(or “All projects”)</span></label>
            <input id="pe-project" type="text" list="pe-projects" value={draft.project} onChange={set('project')} />
          </div>
          <div className="brs-field">
            <label htmlFor="pe-bank">Bank <span className="muted">(or “Any bank”)</span></label>
            <input id="pe-bank" type="text" list="pe-banks" value={draft.bank} onChange={set('bank')} />
          </div>
        </div>
        <datalist id="pe-projects">{projects.map((v) => <option key={v} value={v} />)}</datalist>
        <datalist id="pe-banks">{banks.map((v) => <option key={v} value={v} />)}</datalist>
        <div className="brs-field">
          <label htmlFor="pe-desc">Short description: when to use it</label>
          <input id="pe-desc" type="text" value={draft.description} onChange={set('description')} />
        </div>
        <div className="brs-field">
          <label htmlFor="pe-text">Prompt: matching rules for the AI</label>
          <textarea id="pe-text" className="brs-textarea" rows={16} value={draft.text} onChange={set('text')} />
        </div>
        {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}
        <div className="brs-row brs-modal-actions">
          <button type="button" className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}><Check />{saving ? 'Saving…' : 'Save prompt'}</button>
        </div>
      </form>
    </div>
  );
}

const BrsPromptsPage = () => {
  const navigate = useNavigate();
  const [prompts, setPrompts] = useState([]);
  const [corePrompt, setCorePrompt] = useState('');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [project, setProject] = useState(ALL);
  const [bank, setBank] = useState(ALL);
  const [editing, setEditing] = useState(null);   // null = closed; {} = new; prompt = edit/duplicate
  const [message, setMessage] = useState(null);   // { kind: 'success' | 'error', text }
  const importRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([api.get('/brs/prompts'), api.get('/brs/core-prompt')]);
      setPrompts(p.data.prompts || []);
      setCorePrompt(c.data.text || '');
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err, 'Could not load the prompt library.') });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const projects = useMemo(() => uniqueValues(prompts, 'project'), [prompts]);
  const banks = useMemo(() => uniqueValues(prompts, 'bank'), [prompts]);
  const visible = prompts.filter((p) => matchPrompt(p, search.trim().toLowerCase(), project, bank));

  const ok = (text) => setMessage({ kind: 'success', text });
  const fail = (err, fallback) => setMessage({ kind: 'error', text: errorMessage(err, fallback) });

  const save = async (draft) => {
    if (editing?.id) await api.put(`/brs/prompts/${editing.id}`, draft);
    else await api.post('/brs/prompts', draft);
    setEditing(null);
    await load();
    ok('Prompt saved.');
  };

  const remove = async (p) => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Delete prompt “${p.name}” for everyone?`)) return;
    try {
      await api.delete(`/brs/prompts/${p.id}`);
      await load();
      ok('Prompt deleted.');
    } catch (err) { fail(err, 'Could not delete the prompt.'); }
  };

  const use = (p) => {
    localStorage.setItem(LAST_PROMPT_KEY, p.id);
    navigate('/brs');
  };

  const exportAll = () => {
    const data = prompts.map(({ id, name, project: pj, bank: bk, description, text, isDefault }) => (
      { id, name, project: pj, bank: bk, description, text, isDefault }));
    downloadBlob(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      `brs-prompts-${new Date().toISOString().slice(0, 10)}.json`,
    );
  };

  const importFile = async (file) => {
    try {
      const arr = JSON.parse(await file.text());
      const res = await api.post('/brs/prompts/import', arr);
      setPrompts(res.data.prompts || []);
      ok(`Imported: ${res.data.added} added, ${res.data.updated} updated${res.data.skipped ? `, ${res.data.skipped} skipped (missing name or text)` : ''}.`);
    } catch (err) {
      fail(err instanceof SyntaxError ? { message: 'That file is not valid JSON.' } : err, 'Import failed.');
    }
  };

  const restore = async () => {
    // eslint-disable-next-line no-alert
    if (!window.confirm('Restore the 5 starter prompts? Other prompts are kept; edits to the starter prompts are overwritten for everyone.')) return;
    try {
      const res = await api.post('/brs/prompts/restore-defaults');
      setPrompts(res.data.prompts || []);
      ok('Starter prompts restored.');
    } catch (err) { fail(err, 'Could not restore the starter prompts.'); }
  };

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <BookOpen />
          <span className="dash-file">BRS Prompt Library</span>
          <span className="badge">{prompts.length} prompts</span>
        </div>
        <div className="dash-actions">
          <button type="button" className="btn btn-outline" onClick={() => importRef.current?.click()}><Upload />Import</button>
          <button type="button" className="btn btn-outline" onClick={exportAll} disabled={!prompts.length}><Download />Export</button>
          <button type="button" className="btn btn-outline" onClick={restore}><RotateCcw />Restore starters</button>
          <button type="button" className="btn btn-primary" onClick={() => setEditing({})}><Plus />New prompt</button>
          <input
            ref={importRef}
            type="file"
            accept=".json"
            hidden
            onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); }}
          />
        </div>
      </header>

      <div className="dash-body brs-body">
        <p className="brs-intro">
          Project- and bank-specific matching rules used by every user&rsquo;s reconciliations. They&rsquo;re added
          on top of the fixed core instructions, so a prompt only needs the matching logic. Users can pick
          from these on the Reconcile page; only administrators can change them.
        </p>

        {message && (
          <div className={`banner ${message.kind}`}>
            {message.kind === 'error' ? <AlertTriangle /> : <Check />}<span>{message.text}</span>
            <button type="button" className="banner-dismiss" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}

        <div className="brs-filters">
          <div className="brs-search">
            <Search />
            <input type="text" placeholder="Search by name, project, bank or text…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value={ALL}>All projects</option>
            {projects.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={bank} onChange={(e) => setBank(e.target.value)}>
            <option value={ALL}>All banks</option>
            {banks.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>

        <div className="brs-plist">
          {loading && <div className="card brs-empty">Loading&hellip;</div>}
          {!loading && !visible.length && <div className="card brs-empty">No prompts found.</div>}
          {visible.map((p) => (
            <div key={p.id} className="card brs-pcard">
              <div className="brs-chips">
                <span className="brs-chip blue">{p.project}</span>
                <span className="brs-chip">{p.bank}</span>
                {p.isDefault && <span className="brs-chip warn">Starter</span>}
              </div>
              <h3>{p.name}</h3>
              <p>{p.description}</p>
              {p.updatedBy && p.updatedBy !== 'system' && (
                <div className="brs-pcard-meta">Last edited by {p.updatedBy}</div>
              )}
              <div className="brs-row">
                <button type="button" className="btn btn-primary brs-btn-sm" onClick={() => use(p)}><Play />Use</button>
                <button type="button" className="btn btn-outline brs-btn-sm" onClick={() => setEditing(p)}><Pencil />Edit</button>
                <button
                  type="button"
                  className="btn btn-outline brs-btn-sm"
                  onClick={() => setEditing({ ...p, id: null, name: `${p.name} (copy)` })}
                >
                  <Copy />Duplicate
                </button>
                <button type="button" className="btn btn-danger brs-btn-sm" title="Delete prompt" onClick={() => remove(p)}>
                  <Trash2 />
                </button>
              </div>
            </div>
          ))}
        </div>

        <details className="brs-reveal card">
          <summary><Lock />Core instructions sent with every prompt (read-only)</summary>
          <pre className="brs-ptext brs-ptext-full">{corePrompt}</pre>
        </details>
      </div>

      {editing && (
        <PromptEditor
          initial={editing}
          projects={projects}
          banks={banks}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
};

export default BrsPromptsPage;
