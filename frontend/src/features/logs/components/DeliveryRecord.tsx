import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { PartialState } from '../../../components/common/ConsoleStates';
import { getStatusLabel } from '../../../components/common/StatusBadge';
import type { DeliveryLog } from '../../../mocks/types';
import { getDeliveryTrace } from '../../../services/api';
import type { StageRun } from '../../../services/stages-api';
import { formatDateTimeWithSeconds } from '../../../utils/format';
import { useObjectLink } from '../../../utils/object-links';
import { outcomeLabel, recipientLabel } from '../utils/outcomeLabel';
import { reconcileAttempts } from './DeliveryTrace';
import './delivery-record.css';

/** The integration tab that holds its sign-in details. */
export const signInTab = (log: Pick<DeliveryLog, 'integrationConfig'>) =>
  (log.integrationConfig?.actions?.length ? 'authentication' : 'whatHappens');

function settingFor(log: DeliveryLog) {
  if (log.direction === 'INBOUND') return null;
  const category = log.errorCategory?.toUpperCase() ?? '';
  if (category.includes('TRANSFORM')) return ['transformation', 'Review transformation'];
  if (category.includes('AUTH') || [401, 403].includes(log.responseStatus ?? 0)) {
    return [signInTab(log), 'Check the sign-in details'];
  }
  if (category.includes('CONFIG') || category.includes('DESTINATION')) return ['whatHappens', 'Review destination'];
  return null;
}

export function DeliveryRecord({ log, runs, revision, hasRevisionLink, orgId, restricted, onCopy, attempt }: {
  log: DeliveryLog;
  runs?: StageRun[];
  revision?: number;
  hasRevisionLink?: boolean;
  orgId: number;
  restricted: boolean;
  onCopy?: () => void;
  attempt?: number;
}) {
  const link = useObjectLink(orgId);
  const trace = useQuery({
    queryKey: ['delivery-trace', orgId, log.id],
    queryFn: () => getDeliveryTrace(log.id),
    enabled: !restricted,
    retry: false,
    staleTime: 60_000,
  });
  const { attempts, attemptCount } = reconcileAttempts(restricted ? undefined : trace.data, log, runs);
  const first = attempts[0]?.responseStatus;
  const outcome = log.partnerOutcome === 'accepted' ? 'Partner accepted' : outcomeLabel(log) || getStatusLabel(log.status);
  const sentence = outcome + (attemptCount ? ` on attempt ${attemptCount}` : '') + '.' +
    (attemptCount > 1 && first ? ` The first attempt returned HTTP ${first}.` : '');
  const setting = settingFor(log);
  const events = attempts.flatMap(item => [
    { at: item.startedAt, number: item.attempt, title: `Attempt ${item.attempt}`,
      result: item.responseStatus ? `HTTP ${item.responseStatus}` : getStatusLabel(item.status) },
    ...item.steps.map(step => ({
      at: step.startedAt, number: item.attempt, title: step.name,
      result: [step.status, step.durationMs != null && `${step.durationMs} ms`].filter(Boolean).join(' · '),
    })),
  ]);
  return <section className="delivery-record" aria-label="Delivery record">
    <Text weight="semibold">{sentence}</Text>
    <dl className="delivery-record__facts">
      {([
        ['HTTP status', log.responseStatus ?? '—'],
        ['Time taken', log.responseTimeMs != null ? `${log.responseTimeMs.toLocaleString()} ms` : '—'],
        ['Attempts', attemptCount || '—'],
      ] as const).map(([name, value]) => (
        <div key={name}>
          <dt><Text type="supporting" color="secondary">{name}</Text></dt>
          <dd><Text type="large" hasTabularNumbers>{value}</Text></dd>
        </div>
      ))}
    </dl>
    {recipientLabel(log) && <Text>{recipientLabel(log)}</Text>}
    {log.nextRetryAt && <Text>Next retry {formatDateTimeWithSeconds(log.nextRetryAt)}</Text>}
    <div className="delivery-record__links">
      {!revision && <Text color="secondary">Revision unavailable</Text>}
      {revision && !hasRevisionLink && <Text color="secondary">Revision {revision}</Text>}
      {!restricted && setting && log.integrationConfigId && (
        <Link to={link({ type: 'integration', id: log.integrationConfigId, tab: setting[0], revision })}>
          {setting[1]}
        </Link>
      )}
      {onCopy && <Button label="Copy link" size="sm" variant="ghost" onClick={onCopy} />}
    </div>
    {trace.isError && !restricted && <PartialState detail="The full step trace is unavailable." />}
    <ol aria-label="Attempts and steps">
      {events.map((event, index) => (
        <li key={`${event.number}-${index}`} aria-current={event.number === attempt ? 'step' : undefined}>
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {event.at ? formatDateTimeWithSeconds(event.at) : 'Time unavailable'}
          </Text>
          <Text>{event.title} · {event.result}</Text>
        </li>
      ))}
    </ol>
    {restricted && <Text>Request and response hidden for this role.</Text>}
  </section>;
}
