import { Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation, useMatch, useNavigate } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import LoadingState from '../components/LoadingState';
import Topbar from '../components/Topbar';
import CosmicBackground from '../components/CosmicBackground';
import ConfirmDialog from '../components/ConfirmDialog';
import { ToastContainer } from '../components/Toast';
import { useAuth } from '../context/useAuth';
import { getRepositories } from '../services/api';
import './AppLayout.css';

/**
 * Standard Application Shell Layout with cosmic ambient background,
 * responsive sidebar, dynamic topbar, and logout modal.
 */
export default function AppLayout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isQA = useMatch('/qa/:repoId');
  const isExplorer = useMatch('/explorer/:repoId');
  const workspaceClass = isQA ? ' cv-app-shell--qa' : isExplorer ? ' cv-app-shell--explorer' : '';
  const { logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [repoList, setRepoList] = useState({ pathname: null, repositories: [] });
  const repos = repoList.repositories;
  const reposLoading = repoList.pathname !== pathname;

  useEffect(() => {
    let alive = true;
    getRepositories()
      .then((res) => { if (alive) setRepoList({ pathname, repositories: res.repositories || [] }); })
      .catch(() => { if (alive) setRepoList({ pathname, repositories: [] }); });
    return () => { alive = false; };
  }, [pathname]);

  const urlRepoId = pathname.match(
    /\/(?:repository|explorer|feature-explorer|dependencies|onboarding|qa|history)\/([^/?]+)/,
  )?.[1];
  let lastRepoId = null;
  try {
    lastRepoId = localStorage.getItem('codeverse_last_repo_id');
  } catch {
    // Navigation still works when browser storage is unavailable.
  }
  const byId = (id) => repos.find((repo) => String(repo.id) === String(id));
  const firstReadyRepo = repos.find((repo) => repo.rawStatus === 'ready');
  const activeRepo = byId(urlRepoId) || byId(lastRepoId) || firstReadyRepo || repos[0];
  const activeRepoId = activeRepo?.id;
  const explorerRepo = activeRepo?.rawStatus === 'ready' ? activeRepo : firstReadyRepo;
  const explorerPath = explorerRepo ? `/explorer/${explorerRepo.id}` : '/explorer';

  useEffect(() => {
    if (!activeRepoId) return;
    try {
      localStorage.setItem('codeverse_last_repo_id', String(activeRepoId));
    } catch {
      // The repository is still available in the current session.
    }
  }, [activeRepoId]);

  const handleConfirmLogout = async () => {
    setLoggingOut(true);
    await logout();
    setLoggingOut(false);
    setLogoutModalOpen(false);
    navigate('/');
  };

  return (
    <div className={`cv-app-shell${workspaceClass}${collapsed ? ' cv-app-shell--collapsed' : ''}`}>
      <CosmicBackground intensity="medium" />

      <Sidebar
        activeRepo={activeRepo}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed(!collapsed)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onLogoutRequest={() => setLogoutModalOpen(true)}
      />

      <div className="cv-app-shell__body">
        <Topbar
          onToggleMobileMenu={() => setMobileOpen(!mobileOpen)}
          onLogoutRequest={() => setLogoutModalOpen(true)}
        />
        <main className="cv-app-shell__content">
          <Suspense fallback={<LoadingState message="Loading…" fullPage />}>
            <Outlet context={{ explorerPath, reposLoading }} />
          </Suspense>
        </main>
      </div>

      <ConfirmDialog
        open={logoutModalOpen}
        title="Sign Out"
        message="Sign out of RepoFox? You can sign back in with GitHub at any time."
        confirmLabel="Log Out"
        variant="danger"
        loading={loggingOut}
        onConfirm={handleConfirmLogout}
        onCancel={() => setLogoutModalOpen(false)}
      />

      <ToastContainer />
    </div>
  );
}
