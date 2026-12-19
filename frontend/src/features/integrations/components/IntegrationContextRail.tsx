import { Suspense, lazy, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useInRouterContext, useSearchParams } from 'react-router-dom';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { ContextRail, Panel } from '../../../design-system/primitives';
import type { IntegrationConfig } from '../../../mocks/types';
import { getLogs } from '../../../services/api';
import { formatDateTime } from '../../../utils/format';
import { useObjectLink } from '../../../utils/object-links';
import './integration-context-rail.css';

const LazyHistoryDrawer = lazy(() =>
  import('../../integration-history/IntegrationHistoryDrawer').then((m) => ({ default: m.IntegrationHistoryDrawer }))
);

interface IntegrationContextRailProps {
  integration: IntegrationConfig;
  /** Optional click handler for opening logs when rendered outside a router. */
  onOpenLogs?: () => void;
}

const hostOf = (url?: string) => {
  if (!url) return '—';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function RailContent({
  integration,
  allLogsAction,
  renderRunTime,
}: {
  integration: IntegrationConfig;
  allLogsAction: ReactNode;
  renderRunTime?: (run: { id: string; createdAt: string }) => ReactNode;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['integration-context-runs', integration.id],
    queryFn: () => getLogs({ integrationId: integration.id, limit: 5 }),
    staleTime: 30_000,
  });

  const runs = data?.data ?? [];

  return (
    <ContextRail label="Integration status">
      <Panel title="Status">
        <dl className="icr-rows">
          <div className="icr-row">
            <dt>State</dt>
            <dd>
              <StatusBadge
                status={integration.isActive ? 'SUCCESS' : 'SKIPPED'}
                label={integration.isActive ? 'Active' : 'Inactive'}
              />
            </dd>
          </div>
          <div className="icr-row">
            <dt>Last updated</dt>
            <dd className="icr-mono">{integration.updatedAt ? formatDateTime(integration.updatedAt) : '—'}</dd>
          </div>
          <div className="icr-row">
            <dt>Event</dt>
            <dd className="icr-mono">{integration.eventType || '—'}</dd>
          </div>
        </dl>
      </Panel>

      <Panel title="Recent runs" actions={allLogsAction}>
        {isLoading ? (
          <p className="icr-muted">Loading runs…</p>
        ) : runs.length === 0 ? (
          <p className="icr-muted">No deliveries yet. Runs appear here once the integration is active.</p>
        ) : (
          <ul className="icr-runs">
            {runs.map((run) => (
              <li key={run.id} className="icr-run">
                {renderRunTime ? (
                  renderRunTime(run)
                ) : (
                  <span className="icr-mono icr-run-time">{formatDateTime(run.createdAt)}</span>
                )}
                <StatusBadge status={run.status} />
                <span className="icr-mono icr-run-latency">
                  {run.responseTimeMs ? `${run.responseTimeMs} ms` : (run.responseStatus ?? '—')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Connection">
        <dl className="icr-rows">
          <div className="icr-row">
            <dt>Host</dt>
            <dd className="icr-mono">{hostOf(integration.targetUrl)}</dd>
          </div>
          <div className="icr-row">
            <dt>Method</dt>
            <dd className="icr-mono">{integration.httpMethod || '—'}</dd>
          </div>
          <div className="icr-row">
            <dt>Auth</dt>
            <dd>{String(integration.outgoingAuthType || 'none').replace(/_/g, ' ').toLowerCase()}</dd>
          </div>
        </dl>
      </Panel>
    </ContextRail>
  );
}

function RoutedRail({ integration, onOpenLogs }: IntegrationContextRailProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const objectLink = useObjectLink();
  const queryClient = useQueryClient();

  const rawRevision = searchParams.get('revision');
  const parsedRevision = rawRevision ? Number(rawRevision) : NaN;
  const revisionFromUrl = Number.isInteger(parsedRevision) && parsedRevision > 0 ? parsedRevision : null;

  const allLogsAction = onOpenLogs ? (
    <button type="button" className="icr-link" onClick={onOpenLogs}>
      All logs
    </button>
  ) : (
    <Link className="icr-link" to={objectLink({ type: 'deliveries', integrationId: integration.id })}>
      All logs
    </Link>
  );

  return (
    <>
      <RailContent
        integration={integration}
        allLogsAction={allLogsAction}
        renderRunTime={(run) => (
          <Link
            className="icr-link icr-mono icr-run-time"
            to={objectLink({ type: 'delivery', id: run.id, integrationId: integration.id, mode: 'inspector' })}
          >
            {formatDateTime(run.createdAt)}
          </Link>
        )}
      />
      {revisionFromUrl !== null ? (
        <Suspense fallback={null}>
          <LazyHistoryDrawer
            open
            integrationId={integration.id}
            initialRevision={revisionFromUrl}
            onClose={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('revision');
              setSearchParams(next);
            }}
            onRestored={() => queryClient.invalidateQueries({ queryKey: ['integration', integration.id] })}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * What this integration is doing right now, beside what is being configured.
 * Configuration pages carry settings only; live state lives here rather than
 * being mixed into the form.
 */
export const IntegrationContextRail = ({ integration, onOpenLogs }: IntegrationContextRailProps) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RoutedRail integration={integration} onOpenLogs={onOpenLogs} />;
  }
  return (
    <RailContent
      integration={integration}
      allLogsAction={
        <button type="button" className="icr-link" onClick={onOpenLogs}>
          All logs
        </button>
      }
    />
  );
};
