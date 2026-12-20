import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import dayjs from 'dayjs';
import { StatusBadge, type StatusBadgeVariant } from '../../../../../components/common/StatusBadge';
import type { IntegrationDraft } from '../../../../../services/api';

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

const CHECK_BADGE: Record<IntegrationDraft['checkStatus'], { label: string; variant: StatusBadgeVariant }> = {
  passed: { label: 'Last tested draft · Passed', variant: 'success' },
  failed: { label: 'Last tested draft · Failed', variant: 'error' },
  stale: { label: 'Last tested draft · Outdated', variant: 'warning' },
  untested: { label: 'Last tested draft · Not tested', variant: 'warning' },
  not_required: { label: 'Last tested draft · No test needed', variant: 'neutral' },
};

export const IntegrationDraftBanner = ({
  liveRevision,
  draft,
  isEditMode = false,
  isReadOnly = false,
  isSimulating = false,
  isDiscarding = false,
  onSimulate,
  onReviewPublish,
  onDiscard,
  onContinueEdit,
}: IntegrationDraftBannerProps) => {
  const checkBadge = draft ? CHECK_BADGE[draft.checkStatus] : null;
  const savedWho = draft?.lastSavedBy?.email || draft?.author?.email;
  const savedWhen = draft?.lastSavedAt ? dayjs(draft.lastSavedAt).format('MMM D, HH:mm') : null;

  return (
    <section
      aria-label="Draft status"
      style={{
        padding: 'var(--spacing-3) var(--spacing-4)',
        border: '1px solid var(--color-border-default, #E2E6EC)',
        borderRadius: 6,
        background: 'var(--color-bg-surface, #FFFFFF)',
        marginBottom: 'var(--spacing-4)',
      }}
    >
      <Stack direction="horizontal" justify="between" align="center" wrap="wrap" gap={3}>
        <Stack direction="vertical" gap={1}>
          <Stack direction="horizontal" align="center" wrap="wrap" gap={2}>
            <StatusBadge label={`Live v${liveRevision}`} variant="success" size="small" />
            {draft ? (
              <>
                <StatusBadge
                  label={`Draft based on v${draft.baseRevision}`}
                  variant={draft.staleBase ? 'warning' : 'info'}
                  size="small"
                />
                {draft.staleBase && (
                  <Badge label={`Out of date · Live is v${liveRevision}`} variant="warning" />
                )}
                {checkBadge && (
                  <StatusBadge label={checkBadge.label} variant={checkBadge.variant} size="small" />
                )}
              </>
            ) : (
              <Text type="supporting" color="secondary">
                No unpublished draft. Editing saves to a draft without changing what is live.
              </Text>
            )}
          </Stack>
          {draft && (
            <Text type="supporting" color="secondary">
              {draft.changedFields.length === 0
                ? 'Draft matches live'
                : `${draft.changedFields.length} changed field${draft.changedFields.length === 1 ? '' : 's'}: ${draft.changedFields.slice(0, 4).join(', ')}${draft.changedFields.length > 4 ? ` +${draft.changedFields.length - 4}` : ''}`}
              {savedWho ? ` · Saved by ${savedWho}` : ''}
              {savedWhen ? ` (${savedWhen})` : ''}
              {draft.lastCheck?.summary ? ` · ${draft.lastCheck.summary}` : ''}
            </Text>
          )}
        </Stack>

        {!isReadOnly && draft && (
          <Stack direction="horizontal" align="center" wrap="wrap" gap={2}>
            {!isEditMode && onContinueEdit && (
              <Button size="sm" variant="secondary" label="Edit draft" onClick={onContinueEdit} />
            )}
            <Button
              size="sm"
              variant="secondary"
              label="Simulate draft (no live request)"
              isLoading={isSimulating}
              onClick={onSimulate}
            />
            <Button
              size="sm"
              variant="ghost"
              label="Discard draft"
              isLoading={isDiscarding}
              onClick={onDiscard}
            />
            <Button
              size="sm"
              variant="primary"
              label="Review & publish"
              onClick={onReviewPublish}
            />
          </Stack>
        )}
      </Stack>
    </section>
  );
};
