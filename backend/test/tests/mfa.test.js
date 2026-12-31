'use strict';

const { totpCode, base32Encode, verifyTotp, status, isRequiredForUser } = require('../../src/services/mfa');
const { buildUserResponse } = require('../../src/routes/auth');

describe('MFA TOTP', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

  it('matches the RFC 6238 SHA-1 vectors', () => {
    const vectors = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];

    for (const [seconds, expected] of vectors) {
      expect(totpCode(secret, seconds * 1000, 8)).toBe(expected);
    }
  });

  it('uses six digits for the product flow', () => {
    expect(totpCode(secret, 59 * 1000)).toBe('287082');
  });

  it('accepts one adjacent time step but rejects replayed steps', () => {
    const now = 1_234_567_890_000;
    const currentStep = Math.floor(now / 30000);
    const previousCode = totpCode(secret, now - 30000);
    const currentCode = totpCode(secret, now);

    expect(verifyTotp(secret, previousCode, null, now)).toEqual({ valid: true, step: currentStep - 1 });
    expect(verifyTotp(secret, currentCode, currentStep - 1, now)).toEqual({ valid: true, step: currentStep });
    expect(verifyTotp(secret, previousCode, currentStep, now)).toEqual({ valid: false, step: null });
  });

  it('reports policy status without exposing MFA storage fields', () => {
    const user = {
      _id: { toString: () => 'user-1' },
      email: 'user@example.test',
      role: 'ORG_ADMIN',
      orgId: 1,
      mfa: {
        enabled: true,
        secretEnc: 'ciphertext',
        pendingSecretEnc: 'pending',
        backupCodeHashes: ['hash-1', 'hash-2'],
      },
    };

    expect(status(user, 'admins')).toMatchObject({ enabled: true, required: true, backupCodesLeft: 2 });
    expect(isRequiredForUser({ role: 'ORG_USER' }, 'admins')).toBe(false);
    expect(buildUserResponse(user)).toEqual({ id: 'user-1', email: 'user@example.test', role: 'ORG_ADMIN', orgId: 1, isActive: true });
    expect(JSON.stringify(buildUserResponse(user))).not.toContain('secretEnc');
  });
});
