import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs fixture module without types
import { buildScenario, checkSave, queryLogs, respondScenario, REVIEW_CASE_IDS, SCENARIOS } from '../../scripts/review-scenarios.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const empty = () => new URLSearchParams();

describe('review fixture scenarios', () => {
  it.each(SCENARIOS as string[])('%s: dashboard totals equal per-integration counts and the hourly series', (name) => {
    const s = buildScenario(name, { now: NOW });
    const perIntegration = s.dashboard.integrationHealth.reduce((n: number, h: any) => n + h.total24h, 0);
    const perIntegrationFailed = s.dashboard.integrationHealth.reduce((n: number, h: any) => n + h.failureCount24h, 0);
    const hourly = s.timeseries.data.reduce((n: number, h: any) => n + h.total, 0);
    const analytics = s.analyticsOverview.integrationPerformance.reduce((n: number, h: any) => n + h.total, 0);
    expect(s.dashboard.totalDeliveries24h).toBe(perIntegration);
    expect(s.dashboard.totalDeliveries24h).toBe(hourly);
    expect(s.dashboard.totalDeliveries24h).toBe(analytics);
    expect(s.dashboard.totalDeliveries24h).toBe(s.analyticsOverview.summary.total);
    expect(s.dashboard.failedCount24h).toBe(perIntegrationFailed);
  });

  it('is deterministic for the same clock', () => {
    expect(buildScenario('busy', { now: NOW }).deliveries.length).toBe(buildScenario('busy', { now: NOW }).deliveries.length);
  });

  it('quiet has little traffic and nothing failing', () => {
    const s = buildScenario('quiet', { now: NOW });
    expect(s.dashboard.failedCount24h).toBe(0);
    expect(s.dashboard.totalDeliveries24h).toBeLessThan(20);
  });

  it('busy has 10+ integrations and thousands of deliveries in 24 hours', () => {
    const s = buildScenario('busy', { now: NOW });
    expect(s.integrations.length).toBeGreaterThanOrEqual(10);
    expect(s.dashboard.totalDeliveries24h).toBeGreaterThan(1000);
  });

  describe('cases', () => {
    const s = buildScenario('cases', { now: NOW });
    const ids = REVIEW_CASE_IDS;
    const byId = (id: string) => s.integrations.find((i: any) => i.id === id);

    it('has an inherited rule from a parent organization', () => {
      expect(byId(ids.inheritedRule).isInherited).toBe(true);
    });
    it('two destinations: one event, two destinations, three sends', () => {
      const sends = s.deliveries.filter((d: any) => d.eventId === ids.twoDestinations.event);
      expect(byId(ids.twoDestinations.integration).actions).toHaveLength(2);
      expect(sends).toHaveLength(3);
    });
    it('has queued and retrying deliveries beyond page one of the log list', () => {
      const retrying = queryLogs(s, new URLSearchParams({ status: 'RETRYING', limit: '20' }));
      expect(retrying.pagination.total).toBeGreaterThan(20);
      expect(queryLogs(s, new URLSearchParams({ status: 'PENDING' })).pagination.total).toBeGreaterThan(0);
    });
    it('has an outcome-unknown timeout', () => {
      expect(s.deliveries.find((d: any) => d.id === ids.outcomeUnknown.log).outcomeUnknown).toBe(true);
    });
    it('has held, credential-refused, quiet, paused and never-run integrations', () => {
      expect(byId(ids.heldIntegration).held).toBe(true);
      expect(s.deliveries.filter((d: any) => d.integrationConfigId === ids.heldIntegration)).toHaveLength(14);
      expect(byId(ids.credentialRefused).healthHint.httpStatus).toBe(401);
      const lastQuiet = Math.max(...s.deliveries.filter((d: any) => d.integrationConfigId === ids.quiet_for_days).map((d: any) => Date.parse(d.createdAt)));
      expect(NOW - lastQuiet).toBeGreaterThan(3 * 24 * 3_600_000);
      expect(byId(ids.paused).isActive).toBe(false);
      expect(s.deliveries.some((d: any) => d.integrationConfigId === ids.neverRun)).toBe(false);
    });
    it('viewer role signs in as a viewer', () => {
      expect(buildScenario('cases', { now: NOW, role: 'viewer' }).user.role).toBe('VIEWER');
      expect(s.user.role).toBe('SUPER_ADMIN');
    });
    it('two editors: a save from a stale revision is refused with 409', () => {
      const path = `/outbound-integrations/${ids.twoEditors.integration}`;
      expect(checkSave(s, path, 'PUT', { baseRevision: ids.twoEditors.baseRevision })?.status).toBe(409);
      expect(checkSave(s, path, 'PUT', { baseRevision: ids.twoEditors.currentRevision })).toBeNull();
    });
    it('has HL7 accepted and rejected acknowledgements', () => {
      expect(s.deliveries.find((d: any) => d.id === ids.hl7.acceptedLog).metadata.hl7.accepted).toBe(true);
      expect(s.deliveries.find((d: any) => d.id === ids.hl7.rejectedLog).metadata.hl7.accepted).toBe(false);
    });
    it('has succeeded, failed (with reason), disabled and never-run jobs', () => {
      const jobs = respondScenario(s, '/scheduled-jobs', empty());
      const get = (id: string) => jobs.find((j: any) => j.id === id);
      expect(get(ids.jobs.succeeded).lastRun.status).toBe('SUCCESS');
      expect(get(ids.jobs.failed).lastRun.reason).toBeTruthy();
      expect(get(ids.jobs.disabled).isActive).toBe(false);
      expect(get(ids.jobs.neverRun).lastRun).toBeUndefined();
    });
    it('every case is reachable through the endpoints the console calls', () => {
      for (const id of [ids.inheritedRule, ids.heldIntegration, ids.twoEditors.integration]) {
        expect(respondScenario(s, `/outbound-integrations/${id}`, empty()).id).toBe(id);
      }
      expect(respondScenario(s, `/logs/${ids.outcomeUnknown.log}`, empty()).id).toBe(ids.outcomeUnknown.log);
    });
  });

  it('uses only invented hosts', () => {
    const text = JSON.stringify(buildScenario('cases', { now: NOW }));
    const hosts = [...text.matchAll(/(?:https?|mllp):\/\/([^/:"]+)/g)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(0);
    for (const h of hosts) expect(h.endsWith('.example.test')).toBe(true);
  });
});

it('includes message outcomes, attention evidence and hourly totals only when requested', () => {
  const scenario = buildScenario('busy', { now: NOW });
  const overview = (params: URLSearchParams) => respondScenario(scenario, '/analytics/overview', params);
  expect(overview(empty()).messages).toBeUndefined();
  const { messages, summary } = overview(new URLSearchParams({ includeMessages: 'true', days: '1', timezone: '+05:30' }));
  expect(messages?.timeline[0].key).toMatch(/^\d{2}$/);
  expect(messages?.summary).toMatchObject({
    total: summary.total, failed: summary.failed, successful: summary.successful, skipped: summary.skipped,
  });
  expect(messages.contributors.find((row: any) => row.failed > 0)).toMatchObject({
    name: expect.any(String), lastFailure: expect.any(String), version: expect.any(String),
  });
  for (const group of [messages.timeline, messages.contributors]) {
    for (const key of ['total', 'failed']) {
      expect(group.reduce((sum: number, row: any) => sum + row[key], 0)).toBe(summary[key]);
    }
  }
});

it('keeps review message counts available for an unsupported time zone', () => {
  const scenario = buildScenario('quiet', { now: NOW });
  const params = new URLSearchParams({ includeMessages: 'true', timezone: 'Unsupported' });
  const { messages } = respondScenario(scenario, '/analytics/overview', params);
  expect(messages.summary.total).toBe(scenario.dashboard.totalDeliveries24h);
});
