import { needsDeliveryAttention } from '../../../utils/deliveryHealth';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import { prefetchDetailRoute } from '../../../app/route-prefetch';
import type { RowTableColumn } from '../../../components/common/RowTable';
import { MetaTag } from '../../../components/common/MetaTag';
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
  if (!active) return { state: 'Inactive', tone: 'neutral' } as const;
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

const singleLine = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } as const;

/** Names and descriptions may take two lines, so they stay readable without the table scrolling sideways. */
const twoLines = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as const;

function Evidence({ health, id, asOf }: { health: IntegrationHealth; id: string; asOf: number }) {
  const { attempts24h, failures24h, lastAttemptAt, silenceHours } = health;
  const params = new URLSearchParams({
    integrationId: id,
    status: 'FAILED',
    startDate: new Date(asOf - 24 * 60 * 60 * 1000).toISOString(),
    endDate: new Date(asOf).toISOString(),
  });
  const code = health.reason?.match(/\b(401|403)\b/)?.[1];
  const attempts = `${attempts24h} ${attempts24h === 1 ? 'attempt' : 'attempts'} in 24 h`;
  let evidence = attempts;
  if (health.status === 'auth-broken') evidence = code ? `Partner returned ${code}` : 'Partner refused the request';
  else if (health.status === 'silent' && silenceHours != null) evidence = `Last attempt ${silenceHours} h ago`;
  else if (health.status === 'failing' && failures24h > 0) evidence = `${failures24h} failed`;
  const detail = [evidence, attempts, `${failures24h} failed`, lastAttemptAt && `Last attempt ${formatDateTime(lastAttemptAt)}`];
  return (
    <div title={[...new Set(detail.filter(Boolean))].join(' · ')} style={{ display: 'flex', gap: 'var(--spacing-2)', whiteSpace: 'nowrap' }}>
      <span style={singleLine}>
        {health.status === 'auth-broken' ? (
          <Link aria-label="Review authentication" to={buildUrlWithOrgId(`/integrations/${id}`)}>{evidence}</Link>
        ) : <Text hasTabularNumbers>{evidence}</Text>}
      </span>
      {failures24h > 0 && <Link to={buildUrlWithOrgId(`/logs?${params}`)}>View failures</Link>}
    </div>
  );
}

export function integrationColumns(
  healthById: Map<string, IntegrationHealth>,
  available: boolean,
  asOf: number
): RowTableColumn<IntegrationConfig>[] {
  return [
    {
      key: 'name',
      header: 'Name',
      width: 'minmax(10rem, 1.6fr)',
      render: (record) => (
        <>
          <Link
            style={twoLines}
            title={record.name}
            to={buildUrlWithOrgId(`/integrations/${record.id}`)}
            state={{ title: record.name }}
            onClick={(event) => markMorphSource(event.currentTarget)}
            onMouseEnter={() => prefetchDetailRoute('integration')}
            onFocus={() => prefetchDetailRoute('integration')}
          >
            <Text as="span" color="accent" weight="semibold">{record.name}</Text>
          </Link>
          <div style={singleLine} title={[
            record.eventType,
            record.scope === 'INCLUDE_CHILDREN' ? 'This organization and its branches' : 'This organization',
            record.excludedOrgUnits?.length && `${record.excludedOrgUnits.length} excluded`,
          ].filter(Boolean).join(' · ')}>
            {record.isInherited && <StatusBadge status="INHERITED" size="small" />}
            {record.eventType && <MetaTag variant="event" size="small">{record.eventType}</MetaTag>}
          </div>
        </>
      ),
    },
    {
      key: 'purpose',
      header: 'What it does',
      width: 'minmax(10rem, 2fr)',
      render: (record) => {
        const purpose = integrationPurpose(record);
        return <div style={twoLines} title={purpose}><Text>{purpose}</Text></div>;
      },
    },
    {
      key: 'state',
      header: 'State',
      width: '9rem',
      render: (record) => {
        const { state, tone } = record.isActive && record.holdPaused
          ? { state: 'Paused', tone: 'warning' as const }
          : rowHealth(record.isActive, healthById.get(record.id), available);
        return <div style={singleLine} title={state}><StatusBadge status={state} label={state} variant={tone} size="small" /></div>;
      },
    },
    {
      key: 'evidence',
      header: 'Last 24 h',
      width: 'minmax(8rem, 1fr)',
      render: (record) => {
        const health = healthById.get(record.id);
        const summary = record.holdPaused ? holdingLabel(record.heldWaiting)
          : !record.isActive ? 'Integration disabled'
          : !available ? 'No health data available'
          : !health || health.status === 'never' ? '0 attempts in 7 days' : undefined;
        if (summary || !health) return <div style={twoLines} title={summary}>{summary}</div>;
        return <Evidence health={health} id={record.id} asOf={asOf} />;
      },
    },
    {
      key: 'changed',
      header: 'Last change',
      width: '6.5rem',
      render: (record) => {
        const changed = formatDateTime(record.updatedAt);
        return <div title={changed}><Text type="supporting">{changed}</Text></div>;
      },
    },
  ];
}
