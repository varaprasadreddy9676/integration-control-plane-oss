import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { StatePanel } from '../../../../../components/common/StatePanel';
import { StatusBadge } from '../../../../../components/common/StatusBadge';
import type {
  IntegrationDraftPublishConflict,
  IntegrationDraftReview,
  IntegrationDraftThreeWayField,
} from '../../../../../services/api';

interface PublishReviewDrawerProps {
  open: boolean;
  onClose: () => void;
  review: IntegrationDraftReview | null;
  reviewLoading?: boolean;
  reviewError?: boolean;
  conflict: IntegrationDraftPublishConflict | null;
  isPublishing: boolean;
  isRebasing: boolean;
  isSimulating?: boolean;
  onPublish: () => void;
  onRebase: () => void;
  onSimulate: () => void;
  onDiscard?: () => void;
}

const formatDisplayValue = (value: unknown, secret?: boolean): string => {
  if (secret) return 'Hidden';
  if (value === undefined) return '—';
  if (typeof value === 'string') return value || '""';
  return JSON.stringify(value);
};

const ThreeWayTable = ({
  baseRevision,
  liveRevision,
  fields,
}: {
  baseRevision: number;
  liveRevision: number;
  fields: IntegrationDraftThreeWayField[];
}) => (
  <Stack direction="vertical" gap={2}>
    <Heading level={4}>Three-way comparison (v{baseRevision} → live v{liveRevision} vs your draft)</Heading>
    <div style={{ overflowX: 'auto', border: '1px solid var(--color-border-default, #E2E6EC)', borderRadius: 6 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--font-size-xs, 12px)' }}>
        <thead>
          <tr style={{ background: 'var(--color-bg-muted, #F7F8FA)', textAlign: 'left' }}>
            <th style={{ padding: '8px 10px' }}>Field</th>
            <th style={{ padding: '8px 10px' }}>Base v{baseRevision}</th>
            <th style={{ padding: '8px 10px' }}>Live v{liveRevision}</th>
            <th style={{ padding: '8px 10px' }}>Your draft</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr
              key={field.path}
              style={{
                borderTop: '1px solid var(--color-border-default, #E2E6EC)',
                background: field.conflict ? 'var(--color-status-warning-bg, #FFF7E6)' : undefined,
              }}
            >
              <td style={{ padding: '8px 10px', fontFamily: 'var(--font-mono, monospace)' }}>
                {field.path}
                {field.conflict && (
                  <div style={{ marginTop: 4 }}>
                    <Badge label="Conflict" variant="warning" />
                  </div>
                )}
              </td>
              <td style={{ padding: '8px 10px', wordBreak: 'break-word' }}>{formatDisplayValue(field.base, field.secret)}</td>
              <td style={{ padding: '8px 10px', wordBreak: 'break-word' }}>{formatDisplayValue(field.live, field.secret)}</td>
              <td style={{ padding: '8px 10px', wordBreak: 'break-word' }}>{formatDisplayValue(field.draft, field.secret)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </Stack>
);

export const PublishReviewDrawer = ({
  open,
  onClose,
  review,
  reviewLoading = false,
  reviewError = false,
  conflict,
  isPublishing,
  isRebasing,
  isSimulating = false,
  onPublish,
  onRebase,
  onSimulate,
  onDiscard,
}: PublishReviewDrawerProps) => {
  const activeConflict =
    conflict ||
    (review?.conflict
      ? {
          conflict: true as const,
          code: 'PUBLISH_CONFLICT' as const,
          error: `Live moved from v${review.conflict.baseRevision} to v${review.conflict.liveRevision}.`,
          baseRevision: review.conflict.baseRevision,
          liveRevision: review.conflict.liveRevision,
          threeWay: {
            baseRevision: review.conflict.baseRevision,
            liveRevision: review.conflict.liveRevision,
            ...review.conflict.threeWay,
          },
        }
      : null);

  const canPublish = Boolean(review?.canPublish) && !activeConflict;

  return (
    <Drawer
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      label="Review and publish draft"
      width={680}
      padding={0}
    >
      <Layout
        header={<DrawerHeader title="Review changes before publish" onOpenChange={(next) => !next && onClose()} />}
        content={
          <LayoutContent padding={4}>
            {reviewLoading && !activeConflict ? (
              <StatePanel glyph="connecting" tone="busy" size="compact" title="Preparing publish review" />
            ) : reviewError && !activeConflict ? (
              <StatePanel
                glyph="disrupted"
                tone="critical"
                size="compact"
                title="Could not load publish review"
                description="Your live integration was not changed."
              />
            ) : activeConflict ? (
              <Stack direction="vertical" gap={4}>
                <Banner
                  status="warning"
                  title="Live integration changed while you were editing"
                  description={activeConflict.error}
                  collapsible={false}
                />
                {activeConflict.threeWay && activeConflict.threeWay.fields.length > 0 && (
                  <ThreeWayTable
                    baseRevision={activeConflict.threeWay.baseRevision}
                    liveRevision={activeConflict.threeWay.liveRevision}
                    fields={activeConflict.threeWay.fields}
                  />
                )}
                <Stack direction="horizontal" gap={2} wrap="wrap">
                  <Button
                    variant="primary"
                    label={`Reload live v${activeConflict.liveRevision ?? ''} (keep non-sensitive edits)`}
                    isLoading={isRebasing}
                    onClick={onRebase}
                  />
                  {onDiscard && (
                    <Button variant="ghost" label="Discard draft" onClick={onDiscard} />
                  )}
                </Stack>
              </Stack>
            ) : review ? (
              <Stack direction="vertical" gap={4}>
                <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                  <StatusBadge label={`Live v${review.liveRevision}`} variant="success" size="small" />
                  {review.draft && (
                    <StatusBadge label={`Draft based on v${review.draft.baseRevision}`} variant="info" size="small" />
                  )}
                  {review.changeKind === 'label_only' ? (
                    <Badge label="Label-only change: no simulation needed" variant="neutral" />
                  ) : review.checks.status === 'passed' ? (
                    <StatusBadge label="Simulation passed for current draft" variant="success" size="small" />
                  ) : review.checks.status === 'failed' ? (
                    <StatusBadge label="Failing check blocks publish" variant="error" size="small" />
                  ) : (
                    <StatusBadge
                      label={review.checks.status === 'stale' ? 'Simulation outdated' : 'Simulation required'}
                      variant="warning"
                      size="small"
                    />
                  )}
                </Stack>

                {review.blockingReasons.length > 0 && (
                  <Banner
                    status={review.checks.status === 'failed' || !review.validation.valid ? 'error' : 'warning'}
                    title="Publish blocked"
                    description={review.blockingReasons[0]}
                    collapsible={false}
                  >
                    <Stack direction="vertical" gap={1}>
                      {review.blockingReasons.slice(1).map((reason) => (
                        <Text key={reason} type="supporting">
                          {reason}
                        </Text>
                      ))}
                      {review.requiresSimulation && review.checks.status !== 'passed' && (
                        <div>
                          <Button
                            size="sm"
                            variant="secondary"
                            label="Simulate draft (no live request)"
                            isLoading={isSimulating}
                            onClick={onSimulate}
                          />
                        </div>
                      )}
                    </Stack>
                  </Banner>
                )}

                <Stack direction="vertical" gap={2}>
                  <Heading level={4}>Changed fields ({review.changes.length})</Heading>
                  {review.changes.length === 0 ? (
                    <Text type="supporting" color="secondary">No field changes in this draft.</Text>
                  ) : (
                    <Stack direction="vertical" gap={1}>
                      {review.changes.map((c) => (
                        <div
                          key={c.path}
                          style={{
                            padding: '6px 10px',
                            border: '1px solid var(--color-border-default, #E2E6EC)',
                            borderRadius: 6,
                          }}
                        >
                          <Stack direction="horizontal" justify="between" gap={2} wrap="wrap">
                            <Text type="code" size="sm">{c.path}</Text>
                            <Badge label={c.kind} variant="neutral" />
                          </Stack>
                          <Text type="supporting" color="secondary">
                            {formatDisplayValue(c.before, c.secret)} → {formatDisplayValue(c.after, c.secret)}
                          </Text>
                        </div>
                      ))}
                    </Stack>
                  )}
                </Stack>

                <Divider />

                <Stack direction="vertical" gap={2}>
                  <Heading level={4}>Affected destinations and destination changes</Heading>
                  {review.destinationChanges.length === 0 && review.affectedDestinations.length === 0 ? (
                    <Text type="supporting" color="secondary">No destination behaviour or endpoint changes.</Text>
                  ) : (
                    <Stack direction="vertical" gap={1}>
                      {review.destinationChanges.map((dest, idx) => (
                        <Text key={`${dest.id || dest.name}-${idx}`} type="supporting">
                          {dest.name}{dest.id ? ` (${dest.id})` : ''}: {dest.kind}
                          {dest.changedFields && dest.changedFields.length > 0
                            ? ` (${dest.changedFields.join(', ')})`
                            : ''}
                        </Text>
                      ))}
                    </Stack>
                  )}
                </Stack>

                <Divider />

                <Stack direction="vertical" gap={2}>
                  <Heading level={4}>Pending work</Heading>
                  <Text type="supporting" color="secondary">
                    {review.pendingWork.note}
                    {review.pendingWork.queuedDeliveries > 0
                      ? ` ${review.pendingWork.queuedDeliveries} queued/retrying deliveries.`
                      : ''}
                    {review.pendingWork.stageJobs.totals.keepOldVersion > 0
                      ? ` ${review.pendingWork.stageJobs.totals.keepOldVersion} scheduled stage checks keep their previous definition.`
                      : ''}
                  </Text>
                </Stack>

                <Divider />

                <Stack direction="vertical" gap={2}>
                  <Heading level={4}>Permissions and validation</Heading>
                  <Stack direction="horizontal" gap={2} wrap="wrap">
                    <StatusBadge
                      label={review.permissions.ok ? 'Permissions verified' : `Missing: ${review.permissions.missing.join(', ')}`}
                      variant={review.permissions.ok ? 'success' : 'error'}
                      size="small"
                    />
                    <StatusBadge
                      label={review.validation.valid ? 'Validation passed' : `${review.validation.errors.length} validation error(s)`}
                      variant={review.validation.valid ? 'success' : 'error'}
                      size="small"
                    />
                  </Stack>
                  {!review.validation.valid && (
                    <Stack direction="vertical" gap={1}>
                      {review.validation.errors.map((err, i) => (
                        <Text key={`${err.path}-${i}`} type="supporting" color="secondary">
                          {err.path}: {err.message}
                        </Text>
                      ))}
                    </Stack>
                  )}
                </Stack>
              </Stack>
            ) : null}
          </LayoutContent>
        }
        footer={
          <LayoutFooter padding={4}>
            <Stack direction="horizontal" justify="end" gap={2}>
              <Button variant="ghost" label="Cancel" onClick={onClose} />
              <Button
                variant="primary"
                label="Publish"
                isDisabled={!canPublish || isPublishing}
                isLoading={isPublishing}
                onClick={onPublish}
              />
            </Stack>
          </LayoutFooter>
        }
      />
    </Drawer>
  );
};
