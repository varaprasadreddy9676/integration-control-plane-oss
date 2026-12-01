import { Card } from '@astryxdesign/core/Card';
import { Stack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import { useAuth } from '../../app/auth-context';
import { useRealtimeIsConnected } from '../../hooks/useRealtimeInvalidation';
import { deriveOverallServiceState, deriveServiceRows, overallServiceLabel, type OverallServiceState, type ServiceState } from './service-health';
import { useGatewayHealth } from './useGatewayHealth';
import './service-status.css';

function dotVariant(state: ServiceState | OverallServiceState): 'success' | 'warning' | 'error' | 'neutral' {
  if (state === 'healthy' || state === 'working') return 'success';
  if (state === 'warning' || state === 'starting' || state === 'attention') return 'warning';
  if (state === 'critical' || state === 'unavailable') return 'error';
  return 'neutral';
}

export function ServiceStatusStrip({ placement = 'dashboard', role }: { placement?: 'dashboard' | 'system-status'; role?: string }) {
  const { data, isLoading, isError } = useGatewayHealth(role);
  const realtimeConnected = useRealtimeIsConnected();
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN'].includes(role || '');
  const overall = deriveOverallServiceState(data, isError, realtimeConnected);
  const rows = data ? deriveServiceRows(data, realtimeConnected) : [];
  const errorLabel = isError ? 'Status unavailable' : 'Checking…';

  return (
    <Card padding={3} variant="default" className={`service-status service-status--${placement}`}>
      <Stack gap={2}>
        <Stack as="header" direction="horizontal" wrap="wrap" hAlign="between" vAlign="center" gap={2}>
          <Stack direction="horizontal" vAlign="center" gap={1.5}>
            <Text as="h2" type="label" weight="semibold">Services</Text>
            <span className="service-status__overall" aria-live="polite" aria-atomic="true">
              <StatusDot variant={dotVariant(overall)} label={overallServiceLabel[overall]} />
              <Text as="span" type="label" weight="semibold">{overallServiceLabel[overall]}</Text>
            </span>
          </Stack>
          {placement === 'dashboard' && isAdmin && (
            <Link className="service-status__link" to="/admin/system-status">View System Status</Link>
          )}
        </Stack>

        {isAdmin ? (
          <ul className="service-status__rows" aria-label="Service health" aria-busy={isLoading}>
            {(isLoading || isError ? ['mongodb', 'clickhouse', 'stageRunner', 'workers', 'queue', 'realtime', 'diskUsage'] : rows.map((row) => row.key)).map((key, index) => {
              const row = rows.find((item) => item.key === key);
              const name = row?.name || ['Database (MongoDB)', 'Log analytics (ClickHouse)', 'Script runner', 'Delivery workers', 'Queue', 'Realtime updates', 'Disk usage'][index];
              const state = row?.state || 'unknown';
              return (
                <li className="service-status__row" key={key}>
                  <div className="service-status__row-main">
                    <Text as="span" type="label" weight="medium">{name}</Text>
                    <span className="service-status__value">
                      <StatusDot variant={dotVariant(state)} label={`${name}: ${row?.label || errorLabel}`} />
                      <Text as="span" type="supporting">{row?.label || errorLabel}</Text>
                    </span>
                  </div>
                  {placement === 'system-status' && row && (
                    <div className="service-status__guidance">
                      <Text as="span" type="supporting">What this means: {row.meaning}</Text>
                      <Text as="span" type="supporting">What to do: {row.action}</Text>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Text as="p" type="supporting" aria-live="polite">
            {isLoading ? 'Checking system health…' : isError ? 'System health is unavailable right now.' : 'Gateway service health summary.'}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

export function HeaderSystemStatus() {
  const { user } = useAuth();
  const { data, isLoading, isError } = useGatewayHealth(user?.role);
  const realtimeConnected = useRealtimeIsConnected();
  const overall = deriveOverallServiceState(data, isError, realtimeConnected);
  const label = isLoading ? 'Starting up' : overallServiceLabel[overall];
  const isAdmin = ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN'].includes(user?.role || '');

  return (
    <Link
      className="header-system-status"
      to={isAdmin ? '/admin/system-status' : '/status/system'}
      aria-label={`System status: ${label}. Open ${isAdmin ? 'Admin, System Status' : 'System Status'}`}
      title={`System status: ${label}`}
    >
      <StatusDot variant={dotVariant(overall)} label={`System status: ${label}`} tooltip={`${label}. Open System Status`} />
    </Link>
  );
}
