'use strict';

const crypto = require('crypto');

const hashSession = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** The bearer token of a request, or null. */
function bearerToken(req) {
  const header = req.header('authorization');
  return header?.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
}

/**
 * What to store with a new password: sessions signed in before `passwordChangedAt` stop
 * working (middleware/auth). Someone changing their own password stays signed in with the
 * session they did it from.
 */
function passwordChangeFields(req, userId) {
  const token = bearerToken(req);
  const own = token && req.authType === 'jwt' && String(req.user?.id) === String(userId);
  return { passwordChangedAt: new Date(), keptSessionHash: own ? hashSession(token) : null };
}

/** True when a session is older than the user's last password change. */
function isSessionOutdated({ issuedAt, token }, account) {
  if (!account?.passwordChangedAt) return false;
  const changedAt = new Date(account.passwordChangedAt).getTime();
  if (!Number.isFinite(changedAt)) return false;
  // Token times are whole seconds, so a session from the same second counts as newer.
  if (Number(issuedAt) >= Math.floor(changedAt / 1000)) return false;
  return !(account.keptSessionHash && account.keptSessionHash === hashSession(token));
}

module.exports = { bearerToken, passwordChangeFields, isSessionOutdated };
