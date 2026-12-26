import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import dayjs from 'dayjs';
import type { IntegrationDraft } from '../../../../../services/api';
import { formatDateTime } from '../../../../../utils/format';

interface IntegrationDraftBannerProps {
  liveRevision: number;
  draft: IntegrationDraft | null;
  isEditMode?: boolean;
  isReadOnly?: boolean;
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
  isDiscarding = false,
  onReviewPublish,
  onDiscard,
  onContinueEdit,
}: IntegrationDraftBannerProps) => {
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
            <Badge label={`Out of date · Live is v${liveRevision}`} variant="warning" />
          )}
          {draft.checkStatus === 'failed' && (
            <Badge label="Last test failed" variant="error" />
          )}
        </Stack>

        {!isReadOnly && (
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
              onClick={onDiscard}
            />
          </Stack>
        )}
      </Stack>
    </section>
  );
};
