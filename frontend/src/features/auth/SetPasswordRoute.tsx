import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useBranding } from '../../app/branding-provider';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { APIError, setPasswordWithToken } from '../../services/api';
import { withBasePath } from '../../utils/base-path';
import './login.css';

export const PASSWORD_RULE_TEXT =
  '12 to 128 characters, with an uppercase letter, a lowercase letter, a number and a symbol.';

const DEFAULT_INVALID_MESSAGE = 'This link is not valid or has expired.';
const DEFAULT_SUCCESS_MESSAGE = 'Password set. You can sign in now.';

export function extractTokenFromHash(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return '';
  return new URLSearchParams(raw).get('token')?.trim() ?? '';
}

export function SetPasswordRoute() {
  const { branding } = useBranding();
  const location = useLocation();
  const navigate = useNavigate();

  const [token] = useState<string>(() =>
    extractTokenFromHash(location.hash || window.location.hash)
  );
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linkInvalidMessage, setLinkInvalidMessage] = useState<string | null>(() =>
    token ? null : DEFAULT_INVALID_MESSAGE
  );
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loginHref = withBasePath('/login', import.meta.env.BASE_URL);
  const forgotHref = withBasePath('/forgot-password', import.meta.env.BASE_URL);

  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, []);

  const handleSubmit = async () => {
    if (!password) {
      setError('Enter a new password.');
      return;
    }
    if (password !== repeat) {
      setError('The two passwords are not the same. Type the new password again.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const response = await setPasswordWithToken(token, password);
      setSuccessMessage(response?.message || DEFAULT_SUCCESS_MESSAGE);
    } catch (err) {
      const apiError = err instanceof APIError ? err : null;
      const code = apiError?.code ?? (err as { code?: string })?.code;
      const message = (err as Error)?.message;
      if (code === 'LINK_INVALID') {
        setLinkInvalidMessage(message || DEFAULT_INVALID_MESSAGE);
      } else {
        setError(message || 'Could not set your password. Try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-root login-root--single">
      <div className="login-panel">
        <section className="login-content" aria-labelledby="set-password-title">
          <div className="login-logo">
            <span className="login-logo-mark" aria-hidden="true">
              <GatewayIcon name="ThunderboltOutlined" />
            </span>
            <span className="login-logo-name">{branding.productName}</span>
          </div>

          <header className="login-heading">
            <Heading id="set-password-title" level={1} className="login-title">
              Set your password
            </Heading>
            {!successMessage && !linkInvalidMessage && (
              <Text className="login-description">Choose a password for your account.</Text>
            )}
          </header>

          {successMessage ? (
            <div className="login-feedback">
              <Banner status="success" title={successMessage} />
              <Link
                href={loginHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigate('/login');
                }}
              >
                Sign in
              </Link>
            </div>
          ) : linkInvalidMessage ? (
            <div className="login-feedback">
              <Banner status="error" role="alert" title={linkInvalidMessage} />
              <Link
                href={forgotHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigate('/forgot-password');
                }}
              >
                Ask for a new link
              </Link>
            </div>
          ) : (
            <form
              className="login-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit();
              }}
            >
              {error && <Banner status="error" role="alert" title={error} />}
              <TextInput
                label="New password"
                type="password"
                autoComplete="new-password"
                description={PASSWORD_RULE_TEXT}
                startIcon={<GatewayIcon name="LockOutlined" aria-hidden="true" />}
                value={password}
                onChange={(value) => {
                  setPassword(value);
                  setError(null);
                }}
              />
              <TextInput
                label="New password again"
                type="password"
                autoComplete="new-password"
                startIcon={<GatewayIcon name="LockOutlined" aria-hidden="true" />}
                value={repeat}
                onChange={(value) => {
                  setRepeat(value);
                  setError(null);
                }}
              />
              <Button
                label="Set password"
                type="submit"
                variant="primary"
                isLoading={loading}
                width="100%"
                className="login-submit"
              />
            </form>
          )}

          {!successMessage && (
            <div className="login-back-row">
              <Link
                href={loginHref}
                onClick={(event) => {
                  event.preventDefault();
                  navigate('/login');
                }}
              >
                Back to sign in
              </Link>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
