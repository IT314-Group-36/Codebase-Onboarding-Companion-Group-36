import { useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { Sparkles, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/useAuth';
import CosmicBackground from '../components/CosmicBackground';
import LoadingState from '../components/LoadingState';
import StandaloneState from '../components/StandaloneState';
import '../components/Button.css';
import './LoginPage.css';

/**
 * /auth/callback: GitHub sent the browser to the backend, which created the session and redirected here.
 * We only report the result: an `error` query parameter means sign-in failed; otherwise we wait for
 * GET /auth/me (done by AuthProvider) and continue to the dashboard.
 */
export default function AuthCallbackPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, loading } = useAuth();
  const error = searchParams.get('error');
  const errorDescription = searchParams.get('error_description');

  let status = 'processing'; // 'processing' | 'success' | 'error'
  let errorMsg = '';
  if (error) {
    status = 'error';
    errorMsg = errorDescription || 'GitHub sign-in failed. Please try again.';
  } else if (!loading) {
    if (user) {
      status = 'success';
    } else {
      status = 'error';
      errorMsg = 'Sign-in did not complete. Please try again.';
    }
  }

  useEffect(() => {
    if (status !== 'success') return undefined;
    const timer = setTimeout(() => navigate('/dashboard', { replace: true }), 600);
    return () => clearTimeout(timer);
  }, [status, navigate]);

  return (
    <StandaloneState>
      <CosmicBackground intensity="full" />
      <div className="cv-auth-box cv-auth-callback">
        <div className="cv-auth-callback__label"><Sparkles size={16} aria-hidden="true" /> GitHub Sign-in</div>
        {status === 'processing' && (
          <>
            <h1 className="cv-auth-box__title">Signing you in</h1>
            <LoadingState message="Finishing sign-in with GitHub..." />
          </>
        )}
        {status === 'success' && (
          <div role="status">
            <CheckCircle2 size={36} className="cv-auth-success-icon" aria-hidden="true" />
            <h1 className="cv-auth-box__title">Signed in</h1>
            <p>Redirecting to your dashboard...</p>
          </div>
        )}
        {status === 'error' && (
          <>
            <div role="alert">
              <AlertCircle size={36} className="cv-auth-callback__error-icon" aria-hidden="true" />
              <h1 className="cv-auth-box__title">Sign-in Failed</h1>
              <p>{errorMsg}</p>
            </div>
            <Link className="cv-btn cv-btn--primary cv-btn--md" to="/">Return to Sign In</Link>
          </>
        )}
      </div>
    </StandaloneState>
  );
}
