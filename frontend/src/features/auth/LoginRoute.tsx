import { useEffect, useState } from 'react';
import { useBranding } from '../../app/branding-provider';
import { Form, Input } from "@/components/common/LegacyAntdControls";
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../app/auth-context';
import { Button } from '../../components/common/LegacyButton';
import { InlineNotice as Notice } from '../../components/common';
import { demoLogin, getDemoLoginEnabled, getSsoConfig, getSsoStartUrl } from '../../services/auth-api';

import { resolveApiBase } from '../../utils/api-base';
import { ProviderMark } from './ProviderMark';
import './login.css';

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
  const [sso, setSso] = useState<{ providers: Array<{ id: string; type: 'google' | 'microsoft' | 'github' | 'oidc'; label: string }> }>({ providers: [] });

  useEffect(() => {
    getSsoConfig().then(setSso);
  }, []);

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

  useEffect(() => {
    let active = true;
    getDemoLoginEnabled().then((enabled) => { if (active) setDemoEnabled(enabled); }).catch(() => { if (active) setDemoEnabled(false); });
    return () => { active = false; };
  }, []);

  const handleDemoLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      loginWithToken(await demoLogin());
      navigate('/dashboard', { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Demo sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (values: { email: string; password: string }) => {
    setError(null);
    setLoading(true);
    try {
      localStorage.removeItem('integration_gateway_entity_rid');
      sessionStorage.removeItem('integration_gateway_entity_rid');
      await login(values.email, values.password);
      const redirect = sessionStorage.getItem('auth_redirect') || '/dashboard';
      sessionStorage.removeItem('auth_redirect');
      navigate(redirect, { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed');
    } finally {
      setLoading(false);
    }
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

          <header className="login-heading">
            <Heading id="login-title" level={1} className="login-title">
              Sign in
            </Heading>
            <Text className="login-description">Access your organization's integration workspace.</Text>
          </header>

          {error && <Notice type="error" message={error} className="console-margin-bottom-4" />}
          {ssoErrorCode && (
            <Notice
              type="error"
              message={ssoErrorMessages[ssoErrorCode] || 'Sign-in could not be completed. Please try again or contact your administrator.'}
              className="console-margin-bottom-4"
            />
          )}

          {demoEnabled && (
            <div className="console-margin-bottom-4">
              <Button type="primary" block loading={loading} onClick={handleDemoLogin}>Explore the demo</Button>
              <Text className="console-margin-top-2">Read-only, sample data. No sign-up.</Text>
              <div className="pl-login-divider"><span>or sign in</span></div>
            </div>
          )}

          <Form className="login-form" layout="vertical" onFinish={handleSubmit} requiredMark={false}>
            <Form.Item
              label="Email"
              name="email"
              rules={[
                { required: true, message: 'Enter your email address' },
                { type: 'email', message: 'Enter a valid email address' },
              ]}
            >
              <Input
                prefix={<GatewayIcon name="MailOutlined" aria-hidden="true" />}
                placeholder="name@company.com"
                autoComplete="username"
                inputMode="email"
              />
            </Form.Item>

            <Form.Item label="Password" name="password" rules={[{ required: true, message: 'Enter your password' }]}>
              <Input.Password
                prefix={<GatewayIcon name="LockOutlined" aria-hidden="true" />}
                placeholder="Password"
                autoComplete="current-password"
              />
            </Form.Item>

            <Button type={demoEnabled ? 'default' : 'primary'} htmlType="submit" loading={loading} block className="login-submit">
              Sign in
            </Button>
          </Form>

          {sso.providers.length > 0 && (
            <div className="login-sso">
              <div className="login-sso-divider"><span>or</span></div>
              <div className="login-sso-buttons">
                {sso.providers.map((provider) => <Button key={provider.id} type="default" block icon={<ProviderMark type={provider.type} />} onClick={() => startSso(provider.id)} className="login-sso-button">
                  Continue with {provider.label.replace(/^Continue with\s+/i, '')}
                </Button>)}
              </div>
            </div>
          )}

          <Text className="login-access-note">Need access? Contact your system administrator.</Text>
        </section>
      </div>
    </main>
  );
};
