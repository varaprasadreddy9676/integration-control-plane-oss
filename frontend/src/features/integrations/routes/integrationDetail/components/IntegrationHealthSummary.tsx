import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import { StatusBadge, type StatusBadgeVariant } from '../../../../../components/common/StatusBadge';
import type { IntegrationHealth } from '../../../../../services/api';
import { needsDeliveryAttention } from '../../../../../utils/deliveryHealth';
import { formatDateTime } from '../../../../../utils/format';
import { buildUrlWithOrgId } from '../../../../../utils/navigation';
import { holdingLabel } from '../../../utils/holdStatus';

export interface IntegrationHealthSummaryProps {
  integrationId: string;
  isActive: boolean;
  holdPaused?: boolean;
  heldWaiting?: number;
  health?: IntegrationHealth;
  available: boolean;
  asOf?: number;
}

function resolveState(
  isActive: boolean,
  holdPaused: boolean | undefined,
  health: IntegrationHealth | undefined,
  available: boolean
): { label: string; variant: StatusBadgeVariant } {
  if (!isActive) return { label: 'Paused', variant: 'neutral' };
  if (holdPaused) return { label: 'Holding', variant: 'warning' };
  if (!available) return { label: 'Health unavailable', variant: 'neutral' };
  if (!health || health.status === 'never') return { label: 'No activity in 7 days', variant: 'neutral' };
  if (health.status === 'silent') return { label: 'Quiet', variant: 'warning' };
  if (health.status === 'failing' || health.status === 'auth-broken') {
    return { label: 'Failing', variant: 'error' };
  }
  if (health.status === 'ok' && (health.attempts24h > 0 || health.attempts7d > 0)) {
    if (needsDeliveryAttention(health.failures24h)) {
      return { label: 'Working', variant: 'warning' };
    }
    return { label: 'Working', variant: 'success' };
  }
  return { label: 'Health unavailable', variant: 'neutral' };
}

/**
 * Compact header state word + 24 h evidence for outbound detail pages (#82 item 2).
 * Example: "Working · 1 failed in 24 h · View failures"
 */
export function IntegrationHealthSummary({
  integrationId,
  isActive,
  holdPaused,
  heldWaiting,
  health,
  available,
  asOf = Date.now(),
}: IntegrationHealthSummaryProps) {
  const state = resolveState(isActive, holdPaused, health, available);

  const failuresUrl = (() => {
    const params = new URLSearchParams({
      integrationId,
      status: 'FAILED',
      startDate: new Date(asOf - 24 * 60 * 60 * 1000).toISOString(),
      endDate: new Date(asOf).toISOString(),
    });
    return buildUrlWithOrgId(`/logs?${params.toString()}`);
  })();

  let evidence: React.ReactNode = null;
  if (!isActive) {
    evidence = null;
  } else if (holdPaused) {
    evidence = holdingLabel(heldWaiting);
  } else if (available && health && health.status !== 'never') {
    if (health.status === 'auth-broken') {
      const code = health.reason?.match(/\b(401|403)\b/)?.[1];
      evidence = (
        <>
          {code ? `Partner returned ${code}` : 'Partner refused the request'}
          {health.lastAttemptAt ? ` at ${formatDateTime(health.lastAttemptAt)}` : ''}
          {' · '}
          <Link to={failuresUrl}>View failures</Link>
        </>
      );
    } else if (health.status === 'silent' && health.silenceHours != null) {
      evidence = `Last attempt ${health.silenceHours} h ago`;
    } else if (health.failures24h > 0) {
      evidence = (
        <>
          <Text as="span" type="supporting" color="secondary" hasTabularNumbers>
            {health.failures24h} failed in 24 h
          </Text>
          {' · '}
          <Link to={failuresUrl}>View failures</Link>
        </>
      );
    } else if (health.attempts24h > 0) {
      evidence = (
        <Text as="span" type="supporting" color="secondary" hasTabularNumbers>
          {health.attempts24h} {health.attempts24h === 1 ? 'sent' : 'sent'} in 24 h
        </Text>
      );
    }
  }

  return (
    <Stack direction="horizontal" align="center" gap={2} wrap="wrap">
      <StatusBadge label={state.label} variant={state.variant} showIcon={false} size="small" />
      {evidence && (
        <Text as="span" type="supporting" color="secondary">
          {evidence}
        </Text>
      )}
    </Stack>
  );
}
