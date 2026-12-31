import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import QRCode from 'qrcode';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Icon as GatewayIcon } from '../../components/common/Icon';
import { type MfaEnableResponse, enableMfa, startMfaSetup } from '../../services/api';
import { copyTextToClipboard } from '../../utils/clipboard';
import { BackupCodesView } from './BackupCodesView';
import { getApiErrorCode } from './mfa-helpers';
import './mfa.css';

interface MfaSetupPanelProps {
  /** Challenge token from mfaSetupRequired during sign-in. Omit when signed in. */
  mfaToken?: string;
  submitLabel?: string;
  cancelLabel?: string;
  onCancel?: () => void;
  onExpired?: (message: string) => void;
  onComplete: (result: MfaEnableResponse) => void;
}

/**
 * Shared setup flow for authenticator-app two-step sign-in.
 * Keeps the secret, QR code, and backup codes in memory only.
 */
export function MfaSetupPanel({
  mfaToken,
  submitLabel = 'Turn on',
  cancelLabel = 'Cancel',
  onCancel,
  onExpired,
  onComplete,
}: MfaSetupPanelProps) {
  const [step, setStep] = useState<'loading' | 'verify' | 'backup' | 'error'>('loading');
  const [secret, setSecret] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [code, setCode] = useState('');
  const [copiedKey, setCopiedKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [enableResult, setEnableResult] = useState<MfaEnableResponse | null>(null);
  const startedRef = useRef(false);

  const loadSetup = useCallback(async () => {
    setStep('loading');
    setError(null);
    setLocked(false);
    setCopiedKey(false);
    try {
      const setup = await startMfaSetup(mfaToken);
      const svg = await QRCode.toString(setup.otpauthUrl, { type: 'svg' });
      setSecret(setup.secret);
      setQrDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      setStep('verify');
    } catch (err) {
      const errCode = getApiErrorCode(err);
      if (errCode === 'MFA_EXPIRED' && onExpired) {
        onExpired('Your sign-in timed out. Sign in again to continue.');
        return;
      }
      setError(err instanceof Error && err.message ? err.message : 'Could not start setup. Try again.');
      setStep('error');
    }
  }, [mfaToken, onExpired]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void loadSetup();
  }, [loadSetup]);

  const handleCopyKey = async () => {
    const ok = await copyTextToClipboard(secret);
    if (ok) setCopiedKey(true);
  };

  const handleEnable = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const result = await enableMfa(trimmed, mfaToken);
      // Clear secret and QR code from memory once enabled.
      setSecret('');
      setQrDataUrl('');
      setCode('');
      setEnableResult(result);
      setStep('backup');
    } catch (err) {
      const errCode = getApiErrorCode(err);
      if (errCode === 'MFA_EXPIRED' && onExpired) {
        onExpired('Your sign-in timed out. Sign in again to continue.');
        return;
      }
      if (errCode === 'MFA_LOCKED') {
        setLocked(true);
        setError('Too many wrong codes. Wait a bit, then sign in again.');
        return;
      }
      if (errCode === 'MFA_CODE_INVALID') {
        setError('That code did not work. Check the time on your phone and try again.');
        return;
      }
      setError(err instanceof Error && err.message ? err.message : 'Could not turn on two-step sign-in. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcknowledged = () => {
    const result = enableResult;
    setEnableResult(null);
    if (result) onComplete(result);
  };

  if (step === 'loading') {
    return (
      <Stack gap={3}>
        <Text color="secondary">Preparing your authenticator setup…</Text>
      </Stack>
    );
  }

  if (step === 'error') {
    return (
      <Stack gap={3}>
        <Banner status="error" role="alert" title={error || 'Could not start setup.'} />
        <Stack direction="horizontal" gap={2} justify="end">
          {onCancel && <Button label={cancelLabel} variant="secondary" onClick={onCancel} />}
          <Button label="Try again" variant="primary" onClick={() => void loadSetup()} />
        </Stack>
      </Stack>
    );
  }

  if (step === 'backup' && enableResult) {
    return <BackupCodesView codes={enableResult.backupCodes} onDone={handleAcknowledged} />;
  }

  return (
    <form noValidate onSubmit={(event) => void handleEnable(event)}>
      <Stack gap={3}>
        <Text>Scan this QR code with your authenticator app, then enter the 6-digit code it shows.</Text>
        {qrDataUrl && (
          <div className="mfa-qr-frame">
            <img src={qrDataUrl} alt="QR code for your authenticator app" className="mfa-qr-image" />
          </div>
        )}
        <Stack gap={1}>
          <Text color="secondary">Can&apos;t scan it? Enter this key by hand:</Text>
          <div className="mfa-secret-row">
            <code className="mfa-secret-code">{secret}</code>
            <Button
              label={copiedKey ? 'Copied' : 'Copy key'}
              variant="ghost"
              size="sm"
              icon={<GatewayIcon name={copiedKey ? 'CheckOutlined' : 'CopyOutlined'} aria-hidden="true" />}
              onClick={() => void handleCopyKey()}
            />
          </div>
        </Stack>
        {error && <Banner status="error" role="alert" title={error} />}
        <TextInput
          label="Verification code"
          placeholder="123456"
          autoComplete="one-time-code"
          inputMode="numeric"
          value={code}
          isDisabled={locked || submitting}
          onChange={(value) => {
            setCode(value);
            setError(null);
          }}
        />
        <Stack direction="horizontal" gap={2} justify="end">
          {onCancel && <Button label={cancelLabel} variant="secondary" isDisabled={submitting} onClick={onCancel} />}
          <Button label={submitLabel} type="submit" variant="primary" isLoading={submitting} isDisabled={locked} />
        </Stack>
      </Stack>
    </form>
  );
}
