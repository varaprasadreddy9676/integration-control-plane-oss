import { useEffect, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { IntegrationDraftSimulateResponse } from '../../../../../services/api';

const LABEL_ONLY_FIELDS = new Set([
  'name',
  'description',
  'provider',
  'labels',
  'tags',
  'category',
  'notes',
]);

export function isLabelOnlyChange(delta: {
  changes?: Record<string, unknown>;
  clearedSecrets?: string[];
  clearedPaths?: string[];
  envVarChanges?: unknown[];
}): boolean {
  if ((delta.clearedSecrets?.length ?? 0) > 0) return false;
  if ((delta.clearedPaths?.length ?? 0) > 0) return false;
  if ((delta.envVarChanges?.length ?? 0) > 0) return false;
  const keys = Object.keys(delta.changes || {});
  if (keys.length === 0) return true;
  return keys.every((key) => LABEL_ONLY_FIELDS.has(key));
}

export type SaveFlowProgress = 'idle' | 'saving' | 'testing' | 'publishing' | 'done' | 'failed' | 'tested_ok';

export interface SaveFailureDetail {
  step: string;
  reason: string;
  fix: string;
}

export type SaveFlowOutcome =
  | { ok: true; revision?: number; conflict?: false }
  | { ok: false; conflict?: true; failure?: SaveFailureDetail };

export function extractFailureDetails(result: IntegrationDraftSimulateResponse): SaveFailureDetail {
  const firstError = result.check?.errors?.[0];
  const step = firstError?.path
    ? firstError.path
        .replace(/[_.-]+/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase())
    : 'Test without sending';
  const reason = firstError?.message || result.check?.summary || 'The test did not pass.';
  const fix = firstError?.path?.toLowerCase().includes('url')
    ? 'Check the URL and try saving again.'
    : firstError?.path?.toLowerCase().includes('auth')
      ? 'Check the authentication settings and try saving again.'
      : 'Fix the issue above and run the test again.';
  return { step, reason, fix };
}

const PROGRESS_META: Record<Exclude<SaveFlowProgress, 'idle' | 'failed' | 'tested_ok'>, { label: string; value: number }> = {
  saving: { label: 'Saving draft…', value: 30 },
  testing: { label: 'Testing without sending…', value: 65 },
  publishing: { label: 'Publishing…', value: 90 },
  done: { label: 'Published', value: 100 },
};

interface SaveChangeDialogProps {
  open: boolean;
  onClose: () => void;
  onTestFirst: (onProgress: (step: SaveFlowProgress) => void) => Promise<SaveFlowOutcome>;
  onSaveAndPublish: (onProgress: (step: SaveFlowProgress) => void) => Promise<SaveFlowOutcome>;
  onPublishTested?: (onProgress: (step: SaveFlowProgress) => void) => Promise<SaveFlowOutcome>;
}

/**
 * Short confirmation dialog shown when Save changes how messages are sent (#82 item 6).
 * Offers Test first (recommended) and Save and publish (saves draft, tests without sending,
 * and publishes if it passes; on failure shows step, reason, and fix while keeping the draft).
 */
export function SaveChangeDialog({
  open,
  onClose,
  onTestFirst,
  onSaveAndPublish,
  onPublishTested,
}: SaveChangeDialogProps) {
  const [progress, setProgress] = useState<SaveFlowProgress>('idle');
  const [failure, setFailure] = useState<SaveFailureDetail | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setProgress('idle');
      setFailure(null);
      setBusy(false);
    }
  }, [open]);

  const runAction = async (fn: (onProgress: (step: SaveFlowProgress) => void) => Promise<SaveFlowOutcome>) => {
    setBusy(true);
    setFailure(null);
    try {
      const outcome = await fn((step) => setProgress(step));
      if (outcome.ok) {
        if (outcome.revision !== undefined) {
          setProgress('done');
        } else {
          setProgress('tested_ok');
        }
      } else if (outcome.conflict) {
        onClose();
      } else if (outcome.failure) {
        setFailure(outcome.failure);
        setProgress('failed');
      } else {
        setProgress('idle');
      }
    } finally {
      setBusy(false);
    }
  };

  const progressMeta =
    progress === 'saving' || progress === 'testing' || progress === 'publishing' || progress === 'done'
      ? PROGRESS_META[progress]
      : null;

  return (
    <Dialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      purpose="form"
      width={480}
      aria-label="Save changes"
    >
      <Stack direction="vertical" gap={4} padding={4}>
        <Stack direction="vertical" gap={1}>
          <Heading level={3}>This changes how messages are sent.</Heading>
          <Text color="secondary">
            We will test the change without sending a real message before making it live.
          </Text>
        </Stack>

        {progressMeta && (
          <Stack direction="vertical" gap={2}>
            <Text type="supporting" color="secondary">
              {progressMeta.label}
            </Text>
            <ProgressBar value={progressMeta.value} label={progressMeta.label} />
          </Stack>
        )}

        {progress === 'tested_ok' && (
          <Banner
            status="success"
            title="Test passed"
            description="No real message was sent. Your change is saved as a draft and ready to publish."
            collapsible={false}
          />
        )}

        {progress === 'failed' && failure && (
          <Banner
            status="error"
            title="Test failed — saved as a draft"
            description={`Step: ${failure.step}. ${failure.reason} ${failure.fix}`}
            collapsible={false}
          />
        )}

        <Stack direction="horizontal" justify="end" gap={2} wrap="wrap">
          <Button variant="ghost" label={progress === 'done' ? 'Close' : 'Cancel'} isDisabled={busy} onClick={onClose} />
          {progress === 'tested_ok' && onPublishTested ? (
            <Button
              variant="primary"
              label="Publish"
              isLoading={busy}
              onClick={() => void runAction(onPublishTested)}
            />
          ) : (
            <>
              <Button
                variant="secondary"
                label="Test first (recommended)"
                isLoading={busy && progress === 'testing'}
                isDisabled={busy || progress === 'done'}
                onClick={() => void runAction(onTestFirst)}
              />
              <Button
                variant="primary"
                label="Save and publish"
                isLoading={busy && progress !== 'idle' && progress !== 'done'}
                isDisabled={busy || progress === 'done'}
                onClick={() => void runAction(onSaveAndPublish)}
              />
            </>
          )}
        </Stack>
      </Stack>
    </Dialog>
  );
}
