import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Lock, Trash2, UserPlus, Users } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import './UserManagementPage.css';

const BLANK = { username: '', fullName: '', role: '', password: '' };

/*
 * Roles come from GET /api/roles, each marked `assignable` -- whether this
 * user may give it to someone. An Administrator may assign anything; anyone
 * else holding User Management only roles within their own pages, and may
 * only manage accounts whose role is within their pages. The backend
 * enforces both (api/users.py); this screen just doesn't offer the rest.
 */

const UserManagementPage = () => {
  const { user: me, isAdmin } = useAuth();
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [draft, setDraft] = useState(BLANK);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, rolesRes] = await Promise.all([api.get('/users'), api.get('/roles')]);
      setUsers(res.data || []);
      setRoles(rolesRes.data.roles || []);
      setError('');
    } catch (err) {
      setError(errorMessage(err, 'Could not load users.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const assignable = useMemo(() => roles.filter((r) => r.assignable), [roles]);
  const canManage = (u) => roles.find((r) => r.id === u.role)?.assignable ?? isAdmin;
  // Default the create form to Viewer when allowed, else the first role we may give.
  const defaultRole = (assignable.find((r) => r.id === 'user') || assignable[0])?.id || '';
  const draftRole = draft.role || defaultRole;

  const create = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const res = await api.post('/users', { ...draft, role: draftRole });
      setDraft(BLANK);
      await load();
      setNotice(res.data.defaultPassword
        ? `Created ${res.data.username}. Starting password: ${res.data.defaultPassword} — they must change it on first sign-in.`
        : `Created ${res.data.username}.`);
    } catch (err) {
      setError(errorMessage(err, 'Could not create that user.'));
    }
  };

  const patch = async (u, changes) => {
    setError('');
    try {
      await api.patch(`/users/${u.id}`, changes);
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Could not update that user.'));
    }
  };

  const remove = async (u) => {
    setError('');
    try {
      await api.delete(`/users/${u.id}`);
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Could not delete that user.'));
    }
  };

  return (
    <>
      <header className="dash-topbar">
        <div className="dash-breadcrumb">
          <Users />
          <span className="dash-file">User Management</span>
          <span className="badge">{users.length} accounts</span>
        </div>
      </header>

      <div className="dash-body">
        {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}
        {notice && (
          <div className="banner success">
            <span>{notice}</span>
            <button type="button" className="banner-dismiss" onClick={() => setNotice('')}>Dismiss</button>
          </div>
        )}

        <section className="card um-create">
          <h2>Add a user</h2>
          <form onSubmit={create}>
            <div className="um-field">
              <label htmlFor="u-name">Username</label>
              <input id="u-name" type="text" value={draft.username} required
                onChange={(e) => setDraft((d) => ({ ...d, username: e.target.value }))} />
            </div>
            <div className="um-field">
              <label htmlFor="u-full">Full name</label>
              <input id="u-full" type="text" value={draft.fullName}
                onChange={(e) => setDraft((d) => ({ ...d, fullName: e.target.value }))} />
            </div>
            <div className="um-field">
              <label htmlFor="u-role">Role</label>
              <select id="u-role" value={draftRole}
                onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))}>
                {assignable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}{r.isSystem ? ' — every page' : ` — ${r.permissions.length} page${r.permissions.length === 1 ? '' : 's'}`}
                  </option>
                ))}
              </select>
            </div>
            <div className="um-field">
              <label htmlFor="u-pass">Password (optional)</label>
              <input id="u-pass" type="text" value={draft.password} placeholder="Leave blank for the shared starting password"
                onChange={(e) => setDraft((d) => ({ ...d, password: e.target.value }))} />
            </div>
            <button type="submit" className="btn btn-primary" disabled={!draftRole}><UserPlus />Create user</button>
          </form>
        </section>

        <section className="card um-table-card">
          <div className="um-scroll">
            <table>
              <thead>
                <tr>
                  <th>Username</th><th>Full name</th><th>Role</th><th>Active</th><th>Password</th><th />
                </tr>
              </thead>
              <tbody>
                {loading && <tr><td colSpan={6} className="um-none">Loading&hellip;</td></tr>}
                {users.map((u) => {
                  const self = u.id === me?.id;
                  const manageable = self || canManage(u);
                  return (
                    <tr key={u.id}>
                      <td className="mono">
                        {u.username}
                        {u.id === me?.id && <span className="badge um-you">you</span>}
                        {u.mustChangePassword && <span className="um-flag">must change password</span>}
                      </td>
                      <td>{u.fullName || '—'}</td>
                      <td>
                        {self || !manageable ? (
                          <span className="um-role-fixed" title={self ? 'You cannot change your own role' : 'This account has more access than you'}>
                            {!self && <Lock />}{u.roleName}
                          </span>
                        ) : (
                          <select value={u.role} onChange={(e) => patch(u, { role: e.target.value })}>
                            {!assignable.some((r) => r.id === u.role) && <option value={u.role}>{u.roleName}</option>}
                            {assignable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                          </select>
                        )}
                      </td>
                      <td>
                        <label className="um-toggle">
                          <input
                            type="checkbox"
                            checked={u.isActive}
                            disabled={self || !manageable}
                            onChange={(e) => patch(u, { isActive: e.target.checked })}
                          />
                          <span>{u.isActive ? 'Active' : 'Disabled'}</span>
                        </label>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-outline"
                          disabled={!manageable}
                          onClick={() => {
                            const next = window.prompt(`New password for ${u.username}:`);
                            if (next) patch(u, { password: next });
                          }}
                        >
                          Reset
                        </button>
                      </td>
                      <td>
                        {!self && manageable && (
                          <button type="button" className="btn btn-danger" onClick={() => remove(u)}>
                            <Trash2 />Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="um-foot">
            You cannot change your own role, deactivate yourself, or delete your own account — and the
            backend refuses any change that would leave no active Administrator, so the app cannot be locked shut.
            {!isAdmin && ' Accounts whose role has pages you don’t have are locked, and you can only assign roles within your own pages.'}
            {isAdmin && <> Roles and the pages they open are set on the <Link to="/roles">Roles</Link> page.</>}
          </p>
        </section>
      </div>
    </>
  );
};

export default UserManagementPage;
