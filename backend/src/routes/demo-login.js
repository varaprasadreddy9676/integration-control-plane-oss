'use strict';

const express = require('express');
const data = require('../data');
const { log } = require('../logger');
const { signAccessToken, buildUserResponse } = require('./auth');
const { auditAuth } = require('../middleware/audit');
const asyncHandler = require('../utils/async-handler');

const router = express.Router();
const attempts = new Map();
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 20;

function enabled() {
  return Boolean(String(process.env.DEMO_VIEWER_EMAIL || '').trim());
}

function withinRateLimit(ip, now = Date.now()) {
  const key = ip || 'unknown';
  // Keep the map bounded: drop expired windows once it grows.
  if (attempts.size > 10_000) {
    for (const [ipKey, value] of attempts) if (value.resetAt <= now) attempts.delete(ipKey);
  }
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_ATTEMPTS;
}

router.get('/', (_req, res) => res.json({ enabled: enabled() }));

router.post(
  '/',
  asyncHandler(async (req, res) => {
    if (!enabled()) return res.status(404).json({ error: 'Demo access is not enabled' });
    if (!withinRateLimit(req.ip || req.socket?.remoteAddress)) {
      return res.status(429).json({ error: 'Too many demo login attempts. Try again in a minute.' });
    }

    const email = process.env.DEMO_VIEWER_EMAIL.trim().toLowerCase();
    const user = await data.getUserByEmail(email);
    if (!user) {
      log('warn', 'Demo login refused: configured viewer does not exist', { email });
      return res.status(404).json({ error: 'Demo access is not available' });
    }
    if (user.isActive === false || user.role !== 'VIEWER' || !user.orgId) {
      log('warn', 'Demo login refused: configured account is not an active organization viewer', {
        email,
        role: user.role,
        isActive: user.isActive !== false,
        hasOrgId: Boolean(user.orgId),
      });
      return res.status(403).json({ error: 'Demo access is not available' });
    }

    const userResponse = { ...buildUserResponse(user), isDemo: true };
    const accessToken = signAccessToken({
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      orgId: user.orgId,
    });
    await data.setUserLastLogin(user._id);
    await auditAuth.login(true, user, null, { method: 'demo' })(req, res);
    res.json({ accessToken, user: userResponse });
  })
);

module.exports = router;
module.exports._attempts = attempts;
module.exports._withinRateLimit = withinRateLimit;
