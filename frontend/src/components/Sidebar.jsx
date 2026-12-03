import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  GitBranch,
  FolderTree,
  Boxes,
  CheckSquare,
  MessageSquare,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  LogOut,
  ExternalLink,
  History,
  Compass,
  Route as RouteIcon,
} from 'lucide-react';
import { NAV } from '../utils/navLabels';
import repoFoxLogo from '../assets/repofox-logo.png';
import './Sidebar.css';

/**
 * Reusable RepoFox Sidebar with collapsed and mobile overlay modes.
 * Features clean graphite surface, restrained dark-orange active tint,
 * and Lucide icons with consistent 18px stroke weight.
 */
export default function Sidebar({
  activeRepo,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onLogoutRequest,
}) {
  const navigate = useNavigate();
  const activeRepoId = activeRepo?.id;
  const collapseLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';

  // With no repository yet, each link opens its own "connect a repository first" page (so only the clicked item is highlighted).
  const repoLink = (section) => (activeRepoId ? `/${section}/${activeRepoId}` : `/${section}`);

  const navItems = [
    { to: '/dashboard', label: NAV.home, icon: <LayoutDashboard size={18} strokeWidth={1.8} /> },
    { to: '/connect', label: NAV.connect, icon: <GitBranch size={18} strokeWidth={1.8} /> },
    { to: repoLink('repository'), label: NAV.overview, icon: <Compass size={18} strokeWidth={1.8} /> },
    { to: repoLink('explorer'), label: NAV.explore, icon: <FolderTree size={18} strokeWidth={1.8} /> },
    { to: repoLink('feature-explorer'), label: NAV.featureExplorer, icon: <RouteIcon size={18} strokeWidth={1.8} /> },
    { to: repoLink('dependencies'), label: NAV.deps, icon: <Boxes size={18} strokeWidth={1.8} /> },
    { to: repoLink('qa'), label: NAV.ask, icon: <MessageSquare size={18} strokeWidth={1.8} /> },
    { to: repoLink('onboarding'), label: NAV.tasks, icon: <CheckSquare size={18} strokeWidth={1.8} /> },
    { to: repoLink('history'), label: NAV.history, icon: <History size={18} strokeWidth={1.8} /> },
    { to: '/settings', label: NAV.settings, icon: <Settings size={18} strokeWidth={1.8} /> },
  ];

  const handleNavClick = () => {
    if (mobileOpen) {
      onCloseMobile();
    }
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="cv-sidebar-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`cv-sidebar ${collapsed ? 'cv-sidebar--collapsed' : ''} ${mobileOpen ? 'cv-sidebar--mobile-open' : ''}`}
        aria-label="Application Navigation"
      >
        <div className="cv-sidebar__brand-box">
          <button
            type="button"
            className="cv-sidebar__brand-btn"
            onClick={() => { navigate('/dashboard'); handleNavClick(); }}
            aria-label="RepoFox — Home"
            title="RepoFox — Home"
          >
            <div className="cv-sidebar__logo-icon" aria-hidden="true">
              <img src={repoFoxLogo} alt="" className="cv-sidebar__logo-img" />
            </div>
            <div className="cv-sidebar__brand-text">
              <span className="cv-sidebar__brand-title">RepoFox</span>
              <span className="cv-sidebar__brand-tag">Understand. Explore. Onboard.</span>
            </div>
          </button>
          <button
            type="button"
            className="cv-sidebar__collapse-btn"
            onClick={onToggleCollapse}
            aria-label={collapseLabel}
            aria-expanded={!collapsed}
            title={collapseLabel}
          >
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="cv-sidebar__close-btn"
            onClick={onCloseMobile}
            aria-label="Close navigation"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <nav className="cv-sidebar__nav">
          <span className="cv-sidebar__section-title">Navigation</span>
          {navItems.map((item) => (
            <NavLink
              key={item.label}
              to={item.to}
              onClick={handleNavClick}
              className={({ isActive }) =>
                `cv-sidebar__link ${isActive ? 'cv-sidebar__link--active' : ''}`
              }
              title={collapsed ? item.label : undefined}
              aria-label={item.label}
            >
              <span className="cv-sidebar__icon" aria-hidden="true">{item.icon}</span>
              <span className="cv-sidebar__label">{item.label}</span>
            </NavLink>
          ))}
        </nav>

        {activeRepo && (
          <div className="cv-sidebar__repo-shortcut">
            <div className="cv-sidebar__shortcut-card">
              <span className="cv-sidebar__shortcut-badge">ACTIVE REPO</span>
              <p className="cv-sidebar__shortcut-name" title={`${activeRepo.owner}/${activeRepo.name}`}>
                {activeRepo.name}
              </p>
              <button
                type="button"
                className="cv-sidebar__shortcut-btn"
                onClick={() => { navigate(`/repository/${activeRepoId}`); handleNavClick(); }}
              >
                <span>View Details</span>
                <ExternalLink size={12} strokeWidth={1.8} />
              </button>
            </div>
          </div>
        )}

        <div className="cv-sidebar__footer">
          <button
            type="button"
            className="cv-sidebar__link cv-sidebar__logout-btn"
            onClick={() => { onLogoutRequest(); handleNavClick(); }}
            aria-label="Log Out"
            title={collapsed ? 'Log Out' : undefined}
          >
            <span className="cv-sidebar__icon" aria-hidden="true">
              <LogOut size={18} strokeWidth={1.8} />
            </span>
            <span className="cv-sidebar__label">Log Out</span>
          </button>
        </div>
      </aside>
    </>
  );
}
