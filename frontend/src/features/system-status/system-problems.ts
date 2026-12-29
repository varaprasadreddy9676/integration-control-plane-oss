import type { SystemStatusResponse } from '../../services/api';

export interface SystemProblem {
  key: string;
  severity: 'critical' | 'warning';
  /** What is wrong, in one plain sentence. */
  title: string;
  /** What it affects, with the numbers known. */
  detail: string;
  /** What to do next. */
  next: string;
  link?: { label: string; to: string };
}

type Topic = Omit<SystemProblem, 'key' | 'severity'>;

const people = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const LOGS = { label: 'Open failed deliveries', to: '/logs?status=FAILED' };
const RESTART = { label: 'Open Updates and restart', to: '/settings/updates' };
const SYSTEM_LOGS = { label: 'Open System logs', to: '/system-logs' };

/** The server names one cause in both an alert and a check; both lead to the same topic here. */
const TOPIC_OF: Record<string, string> = {
  low_success_rate: 'failures', high_error_rate: 'failures', successRate: 'failures', errorRate: 'failures',
  high_response_time: 'slow', responseTime: 'slow',
  large_queue: 'queue', queueSize: 'queue',
  high_memory_usage: 'memory', memory: 'memory',
  unhealthy_integrations: 'integrations', degraded_integrations: 'integrations', integrationHealth: 'integrations',
  critical_orgs: 'organizations', warning_orgs: 'organizations',
  stopped_workers: 'workers', stale_workers: 'workers', workers: 'workers',
  stale_logs: 'logs', logs: 'logs',
  abrupt_restart: 'restart',
  health_check_failure: 'check',
};

function describeTopic(topic: string, data: SystemStatusResponse): Topic | null {
  const summary = data.overall?.summary;
  switch (topic) {
    case 'failures':
      return {
        title: 'Some deliveries are failing',
        detail: summary?.failed24h ? `${people(summary.failed24h, 'delivery', 'deliveries')} of ${summary.deliveries24h} failed in the last 24 hours.` : 'More deliveries fail than usual.',
        next: 'Open the failed deliveries to see the reason for each.',
        link: LOGS,
      };
    case 'slow':
      return {
        title: 'Receiving systems answer slowly',
        detail: 'Deliveries still go out, but take longer than they should.',
        next: 'Find the slow system in the deliveries and ask its owner to check it.',
        link: { label: 'Open deliveries', to: '/logs' },
      };
    case 'queue':
      return {
        title: 'Deliveries are waiting to be sent',
        detail: summary?.pendingCount ? `${people(summary.pendingCount, 'delivery is', 'deliveries are')} waiting.` : 'More deliveries are waiting than usual.',
        next: 'Press Refresh in a few minutes. If the number keeps growing, a receiving system may be down or background work may have stopped.',
        link: { label: 'Open deliveries', to: '/logs' },
      };
    case 'memory':
      return {
        title: 'The gateway is using a lot of memory',
        detail: 'It can become slow, or restart by itself.',
        next: 'If this stays, restart the gateway at a quiet moment.',
        link: RESTART,
      };
    case 'integrations':
      return {
        title: 'Some integrations have problems',
        detail: 'Their recent deliveries failed or were slow.',
        next: 'Open the integrations and look at the ones marked with a problem.',
        link: { label: 'Open integrations', to: '/integrations' },
      };
    case 'organizations': {
      const counts = data.globalSummary?.organizationStatusCounts;
      const affected = Number(counts?.critical || 0) + Number(counts?.warning || 0);
      return {
        title: affected ? `${people(affected, 'organization has', 'organizations have')} problems` : 'Some organizations have problems',
        detail: 'Their deliveries or event sources need attention.',
        next: 'Look at the list of organizations below. Then choose an organization at the top of the page to see its problems.',
      };
    }
    case 'workers': {
      const counts = data.workers?.summary;
      const names = (data.workers?.items || []).filter((worker) => worker.enabled !== false && ['stopped', 'stale'].includes(worker.status)).map((worker) => worker.displayName);
      return {
        title: 'Some background work is not running',
        detail: `${names.length ? names.join(', ') : people(Number(counts?.stopped || 0) + Number(counts?.stale || 0), 'background task')} stopped or no longer reports. Deliveries, scheduled jobs or alerts can be late.`,
        next: 'Press Refresh in a few minutes. If it is still not running, restart the gateway.',
        link: RESTART,
      };
    }
    case 'logs':
      return {
        title: 'The gateway is not writing its log files',
        detail: 'Deliveries are not affected, but it will be harder to find the cause of a problem.',
        next: 'Check that the server has free disk space.',
        link: SYSTEM_LOGS,
      };
    case 'restart':
      return {
        title: 'The gateway stopped unexpectedly before its last start',
        detail: 'It is running again. Work that was interrupted is picked up again by itself.',
        next: 'If this happens again, look at the system logs from just before it stopped.',
        link: SYSTEM_LOGS,
      };
    case 'check':
      return {
        title: 'The status could not be checked completely',
        detail: 'Some of the figures on this page may be missing or old.',
        next: 'Press Refresh. If this stays, look at the system logs.',
        link: SYSTEM_LOGS,
      };
    default:
      return null;
  }
}

/** What an alert or check is about, for lists; null when this console does not know it. */
export function problemTitle(name: string, data: SystemStatusResponse): string | null {
  return describeTopic(TOPIC_OF[name], data)?.title ?? null;
}

const isBad = (status: unknown) => ['warning', 'degraded', 'critical', 'error'].includes(String(status || '').toLowerCase());
const severityOf = (status: unknown) => (['critical', 'error'].includes(String(status || '').toLowerCase()) ? 'critical' as const : 'warning' as const);

/** Everything that needs attention, each cause once, the serious ones first. */
export function getSystemProblems(data?: SystemStatusResponse | null): SystemProblem[] {
  if (!data) return [];
  const found = new Map<string, SystemProblem>();
  const add = (key: string, severity: SystemProblem['severity'], topic: Topic) => {
    const known = found.get(key);
    if (!known) found.set(key, { key, severity, ...topic });
    else if (severity === 'critical') known.severity = 'critical';
  };
  const addTopic = (topic: string, severity: SystemProblem['severity']) => {
    const text = describeTopic(topic, data);
    if (text) add(topic, severity, text);
  };

  for (const alert of data.alerts || []) {
    if (!isBad(alert.severity)) continue;
    if (TOPIC_OF[alert.type]) addTopic(TOPIC_OF[alert.type], severityOf(alert.severity));
    else add(`alert-${alert.type}`, severityOf(alert.severity), { title: alert.message, detail: '', next: 'Open the Alerts tab for more.' });
  }
  for (const [name, status] of Object.entries(data.checks || {})) {
    if (isBad(status) && TOPIC_OF[name]) addTopic(TOPIC_OF[name], severityOf(status));
  }
  if (Number(data.workers?.summary?.stopped || 0) > 0) addTopic('workers', 'critical');
  else if (Number(data.workers?.summary?.stale || 0) > 0) addTopic('workers', 'warning');
  const logStates = [data.logs?.app?.status, data.logs?.access?.status];
  if (logStates.includes('error')) addTopic('logs', 'critical');
  else if (logStates.includes('stale')) addTopic('logs', 'warning');
  if (data.processLifecycle?.abruptRestart?.detected) addTopic('restart', 'warning');

  if (data.scope !== 'global') {
    if (Number(data.overall?.summary?.failed24h || 0) > 0) addTopic('failures', 'warning');
    const source = describeEventSource(data);
    if (source.problem) add('event-source', source.problem, { title: source.title, detail: source.detail, next: source.next, link: EVENT_SOURCE });
  }
  return [...found.values()].sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'));
}

const EVENT_SOURCE = { label: 'Open Event source', to: '/settings/event-source' };
const SOURCE_NAME: Record<string, string> = { mysql: 'MySQL polling', kafka: 'Kafka consumer', http_push: 'HTTP push', hl7_mllp: 'HL7 listener' };

/** The organization's event source in words. Set up but not running is a problem; not set up is a choice. */
export function describeEventSource(data?: SystemStatusResponse | null): Omit<Topic, 'link'> & { problem?: SystemProblem['severity'] } {
  const source = data?.eventSources?.configuration;
  const state = String(source?.state || '').toLowerCase();
  const name = SOURCE_NAME[source?.sourceType || ''] ?? 'The event source';
  if (!source?.configured || state === 'not_configured') {
    return { title: 'No event source is set up', detail: 'This organization does not read events by itself. That is fine if other systems send them in.', next: 'Set one up if events should arrive automatically.' };
  }
  if (state === 'running') return { title: `${name} is running`, detail: 'New events arrive automatically.', next: '' };
  if (state === 'error') {
    const reason = source.error?.errorMessage;
    return { problem: 'critical', title: `${name} is set up but could not start`, detail: `No new events arrive.${reason ? ` Reason: ${reason}` : ''}`, next: 'Open the event source, press Test connection and correct what it reports.' };
  }
  return { problem: 'warning', title: `${name} is set up but not running`, detail: 'No new events arrive until it runs. Right after a restart this can take a minute, and it stays this way while sending is paused.', next: 'Press Refresh in a minute. If it is still not running, open the event source and press Test connection.' };
}
