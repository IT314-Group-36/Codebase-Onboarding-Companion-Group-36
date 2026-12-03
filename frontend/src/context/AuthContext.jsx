import { useState, useEffect, useCallback } from 'react';
import { AuthContext } from './AuthContextBase';
import { BACKEND_WAKE_EVENT, loginWithGitHub, logout as apiLogout, getUserProfile, waitForBackendReady } from '../services/api';
import ErrorState from '../components/ErrorState';
import LoadingState from '../components/LoadingState';
import StandaloneState from '../components/StandaloneState';
import { showToast } from '../utils/toast';

async function readSession(signal) {
  try {
    const { user } = await getUserProfile(signal);
    return user;
  } catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
}

/**
 * Session state. The session itself lives in an HttpOnly cookie set by the backend;
 * this context only asks GET /auth/me who is signed in.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [startup, setStartup] = useState('checking');
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [waking, setWaking] = useState(false);
  const loading = startup !== 'ready';

  const refresh = useCallback(async () => {
    const currentUser = await readSession(AbortSignal.timeout(10_000));
    setUser(currentUser);
    return currentUser;
  }, []);

  // A responsive session endpoint is the fast path. A slow or failed request
  // enters startup feedback without treating an outage as a signed-out session.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const notice = setTimeout(() => setStartup('waking'), 1200);

    async function initialize() {
      try {
        let currentUser;
        try {
          currentUser = await readSession(AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
        } catch {
          if (signal.aborted) return;
          clearTimeout(notice);
          setStartup('waking');
          await waitForBackendReady(signal);
          currentUser = await readSession(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
        }
        if (!signal.aborted) {
          setUser(currentUser);
          setStartup('ready');
        }
      } catch {
        if (!signal.aborted) setStartup('unavailable');
      } finally {
        clearTimeout(notice);
      }
    }

    initialize();
    return () => {
      clearTimeout(notice);
      controller.abort();
    };
  }, [startupAttempt]);

  // Any API call that comes back 401 means the session is gone
  useEffect(() => {
    const onExpired = () => setUser(null);
    const onBackendWake = (event) => setWaking(event.detail);
    window.addEventListener('auth:expired', onExpired);
    window.addEventListener(BACKEND_WAKE_EVENT, onBackendWake);
    return () => {
      window.removeEventListener('auth:expired', onExpired);
      window.removeEventListener(BACKEND_WAKE_EVENT, onBackendWake);
    };
  }, []);

  const login = useCallback(() => {
    loginWithGitHub(); // full-page redirect to GitHub
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } catch {
      // Clear client state even if the request failed
    }
    setUser(null);
    showToast('Signed out.', 'info');
  }, []);

  if (startup === 'waking') {
    return <StandaloneState><LoadingState message="Starting the backend… This can take up to a minute." /></StandaloneState>;
  }

  if (startup === 'unavailable') {
    return (
      <StandaloneState>
        <ErrorState
          title="Couldn’t connect to the backend"
          message="The server did not respond in time. Try connecting again."
          onAction={() => {
            setStartup('waking');
            setStartupAttempt((attempt) => attempt + 1);
          }}
        />
      </StandaloneState>
    );
  }

  return (
    <AuthContext.Provider
      value={{ user, loading, isAuthenticated: Boolean(user), login, logout, refresh }}
    >
      {children}
      {waking && (
        <div className="cv-backend-wake-notice" role="status">
          Starting the backend… Your request will continue when it’s ready.
        </div>
      )}
    </AuthContext.Provider>
  );
}
