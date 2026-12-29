import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import type { IntegrationRestoreReview } from '../../services/api';

interface RestoreReviewDrawerProps {
  open: boolean;
  revision: number | null;
  review: IntegrationRestoreReview | null;
  isLoading: boolean;
  isError: boolean;
  conflictError: string | null;
  isRestoring: boolean;
  canRestore?: boolean;
  onClose: () => void;
  onReload: () => void;
  onConfirm: () => void;
}

const formatDisplayValue = (value: unknown, secret?: boolean): string => {
  if (secret) return 'Hidden';
  if (value === undefined) return '—';
  if (typeof value === 'string') return value || '""';
  return JSON.stringify(value);
};

export const RestoreReviewDrawer = ({
  open,
  revision,
  review,
  isLoading,
  isError,
  conflictError,
  isRestoring,
  canRestore = false,
  onClose,
  onReload,
  onConfirm,
}: RestoreReviewDrawerProps) => {
  const title =
    revision !== null ? `Restore revision ${revision} as a new revision` : 'Review revision restore';
  const canConfirm = Boolean(review) && !isLoading && !isError && !conflictError && !isRestoring;

  return (
    <Drawer
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      label={title}
      width={640}
      padding={0}
    >
      <Layout
        header={<DrawerHeader title={title} onOpenChange={(next) => !next && onClose()} />}
        content={
          <LayoutContent padding={4}>
            {isLoading ? (
              <StatePanel glyph="connecting" tone="busy" size="compact" title="Preparing restore review" />
            ) : isError ? (
              <StatePanel
                glyph="disrupted"
                tone="critical"
                size="compact"
                title="Could not load restore review"
                description="Your live integration was not changed."
                actions={<Button size="sm" variant="secondary" label="Retry" onClick={onReload} />}
              />
            ) : review ? (
              <Stack direction="vertical" gap={4}>
                <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                  <StatusBadge label={`Live v${review.liveRevision}`} variant="success" size="small" />
                  <StatusBadge label={`Restoring from v${review.revision}`} variant="info" size="small" />
                  {review.hasActiveDraft && <StatusBadge label="Active draft will become outdated" variant="warning" size="small" />}
                </Stack>

                {conflictError && (
                  <Banner
                    status="warning"
                    title="Live integration changed"
                    description={conflictError}
                    collapsible={false}
                  >
                    <div>
                      <Button size="sm" variant="secondary" label="Reload review" onClick={onReload} />
                    </div>
                  </Banner>
                )}

                <Banner
                  status="warning"
                  title="Review before restoring"
                  description="Restoring saves this snapshot as a new revision. The current configuration stays in history."
                  collapsible={false}
                >
                  <Stack direction="vertical" gap={1}>
                    {review.warnings.map((warning) => (
                      <Text key={warning} type="supporting">
                        {warning}
                      </Text>
                    ))}
                  </Stack>
                </Banner>

                <Stack direction="vertical" gap={2}>
                  <Heading level={4}>Changed fields ({review.changes.length})</Heading>
                  {review.changes.length === 0 ? (
                    <Text type="supporting" color="secondary">
                      This revision matches the current configuration.
                    </Text>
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
                            <Text type="code" size="sm">
                              {c.path}
                            </Text>
                            <StatusBadge label={c.kind} variant="neutral" size="small" />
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
                  <Heading level={4}>Affected destinations</Heading>
                  {review.destinationChanges.length === 0 && review.affectedDestinations.length === 0 ? (
                    <Text type="supporting" color="secondary">
                      No destination changes.
                    </Text>
                  ) : (
                    <Stack direction="vertical" gap={1}>
                      {review.destinationChanges.map((dest, idx) => (
                        <Text key={`${dest.id || dest.name}-${idx}`} type="supporting">
                          {dest.name}
                          {dest.id ? ` (${dest.id})` : ''}: {dest.kind}
                          {dest.changedFields && dest.changedFields.length > 0
                            ? ` (${dest.changedFields.join(', ')})`
                            : ''}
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
              {canRestore && <Button
                variant="primary"
                label={title}
                isDisabled={!canConfirm}
                isLoading={isRestoring}
                onClick={onConfirm}
              />}
            </Stack>
          </LayoutFooter>
        }
      />
    </Drawer>
  );
};
