import { Fragment, useMemo, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { ContextRail, Panel } from '../../../design-system/primitives';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { formatDateTime } from '../../../utils/format';
import { nextRun, scheduleText } from './schedule';
import '../../integrations/components/integration-context-rail.css';

function Rows({ values }: { values: Record<string, ReactNode> }) {
  return (
    <Panel>
      <dl className="job-values">
        {Object.entries(values).map(([label, value]) => (
          <Fragment key={label}>
            <dt>
              <Text color="secondary">{label}</Text>
            </dt>
            <dd>{value || '—'}</dd>
          </Fragment>
        ))}
      </dl>
    </Panel>
  );
}

function code(value: unknown) {
  return value ? (
    <pre className="job-code">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
  ) : null;
}

export function JobReadView({ job, tab }: { job: any; tab: string }) {
  const next = useMemo(() => (tab === 'schedule' && job?.isActive ? nextRun(job) : undefined), [job, tab]);
  if (!job) return null;
  const source = job.dataSource || {};
  const dest = job.destination || {};
  const script = job.direction === 'SCRIPT_JOB';
  switch (tab) {
    case 'basic':
      return (
        <Rows
          values={{
            'Job name': job.name,
            Category: job.type === 'SCRIPT_JOB' ? 'Script job' : job.type?.replace(/_/g, ' '),
            'How it runs': script ? 'Script job' : 'Scheduled job',
            Description: job.description,
          }}
        />
      );
    case 'schedule':
      return (
        <Rows
          values={{
            Schedule: (
              <>
                {scheduleText(job.schedule)}
                {job.schedule?.expression && (
                  <div>
                    <code>{job.schedule.expression}</code>
                  </div>
                )}
              </>
            ),
            ...(next && { 'Next run': next }),
          }}
        />
      );
    case 'datasource':
      return (
        <Rows
          values={{
            Source: source.type,
            ...(source.type === 'API'
              ? {
                  URL: source.url,
                  Method: source.method,
                  Headers: Object.keys(source.headers || {}).join(', '),
                  Body: source.body ? 'Configured' : 'None',
                }
              : {
                  Connection: source.connectionString ? 'Configured' : source.host || source.hostname || 'Default',
                  Port: source.port,
                  Database: source.database,
                  ...(source.type === 'MONGODB'
                    ? { Collection: source.collection, Pipeline: code(source.pipeline) }
                    : { Query: code(source.query) }),
                }),
          }}
        />
      );
    case 'transformation':
      return (
        <Rows
          values={
            script
              ? {
                  Runtime: job.runtime === 'NODE_PROCESS' ? 'Node.js process' : 'Managed sandbox',
                  Script: code(job.script),
                  'Environment variables': job.environmentVariables?.map(({ key }: { key: string }) => key).join(', '),
                  Dependencies: job.dependencies
                    ?.map(({ name, version }: { name: string; version: string }) => `${name}@${version}`)
                    .join(', '),
                  'Installation status': job.depsStatus,
                }
              : { 'Transformation script': code(job.transformation?.script) }
          }
        />
      );
    case 'target':
      return (
        <Rows
          values={{
            Destination: (job.destinationType || 'HTTP_API').replace(/_/g, ' '),
            ...(job.destinationType === 'SQL_WRITE'
              ? { Query: code(dest.query) }
              : job.destinationType === 'MONGODB_WRITE'
                ? { Collection: dest.collection, Operation: dest.operation, Filter: code(dest.filter) }
                : job.destinationType === 'INTERNAL_EVENT'
                  ? { Event: dest.eventType }
                  : { URL: job.targetUrl, Method: job.httpMethod || 'POST' }),
          }}
        />
      );
    case 'auth':
      return (
        <Rows
          values={{
            Authentication:
              job.destinationType && job.destinationType !== 'HTTP_API'
                ? 'Not required'
                : job.outgoingAuthType || 'None',
          }}
        />
      );
    default:
      return null;
  }
}

export function RecentRuns({
  runs,
  loading,
  failed = false,
  onRetry,
  onHistory,
}: {
  runs: { id?: string; _id?: string; startedAt: string; status: string }[];
  loading: boolean;
  /** The runs could not be loaded, which is not the same as having none. */
  failed?: boolean;
  onRetry?: () => void;
  onHistory: () => void;
}) {
  return (
    <ContextRail label="Recent runs">
      <Panel
        title="Recent runs"
        actions={
          <a className="icr-link" href="#scheduled-job-tab-history" onClick={onHistory}>
            Execution history
          </a>
        }
      >
        {loading ? (
          'Loading runs…'
        ) : failed ? (
          <>
            <Text display="block">The runs could not be loaded.</Text>
            {onRetry && <Button label="Try again" variant="secondary" size="sm" onClick={onRetry} />}
          </>
        ) : !runs.length ? (
          'No runs yet'
        ) : (
          <ul className="icr-runs">
            {runs.slice(0, 5).map((run) => (
              <li key={run._id || run.id || run.startedAt} className="icr-run">
                <span className="icr-run-time">{formatDateTime(run.startedAt)}</span>
                <StatusBadge status={run.status} size="small" />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </ContextRail>
  );
}
