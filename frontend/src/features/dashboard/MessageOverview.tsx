import { StatPillRow } from '../../components/common/StatPillRow';
import { cssVar } from '../../design-system/utils';
import { needsDeliveryAttention } from '../../utils/deliveryHealth';
import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { changeFor, comparisonNote, formatChange, type PeriodComparison } from './trend';
import './message-overview.css';
import { RelativeTime } from '../../components/common/RelativeTime';
import { formatDateTime, formatShortDate } from '../../utils/format';

type Receipt = { actor: string; at: string };
type Contributor = {
  id: string;
  /** Missing when the integration is gone or not visible to this person. */
  name?: string;
  scheduled: boolean;
  total: number;
  failed: number;
  lastFailure?: string;
  version: string;
  seen?: Receipt;
};
const metricTone = {
  '': cssVar.text.secondary,
  SUCCESS: cssVar.legacy.success[600],
  FAILED: cssVar.legacy.error[600],
  SKIPPED: cssVar.legacy.warning[700],
} as const;

interface Props {
  data: {
    summary: { total: number; successful: number; failed: number; skipped: number };
    timeline: { key: string; total: number; failed: number }[];
    comparison: PeriodComparison;
    contributors: Contributor[];
    asOf: string;
    canAcknowledge?: boolean;
  };
  filters: Record<string, string>;
  navigate: (path: string) => void;
  acknowledge: (version: string) => Promise<Receipt>;
}

function safeLabel(value: string, fallback: string) {
  return value && !/[.:/@\\]|localhost/i.test(value) ? value : fallback;
}
const plural = (count: number, noun: string) => count + ' ' + noun + (count === 1 ? '' : 's');

function Acknowledgement({ row, acknowledge }: { row: Contributor & { name: string }; acknowledge: Props['acknowledge'] }) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const seen = row.seen || receipt;
  if (seen)
    return (
      <Text type="supporting">
        Seen by {safeLabel(seen.actor, 'a team member')} · <RelativeTime value={seen.at} />
      </Text>
    );
  return (
    <Stack gap={1}>
      <Button
        variant="secondary"
        label="Acknowledge"
        aria-label={'Acknowledge ' + row.name}
        isLoading={pending}
        isDisabled={pending}
        onClick={async () => {
          setPending(true);
          setError(false);
          try {
            setReceipt(await acknowledge(row.version));
          } catch {
            setError(true);
          } finally {
            setPending(false);
          }
        }}
      />
      {error && <span role="alert">Could not record acknowledgement.</span>}
    </Stack>
  );
}

export function MessageOverview({ data, filters, navigate, acknowledge }: Props) {
  const [expanded, setExpanded] = useState(false);
  const open = (extra: Record<string, string> = {}) =>
    navigate('/logs?' + new URLSearchParams({ ...filters, ...extra }));
  const ranked = data.contributors
    .map((row) => ({ ...row, name: row.name || (row.scheduled ? 'Scheduled job' : 'Integration') }))
    .sort((a, b) => b.total - a.total);
  const incidents = ranked.filter((row) => needsDeliveryAttention(row.failed)).sort((a, b) => b.failed - a.failed);
  const jobs = incidents.filter((row) => row.scheduled).length;
  const integrations = incidents.length - jobs;
  const subjects = [integrations && plural(integrations, 'integration'), jobs && plural(jobs, 'job')]
    .filter(Boolean)
    .join(' and ');
  const change = changeFor(data.comparison, 'total');
  const peak = Math.max(1, ...data.timeline.map((point) => point.total));
  const metrics = [
    ['Messages', data.summary.total, ''],
    ['Partner accepted', data.summary.successful, 'SUCCESS'],
    ['Delivery failed', data.summary.failed, 'FAILED'],
    ['Gateway skipped', data.summary.skipped, 'SKIPPED'],
  ] as const;
  return (
    <Stack gap={4} className="message-overview">
      {incidents.length > 0 && (
        <section aria-label="Attention">
          <Stack direction="horizontal" hAlign="between" wrap="wrap" gap={2}>
            <h2>
              {subjects} {incidents.length === 1 ? 'needs' : 'need'} attention
            </h2>
            {incidents.length > 3 && (
              <Button
                variant="ghost"
                label={expanded ? 'Show fewer' : 'All'}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              />
            )}
          </Stack>
          {incidents.slice(0, expanded ? undefined : 3).map((row) => (
            <div className="overview-incident" key={row.version}>
              <Stack gap={1}>
                <Text weight="semibold">{row.name}</Text>
                <Text type="supporting">
                  {row.scheduled ? 'Scheduled job' : 'Integration'} · Last failure{' '}
                  {row.lastFailure && <RelativeTime value={row.lastFailure} />}
                </Text>
              </Stack>
              <Button
                variant="ghost"
                label={plural(row.failed, 'failed message')}
                aria-label={row.name + ' ' + plural(row.failed, 'failed message')}
                onClick={() => open({ integrationId: row.id, status: 'FAILED' })}
              />
              {(row.seen || data.canAcknowledge !== false) && <Acknowledgement row={row} acknowledge={acknowledge} />}
            </div>
          ))}
        </section>
      )}
      <section aria-label="Message outcomes">
        <StatPillRow
          items={metrics.map(([label, count, status]) => ({
            title: label,
            value: count,
            tone: metricTone[status],
            onClick: () => open(status ? { status } : {}),
            ariaLabel: label + ' ' + count.toLocaleString(),
            trend: data.timeline.length > 1 && (status === '' || status === 'FAILED')
              ? data.timeline.map((point) => (status ? point.failed : point.total))
              : undefined,
          }))}
        />
        <Stack direction="horizontal" wrap="wrap" hAlign="between" gap={2}>
          {change ? (
            <Button
              variant="ghost"
              label={'Message volume ' + formatChange(change) + ' vs previous period'}
              onClick={() => open()}
            />
          ) : (
            <Text type="supporting">{comparisonNote(data.comparison)}</Text>
          )}
          <Text type="supporting">Updated {formatDateTime(data.asOf)}</Text>
        </Stack>
        <Text as="p" type="supporting">
          A message can have different outcomes at different destinations.
        </Text>
      </section>
      {data.timeline.length > 0 && (
        <section aria-label="Message volume">
          <h3>Message volume</h3>
          <Text type="supporting">◆ Messages with a failed delivery</Text>
          <div className="overview-timeline">
            {data.timeline.map(({ key, total, failed }) => {
              const hourly = key.length === 2;
              const date = new Date(key + 'T00:00:00');
              const label = hourly
                ? key + ':00'
                : formatShortDate(date);
              const bucket: Record<string, string> = hourly
                ? { hour: String(Number(key)) }
                : { startDate: date.toISOString(), endDate: new Date(date.setHours(23, 59, 59, 999)).toISOString() };
              return (
                <div key={key} className="overview-bucket">
                  <div>
                    {failed > 0 && (
                      <Button
                        variant="ghost"
                        aria-label={label + ' ' + plural(failed, 'failed message')}
                        label={'◆ ' + failed}
                        onClick={() => open({ ...bucket, status: 'FAILED' })}
                      />
                    )}
                  </div>
                  <Button variant="ghost" label={label + ' ' + plural(total, 'message')} onClick={() => open(bucket)}>
                    <span className="overview-bar" aria-hidden="true">
                      <span>{total.toLocaleString()}</span>
                      <svg className="overview-bar-plot" viewBox="0 0 100 100" focusable="false">
                        <rect x="25" y={100 - (total / peak) * 75} width="50" height={(total / peak) * 75} />
                      </svg>
                      <span>{label}</span>
                    </span>
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {ranked.length > 0 && (
        <section aria-label="Largest contributors">
          <h3>Largest contributors</h3>
          <Text type="supporting">Messages by integration or job</Text>
          {ranked.slice(0, 5).map((row) => (
            <div className="overview-rank" key={row.id}>
              <Button
                variant="ghost"
                label={row.name + ' ' + row.total.toLocaleString()}
                aria-label={row.name + ' ' + row.total}
                onClick={() => open({ integrationId: row.id })}
              />
              <div className="overview-rank-track" aria-hidden="true">
                <svg className="overview-rank-plot" viewBox="0 0 100 8" focusable="false">
                  <rect x="0" y="0" width={(row.total / ranked[0].total) * 100} height="8" />
                </svg>
              </div>
            </div>
          ))}
        </section>
      )}
    </Stack>
  );
}
