import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, { TOKEN_KEY } from '../api';

/*
 * Session state, per docs/API_CONTRACT.md section 4.
 *  - The JWT lives in localStorage so a signed-in user stays signed in
 *    across reloads and restarts until the token expires.
 *  - On mount, any stored token is validated against GET /auth/me: a token
 *    can be present but stale.
 *  - can(page) answers "does my role include this sidebar page?" (keys in
 *    lib/pages.js), and isAdmin "am I the built-in Administrator?" (Roles
 *    page, saving the shared layout). Both only hide things -- the backend
 *    enforces every rule independently.
 *  - The role is re-read from GET /auth/me whenever the window regains
 *    focus, so a role an admin just edited applies without signing out.
 */

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  // Only "bootstrapping" if there IS a stored token to validate -- with no
  // token we already know the answer and can route straight to the login
  // screen without a second render.
  const [bootstrapping, setBootstrapping] = useState(() => {
    try { return Boolean(localStorage.getItem(TOKEN_KEY)); } catch { return false; }
  });

  useEffect(() => {
    let cancelled = false;
    let token = null;
    try { token = localStorage.getItem(TOKEN_KEY); } catch { token = null; }
    if (!token) return undefined;

    api.get('/auth/me')
      .then((res) => { if (!cancelled) setUser(res.data); })
      .catch(() => {
        try { localStorage.removeItem(TOKEN_KEY); } catch { /* non-fatal */ }
        if (!cancelled) setUser(null);
      })
      .finally(() => { if (!cancelled) setBootstrapping(false); });

    return () => { cancelled = true; };
  }, []);

  // Pick up role changes made while this tab was in the background.
  useEffect(() => {
    if (!user) return undefined;
    const onFocus = () => {
      api.get('/auth/me').then((res) => setUser(res.data)).catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [user]);

  // api.js fires this after clearing the token on a dead session, so an
  // expired session drops back to the login screen without a page reload.
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('neo:unauthorized', onUnauthorized);
    return () => window.removeEventListener('neo:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (username, password) => {
    const res = await api.post('/auth/login', { username, password });
    const { accessToken, user: loggedIn } = res.data;
    try { localStorage.setItem(TOKEN_KEY, accessToken); } catch { /* non-fatal */ }
    setUser(loggedIn);
    return loggedIn;
  }, []);

  const logout = useCallback(() => {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* non-fatal */ }
    setUser(null);
  }, []);

  const changePassword = useCallback(async (currentPassword, newPassword) => {
    const res = await api.patch('/auth/me/password', { currentPassword, newPassword });
    // Having just replaced the shared starting password, the restriction is
    // lifted -- reflected here so the app opens up without a second sign-in.
    setUser((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
    return res.data;
  }, []);

  const value = useMemo(() => {
    const isAdmin = Boolean(user?.isAdmin);
    const permissions = user?.permissions || [];
    return {
      user,
      bootstrapping,
      isAuthenticated: Boolean(user),
      isAdmin,
      permissions,
      can: (page) => isAdmin || permissions.includes(page),
      mustChangePassword: Boolean(user?.mustChangePassword),
      login,
      logout,
      changePassword,
    };
  }, [user, bootstrapping, login, logout, changePassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside an AuthProvider');
  return ctx;
}
