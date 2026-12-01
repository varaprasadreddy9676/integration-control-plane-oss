import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { useAuth } from '../../app/auth-context';

export function LoginSsoRoute() {
  const { loginWithSsoCode } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [error, setError] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = searchParams.get('code');
    if (!code) {
      setError(true);
      return;
    }
    window.history.replaceState(window.history.state, '', window.location.pathname);

    const requestedRedirect = searchParams.get('redirect') || sessionStorage.getItem('auth_redirect') || '/dashboard';
    const redirect = requestedRedirect.startsWith('/') && !requestedRedirect.startsWith('//') ? requestedRedirect : '/dashboard';
    loginWithSsoCode(code)
      .then(() => {
        sessionStorage.removeItem('auth_redirect');
        navigate(redirect, { replace: true });
      })
      .catch(() => setError(true));
  }, [loginWithSsoCode, navigate, searchParams]);

  return (
    <main className="login-root">
      <div className="login-panel">
        <section className="login-content" aria-labelledby="sso-login-title">
          <Heading id="sso-login-title" level={1} className="login-title">
            {error ? 'Sign-in could not be completed' : 'Signing you in'}
          </Heading>
          <Text className="login-description">
            {error ? 'The sign-in code may have expired or already been used. Please try again.' : 'Please wait while we finish signing you in.'}
          </Text>
          {error && <Link to="/login" className="login-sso-back">Return to sign in</Link>}
        </section>
      </div>
    </main>
  );
}
