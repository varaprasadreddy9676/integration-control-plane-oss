import { needsDeliveryAttention } from '../../../utils/deliveryHealth';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import { prefetchDetailRoute } from '../../../app/route-prefetch';
import { ConfigurationRow } from '../../../components/common/ConsoleRows';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { markMorphSource } from '../../../design-system/view-transition';
import type { IntegrationConfig } from '../../../mocks/types';
import type { IntegrationHealth } from '../../../services/api';
import { formatDateTime } from '../../../utils/format';
import { buildUrlWithOrgId } from '../../../utils/navigation';
import { holdingLabel } from '../utils/holdStatus';

export function integrationPurpose({ eventType, provider, actions }: IntegrationConfig) {
  const event = eventType?.trim().replace(/[_-]+/g, ' ').toLowerCase();
  const trigger =
    event === 'visit closed' ? 'a visit closes' : event ? `the “${event}” event occurs` : 'an event arrives';
  const destination =
    actions && actions.length > 1 ? `${actions.length} destinations` : provider?.trim() || 'the partner';
  return `When ${trigger}, send to ${destination}.`;
}

export function rowHealth(active: boolean, health: IntegrationHealth | undefined, available: boolean) {
  if (!active) return { state: 'Paused', tone: 'neutral' } as const;
  if (!available) return { state: 'Health unavailable', tone: 'neutral' } as const;
  // The endpoint returns only integrations with traffic in its seven-day window.
  if (!health || health.status === 'never') return { state: 'No activity in 7 days', tone: 'neutral' } as const;
  if (health.status === 'silent') return { state: 'Quiet', tone: 'warning' } as const;
  if (health.status === 'failing' || health.status === 'auth-broken')
    return { state: 'Failing', tone: 'error' } as const;
  if (health.status === 'ok' && (health.attempts24h > 0 || health.attempts7d > 0)) {
    if (needsDeliveryAttention(health.failures24h)) {
      return { state: `Working · ${health.failures24h} failed`, tone: 'warning' } as const;
    }
    return { state: 'Working', tone: 'success' } as const;
  }
  return { state: 'Health unavailable', tone: 'neutral' } as const;
}

function Evidence({ health, id, asOf }: { health: IntegrationHealth; id: string; asOf: number }) {
  const { attempts24h, failures24h, lastAttemptAt, silenceHours } = health;
  if (health.status === 'auth-broken') {
    const code = health.reason?.match(/\b(401|403)\b/)?.[1];
    return (
      <>
        {code ? `Partner returned ${code}` : 'Partner refused the request'}
        {lastAttemptAt && ` at ${formatDateTime(lastAttemptAt)}`} ·{' '}
        <Link to={buildUrlWithOrgId(`/integrations/${id}`)}>Review authentication</Link>
      </>
    );
  }
  if (health.status === 'silent' && silenceHours != null) return `Last attempt ${silenceHours} h ago`;
  const params = new URLSearchParams({
    integrationId: id,
    status: 'FAILED',
    startDate: new Date(asOf - 24 * 60 * 60 * 1000).toISOString(),
    endDate: new Date(asOf).toISOString(),
  });
  return (
    <>
      <Text hasTabularNumbers>
        {attempts24h} {attempts24h === 1 ? 'attempt' : 'attempts'} in 24 h
      </Text>
      {failures24h > 0 && (
        <>
          {' '}
          ·{' '}
          <Link to={buildUrlWithOrgId(`/logs?${params}`)}>
            View {failures24h} {failures24h === 1 ? 'failure' : 'failures'}
          </Link>
        </>
      )}
      {attempts24h === 0 && lastAttemptAt && ` · Last attempt ${formatDateTime(lastAttemptAt)}`}
    </>
  );
}

export function IntegrationHealthRow({
  record,
  health,
  available,
  asOf,
}: {
  record: IntegrationConfig;
  health?: IntegrationHealth;
  available: boolean;
  asOf: number;
}) {
  // A held integration is neither working nor paused: new events are stored, not sent.
  const holding = record.isActive && record.holdPaused === true;
  const status = holding ? ({ state: 'Holding', tone: 'warning' } as const) : rowHealth(record.isActive, health, available);
  return (
    <ConfigurationRow
      {...status}
      name={record.name}
      nameContent={
        <>
          <Link
            to={buildUrlWithOrgId(`/integrations/${record.id}`)}
            state={{ title: record.name }}
            onClick={(event) => markMorphSource(event.currentTarget)}
            onMouseEnter={() => prefetchDetailRoute('integration')}
            onFocus={() => prefetchDetailRoute('integration')}
          >
            <Text as="span" color="accent" weight="semibold">
              {record.name}
            </Text>
          </Link>
          {record.isInherited && <StatusBadge status="INHERITED" size="small" />}
          <Text as="div" type="supporting" color="secondary">
            {record.scope === 'INCLUDE_CHILDREN' ? 'This organization and its branches' : 'This organization'}
            {!!record.excludedOrgUnits?.length && ` · ${record.excludedOrgUnits.length} excluded`}
          </Text>
        </>
      }
      description={integrationPurpose(record)}
      evidence={
        holding ? (
          holdingLabel(record.heldWaiting)
        ) : status.state === 'Paused' ? (
          'Integration disabled'
        ) : status.state === 'Health unavailable' ? (
          'No health data available'
        ) : !health || health.status === 'never' ? (
          '0 attempts in 7 days'
        ) : (
          <Evidence health={health} id={record.id} asOf={asOf} />
        )
      }
      lastChange={formatDateTime(record.updatedAt)}
    />
  );
}
