import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAuth } from '../../app/auth-context';
import { getSsoConfig, getSsoStartUrl } from '../../services/auth-api';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
}

/** Sign-in popup for the public landing, so visitors stay on the page instead of jumping to /login. */
export function LoginModal({ open, onClose }: LoginModalProps) {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sso, setSso] = useState<{ enabled: boolean; label: string }>({ enabled: false, label: 'SSO' });
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const returnFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    emailRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      returnFocus?.focus();
    };
  }, [open, onClose]);

  useEffect(() => {
    getSsoConfig().then(setSso);
  }, []);

  if (!open) return null;

  const startSso = () => {
    const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
    window.location.assign(getSsoStartUrl(redirect));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      await login(email, password);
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

  return createPortal(
    <div className="pl-login-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="pl-login" role="dialog" aria-modal="true" aria-labelledby="pl-login-title">
        <button type="button" className="pl-login-close" onClick={onClose} aria-label="Close sign-in">
          <X size={18} />
        </button>
        <h2 id="pl-login-title">Sign in</h2>
        <p className="pl-login-lead">Open the console for your organization.</p>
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
          <button type="submit" className="pl-primary pl-login-submit" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {sso.enabled && (
          <div className="pl-login-sso">
            <div className="pl-login-sso-divider"><span>or</span></div>
            <button type="button" className="pl-secondary pl-login-sso-button" onClick={startSso}>
              Continue with {sso.label}
            </button>
          </div>
        )}
      </section>
    </div>,
    document.body
  );
}
