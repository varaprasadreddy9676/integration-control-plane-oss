'use strict';

const { sanitizeBody } = require('../../src/middleware/error-handler');

describe('error request body sanitization', () => {
  test.each(['password', 'passphrase', 'backupPassphrase'])('redacts %s before logging', (field) => {
    const safe = sanitizeBody({ [field]: 'sensitive-value', label: 'safe' });
    expect(safe[field]).toBe('[REDACTED]');
    expect(safe.label).toBe('safe');
  });
});
