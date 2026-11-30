'use strict';

const settings = require('../../src/services/instance-settings');
const config = require('../../src/config');
const backupCrypto = require('../../src/utils/instance-backup-crypto');

describe('instance settings registry', () => {
  test('validates supported values and rejects unknown keys', () => {
    expect(settings.validate('rateLimitMaxRequests', 250)).toBe(250);
    expect(() => settings.validate('rateLimitMaxRequests', 0)).toThrow(/integer/);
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
