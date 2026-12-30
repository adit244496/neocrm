import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, Check, Lock, Pencil, Plus, ShieldCheck, Trash2, Users, X,
} from 'lucide-react';
import api, { errorMessage } from '../api';
import { pageIcon } from '../lib/pages';
import './RolesPage.css';

/*
 * Roles (Administrator only): a role is a named set of sidebar pages. Users
 * holding it see only those pages, and the backend refuses the API behind
 * every other page (backend/app/permissions.py).
 *
 * The page list, labels and sections come from GET /api/roles so this screen
 * can never offer a page the server doesn't know about.
 */

const SECTIONS = ['Dashboard', 'Tools', 'Administration'];
const BLANK = { id: null, name: '', description: '', permissions: [] };

function RoleEditor({ initial, pages, onSave, onCancel }) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const chosen = new Set(draft.permissions);

  const toggle = (key) => setDraft((d) => ({
    ...d,
    permissions: chosen.has(key) ? d.permissions.filter((k) => k !== key) : [...d.permissions, key],
  }));
  const setSection = (section, on) => {
    const keys = pages.filter((p) => p.section === section).map((p) => p.key);
    setDraft((d) => ({
      ...d,
      permissions: on ? [...new Set([...d.permissions, ...keys])] : d.permissions.filter((k) => !keys.includes(k)),
    }));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!draft.name.trim()) { setError('Give the role a name.'); return; }
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the role.'));
      setSaving(false);
    }
  };

  return (
    <form className="card roles-editor" onSubmit={submit}>
      <div className="roles-editor-head">
        <h2>{draft.id ? `Edit “${initial.name}”` : 'New role'}</h2>
        <button type="button" className="btn-icon" title="Close" onClick={onCancel}><X /></button>
      </div>

      <div className="roles-fields">
        <div>
          <label htmlFor="role-name">Name</label>
          <input id="role-name" type="text" value={draft.name} autoFocus
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder="e.g. Accounts Executive" />
        </div>
        <div>
          <label htmlFor="role-desc">Description <span className="muted">(optional)</span></label>
          <input id="role-desc" type="text" value={draft.description}
            onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} placeholder="Who this role is for" />
        </div>
      </div>

      <div className="roles-sections">
        {SECTIONS.map((section) => {
          const items = pages.filter((p) => p.section === section);
          if (!items.length) return null;
          const all = items.every((p) => chosen.has(p.key));
          return (
            <fieldset key={section} className="roles-section">
              <legend>
                <span>{section}</span>
                <button type="button" className="roles-link" onClick={() => setSection(section, !all)}>
                  {all ? 'Clear' : 'Select all'}
                </button>
              </legend>
              {items.map((p) => {
                const Icon = pageIcon(p.key);
                return (
                  <label key={p.key} className={`roles-check${chosen.has(p.key) ? ' on' : ''}`}>
                    <input type="checkbox" checked={chosen.has(p.key)} onChange={() => toggle(p.key)} />
                    <span className="roles-check-box">{chosen.has(p.key) && <Check />}</span>
                    {Icon && <Icon className="roles-check-icon" />}
                    <span className="roles-check-text">
                      <b>{p.label}</b>
                      <small>{p.description}</small>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          );
        })}
      </div>

      <p className="roles-note">
        <Lock /> The <b>Roles</b> page itself is not grantable: whoever can edit roles could give themselves
        anything, so it stays with Administrators. Anyone with the Dashboard can save their own layout; an Administrator&rsquo;s Save sets the default everyone starts from.
      </p>
      {!draft.permissions.length && (
        <div className="banner info"><AlertTriangle /><span>With no pages ticked, users with this role can sign in but see nothing.</span></div>
      )}
      {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}
      <div className="roles-actions">
        <button type="button" className="btn btn-outline" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={saving}><Check />{saving ? 'Saving…' : 'Save role'}</button>
      </div>
    </form>
  );
}

const RolesPage = () => {
  const [pages, setPages] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/roles');
      setPages(res.data.pages || []);
      setRoles(res.data.roles || []);
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err, 'Could not load the roles.') });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const labels = useMemo(() => Object.fromEntries(pages.map((p) => [p.key, p.label])), [pages]);

  const save = async (draft) => {
    const body = { name: draft.name, description: draft.description, permissions: draft.permissions };
    if (draft.id) await api.put(`/roles/${draft.id}`, body);
    else await api.post('/roles', body);
    setEditing(null);
    await load();
    setMessage({ kind: 'success', text: `Role “${draft.name.trim()}” saved. Users with it see the change the next time their window regains focus.` });
  };

  const remove = async (role) => {
    // eslint-disable-next-line no-alert
    if (!window.confirm(`Delete the role “${role.name}”?`)) return;
    try {
      await api.delete(`/roles/${role.id}`);
      await load();
      setMessage({ kind: 'success', text: `Role “${role.name}” deleted.` });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err, 'Could not delete that role.') });
    }
  };

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <ShieldCheck />
          <span className="dash-file">Roles</span>
          <span className="badge">{roles.length} roles</span>
        </div>
        <div className="dash-actions">
          <button type="button" className="btn btn-primary" onClick={() => setEditing({ ...BLANK })} disabled={Boolean(editing)}>
            <Plus />New role
          </button>
        </div>
      </header>

      <div className="dash-body roles-body">
        <p className="roles-intro">
          A role is a set of sidebar pages. Tick the pages a role may open; users with that role see only those
          pages, and the server refuses everything behind the others. Give people a role
          in <Link to="/users">User Management</Link>.
        </p>

        {message && (
          <div className={`banner ${message.kind}`}>
            {message.kind === 'error' ? <AlertTriangle /> : <Check />}<span>{message.text}</span>
            <button type="button" className="banner-dismiss" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}

        {editing && (
          <RoleEditor
            key={editing.id || 'new'}
            initial={editing}
            pages={pages}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        )}

        <div className="roles-list">
          {loading && <div className="card roles-empty">Loading&hellip;</div>}
          {roles.map((role) => (
            <div key={role.id} className={`card roles-card${role.isSystem ? ' system' : ''}`}>
              <div className="roles-card-head">
                <h3>{role.name}</h3>
                {role.isSystem && <span className="badge">Built in</span>}
                <span className="roles-count" title="Users with this role"><Users />{role.userCount}</span>
              </div>
              {role.description && <p className="roles-desc">{role.description}</p>}
              <div className="roles-chips">
                {role.isSystem
                  ? <span className="roles-chip all">Every page, including Roles</span>
                  : role.permissions.length
                    ? role.permissions.map((k) => <span key={k} className="roles-chip">{labels[k] || k}</span>)
                    : <span className="roles-chip none">No pages</span>}
              </div>
              {!role.isSystem && (
                <div className="roles-card-actions">
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => setEditing({ id: role.id, name: role.name, description: role.description, permissions: role.permissions })}
                  >
                    <Pencil />Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => remove(role)}
                    disabled={role.userCount > 0}
                    title={role.userCount ? 'Give its users another role first' : 'Delete role'}
                  >
                    <Trash2 />Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  );
};

export default RolesPage;
