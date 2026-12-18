import { describe, expect, it } from 'vitest';
import { buildObjectLink } from '../utils/object-links';

describe('buildObjectLink', () => {
  const scope = {
    orgId: 33,
    search: '?orgId=33&integrationId=cfg-a&status=FAILED&dateRange=all',
  };

  it('builds scoped links for integrations (outbound, inbound, and flow)', () => {
    expect(buildObjectLink({ type: 'integration', id: 'int-1' }, scope)).toBe('/integrations/int-1?orgId=33');
    expect(buildObjectLink({ type: 'integration', id: 'in-1', direction: 'INBOUND' }, scope)).toBe(
      '/inbound-integrations/in-1?orgId=33'
    );
    expect(buildObjectLink({ type: 'integration', id: 'fl-1', flow: true }, scope)).toBe('/flow-builder/fl-1?orgId=33');
  });

  it('builds filtered deliveries and standalone delivery links carrying org scope and filters', () => {
    expect(buildObjectLink({ type: 'deliveries', integrationId: 'cfg-a', status: 'FAILED' }, { orgId: 33 })).toBe(
      '/logs?orgId=33&integrationId=cfg-a&status=FAILED'
    );

    const inspectorHref = buildObjectLink(
      { type: 'delivery', id: 'log-1', mode: 'inspector' },
      { ...scope, preserveFilters: true }
    );
    expect(inspectorHref).toContain('/logs?');
    expect(inspectorHref).toContain('orgId=33');
    expect(inspectorHref).toContain('integrationId=cfg-a');
    expect(inspectorHref).toContain('status=FAILED');
    expect(inspectorHref).toContain('logId=log-1');

    const fullPageHref = buildObjectLink(
      { type: 'delivery', id: 'log-1', mode: 'full' },
      { ...scope, preserveFilters: true }
    );
    expect(fullPageHref).toContain('/logs/log-1?');
    expect(fullPageHref).toContain('orgId=33');
    expect(fullPageHref).toContain('integrationId=cfg-a');
    expect(fullPageHref).toContain('status=FAILED');
  });

  it('builds attempt, revision, job, run, and event links', () => {
    const attemptHref = buildObjectLink(
      { type: 'attempt', deliveryId: 'log-1', attempt: 2, integrationId: 'cfg-a' },
      { ...scope, preserveFilters: true }
    );
    expect(attemptHref).toContain('/logs?');
    expect(attemptHref).toContain('orgId=33');
    expect(attemptHref).toContain('integrationId=cfg-a');
    expect(attemptHref).toContain('logId=log-1');
    expect(attemptHref).toContain('attempt=2');

    expect(buildObjectLink({ type: 'revision', integrationId: 'cfg-a', revision: 9 }, scope)).toBe(
      '/integrations/cfg-a?orgId=33&revision=9'
    );
    expect(
      buildObjectLink({ type: 'revision', integrationId: 'in-1', revision: 4, direction: 'INBOUND' }, scope)
    ).toBe('/inbound-integrations/in-1?orgId=33&revision=4');

    expect(buildObjectLink({ type: 'job', id: 'job-5' }, scope)).toBe('/scheduled-jobs/job-5?orgId=33');

    expect(buildObjectLink({ type: 'run', deliveryId: 'log-9' }, scope)).toBe('/logs/log-9?orgId=33');
    expect(buildObjectLink({ type: 'run', jobId: 'job-5' }, scope)).toBe(
      '/logs?orgId=33&integrationId=job-5&triggerType=SCHEDULED'
    );

    expect(buildObjectLink({ type: 'event', eventId: 'evt-1' }, scope)).toBe('/events?orgId=33&eventId=evt-1');
    expect(buildObjectLink({ type: 'event', eventType: 'ORDER_CREATED' }, scope)).toBe(
      '/events/catalog?orgId=33&eventType=ORDER_CREATED'
    );
  });
});
