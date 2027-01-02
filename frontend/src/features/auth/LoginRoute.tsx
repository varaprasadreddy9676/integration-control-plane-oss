import { useCallback, useEffect, useState } from 'react';
import { useBranding } from '../../app/branding-provider';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Link } from '@astryxdesign/core/Link';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../app/auth-context';
import { landingPath } from '../../app/landing';
import { getAuthUser } from '../../utils/auth-storage';
import { demoLogin, getDemoLoginEnabled, getSsoConfig, getSsoStartUrl } from '../../services/auth-api';
import { getPasswordEmailsEnabled, type MfaEnableResponse, skipMfaSetup, verifyMfaLogin } from '../../services/api';
import { withBasePath } from '../../utils/base-path';

import { resolveApiBase } from '../../utils/api-base';
import { MfaSetupPanel } from './MfaSetupPanel';
import { getMfaVerifyErrorInfo } from './mfa-helpers';
import { ProviderMark } from './ProviderMark';
import './login.css';

/** What must be filled in before the sign-in form is sent. */
export function validateLogin(values: { email: string; password: string }): { email?: string; password?: string } {
  const errors: { email?: string; password?: string } = {};
  const email = values.email.trim();
  if (!email) errors.email = 'Enter your email address';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address';
  if (!values.password) errors.password = 'Enter your password';
  return errors;
}

const CHIPS = ['Multi-tenant', 'DLQ + Retries', 'Rate Limits', 'Execution Traces', 'OAuth2 / HMAC'];

const PILLARS = [
  {
    icon: 'ThunderboltOutlined',
    title: 'Event-driven delivery',
    text: 'Guaranteed outbound delivery with dead-letter queue, retries and circuit breaker.',
  },
  {
    icon: 'ApiOutlined',
    title: 'Real-time API proxy',
    text: 'Per-tenant routing, auth, payload transformation and rate limiting for inbound requests.',
  },
  {
    icon: 'ClockCircleOutlined',
    title: 'Scheduled automation',
    text: 'Cron and interval jobs that query any data source and deliver to any endpoint.',
  },
] as const;

const HeroPanel = () => {
  const { branding } = useBranding();

  return (
  <aside className="login-hero" aria-label={`About ${branding.productName}`}>
    <div className="login-hero-inner">
      <div className="login-logo">
        <span className="login-logo-mark" aria-hidden="true">
          <GatewayIcon name="ThunderboltOutlined" />
        </span>
        <span className="login-logo-name">{branding.productName}</span>
      </div>

      <div className="login-hero-copy">
        <h2 className="login-headline">
          Enterprise-ready
          <br />
          Integration Control Plane
        </h2>
        <p className="login-subhead">
          Event-driven delivery, real-time proxying and scheduled automation for multi-tenant systems, with built-in
          reliability and observability.
        </p>
        <ul className="login-chips">
          {CHIPS.map((chip) => (
            <li key={chip} className="login-chip">
              {chip}
            </li>
          ))}
        </ul>
        <ul className="login-pillars">
          {PILLARS.map((pillar) => (
            <li key={pillar.title} className="login-pillar">
              <span className="login-pillar-icon" aria-hidden="true">
                <GatewayIcon name={pillar.icon} />
              </span>
              <div>
                <p className="login-pillar-title">{pillar.title}</p>
                <p className="login-pillar-text">{pillar.text}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div aria-hidden="true" />
    </div>
  </aside>
  );
};

export const LoginRoute = () => {
  const { branding } = useBranding();
  const { login, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [step, setStep] = useState<'credentials' | 'mfa_verify' | 'mfa_setup'>('credentials');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [canSkipMfa, setCanSkipMfa] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaLocked, setMfaLocked] = useState(false);
  const [sso, setSso] = useState<{ providers: Array<{ id: string; type: 'google' | 'microsoft' | 'github' | 'oidc'; label: string }> }>({ providers: [] });

  const [ssoFailed, setSsoFailed] = useState(false);
  const loadSso = useCallback(() => {
    setSsoFailed(false);
    getSsoConfig().then(setSso).catch(() => setSsoFailed(true));
  }, []);
  useEffect(loadSso, [loadSso]);

  // A brand-new install has no accounts yet: open the first-run setup instead of a sign-in nobody can use.
  useEffect(() => {
    let active = true;
    fetch(`${resolveApiBase(import.meta.env.VITE_API_BASE_URL)}/setup/status`)
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (active && status?.needsSetup && !status?.adminExists) navigate('/setup', { replace: true });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [navigate]);

  const ssoErrorCode = new URLSearchParams(window.location.search).get('sso_error');
  const ssoErrorMessages: Record<string, string> = {
    user_not_found: 'No account for this email. Ask an administrator to add you.',
    user_inactive: 'This account is inactive. Ask your administrator for help.',
    domain_not_allowed: 'This email domain is not allowed.',
    email_unverified: 'Your identity provider did not confirm your email address.',
    state_invalid: 'This sign-in link expired or was already used. Please try again.',
    provider_denied: 'Sign-in was cancelled. You can try again.',
    provider_unavailable: 'Sign-in is temporarily unavailable. Please try again later.',
    redirect_invalid: 'The requested destination is not available.',
    login_failed: 'Sign-in could not be completed. Please try again or contact your administrator.',
  };

  const startSso = (providerId: string) => {
    const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
    window.location.assign(getSsoStartUrl(providerId, redirect));
  };

  const [demoEnabled, setDemoEnabled] = useState(false);
  const [passwordEmailsEnabled, setPasswordEmailsEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    getDemoLoginEnabled().then((enabled) => { if (active) setDemoEnabled(enabled); }).catch(() => { if (active) setDemoEnabled(false); });
    getPasswordEmailsEnabled().then((enabled) => { if (active) setPasswordEmailsEnabled(enabled === true); }).catch(() => { if (active) setPasswordEmailsEnabled(false); });
    return () => { active = false; };
  }, []);

  const handleDemoLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      const response = await demoLogin();
      loginWithToken(response);
      navigate(landingPath(response.user), { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Demo sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const resetToCredentials = useCallback((message: string | null = null) => {
    setStep('credentials');
    setMfaToken(null);
    setMfaCode('');
    setMfaLocked(false);
    setPassword('');
    setError(message);
  }, []);

  const finishSignIn = useCallback((userOverride?: Parameters<typeof landingPath>[0]) => {
    const redirect = landingPath(userOverride ?? getAuthUser(), sessionStorage.getItem('auth_redirect'));
    sessionStorage.removeItem('auth_redirect');
    navigate(redirect, { replace: true });
  }, [navigate]);

  const handleSubmit = async (values: { email: string; password: string }) => {
    const found = validateLogin(values);
    setFieldErrors(found);
    if (found.email || found.password) return;
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      const challenge = await login(values.email.trim(), values.password);
      if (challenge && 'mfaRequired' in challenge && challenge.mfaRequired) {
        setPassword('');
        setMfaToken(challenge.mfaToken);
        setMfaCode('');
        setMfaLocked(false);
        setStep('mfa_verify');
        return;
      }
      if (challenge && 'mfaSetupRequired' in challenge && challenge.mfaSetupRequired) {
        setPassword('');
        setMfaToken(challenge.mfaToken);
        setMfaLocked(false);
        setCanSkipMfa('canSkip' in challenge && challenge.canSkip === true);
        setStep('mfa_setup');
        return;
      }
      finishSignIn();
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async () => {
    const trimmed = mfaCode.trim();
    if (!trimmed) {
      setError('Enter the 6-digit code or a backup code.');
      return;
    }
    if (!mfaToken) {
      resetToCredentials('Your sign-in timed out. Sign in again to continue.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const response = await verifyMfaLogin(mfaToken, trimmed);
      setMfaToken(null);
      setMfaCode('');
      loginWithToken(response);
      finishSignIn(response.user);
    } catch (err: unknown) {
      const info = getMfaVerifyErrorInfo(err);
      if (info.expired) {
        resetToCredentials(info.message);
        return;
      }
      if (info.locked) {
        setMfaLocked(true);
      }
      setError(info.message);
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSkip = async () => {
    if (!mfaToken) return;
    setLoading(true);
    try {
      const response = await skipMfaSetup(mfaToken);
      setMfaToken(null);
      loginWithToken(response);
      finishSignIn(response.user);
    } catch (err: any) {
      resetToCredentials(err?.message || 'Sign-in failed. Try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSetupComplete = (result: MfaEnableResponse) => {
    setMfaToken(null);
    if (result.accessToken && result.user) {
      loginWithToken({ accessToken: result.accessToken, user: result.user });
      finishSignIn(result.user);
      return;
    }
    resetToCredentials('Two-step sign-in is now on. Sign in again to continue.');
  };

  return (
    <main className="login-root">
      <HeroPanel />
      <div className="login-panel">
        <section className="login-content" aria-labelledby="login-title">
          <div className="login-mobile-brand">
            <span className="login-logo-mark" aria-hidden="true">
              <GatewayIcon name="ThunderboltOutlined" />
            </span>
            <Text className="login-mobile-brand-name">Integration Gateway</Text>
          </div>

          {step === 'mfa_verify' ? (
            <>
              <header className="login-heading">
                <Heading id="login-title" level={1} className="login-title">
                  Two-step sign-in
                </Heading>
                <Text className="login-description">Enter the code from your authenticator app.</Text>
              </header>

              {error && <Banner status="error" role="alert" title={error} />}

              <form
                className="login-form"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleMfaVerify();
                }}
              >
                <TextInput
                  label="Verification code"
                  placeholder="123456"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  description="Use a backup code if you do not have your authenticator app."
                  startIcon={<GatewayIcon name="SafetyCertificateOutlined" aria-hidden="true" />}
                  value={mfaCode}
                  isDisabled={loading || mfaLocked}
                  onChange={(value) => {
                    setMfaCode(value);
                    setError(null);
                  }}
                />
                <Button
                  label="Verify"
                  type="submit"
                  variant="primary"
                  isLoading={loading}
                  isDisabled={mfaLocked}
                  width="100%"
                  className="login-submit"
                />
              </form>

              <div className="login-back-row">
                <Link
                  href={withBasePath('/login', import.meta.env.BASE_URL)}
                  onClick={(event) => {
                    event.preventDefault();
                    resetToCredentials();
                  }}
                >
                  Back to sign in
                </Link>
              </div>
            </>
          ) : step === 'mfa_setup' && mfaToken ? (
            <>
              <header className="login-heading">
                <Heading id="login-title" level={1} className="login-title">
                  Set up two-step sign-in
                </Heading>
                <Text className="login-description">
                  {canSkipMfa
                    ? 'A code from an app on your phone protects your account, even if your password leaks. You can turn this on or off later from the account menu.'
                    : 'Your account requires an authenticator app before you can continue.'}
                </Text>
              </header>

              <MfaSetupPanel
                key={mfaToken}
                mfaToken={mfaToken}
                submitLabel="Continue"
                cancelLabel="Back to sign in"
                onCancel={() => resetToCredentials()}
                onExpired={(message) => resetToCredentials(message)}
                onComplete={handleMfaSetupComplete}
              />
              {canSkipMfa && (
                <Button label="Don't use two-step sign-in" variant="ghost" width="100%" isLoading={loading} onClick={() => void handleMfaSkip()} />
              )}
            </>
          ) : (
            <>
              <header className="login-heading">
                <Heading id="login-title" level={1} className="login-title">
                  Sign in
                </Heading>
                <Text className="login-description">Access your organization's integration workspace.</Text>
              </header>

              {error && <Banner status="error" title={error} />}
              {ssoErrorCode && (
                <Banner
                  status="error"
                  title={ssoErrorMessages[ssoErrorCode] || 'Sign-in could not be completed. Please try again or contact your administrator.'}
                />
              )}

              {demoEnabled && (
                <div className="console-margin-bottom-4">
                  <Button label="Explore the demo" variant="primary" width="100%" isLoading={loading} onClick={handleDemoLogin} />
                  <Text className="console-margin-top-2">Read-only, sample data. No sign-up.</Text>
                  <div className="pl-login-divider"><span>or sign in</span></div>
                </div>
              )}

              <form
                className="login-form"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSubmit({ email, password });
                }}
              >
                <TextInput
                  label="Email"
                  placeholder="name@company.com"
                  autoComplete="username"
                  inputMode="email"
                  startIcon={<GatewayIcon name="MailOutlined" aria-hidden="true" />}
                  value={email}
                  status={fieldErrors.email ? { type: 'error', message: fieldErrors.email } : undefined}
                  onChange={(value) => {
                    setEmail(value);
                    setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }}
                />
                <TextInput
                  label="Password"
                  type="password"
                  placeholder="Password"
                  autoComplete="current-password"
                  startIcon={<GatewayIcon name="LockOutlined" aria-hidden="true" />}
                  value={password}
                  status={fieldErrors.password ? { type: 'error', message: fieldErrors.password } : undefined}
                  onChange={(value) => {
                    setPassword(value);
                    setFieldErrors((prev) => ({ ...prev, password: undefined }));
                  }}
                />
                {passwordEmailsEnabled && (
                  <div className="login-forgot-row">
                    <Link
                      href={withBasePath('/forgot-password', import.meta.env.BASE_URL)}
                      onClick={(event) => {
                        event.preventDefault();
                        navigate('/forgot-password');
                      }}
                    >
                      Forgot password?
                    </Link>
                  </div>
                )}
                <Button
                  label="Sign in"
                  type="submit"
                  variant={demoEnabled ? 'secondary' : 'primary'}
                  isLoading={loading}
                  width="100%"
                  className="login-submit"
                />
              </form>

              {sso.providers.length > 0 && (
                <div className="login-sso">
                  <div className="login-sso-divider"><span>or</span></div>
                  <div className="login-sso-buttons">
                    {sso.providers.map((provider) => <Button
                        key={provider.id}
                        label={`Continue with ${provider.label.replace(/^Continue with\s+/i, '')}`}
                        variant="secondary"
                        width="100%"
                        icon={<ProviderMark type={provider.type} />}
                        onClick={() => startSso(provider.id)}
                        className="login-sso-button"
                      />)}
                  </div>
                </div>
              )}

              {ssoFailed && (
                <Banner
                  status="warning"
                  title="Other ways to sign in did not load"
                  description="You can still sign in with your email and password."
                  endContent={<Button label="Try again" variant="secondary" size="sm" onClick={loadSso} />}
                />
              )}

              <Text className="login-access-note">Need access? Contact your system administrator.</Text>
            </>
          )}
        </section>
      </div>
    </main>
  );
};
