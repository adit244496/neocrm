import { BarChart3, FileSpreadsheet, LogOut } from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useTheme } from '../context/ThemeContext';
import { PAGES, ROLES_PAGE } from '../lib/pages';
import BrightnessControl from './BrightnessControl';
import './Sidebar.css';

/*
 * The left rail: the datasets currently in the data folder, then the tools
 * and administration pages -- each shown only if the user's role includes it
 * (lib/pages.js) -- then the theme slider and who you are signed in as.
 *
 * The dataset list is data, not navigation -- clicking one changes what the
 * dashboard shows rather than changing route -- so those are buttons and
 * the tools below them are NavLinks. Keeping both in one rail matches the
 * prototype, where the file list and the ageing tool sat together.
 */
// The Dashboard is the dataset list above, not a link, so only these two
// sections are built from the page list.
const SECTIONS = ['Tools', 'Administration'];

const Sidebar = () => {
  const { datasets, activeId, selectDataset, loadingList } = useData();
  const { user, isAdmin, can, logout } = useAuth();
  const { shade } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const onDashboard = location.pathname === '/';

  const openDataset = (id) => {
    selectDataset(id);
    if (!onDashboard) navigate('/');
  };

  return (
    <aside className="app-sidebar">
      <div className="sidebar-header">
        <div className="brand-logo"><BarChart3 /></div>
        <div className="brand-info">
          <div className="brand-title">NEO CRM</div>
          <span className="brand-tagline">Customer Care Application</span>
        </div>
      </div>

      <div className="sidebar-content">
        {can('dashboard') && (
          <div className="sidebar-section">
            <div className="sidebar-section-title">
              <span>Datasets in Folder</span>
              <span className="badge">{datasets.length} {datasets.length === 1 ? 'file' : 'files'}</span>
            </div>

            <div className="nav-list">
              {loadingList && <div className="nav-empty">Loading&hellip;</div>}
              {!loadingList && datasets.length === 0 && (
                <div className="nav-empty">
                  No CSV reports found in the data folder.
                </div>
              )}
              {datasets.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`nav-item${onDashboard && d.id === activeId ? ' active' : ''}`}
                  title={`${d.fileName} — ${d.rowCount.toLocaleString('en-IN')} rows`}
                  onClick={() => openDataset(d.id)}
                >
                  <FileSpreadsheet />
                  <span className="nav-item-name">{d.displayName}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {SECTIONS.map((section) => {
          const items = PAGES.filter((p) => p.section === section && can(p.key));
          const extra = section === 'Administration' && isAdmin ? [ROLES_PAGE] : [];
          if (!items.length && !extra.length) return null;
          return (
            <div className="sidebar-section" key={section}>
              <div className="sidebar-section-title"><span>{section}</span></div>
              <div className="nav-list">
                {[...items, ...extra].map(({ path, label, icon: Icon }) => (
                  // `end` so "BRS Reconciliation" is not also lit on /brs/prompts.
                  <NavLink key={path} to={path} end className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
                    <Icon />
                    <span className="nav-item-name">{label}</span>
                  </NavLink>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <BrightnessControl />

      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="sidebar-user-name">{user?.fullName || user?.username}</div>
          <div className="sidebar-user-role">
            <span>{user?.roleName || (isAdmin ? 'Administrator' : 'No role')}</span>
            {shade === 'extra-dark' && <span className="eco-pill" title="OLED Energy Saving Dark Mode Active">Eco Dark</span>}
          </div>
        </div>
        <button type="button" className="btn-icon" onClick={logout} title="Sign out">
          <LogOut />
        </button>
      </div>
    </aside>
  );
};

export default Sidebar;
