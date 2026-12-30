import { useState } from 'react';
import { AlertTriangle, KeyRound } from 'lucide-react';
import { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import './LoginPage.css';

/*
 * Shown instead of the app to an account still on the shared starting
 * password. The backend refuses every other endpoint until it is replaced
 * (api/auth.py), so this is not a screen that can be skipped -- it replaces
 * the app rather than wrapping it.
 */
const SetPasswordPage = () => {
  const { user, changePassword, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword !== confirm) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await changePassword(currentPassword, newPassword);
    } catch (err) {
      setError(errorMessage(err, 'Could not change the password.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card card" onSubmit={onSubmit}>
        <div className="login-brand">
          <div className="brand-logo"><KeyRound /></div>
          <div>
            <h1>Set your password</h1>
            <p>Signed in as {user?.username} — choose a password of your own to continue.</p>
          </div>
        </div>

        {error && <div className="banner error"><AlertTriangle /><span>{error}</span></div>}

        <div className="login-field">
          <label htmlFor="cur">Current (shared) password</label>
          <input id="cur" type="password" value={currentPassword} autoComplete="current-password"
            onChange={(e) => setCurrentPassword(e.target.value)} required />
        </div>
        <div className="login-field">
          <label htmlFor="new">New password</label>
          <input id="new" type="password" value={newPassword} autoComplete="new-password"
            onChange={(e) => setNewPassword(e.target.value)} required />
        </div>
        <div className="login-field">
          <label htmlFor="conf">Confirm new password</label>
          <input id="conf" type="password" value={confirm} autoComplete="new-password"
            onChange={(e) => setConfirm(e.target.value)} required />
        </div>

        <button type="submit" className="btn btn-primary login-submit" disabled={busy}>
          {busy ? 'Saving…' : 'Set password and continue'}
        </button>
        <button type="button" className="btn btn-outline" onClick={logout}>Sign out</button>
      </form>
    </div>
  );
};

export default SetPasswordPage;
