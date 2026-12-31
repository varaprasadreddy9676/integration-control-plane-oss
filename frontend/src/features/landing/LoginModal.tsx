import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAuth } from '../../app/auth-context';
import { demoLogin, getDemoLoginEnabled, getSsoConfig, getSsoStartUrl } from '../../services/auth-api';
import { verifyMfaLogin } from '../../services/api';
import { getMfaVerifyErrorInfo } from '../auth/mfa-helpers';
import { ProviderMark } from '../auth/ProviderMark';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
}

/** Sign-in popup for the public landing, so visitors stay on the page instead of jumping to /login. */
export function LoginModal({ open, onClose }: LoginModalProps) {
  const { login, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaLocked, setMfaLocked] = useState(false);
  const [mfaSetupNotice, setMfaSetupNotice] = useState(false);
  const [sso, setSso] = useState<{ providers: Array<{ id: string; type: 'google' | 'microsoft' | 'github' | 'oidc'; label: string }> }>({ providers: [] });
  const [demoEnabled, setDemoEnabled] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    getDemoLoginEnabled().then((enabled) => { if (active) setDemoEnabled(enabled); }).catch(() => { if (active) setDemoEnabled(false); });
    const returnFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    emailRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      active = false;
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      returnFocus?.focus();
    };
  }, [open, onClose]);

  const [ssoFailed, setSsoFailed] = useState(false);
  const loadSso = () => {
    setSsoFailed(false);
    getSsoConfig().then(setSso).catch(() => setSsoFailed(true));
  };
  useEffect(loadSso, []);
  const handleDemoLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      loginWithToken(await demoLogin());
      onClose();
      navigate('/dashboard', { replace: true });
    } catch (err: unknown) {
      setError((err as { message?: string })?.message || 'Demo sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  const startSso = (providerId: string) => {
    const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
    window.location.assign(getSsoStartUrl(providerId, redirect));
  };

  const resetMfa = (message: string | null = null) => {
    setMfaToken(null);
    setMfaCode('');
    setMfaLocked(false);
    setMfaSetupNotice(false);
    setPassword('');
    setError(message);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      const challenge = await login(email, password);
      if (challenge && 'mfaRequired' in challenge && challenge.mfaRequired) {
        setPassword('');
        setMfaToken(challenge.mfaToken);
        setMfaCode('');
        setMfaLocked(false);
        return;
      }
      if (challenge && 'mfaSetupRequired' in challenge && challenge.mfaSetupRequired) {
        setPassword('');
        setMfaToken(null);
        setMfaSetupNotice(true);
        return;
      }
      const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
      sessionStorage.removeItem('auth_redirect');
      onClose();
      navigate(redirect, { replace: true });
    } catch (err: unknown) {
      setError((err as { message?: string })?.message || 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = mfaCode.trim();
    if (!trimmed) {
      setError('Enter the 6-digit code or a backup code.');
      return;
    }
    if (!mfaToken) {
      resetMfa('Your sign-in timed out. Sign in again to continue.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const response = await verifyMfaLogin(mfaToken, trimmed);
      setMfaToken(null);
      setMfaCode('');
      loginWithToken(response);
      const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
      sessionStorage.removeItem('auth_redirect');
      onClose();
      navigate(redirect, { replace: true });
    } catch (err: unknown) {
      const info = getMfaVerifyErrorInfo(err);
      if (info.expired) {
        resetMfa(info.message);
        return;
      }
      if (info.locked) setMfaLocked(true);
      setError(info.message);
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="pl-login-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="pl-login" role="dialog" aria-modal="true" aria-labelledby="pl-login-title">
        <button type="button" className="pl-login-close" onClick={onClose} aria-label="Close sign-in">
          <X size={18} />
        </button>
        {mfaToken ? (
          <>
            <h2 id="pl-login-title">Two-step sign-in</h2>
            <p className="pl-login-lead">Enter the code from your authenticator app. Use a backup code if you do not have it.</p>
            {error && (
              <p className="pl-login-error" role="alert">
                {error}
              </p>
            )}
            <form onSubmit={handleMfaVerify}>
              <label htmlFor="pl-login-mfa-code">Verification code</label>
              <input
                id="pl-login-mfa-code"
                type="text"
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="123456"
                value={mfaCode}
                disabled={loading || mfaLocked}
                onChange={(event) => {
                  setMfaCode(event.target.value);
                  setError(null);
                }}
              />
              <button type="submit" className="pl-primary pl-login-submit" disabled={loading || mfaLocked}>
                {loading ? 'Checking…' : 'Verify'}
              </button>
              <button type="button" className="pl-secondary pl-login-submit" onClick={() => resetMfa()}>
                Back to sign in
              </button>
            </form>
          </>
        ) : mfaSetupNotice ? (
          <>
            <h2 id="pl-login-title">Set up two-step sign-in</h2>
            <p className="pl-login-lead">Your account requires two-step sign-in. Open the sign-in page to set it up.</p>
            <button
              type="button"
              className="pl-primary pl-login-submit"
              onClick={() => {
                resetMfa();
                onClose();
                navigate('/login');
              }}
            >
              Open sign-in page
            </button>
          </>
        ) : (
        <>
        <h2 id="pl-login-title">Sign in</h2>
        <p className="pl-login-lead">Open the console for your organization.</p>
        {demoEnabled && (
          <div className="pl-demo-access">
            <button type="button" className="pl-primary pl-login-submit" disabled={loading} onClick={handleDemoLogin}>
              {loading ? 'Opening demo…' : 'Explore the demo'}
            </button>
            <p>Read-only, sample data. No sign-up.</p>
            <div className="pl-login-divider"><span>or sign in</span></div>
          </div>
        )}
        {error && (
          <p className="pl-login-error" role="alert">
            {error}
          </p>
        )}
        <form onSubmit={handleSubmit}>
          <label htmlFor="pl-login-email">Email</label>
          <input
            id="pl-login-email"
            ref={emailRef}
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@company.com"
            autoComplete="username"
          />
          <label htmlFor="pl-login-password">Password</label>
          <span className="pl-login-password">
            <input
              id="pl-login-password"
              type={showPassword ? 'text' : 'password'}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
            <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </span>
          <button type="submit" className={`${demoEnabled ? 'pl-secondary' : 'pl-primary'} pl-login-submit`} disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {ssoFailed && (
          <p role="status">
            Other ways to sign in did not load. <button type="button" onClick={loadSso}>Try again</button>
          </p>
        )}
        {sso.providers.length > 0 && (
          <div className="pl-login-sso">
            <div className="pl-login-sso-divider"><span>or</span></div>
            {sso.providers.map((provider) => <button key={provider.id} type="button" className="pl-secondary pl-login-sso-button" onClick={() => startSso(provider.id)}>
              <ProviderMark type={provider.type} />{' '}
              Continue with {provider.label.replace(/^Continue with\s+/i, '')}
            </button>)}
          </div>
        )}
        </>
        )}
      </section>
    </div>,
    document.body
  );
}
