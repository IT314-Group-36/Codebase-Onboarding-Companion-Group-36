import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import Topbar from '../components/Topbar';
import CosmicBackground from '../components/CosmicBackground';
import ConfirmDialog from '../components/ConfirmDialog';
import { ToastContainer } from '../components/Toast';
import { useAuth } from '../context/useAuth';
import './AppLayout.css';

/**
 * Standard Application Shell Layout with cosmic ambient background,
 * responsive sidebar, dynamic topbar, and logout modal.
 */
export default function AppLayout() {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [colorMode, setColorMode] = useState(() => localStorage.getItem('codeverse_color_mode') || 'dark');

  useEffect(() => {
    document.documentElement.dataset.colorMode = colorMode;
    localStorage.setItem('codeverse_color_mode', colorMode);
  }, [colorMode]);

  const handleConfirmLogout = async () => {
    setLoggingOut(true);
    await logout();
    setLoggingOut(false);
    setLogoutModalOpen(false);
    navigate('/');
  };

  return (
    <div className={`cv-app-shell ${collapsed ? 'cv-app-shell--collapsed' : ''}`}>
      <CosmicBackground intensity="medium" />

      <Sidebar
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
          colorMode={colorMode}
          onToggleColorMode={() => setColorMode((mode) => mode === 'dark' ? 'light' : 'dark')}
        />
        <main className="cv-app-shell__content">
          <Outlet />
        </main>
      </div>

      <ConfirmDialog
        open={logoutModalOpen}
        title="Sign Out"
        message="Sign out of Codeverse? You can sign back in with GitHub at any time."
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
