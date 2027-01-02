'use strict';

const crypto = require('crypto');
const mongodb = require('../mongodb');
const secretCrypto = require('../utils/secret-crypto');

const STEP_MS = 30_000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;
const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;
const BACKUP_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const REQUIRED_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN']);

let challengeIndexesPromise = null;

function mfaError(statusCode, code, message = code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  error.name = statusCode === 400 ? 'ValidationError' : statusCode === 403 ? 'ForbiddenError' : statusCode === 429 ? 'RateLimitError' : 'UnauthorizedError';
  return error;
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
  const normalized = String(input || '').replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) throw new Error('Invalid base32 secret');
  let bits = 0;
  let value = 0;
  const output = [];
  for (const character of normalized) {
    value = (value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function stepFor(timeMs = Date.now()) {
  return Math.floor(Number(timeMs) / STEP_MS);
}

function totpCode(secret, timeMs = Date.now(), digits = 6) {
  const counter = stepFor(timeMs);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

function verifyTotp(secret, code, lastStep = null, timeMs = Date.now()) {
  if (!/^\d{6}$/.test(String(code || ''))) return { valid: false, step: null };
  const currentStep = stepFor(timeMs);
  for (const step of [currentStep - 1, currentStep, currentStep + 1]) {
    if (lastStep !== null && lastStep !== undefined && step <= Number(lastStep)) continue;
    const expected = Buffer.from(totpCode(secret, step * STEP_MS), 'ascii');
    const supplied = Buffer.from(String(code), 'ascii');
    if (expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied)) return { valid: true, step };
  }
  return { valid: false, step: null };
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function isEncryptionAvailable() {
  return secretCrypto.describeKeySource().source !== 'hardcoded';
}

function requireEncryption() {
  if (!isEncryptionAvailable()) throw mfaError(503, 'MFA_UNAVAILABLE', 'MFA encryption is not configured');
}

/** The user's id as stored. An ObjectId also has `.id` (its raw bytes), which must not be taken for it. */
function userIdValue(user) {
  if (typeof user?.toHexString === 'function') return user;
  return user?._id || user?.id || user;
}

async function ensureChallengeIndexes() {
  if (challengeIndexesPromise) return challengeIndexesPromise;
  const collection = (await mongodb.getDbSafe()).collection('mfa_challenges');
  const create = typeof collection.createIndex === 'function' ? collection.createIndex.bind(collection) : async () => undefined;
  challengeIndexesPromise = Promise.all([
    create({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'mfa_challenges_ttl' }),
    create({ tokenHash: 1 }, { name: 'mfa_challenges_token_hash_idx' }),
  ]).catch((error) => {
    challengeIndexesPromise = null;
    throw error;
  });
  return challengeIndexesPromise;
}

async function createChallenge(userId, purpose) {
  if (!['verify', 'setup'].includes(purpose)) throw new Error('Invalid MFA challenge purpose');
  await ensureChallengeIndexes();
  const token = crypto.randomBytes(32).toString('base64url');
  await (await mongodb.getDbSafe()).collection('mfa_challenges').insertOne({
    userId: userIdValue(userId),
    tokenHash: hash(token),
    purpose,
    attempts: 0,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
  return token;
}

async function findChallenge(token, purpose) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 256) return null;
  const db = await mongodb.getDbSafe();
  const challenge = await db.collection('mfa_challenges').findOne({ tokenHash: hash(token), purpose });
  if (!challenge || challenge.usedAt || challenge.attempts >= MAX_CHALLENGE_ATTEMPTS || new Date(challenge.expiresAt).getTime() <= Date.now()) return null;
  return challenge;
}

async function consumeChallenge(challenge) {
  const result = await (await mongodb.getDbSafe()).collection('mfa_challenges').updateOne(
    { _id: challenge._id, usedAt: { $exists: false }, attempts: { $lt: MAX_CHALLENGE_ATTEMPTS } },
    { $set: { usedAt: new Date() } }
  );
  return (result.modifiedCount || result.nModified || 0) > 0;
}

async function useChallengeAttempt(challenge) {
  const result = await (await mongodb.getDbSafe()).collection('mfa_challenges').updateOne(
    { _id: challenge._id, usedAt: { $exists: false }, attempts: { $lt: MAX_CHALLENGE_ATTEMPTS }, expiresAt: { $gt: new Date() } },
    { $inc: { attempts: 1 } }
  );
  if (!(result.modifiedCount || result.nModified || 0)) throw mfaError(401, 'MFA_EXPIRED', 'MFA sign-in has expired');
}

async function getUser(userId) {
  const db = await mongodb.getDbSafe();
  const objectId = mongodb.toObjectId(userId);
  return db.collection('users').findOne({ _id: objectId || userId });
}

function currentMfa(user) {
  return user?.mfa && typeof user.mfa === 'object' ? user.mfa : { enabled: false };
}

function isRequiredForUser(user, mfaRequiredFor = 'off') {
  return mfaRequiredFor === 'everyone' || (mfaRequiredFor === 'admins' && REQUIRED_ROLES.has(user?.role));
}

function status(user, mfaRequiredFor = 'off') {
  const mfa = currentMfa(user);
  return {
    enabled: mfa.enabled === true,
    required: isRequiredForUser(user, mfaRequiredFor),
    backupCodesLeft: Array.isArray(mfa.backupCodeHashes) ? mfa.backupCodeHashes.length : 0,
    available: isEncryptionAvailable(),
  };
}

function generateBackupCode() {
  const bytes = crypto.randomBytes(10);
  let code = '';
  for (const byte of bytes) code += BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length];
  return code;
}

function generateBackupCodes() {
  const codes = [];
  while (codes.length < 10) {
    const code = generateBackupCode();
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** The name shown in the authenticator app, with the address so test and live accounts can be told apart. */
function issuerName() {
  try { return `Integration Gateway (${new URL(require('../config').frontendUrl).host})`; } catch (_error) { return 'Integration Gateway'; }
}

function otpauthUrl(email, secret) {
  const issuer = encodeURIComponent(issuerName());
  const label = encodeURIComponent(String(email || 'user'));
  return `otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

async function startSetup(userId, email) {
  requireEncryption();
  // Replacing it needs turning it off first (password and code), so a borrowed session cannot.
  if (currentMfa(await getUser(userId)).enabled === true) throw mfaError(400, 'MFA_ALREADY_ENABLED', 'Two-step sign-in is already on. Turn it off first.');
  const secret = base32Encode(crypto.randomBytes(20));
  const db = await mongodb.getDbSafe();
  await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    { $set: { 'mfa.pendingSecretEnc': secretCrypto.encrypt(secret), updatedAt: new Date() } }
  );
  return { secret, otpauthUrl: otpauthUrl(email, secret) };
}

async function readSecret(mfa, field = 'secretEnc') {
  requireEncryption();
  if (!mfa?.[field]) throw mfaError(400, 'MFA_CODE_INVALID', 'MFA is not set up');
  try {
    return secretCrypto.decrypt(mfa[field]);
  } catch (_error) {
    throw mfaError(503, 'MFA_UNAVAILABLE', 'MFA encryption is unavailable');
  }
}

async function recordFailure(userId) {
  const db = await mongodb.getDbSafe();
  await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    { $inc: { 'mfa.failures': 1 } }
  );
  const user = await getUser(userId);
  const failures = Number(user?.mfa?.failures || 0);
  if (failures >= MAX_FAILURES) {
    await db.collection('users').updateOne(
      { _id: mongodb.toObjectId(userId) || userId },
      { $set: { 'mfa.lockedUntil': new Date(Date.now() + LOCK_MS), 'mfa.failures': 0 } }
    );
  }
  return failures;
}

function assertNotLocked(user) {
  if (user?.mfa?.lockedUntil && new Date(user.mfa.lockedUntil).getTime() > Date.now()) {
    throw mfaError(429, 'MFA_LOCKED', 'MFA code checks are temporarily locked');
  }
}

async function verifyCode(userId, code, { allowBackup = true, secretOverride = null } = {}) {
  const user = await getUser(userId);
  if (!user) throw mfaError(401, 'MFA_CODE_INVALID', 'MFA code is invalid');
  assertNotLocked(user);
  const mfa = currentMfa(user);
  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (allowBackup && mfa.enabled === true && normalizedCode) {
    const backupHash = hash(normalizedCode);
    const result = await (await mongodb.getDbSafe()).collection('users').updateOne(
      { _id: user._id, 'mfa.backupCodeHashes': backupHash },
      { $pull: { 'mfa.backupCodeHashes': backupHash }, $set: { 'mfa.failures': 0, 'mfa.lockedUntil': null } }
    );
    if ((result.modifiedCount || result.nModified || 0) > 0) return { user: await getUser(userId), kind: 'backup' };
  }

  let secret;
  try {
    secret = secretOverride || await readSecret(mfa);
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID' && secretOverride === null) {
      await recordFailure(userId);
    }
    throw error;
  }
  const match = verifyTotp(secret, normalizedCode, mfa.lastStep);
  if (!match.valid) {
    await recordFailure(userId);
    throw mfaError(401, 'MFA_CODE_INVALID', 'MFA code is invalid');
  }

  const db = await mongodb.getDbSafe();
  const query = { _id: user._id, $or: [{ 'mfa.lastStep': { $exists: false } }, { 'mfa.lastStep': { $lt: match.step } }] };
  const result = await db.collection('users').updateOne(query, { $set: { 'mfa.lastStep': match.step, 'mfa.failures': 0, 'mfa.lockedUntil': null } });
  if (!(result.modifiedCount || result.nModified || 0)) {
    await recordFailure(userId);
    throw mfaError(401, 'MFA_CODE_INVALID', 'MFA code is invalid');
  }
  return { user: await getUser(userId), kind: 'totp', step: match.step };
}

async function enable(userId, code, sessionFields = {}) {
  const user = await getUser(userId);
  if (currentMfa(user).enabled === true) throw mfaError(400, 'MFA_ALREADY_ENABLED', 'Two-step sign-in is already on. Turn it off first.');
  if (!user?.mfa?.pendingSecretEnc) throw mfaError(400, 'MFA_CODE_INVALID', 'MFA setup has not been started');
  const pendingSecret = await readSecret(user.mfa, 'pendingSecretEnc');
  let verified;
  try {
    verified = await verifyCode(userId, code, { allowBackup: false, secretOverride: pendingSecret });
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID') throw mfaError(400, 'MFA_CODE_INVALID', 'MFA code is invalid');
    throw error;
  }
  const backupCodes = generateBackupCodes();
  const db = await mongodb.getDbSafe();
  await db.collection('users').updateOne(
    { _id: user._id },
    {
      $set: {
        ...sessionFields,
        mfa: {
          enabled: true,
          secretEnc: secretCrypto.encrypt(pendingSecret),
          lastStep: verified.step,
          backupCodeHashes: backupCodes.map(hash),
          failures: 0,
          lockedUntil: null,
          enabledAt: new Date(),
        },
        updatedAt: new Date(),
      },
      $unset: { mfaOptOut: '' },
    }
  );
  return { backupCodes, user: await getUser(userId) };
}

/** The person chose not to use it: they are not asked again. */
async function optOut(userId) {
  const db = await mongodb.getDbSafe();
  await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    { $set: { mfaOptOut: true, updatedAt: new Date() } }
  );
}

async function disable(userId, sessionFields = {}) {
  const db = await mongodb.getDbSafe();
  const result = await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    // Turning it off is the person's choice, so sign-in does not ask them to set it up again.
    { $unset: { mfa: '' }, $set: { ...sessionFields, mfaOptOut: true, updatedAt: new Date() } }
  );
  return (result.matchedCount || result.n || 0) > 0;
}

async function replaceBackupCodes(userId) {
  const backupCodes = generateBackupCodes();
  const db = await mongodb.getDbSafe();
  await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    { $set: { 'mfa.backupCodeHashes': backupCodes.map(hash), updatedAt: new Date() } }
  );
  return backupCodes;
}

async function reset(userId, sessionFields = {}) {
  const db = await mongodb.getDbSafe();
  if (typeof db.collection('mfa_challenges').deleteMany === 'function') {
    await db.collection('mfa_challenges').deleteMany({ userId: mongodb.toObjectId(userId) || userId });
  }
  // A reset is for a lost device: they are asked to set it up again.
  const result = await db.collection('users').updateOne(
    { _id: mongodb.toObjectId(userId) || userId },
    { $unset: { mfa: '', mfaOptOut: '' }, $set: { ...sessionFields, updatedAt: new Date() } }
  );
  return (result.matchedCount || result.n || 0) > 0;
}

module.exports = {
  STEP_MS,
  CHALLENGE_TTL_MS,
  MAX_CHALLENGE_ATTEMPTS,
  LOCK_MS,
  base32Encode,
  base32Decode,
  totpCode,
  verifyTotp,
  hash,
  isEncryptionAvailable,
  isRequiredForUser,
  status,
  createChallenge,
  findChallenge,
  consumeChallenge,
  useChallengeAttempt,
  getUser,
  startSetup,
  verifyCode,
  enable,
  optOut,
  disable,
  replaceBackupCodes,
  reset,
  mfaError,
};
