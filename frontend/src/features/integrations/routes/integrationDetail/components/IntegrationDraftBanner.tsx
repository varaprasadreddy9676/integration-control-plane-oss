import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { IntegrationDraft } from '../../../../../services/api';
import { formatDateTime } from '../../../../../utils/format';
import { ConfirmDialog } from '../../../../../components/common/ConfirmDialog';
import { StatusBadge } from '../../../../../components/common/StatusBadge';

interface IntegrationDraftBannerProps {
  liveRevision: number;
  draft: IntegrationDraft | null;
  isEditMode?: boolean;
  isReadOnly?: boolean;
  canEdit?: boolean;
  isSimulating?: boolean;
  isDiscarding?: boolean;
  onSimulate: () => void;
  onReviewPublish: () => void;
  onDiscard: () => void;
  onContinueEdit?: () => void;
}

/**
 * Compact draft banner rendered only when an unpublished draft exists (#82 item 5).
 * Reads: "Unpublished changes from 14:20 · Continue editing · Discard".
 */
export const IntegrationDraftBanner = ({
  liveRevision,
  draft,
  isEditMode = false,
  isReadOnly = false,
  canEdit = false,
  isDiscarding = false,
  onReviewPublish,
  onDiscard,
  onContinueEdit,
}: IntegrationDraftBannerProps) => {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  if (!draft) return null;

  const savedTime = draft.lastSavedAt ? formatDateTime(draft.lastSavedAt) : null;
  const label = savedTime ? `Unpublished changes from ${savedTime}` : 'Unpublished changes';

  return (
    <section
      aria-label="Draft status"
      style={{
        padding: 'var(--spacing-2) var(--spacing-3)',
        border: '1px solid var(--color-border-default, #E2E6EC)',
        borderRadius: 6,
        background: 'var(--color-bg-surface, #FFFFFF)',
        marginBottom: 'var(--spacing-3)',
      }}
    >
      <Stack direction="horizontal" justify="between" align="center" wrap="wrap" gap={2}>
        <Stack direction="horizontal" align="center" wrap="wrap" gap={2}>
          <Text weight="medium">{label}</Text>
          {draft.staleBase && (
            <StatusBadge label={`Out of date · Live is v${liveRevision}`} variant="warning" size="small" />
          )}
          {draft.checkStatus === 'failed' && (
            <StatusBadge label="Last test failed" variant="error" size="small" />
          )}
        </Stack>

        {!isReadOnly && canEdit && (
          <Stack direction="horizontal" align="center" wrap="wrap" gap={2}>
            {!isEditMode && (
              <Button
                size="sm"
                variant="secondary"
                label="Continue editing"
                onClick={onContinueEdit ?? onReviewPublish}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              label="Discard"
              isLoading={isDiscarding}
              onClick={() => setConfirmDiscard(true)}
            />
          </Stack>
        )}
      </Stack>
      <ConfirmDialog
        isOpen={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        title="Discard unpublished changes?"
        description="This deletes all unpublished changes for this integration. The live version will stay as it is."
        actionLabel="Discard changes"
        destructive
        isBusy={isDiscarding}
        onConfirm={async () => { setConfirmDiscard(false); onDiscard(); }}
      />
    </section>
  );
};
