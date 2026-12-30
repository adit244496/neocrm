import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import Sidebar from './components/Sidebar';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DataProvider } from './context/DataContext';
import { ThemeProvider } from './context/ThemeContext';
import AgeingPage from './pages/AgeingPage';
import AiSettingsPage from './pages/AiSettingsPage';
import BrsPromptsPage from './pages/BrsPromptsPage';
import BrsReconcilePage from './pages/BrsReconcilePage';
import DashboardPage from './pages/DashboardPage';
import DatasetsPage from './pages/DatasetsPage';
import LoginPage from './pages/LoginPage';
import RolesPage from './pages/RolesPage';
import SetPasswordPage from './pages/SetPasswordPage';
import UserManagementPage from './pages/UserManagementPage';
import { PAGES } from './lib/pages';
import './App.css';

/*
 * Route guard + app shell, mirroring asset-management-it/frontend/src/App.jsx:
 * redirect unauthenticated traffic to /login, redirect the wrong role away
 * from an admin-only route, and hang the signed-in views off a single layout
 * route so the sidebar renders once rather than per page.
 */

function ProtectedLayout() {
  const { isAuthenticated, mustChangePassword } = useAuth();
  if (!isAuthenticated) return <Navigate to="/login" replace />;

  // An account created by an admin is still on the shared starting
  // password. The backend refuses every endpoint until it is replaced, so
  // showing the app would be showing a shell that 403s on every request --
  // this replaces it outright rather than wrapping it.
  if (mustChangePassword) return <SetPasswordPage />;

  return (
    <div className="app-shell">
      <Sidebar />
      <main className="main-content">
        <Outlet />
      </main>
    </div>
  );
}

/** A page the user's role must include. Defensive only -- the nav item is
 *  hidden too, and the backend 403s the API behind it regardless. */
function PageRoute({ page, children }) {
  const { can } = useAuth();
  if (!can(page)) return <Navigate to="/" replace />;
  return children;
}

function AdminRoute({ children }) {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <Navigate to="/" replace />;
  return children;
}

/** "/" is the Dashboard for roles that have it; anyone else lands on the
 *  first page their role allows, or a plain explanation if it allows none. */
function Home() {
  const { can, isAdmin } = useAuth();
  if (can('dashboard')) return <DashboardPage />;
  const first = PAGES.find((p) => can(p.key));
  if (first) return <Navigate to={first.path} replace />;
  if (isAdmin) return <Navigate to="/roles" replace />;
  return (
    <div className="dash-empty">
      <div className="empty-state">
        <div className="empty-icon"><ShieldOff /></div>
        <h2>No pages assigned yet</h2>
        <p>Your role doesn&rsquo;t include any pages. Ask an administrator to give your account a role with access.</p>
      </div>
    </div>
  );
}

function AppRoutes() {
  const { isAuthenticated, bootstrapping } = useAuth();

  // Until the stored token has been validated against GET /auth/me we don't
  // know which way to route, so don't flash the login screen at someone who
  // is in fact still signed in.
  if (bootstrapping) {
    return <div className="app-boot">Loading the sales console&hellip;</div>;
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={!isAuthenticated ? <LoginPage /> : <Navigate to="/" replace />}
      />
      <Route element={<ProtectedLayout />}>
        {/* Each page is shown only to roles that include it (lib/pages.js,
            backend/app/permissions.py). Roles is Administrator-only. */}
        <Route path="/" element={<Home />} />
        <Route path="/ageing" element={<PageRoute page="ageing"><AgeingPage /></PageRoute>} />
        <Route path="/brs" element={<PageRoute page="brs"><BrsReconcilePage /></PageRoute>} />
        <Route path="/datasets" element={<PageRoute page="datasets"><DatasetsPage /></PageRoute>} />
        <Route path="/users" element={<PageRoute page="users"><UserManagementPage /></PageRoute>} />
        <Route path="/brs/prompts" element={<PageRoute page="brs_prompts"><BrsPromptsPage /></PageRoute>} />
        <Route path="/ai-settings" element={<PageRoute page="ai_settings"><AiSettingsPage /></PageRoute>} />
        <Route path="/roles" element={<AdminRoute><RolesPage /></AdminRoute>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <DataProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </DataProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
