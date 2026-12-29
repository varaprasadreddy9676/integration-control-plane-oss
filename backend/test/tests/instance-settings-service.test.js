'use strict';

jest.mock('../../src/services/realtime', () => ({ configureInstanceSettings: jest.fn() }));

const settings = require('../../src/services/instance-settings');
const config = require('../../src/config');
const backupCrypto = require('../../src/utils/instance-backup-crypto');

describe('instance settings registry', () => {
  test('validates supported values and rejects unknown keys', () => {
    expect(settings.validate('rateLimitMaxRequests', 250)).toBe(250);
    expect(() => settings.validate('rateLimitMaxRequests', 0)).toThrow(/Global requests per window must be a whole number from 1 to 100000/);
    expect(() => settings.validate('logLevel', 'trace')).toThrow(/unsupported/);
    expect(() => settings.validate('notASetting', 'x')).toThrow(/Unknown/);
    expect(settings.validate('memoryHeapThresholdMB', null)).toBeNull();
    expect(settings.validate('clickhouseUrl', '')).toBe('');
  });

  test('encrypts secret values and only exposes a mask', () => {
    const encoded = settings.encode('smtpPassword', 'mail-secret-test');
    expect(encoded).not.toContain('mail-secret-test');
    expect(settings.decode('smtpPassword', encoded)).toBe('mail-secret-test');
    expect(settings.publicSetting('smtpPassword', 'mail-secret-test')).toMatchObject({ value: settings.MASK, isSecret: true });
  });

  test('declares settings that cannot be applied to the current process as restart required', () => {
    expect(settings.registry.stagePoolSize.applies).toBe('restart');
    expect(settings.registry.realtimeEnabled.applies).toBe('live');
    expect(settings.registry.realtimeMaxConnections.applies).toBe('live');
    expect(settings.registry.rateLimitMaxRequests.applies).toBe('live');
  });

  test('applies live values to config but does not apply restart values immediately', () => {
    const previousLimit = config.rateLimit.maxRequests;
    settings.applyRuntime('rateLimitMaxRequests', 321);
    expect(config.rateLimit.maxRequests).toBe(321);
    const previousPool = config.stages.poolSize;
    settings.applyRuntime('stagePoolSize', previousPool + 1);
    expect(config.stages.poolSize).toBe(previousPool);
    config.rateLimit.maxRequests = previousLimit;
  });

  test('reapplies the configured default after a live database override is removed', async () => {
    const defaultLevel = settings.registry.logLevel.default;
    const previousLevel = config.logging.level;
    const rows = [{ _id: 'logLevel', value: 'warn' }];
    const db = { collection: () => ({ find: () => ({ toArray: async () => rows }) }) };
    settings.clearCache();
    await settings.getEffectiveValues(db, { force: true });
    expect(config.logging.level).toBe('warn');
    rows.length = 0;
    await settings.getEffectiveValues(db, { force: true });
    expect(config.logging.level).toBe(defaultLevel);
    settings.applyRuntime('logLevel', previousLevel);
    settings.clearCache();
  });

  test('describes a setting: what it does, its range, its default and whether a saved value still waits for a restart', () => {
    const running = config.stages.poolSize;
    const spec = settings.registry.stagePoolSize;
    expect(settings.publicSetting('stagePoolSize', running)).toMatchObject({ min: spec.min, max: spec.max, defaultValue: spec.default, awaitsRestart: false });
    expect(settings.publicSetting('stagePoolSize', running + 1).awaitsRestart).toBe(true);
    expect(settings.publicSetting('logLevel', 'debug')).toMatchObject({ values: expect.arrayContaining(['info', 'debug']), awaitsRestart: false });
    for (const key of Object.keys(settings.registry).filter((name) => !name.startsWith('smtp'))) {
      expect(settings.publicSetting(key, null).description).not.toBe('');
    }
  });

  test('redacts secrets in history values', () => {
    expect(settings.historyValue('smtpPassword', 'mail-secret-test')).toBe('[redacted]');
    expect(settings.historyValue('logLevel', 'info')).toBe('info');
  });

  test('validates the private-network allowlist and runtime size limits', () => {
    expect(settings.validate('internalNetworkAllowlist', ['db.internal', '10.0.0.4'])).toEqual(['db.internal', '10.0.0.4']);
    expect(() => settings.validate('internalNetworkAllowlist', ['not a host'])).toThrow(/hostnames or IP addresses/);
    expect(settings.validate('jsonBodyLimitMb', 5)).toBe(5);
    expect(settings.validate('traceTruncationChars', 5000)).toBe(5000);
  });

  test('round-trips an encrypted backup and rejects a wrong passphrase cleanly', async () => {
    const payload = { format: 'icp-instance-backup-v1', organizations: [{ orgId: 10 }], integrations: [{ name: 'test' }] };
    const backup = await backupCrypto.encryptBackup(payload, 'throwaway backup passphrase');
    expect(await backupCrypto.decryptBackup(backup, 'throwaway backup passphrase')).toEqual(payload);
    await expect(backupCrypto.decryptBackup(backup, 'wrong passphrase')).rejects.toThrow();
  });
});

describe('pause and resume sending setting', () => {
  const fakeDb = (rows) => ({ collection: () => ({ find: () => ({ toArray: async () => rows }) }) });

  beforeEach(() => settings.clearCache());
  afterEach(() => { settings.clearCache(); });

  test('is a yes/no setting that takes effect after a restart', () => {
    expect(settings.registry.sendingPaused).toMatchObject({ type: 'boolean', applies: 'restart', path: 'sending.paused' });
    expect(settings.validate('sendingPaused', true)).toBe(true);
    expect(() => settings.validate('sendingPaused', 'yes')).toThrow(/true or false/);
  });

  test('saving it does not change the running process', () => {
    const before = config.sending.paused;
    settings.applyRuntime('sendingPaused', !before);
    expect(config.sending.paused).toBe(before);
  });

  test('at startup the saved choice wins over the environment default, in both directions', async () => {
    const before = config.sending.paused;
    try {
      config.sending.paused = false;
      await settings.initialize(fakeDb([{ _id: 'sendingPaused', value: true }]));
      expect(config.sending.paused).toBe(true);
      await settings.initialize(fakeDb([{ _id: 'sendingPaused', value: false }]));
      expect(config.sending.paused).toBe(false);
    } finally {
      config.sending.paused = before;
    }
  });

  test('with nothing saved, SENDING_PAUSED from the environment stays the default', async () => {
    const previous = process.env.SENDING_PAUSED;
    process.env.SENDING_PAUSED = 'true';
    let fresh;
    jest.isolateModules(() => {
      fresh = { settings: require('../../src/services/instance-settings'), config: require('../../src/config') };
    });
    try {
      expect(fresh.settings.registry.sendingPaused.default).toBe(true);
      await fresh.settings.initialize(fakeDb([]));
      expect(fresh.config.sending.paused).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.SENDING_PAUSED; else process.env.SENDING_PAUSED = previous;
    }
  });
});

