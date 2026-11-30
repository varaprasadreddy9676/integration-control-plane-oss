'use strict';

const catalog = require('../../src/examples/catalog');
const demo = require('../../src/examples/demo-target');
const { checkUrl } = require('../../src/stages/http/destination-policy');
const { validateStages } = require('../../src/stages/config');
const runners = require('../../src/stages/runners');
const { runDryRun } = require('../../src/stages/dry-run');
const fs = require('fs');
const path = require('path');

describe('examples catalog', () => {
  test('all curated examples validate and preserve the requested order', () => {
    expect(catalog.examples).toHaveLength(10);
    expect(catalog.validateCatalog()).toEqual({ ok: true, errors: [] });
    for (const example of catalog.examples) {
      expect(fs.existsSync(path.join(__dirname, '../../../tools/scenarios/specs', `${example.scenarioSpec}.json`))).toBe(true);
      if (example.integration.stages) {
        expect(validateStages(example.integration.stages, { runners })).toMatchObject({ ok: true, errors: [] });
      }
    }
    expect(catalog.examples.map((example) => example.id)).toEqual([
      'simple-webhook', 'transform-payload', 'authenticated-send', 'retry-flaky-target',
      'wait-throttle-dedupe', 'scheduled-daily-reminder', 'inbound-webhook-forward',
      'fan-out-conditional-route', 'replay-failed-delivery', 'after-response-step-failure',
    ]);
  });

  test('rejects duplicate IDs and targets outside the fixed demo path set', () => {
    const invalid = [{ ...catalog.examples[0], integration: { endpoint: 'http://127.0.0.1:27017/admin' } }, { ...catalog.examples[0] }];
    const result = catalog.validateCatalog(invalid);
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/duplicated/);
    expect(result.errors.join(' ')).toMatch(/demo target route/);
  });

  test('dry-runs the after-response failure through the stage dry-run executor', async () => {
    const example = catalog.byId.get('after-response-step-failure');
    const code = example.integration.stages[0].runner.config.code;
    const result = await runDryRun({
      integration: { id: 'gallery-dry-run', orgId: 1, stages: example.integration.stages },
      orgId: 1,
      scope: { event: { payload: example.sampleEvent.payload }, response: { status: 200 } },
      deps: {
        runners: new Map([['script', { run: async (input) => {
          expect(input.stage.runner.config.code).toBe(code);
          return { outcome: 'error', errorCode: 'SCRIPT_ERROR', error: 'Demo post-delivery failure', logs: [] };
        } }]]),
        resolveCredential: async () => null,
        lookup: async () => undefined,
        policy: {},
      },
    });
    expect(result.outcome).toBe('ok');
    expect(result.records).toContainEqual(expect.objectContaining({ stage: expect.objectContaining({ id: 'fail-after-send' }), outcome: 'error' }));
  });
});

describe('demo target security and behavior', () => {
  const prior = process.env.DEMO_TARGET_ENABLED;
  beforeEach(() => { process.env.DEMO_TARGET_ENABLED = 'true'; demo._attempts.clear(); });
  afterAll(() => {
    if (prior === undefined) delete process.env.DEMO_TARGET_ENABLED;
    else process.env.DEMO_TARGET_ENABLED = prior;
  });

  test('accepts only fixed demo endpoints and limits query controls', () => {
    expect(demo.parseDemoTargetUrl('http://demo.invalid/demo-target/echo')).not.toBeNull();
    expect(demo.parseDemoTargetUrl('http://demo.invalid/demo-target/echo/extra')).toBeNull();
    expect(demo.parseDemoTargetUrl('http://demo.invalid/demo-target/echo?redirect=http://127.0.0.1')).toBeNull();
    expect(demo.parseDemoTargetUrl('http://demo.invalid/demo-target/flaky?fail=20')).toBeNull();
  });

  test('is bounded, non-persistent and can fail twice before success', async () => {
    const input = { url: 'http://demo.invalid/demo-target/flaky?fail=2', method: 'POST', headers: { 'x-demo-run-key': 'test-key' }, body: '{"ok":true}' };
    expect((await demo.handleDemoRequest(input)).status).toBe(503);
    expect((await demo.handleDemoRequest(input)).status).toBe(503);
    expect((await demo.handleDemoRequest(input)).status).toBe(200);
    const tooLarge = await demo.handleDemoRequest({ ...input, url: 'http://demo.invalid/demo-target/echo', body: Buffer.alloc(demo.MAX_BODY_BYTES + 1) });
    expect(tooLarge.status).toBe(413);
    expect(demo._attempts.size).toBeLessThanOrEqual(512);
  });

  test('leaves metadata, localhost and other private destinations blocked', () => {
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:27017/',
      'http://localhost/admin',
      'http://127.0.0.1/demo-target/echo',
      'http://demo.invalid/internal',
    ]) {
      if (url.includes('demo.invalid')) expect(demo.parseDemoTargetUrl(url)).toBeNull();
      else expect(checkUrl(url).ok).toBe(false);
    }
  });
});
