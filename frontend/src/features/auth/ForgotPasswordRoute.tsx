import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBranding } from '../../app/branding-provider';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { requestForgotPassword } from '../../services/api';
import { withBasePath } from '../../utils/base-path';
import './login.css';

const DEFAULT_MESSAGE = 'If an account exists for that address, we have emailed a link.';

export function ForgotPasswordRoute() {
  const { branding } = useBranding();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loginHref = withBasePath('/login', import.meta.env.BASE_URL);

  const handleSubmit = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setFieldError('Enter your email address');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setFieldError('Enter a valid email address');
      return;
    }

    setFieldError(undefined);
    setServerError(null);
    setLoading(true);
    try {
      const response = await requestForgotPassword(trimmed);
      setSubmittedMessage(response?.message || DEFAULT_MESSAGE);
    } catch (err) {
      setServerError((err as Error)?.message || 'Could not send the email. Try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-root login-root--single">
      <div className="login-panel">
        <section className="login-content" aria-labelledby="forgot-password-title">
          <div className="login-logo">
            <span className="login-logo-mark" aria-hidden="true">
              <GatewayIcon name="ThunderboltOutlined" />
            </span>
            <span className="login-logo-name">{branding.productName}</span>
          </div>

          <header className="login-heading">
            <Heading id="forgot-password-title" level={1} className="login-title">
              Forgot password
            </Heading>
            <Text className="login-description">
              Enter your email address and we will send a link to set a new password.
            </Text>
          </header>

          {submittedMessage ? (
            <div className="login-feedback">
              <Banner status="success" title={submittedMessage} />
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
              {serverError && <Banner status="error" role="alert" title={serverError} />}
              <TextInput
                label="Email"
                placeholder="name@company.com"
                autoComplete="email"
                inputMode="email"
                startIcon={<GatewayIcon name="MailOutlined" aria-hidden="true" />}
                value={email}
                status={fieldError ? { type: 'error', message: fieldError } : undefined}
                onChange={(value) => {
                  setEmail(value);
                  setFieldError(undefined);
                }}
              />
              <Button
                label="Send reset link"
                type="submit"
                variant="primary"
                isLoading={loading}
                width="100%"
                className="login-submit"
              />
            </form>
          )}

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
        </section>
      </div>
    </main>
  );
}
