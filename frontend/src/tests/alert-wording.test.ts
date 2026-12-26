import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALERT_TYPE_NAMES, alertFacts, alertStatusWord, alertTypeName } from '../features/alert-center/alertWording';

const backend = join(__dirname, '../../../backend/src');
const read = (path: string) => readFileSync(join(backend, path), 'utf8');

describe('alert wording', () => {
  it('has a plain name for every type the gateway offers or raises', () => {
    const offered = [...read('services/notifications/alert-events.js').matchAll(/type: '([A-Z_]+)'/g)].map((match) => match[1]);
    const raised = ['services', 'processor', 'stages'].flatMap((folder) =>
      readdirSync(join(backend, folder)).filter((file) => file.endsWith('.js')).flatMap((file) =>
        [...read(join(folder, file)).matchAll(/type: '((?:INTEGRATION_DELIVERY|EVENT_SOURCE|SCHEDULED_JOB|DLQ_BACKLOG|WORKER|EVENTS_UNFINISHED|STAGE_DEAD_LETTER|BACKUP)[A-Z_]*)'/g)].map((match) => match[1])));
    expect(offered.length).toBeGreaterThan(10);
    expect(raised.length).toBeGreaterThan(5);
    expect([...offered, ...raised].filter((type) => !ALERT_TYPE_NAMES[type])).toEqual([]);
  });

  it('makes a readable name for a type it does not know', () => {
    expect(alertTypeName('DISK_NEARLY_FULL')).toBe('Disk nearly full');
  });

  it('links to the integration, the delivery and the dead letters', () => {
    expect(alertFacts({ type: 'STAGE_DEAD_LETTER', payload: { integrationId: 'i1', deliveryId: 'd1' } }).map((fact) => fact.link)).toEqual([
      { type: 'integration', id: 'i1' },
      { type: 'delivery', id: 'd1', mode: 'full' },
    ]);
    expect(alertFacts({ type: 'DLQ_BACKLOG', payload: { count: 120 } })).toEqual([
      { label: 'Waiting', value: '120' },
      { label: 'Where to look', value: 'Open dead letters', link: { path: '/dlq' } },
    ]);
    expect(alertFacts({ type: 'WORKER_DOWN', payload: { worker: 'dlqWorker' } })).toEqual([{ label: 'Worker', value: 'Retries dead letters' }]);
    expect(alertFacts({ type: 'BACKUP_RECOVERED', payload: null })).toEqual([]);
  });

  it('tells a problem from an email that was not sent', () => {
    expect(alertStatusWord({ status: 'FAILED', channel: 'SYSTEM' }).label).toBe('Problem');
    expect(alertStatusWord({ status: 'FAILED', channel: 'EMAIL' }).label).toBe('Not sent');
  });
});
