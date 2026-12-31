import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useNotify } from '../../hooks/useNotify';
import {
  type MfaStatus,
  disableMfa,
  getMfaStatus,
  regenerateMfaBackupCodes,
} from '../../services/api';
import { BackupCodesView } from './BackupCodesView';
import { MfaSetupPanel } from './MfaSetupPanel';
import { getApiErrorCode } from './mfa-helpers';

type DialogView = 'overview' | 'setup' | 'regenerate' | 'backup' | 'disable';

/**
 * Lets the signed-in person manage authenticator-app two-step sign-in.
 * Mounted only while open so secrets and backup codes are dropped on close.
 */
export function TwoStepSignInDialog({ onClose }: { onClose: () => void }) {
  const notify = useNotify();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<DialogView>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await getMfaStatus();
      setStatus(next);
    } catch (err) {
      setLoadError(err instanceof Error && err.message ? err.message : 'Could not load two-step sign-in status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const goOverview = () => {
    setView('overview');
    setError(null);
    setCode('');
    setPassword('');
    setBackupCodes([]);
  };

  const handleSetupComplete = () => {
    notify.success('Two-step sign-in is now on.');
    goOverview();
    void loadStatus();
  };

  const handleRegenerate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const result = await regenerateMfaBackupCodes(trimmed);
      setCode('');
      setBackupCodes(result.backupCodes);
      setView('backup');
    } catch (err) {
      const errCode = getApiErrorCode(err);
      if (errCode === 'MFA_CODE_INVALID') {
        setError('That code did not work. Try again.');
      } else {
        setError(err instanceof Error && err.message ? err.message : 'Could not create new backup codes.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!password || !trimmed) {
      setError('Enter your password and a code.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await disableMfa(password, trimmed);
      notify.success('Two-step sign-in is now off.');
      goOverview();
      await loadStatus();
    } catch (err) {
      const errCode = getApiErrorCode(err);
      if (errCode === 'MFA_REQUIRED_BY_POLICY') {
        setError('Your administrator requires two-step sign-in, so it cannot be turned off.');
        void loadStatus();
      } else if (errCode === 'MFA_CODE_INVALID') {
        setError('That code did not work. Try again or use a backup code.');
      } else {
        setError(err instanceof Error && err.message ? err.message : 'Could not turn off two-step sign-in.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBackupDone = () => {
    setBackupCodes([]);
    notify.success('New backup codes are ready. Your old codes no longer work.');
    goOverview();
    void loadStatus();
  };

  const backupLabel = status
    ? `${status.backupCodesLeft} ${status.backupCodesLeft === 1 ? 'backup code' : 'backup codes'} left`
    : '';

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      aria-label="Two-step sign-in"
      purpose="form"
      width={460}
    >
      <Stack gap={3} padding={4}>
        <Text type="large">Two-step sign-in</Text>

        {loading && !status ? (
          <Stack gap={3}>
            <Text color="secondary">Checking two-step sign-in status…</Text>
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Close" variant="secondary" onClick={onClose} />
            </Stack>
          </Stack>
        ) : loadError && !status ? (
          <Stack gap={3}>
            <Banner status="error" role="alert" title={loadError} />
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Close" variant="secondary" onClick={onClose} />
              <Button label="Try again" variant="primary" onClick={() => void loadStatus()} />
            </Stack>
          </Stack>
        ) : view === 'setup' ? (
          <MfaSetupPanel
            submitLabel="Turn on"
            cancelLabel="Back"
            onCancel={goOverview}
            onComplete={handleSetupComplete}
          />
        ) : view === 'backup' ? (
          <BackupCodesView codes={backupCodes} onDone={handleBackupDone} />
        ) : view === 'regenerate' ? (
          <form noValidate onSubmit={(event) => void handleRegenerate(event)}>
            <Stack gap={3}>
              <Text color="secondary">
                Create a new set of backup codes. Your old backup codes will stop working right away.
              </Text>
              {error && <Banner status="error" role="alert" title={error} />}
              <TextInput
                label="Verification code"
                placeholder="123456"
                autoComplete="one-time-code"
                inputMode="numeric"
                description="Enter the 6-digit code from your authenticator app."
                value={code}
                isDisabled={busy}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                }}
              />
              <Stack direction="horizontal" gap={2} justify="end">
                <Button label="Cancel" variant="secondary" isDisabled={busy} onClick={goOverview} />
                <Button label="Get new codes" type="submit" variant="primary" isLoading={busy} />
              </Stack>
            </Stack>
          </form>
        ) : view === 'disable' ? (
          <form noValidate onSubmit={(event) => void handleDisable(event)}>
            <Stack gap={3}>
              <Text color="secondary">
                Enter your password and a code from your authenticator app or a backup code to turn off two-step sign-in.
              </Text>
              {error && <Banner status="error" role="alert" title={error} />}
              <TextInput
                label="Password"
                type="password"
                autoComplete="current-password"
                value={password}
                isDisabled={busy}
                onChange={(value) => {
                  setPassword(value);
                  setError(null);
                }}
              />
              <TextInput
                label="Verification code"
                placeholder="123456"
                autoComplete="one-time-code"
                inputMode="numeric"
                description="6-digit code or a backup code."
                value={code}
                isDisabled={busy}
                onChange={(value) => {
                  setCode(value);
                  setError(null);
                }}
              />
              <Stack direction="horizontal" gap={2} justify="end">
                <Button label="Cancel" variant="secondary" isDisabled={busy} onClick={goOverview} />
                <Button label="Turn off" type="submit" variant="destructive" isLoading={busy} />
              </Stack>
            </Stack>
          </form>
        ) : status ? (
          <Stack gap={3}>
            <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
              <Text>Status</Text>
              <StatusBadge
                label={status.enabled ? 'On' : 'Off'}
                variant={status.enabled ? 'success' : 'neutral'}
                size="small"
              />
            </Stack>

            {status.enabled && <Text color="secondary">{backupLabel}</Text>}

            {!status.available && (
              <Banner
                status="info"
                title="Two-step sign-in is not available"
                description="Ask your administrator if you need this turned on for your workspace."
              />
            )}

            {status.required && (
              <Text color="secondary">Your administrator requires two-step sign-in for your account.</Text>
            )}

            <Stack direction="horizontal" gap={2} justify="end" wrap="wrap">
              {status.available && status.enabled && (
                <Button
                  label="New backup codes"
                  variant="secondary"
                  onClick={() => {
                    setError(null);
                    setCode('');
                    setView('regenerate');
                  }}
                />
              )}
              {status.available && status.enabled && !status.required && (
                <Button
                  label="Turn off"
                  variant="destructive"
                  onClick={() => {
                    setError(null);
                    setPassword('');
                    setCode('');
                    setView('disable');
                  }}
                />
              )}
              {status.available && !status.enabled && (
                <Button
                  label="Turn on"
                  variant="primary"
                  onClick={() => {
                    setError(null);
                    setView('setup');
                  }}
                />
              )}
              <Button label="Close" variant="secondary" onClick={onClose} />
            </Stack>
          </Stack>
        ) : null}
      </Stack>
    </Dialog>
  );
}
