const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const data = require('../data');
const config = require('../config');
const { log } = require('../logger');
const auth = require('../middleware/auth');
const asyncHandler = require('../utils/async-handler');
const { UnauthorizedError, ForbiddenError, ValidationError, NotFoundError } = require('../utils/errors');
const { auditAuth, auditAdmin } = require('../middleware/audit');
const profileData = require('../data/portal-access-profiles');
const { getOidcClient } = require('../services/oidc-client');

const router = express.Router();

const SSO_STATE_TTL_MS = 10 * 60 * 1000;
const SSO_EXCHANGE_TTL_MS = 60 * 1000;
let ssoProviderPromise = null;
let ssoIndexesPromise = null;

function ssoEnabled() {
  return Boolean(config.oidc?.issuerUrl && config.oidc?.clientId && config.oidc?.clientSecret);
}

function ssoRedirectUri() {
  if (config.oidc?.redirectUri) return config.oidc.redirectUri;
  return `${String(config.frontendUrl || 'http://localhost:5174').replace(/\/$/, '')}/api/v1/auth/sso/callback`;
}

function validLocalRedirect(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f);
}

function ssoFailureCode(error) {
  return error?.ssoCode || 'login_failed';
}

function ssoFrontendUrl(path) {
  return `${String(config.frontendUrl || 'http://localhost:5174').replace(/\/$/, '')}${path}`;
}

async function ssoCollections() {
  const db = await require('../mongodb').getDbSafe();
  const states = db.collection('oidc_login_states');
  const codes = db.collection('oidc_exchange_codes');
  if (!ssoIndexesPromise) {
    ssoIndexesPromise = Promise.all([
      states.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'oidc_login_states_ttl' }),
      codes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'oidc_exchange_codes_ttl' }),
    ]).catch((error) => {
      ssoIndexesPromise = null;
      throw error;
    });
  }
  await ssoIndexesPromise;
  return { states, codes };
}

async function getSsoClient() {
  if (!ssoProviderPromise) {
    ssoProviderPromise = getOidcClient().then((oidcClient) => oidcClient.discovery(
      new URL(config.oidc.issuerUrl),
      config.oidc.clientId,
      config.oidc.clientSecret,
    )).catch((error) => {
      ssoProviderPromise = null;
      throw error;
    });
  }
  return ssoProviderPromise;
}

function normalizedEmailDomain(email) {
  const pieces = String(email || '').trim().toLowerCase().split('@');
  return pieces.length === 2 ? pieces[1] : '';
}

function allowedSsoEmail(email) {
  const domains = config.oidc?.allowedDomains || [];
  return domains.length === 0 || domains.includes(normalizedEmailDomain(email));
}

function isTenantSpecificEntraIssuer(issuerUrl) {
  try {
    const issuer = new URL(issuerUrl);
    return issuer.protocol === 'https:' && issuer.hostname === 'login.microsoftonline.com' &&
      /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v2\.0\/?$/i.test(issuer.pathname);
  } catch (_error) {
    return false;
  }
}

function hashSsoCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function stateCookieName(state) {
  return `oidc_state_${state}`;
}

function readRequestCookie(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  const prefix = `${name}=`;
  const pair = cookies.map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(prefix));
  return pair ? pair.slice(prefix.length) : '';
}

function clearSsoStateCookie(req, res, state) {
  if (!state) return;
  res.clearCookie(stateCookieName(state), { httpOnly: true, sameSite: 'lax', secure: req.secure || req.headers['x-forwarded-proto'] === 'https', path: '/api/v1/auth/sso/callback' });
}

async function recordSsoFailure(req, code, user = null) {
  await auditAuth.ssoLogin(false, user, code)(req, null);
}

router.get('/sso/config', (_req, res) => {
  res.json({ enabled: ssoEnabled(), label: config.oidc?.buttonLabel || 'SSO' });
});

router.get('/sso/start', asyncHandler(async (req, res) => {
  if (!ssoEnabled()) return res.sendStatus(404);
  const redirect = req.query.redirect === undefined ? '/dashboard' : req.query.redirect;
  if (!validLocalRedirect(redirect)) {
    await recordSsoFailure(req, 'redirect_invalid');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=redirect_invalid`);
  }

  try {
    const client = await getSsoClient();
    const oidcClient = await getOidcClient();
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const browserBinding = crypto.randomBytes(32).toString('base64url');
    const { states } = await ssoCollections();
    await states.insertOne({
      state,
      browserBinding,
      nonce,
      codeVerifier,
      redirect,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + SSO_STATE_TTL_MS),
    });
    res.cookie(stateCookieName(state), browserBinding, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
      path: '/api/v1/auth/sso/callback',
      maxAge: SSO_STATE_TTL_MS,
    });
    const authorizationUrl = oidcClient.buildAuthorizationUrl(client, {
      scope: config.oidc.scopes || 'openid email profile',
      redirect_uri: ssoRedirectUri(),
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return res.redirect(authorizationUrl.href);
  } catch (_error) {
    await recordSsoFailure(req, 'provider_unavailable');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=provider_unavailable`);
  }
}));

router.get('/sso/callback', asyncHandler(async (req, res) => {
  if (!ssoEnabled()) return res.sendStatus(404);
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!state) {
    await recordSsoFailure(req, 'state_invalid');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=state_invalid`);
  }

  try {
    const { states } = await ssoCollections();
    const stored = await states.findOneAndDelete({ state, expiresAt: { $gt: new Date() } });
    if (!stored) throw Object.assign(new Error('Invalid state'), { ssoCode: 'state_invalid' });
    const browserBinding = readRequestCookie(req, stateCookieName(state));
    if (!browserBinding || browserBinding.length !== stored.browserBinding.length ||
        !crypto.timingSafeEqual(Buffer.from(browserBinding), Buffer.from(stored.browserBinding))) {
      throw Object.assign(new Error('State browser binding mismatch'), { ssoCode: 'state_invalid' });
    }
    clearSsoStateCookie(req, res, state);
    if (req.query.error) throw Object.assign(new Error('Provider denied sign-in'), { ssoCode: 'provider_denied' });
    if (typeof req.query.code !== 'string' || !req.query.code) {
      throw Object.assign(new Error('Missing authorization code'), { ssoCode: 'state_invalid' });
    }

    const client = await getSsoClient();
    const oidcClient = await getOidcClient();
    const callbackUrl = new URL(ssoRedirectUri());
    const callbackParams = new URLSearchParams(callbackUrl.search);
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') callbackParams.set(key, value);
    }
    callbackUrl.search = callbackParams.toString();
    const tokenSet = await oidcClient.authorizationCodeGrant(client, callbackUrl, {
      pkceCodeVerifier: stored.codeVerifier,
      expectedState: state,
      expectedNonce: stored.nonce,
    });
    const claims = tokenSet.claims();
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    const verifiedEmail = claims.email_verified === true ||
      (claims.email_verified === undefined && isTenantSpecificEntraIssuer(config.oidc.issuerUrl));
    if (!email || !verifiedEmail) {
      throw Object.assign(new Error('Verified email required'), { ssoCode: 'email_unverified' });
    }
    if (!allowedSsoEmail(email)) {
      throw Object.assign(new Error('Email domain is not allowed'), { ssoCode: 'domain_not_allowed' });
    }

    const user = await data.getUserByEmail(email);
    if (!user) throw Object.assign(new Error('Account not provisioned'), { ssoCode: 'user_not_found' });
    if (user.isActive === false) throw Object.assign(new Error('Account inactive'), { ssoCode: 'user_inactive' });
    if (user.role !== 'SUPER_ADMIN' && !user.orgId) {
      throw Object.assign(new Error('Organization scope missing'), { ssoCode: 'login_failed' });
    }

    const exchangeCode = crypto.randomBytes(32).toString('base64url');
    const { codes } = await ssoCollections();
    await codes.insertOne({
      codeHash: hashSsoCode(exchangeCode),
      userId: user._id,
      redirect: stored.redirect,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + SSO_EXCHANGE_TTL_MS),
    });
    const redirectParam = `&redirect=${encodeURIComponent(stored.redirect)}`;
    return res.redirect(302, `${ssoFrontendUrl(`/login/sso?code=${encodeURIComponent(exchangeCode)}`)}${redirectParam}`);
  } catch (error) {
    const code = ssoFailureCode(error);
    clearSsoStateCookie(req, res, state);
    await recordSsoFailure(req, code);
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=${encodeURIComponent(code)}`);
  }
}));

router.post('/sso/exchange', asyncHandler(async (req, res) => {
  if (!ssoEnabled()) return res.sendStatus(404);
  let failureAudited = false;
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!code || code.length > 128) {
      await recordSsoFailure(req, 'exchange_invalid');
      failureAudited = true;
      throw new UnauthorizedError('SSO exchange code is invalid or expired');
    }

    const { codes } = await ssoCollections();
    const entry = await codes.findOneAndDelete({ codeHash: hashSsoCode(code), expiresAt: { $gt: new Date() } });
    if (!entry) {
      await recordSsoFailure(req, 'exchange_invalid');
      failureAudited = true;
      throw new UnauthorizedError('SSO exchange code is invalid or expired');
    }

    const user = await data.getUserById(entry.userId);
    if (!user || user.isActive === false || (user.role !== 'SUPER_ADMIN' && !user.orgId)) {
      await recordSsoFailure(req, 'user_inactive', user);
      failureAudited = true;
      throw new UnauthorizedError('SSO sign-in could not be completed');
    }

    const accessToken = signAccessToken({
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      orgId: user.orgId || null,
    });
    await data.setUserLastLogin(user._id);
    await auditAuth.ssoLogin(true, user)(req, res);
    res.json({ accessToken, user: buildUserResponse(user) });
  } catch (error) {
    if (!failureAudited) await recordSsoFailure(req, ssoFailureCode(error));
    throw error;
  }
}));

// ── Simple in-memory rate limiter for portal launch/refresh ───────────────────
// Keyed by IP. Resets on restart. For production use Redis-backed rate limiting.
const _launchAttempts = new Map();

function checkPortalRateLimit(ip) {
  const max = config.portal?.launchRateLimitMax ?? 20;
  const windowMs = (config.portal?.launchRateLimitWindowSeconds ?? 60) * 1000;
  const now = Date.now();
  const entry = _launchAttempts.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  _launchAttempts.set(ip, entry);
  if (entry.count > max) {
    throw new UnauthorizedError(`Too many portal launch attempts. Try again after ${Math.ceil((entry.resetAt - now) / 1000)}s`);
  }
}

function buildUserResponse(user) {
  return {
    id: user._id ? user._id.toString() : user.id,
    email: user.email,
    role: user.role,
    orgId: user.orgId || null,
    isActive: user.isActive !== false,
  };
}

function signAccessToken(payload) {
  const jwtSecret = config.security?.jwtSecret;
  const expiresIn = config.security?.jwtExpiresIn || '12h';

  if (!jwtSecret) {
    throw new Error('JWT secret is not configured');
  }

  return jwt.sign(payload, jwtSecret, { expiresIn });
}

// POST /api/v1/auth/login
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    let user = null;
    let accessToken = null;

    try {
      if (!email || !password) {
        throw new ValidationError('Email and password are required');
      }

      user = await data.getUserByEmail(email);
      if (!user || user.isActive === false) {
        await auditAuth.login(false, { email }, 'Invalid credentials')(req, res);
        throw new UnauthorizedError('Invalid credentials');
      }

      const ok = await bcrypt.compare(password, user.passwordHash || '');
      if (!ok) {
        await auditAuth.login(false, user, 'Invalid password')(req, res);
        throw new UnauthorizedError('Invalid credentials');
      }

      // SUPER_ADMIN has global access, doesn't need orgId
      if (user.role !== 'SUPER_ADMIN' && !user.orgId) {
        throw new ValidationError('orgId is required for organization-scoped users');
      }

      const tokenPayload = {
        sub: user._id.toString(),
        email: user.email,
        role: user.role,
        orgId: user.orgId || null,
      };

      accessToken = signAccessToken(tokenPayload);
      await data.setUserLastLogin(user._id);

      // Audit successful login
      await auditAuth.login(true, user)(req, res);

      log('info', 'User login success', {
        userId: user._id.toString(),
        role: user.role,
        orgId: user.orgId || null,
      });
    } catch (error) {
      // Audit failed login if we have user info
      if (user && error.statusCode === 401) {
        await auditAuth.login(false, user, error.message)(req, res);
      }
      throw error;
    }

    res.json({
      accessToken,
      user: buildUserResponse(user),
    });
  })
);

// GET /api/v1/auth/me
router.get(
  '/me',
  auth,
  asyncHandler(async (req, res) => {
    if (req.authType !== 'jwt') {
      throw new UnauthorizedError('JWT authentication required');
    }

    res.json({
      user: req.user,
      impersonatedBy: req.user?.impersonatedBy || null,
    });
  })
);

// POST /api/v1/auth/impersonate
router.post(
  '/impersonate',
  auth,
  asyncHandler(async (req, res) => {
    if (req.authType !== 'jwt') {
      throw new UnauthorizedError('JWT authentication required');
    }

    // Only SUPER_ADMIN can impersonate
    if (req.user?.role !== 'SUPER_ADMIN') {
      throw new ForbiddenError('Super Admin role required for impersonation');
    }

    const { orgId, role = 'ORG_ADMIN', userId } = req.body || {};
    const allowedRoles = ['ORG_ADMIN', 'ORG_USER'];

    let targetOrgId = orgId ? Number(orgId) : null;
    let targetRole = role;
    let targetEmail = req.user.email;
    let targetSub = req.user.id;

    if (userId) {
      const targetUser = await data.getUserById(userId);
      if (!targetUser || targetUser.isActive === false) {
        throw new ValidationError('Target user not found or inactive');
      }

      if (!allowedRoles.includes(targetUser.role)) {
        throw new ValidationError('Target user role is not impersonatable');
      }

      targetOrgId = targetUser.orgId;
      targetRole = targetUser.role;
      targetEmail = targetUser.email;
      targetSub = targetUser._id.toString();
    }

    if (!targetOrgId || !Number.isFinite(targetOrgId)) {
      throw new ValidationError('orgId is required for impersonation');
    }

    if (!allowedRoles.includes(targetRole)) {
      throw new ValidationError('Invalid impersonation role');
    }

    const tokenPayload = {
      sub: targetSub,
      email: targetEmail,
      role: targetRole,
      orgId: targetOrgId,
      impersonatedBy: req.user.id,
      impersonated: true,
    };

    const accessToken = signAccessToken(tokenPayload);

    log('info', 'Admin impersonation created', {
      adminId: req.user.id,
      targetOrgId,
      targetRole,
      targetUserId: userId || null,
    });

    await auditAdmin.impersonated(req, { id: targetSub, email: targetEmail, role: targetRole });

    res.json({
      accessToken,
      user: {
        id: targetSub,
        email: targetEmail,
        role: targetRole,
        orgId: targetOrgId,
      },
      impersonatedBy: req.user.id,
    });
  })
);

// POST /api/v1/auth/portal-session
// LEGACY: Generates a short-lived, org-scoped magic link token for the embeddable portal.
// Kept for backwards compatibility. Will be deprecated once PORTAL_SCOPED_ACCESS_ENABLED=true
// and all callers have migrated to /portal/launch.
// This endpoint must be called via an admin API key, NOT a user JWT.
router.post(
  '/portal-session',
  auth,
  asyncHandler(async (req, res) => {
    // Block if new scoped system is fully enabled and legacy is turned off
    if (config.portal?.scopedAccessEnabled) {
      return res.status(410).json({
        error: 'Legacy portal sessions are disabled. Use the Portal Access Profile system: POST /portal-profiles then GET /portal/launch.',
        code: 'PORTAL_LEGACY_DISABLED',
      });
    }

    // 1. Must use API Key auth or be a SUPER_ADMIN
    const isSuperAdmin = req.authType === 'jwt' && req.user?.role === 'SUPER_ADMIN';
    if (req.authType !== 'apiKey' && !isSuperAdmin) {
      throw new UnauthorizedError('API Key or Super Admin authentication required to generate portal sessions');
    }

    // 2. Body validation
    const { orgId, expiresInHours = 2, role = 'VIEWER' } = req.body || {};

    if (!orgId || !Number.isFinite(Number(orgId))) {
      throw new ValidationError('orgId is required to generate a portal session');
    }

    // A key bound to one org may only open that org's portal; the shared key
    // only the orgs in API_KEY_ORG_IDS (when set). Super admins: any org.
    if (req.authType === 'apiKey') {
      const target = Number(orgId);
      const isSharedKey = !req.user?.apiKeyId;
      const crossOrg = req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN';
      const allowed = isSharedKey
        ? !Array.isArray(config.security?.apiKeyOrgIds) || config.security.apiKeyOrgIds.includes(target)
        : crossOrg || target === req.orgId;
      if (!allowed) {
        throw new ForbiddenError('This API key cannot open a portal session for that organization');
      }
    }

    // Restrict the roles that can be granted via portal session
    const allowedRoles = ['VIEWER', 'INTEGRATION_EDITOR'];
    if (!allowedRoles.includes(role)) {
      throw new ValidationError(`Invalid role. Must be one of: ${allowedRoles.join(', ')}`);
    }

    // 3. Generate a highly restricted token
    // We use a pseudo-user ID and flag it as a portal session
    const targetOrgId = Number(orgId);
    const jwtSecret = config.security?.jwtSecret;

    if (!jwtSecret) {
      throw new Error('JWT secret is not configured');
    }

    const tokenPayload = {
      sub: `portal_session_${targetOrgId}`,
      email: `portal-user@org-${targetOrgId}.local`,
      role: role,
      orgId: targetOrgId,
      isPortalSession: true,
    };

    const expiresInStr = `${Math.min(Number(expiresInHours), 24)}h`; // Max 24 hours

    const accessToken = jwt.sign(tokenPayload, jwtSecret, { expiresIn: expiresInStr });

    log('info', 'Portal session generated (legacy)', {
      orgId: targetOrgId,
      role,
      expiresInHours,
      callerApiKeyId: req.user?.id,
    });

    // 4. Return the token and a ready-to-use URL
    const frontendBase = (config.frontendUrl || 'http://localhost:5174').replace(/\/$/, '');
    const portalUrl = `${frontendBase}/integrations?token=${accessToken}&embedded=true`;

    res.json({
      accessToken,
      portalUrl,
      expiresIn: expiresInStr,
      session: {
        orgId: targetOrgId,
        role,
      },
    });
  })
);

// ── Portal launch/refresh (new scoped system) ─────────────────────────────────

/**
 * POST /api/v1/auth/portal/launch
 * Exchange a stable launch credential (profileId + linkSecret) for a short-lived
 * access token and refresh token.
 *
 * Body: { pid: string, secret: string }
 *
 * Optional header: Origin — checked against profile.allowedOrigins if configured.
 */
router.post(
  '/portal/launch',
  asyncHandler(async (req, res) => {
    // Kill-switch
    if (config.portal?.launchDisabled) {
      return res.status(503).json({
        error: 'Portal launch is temporarily disabled',
        code: 'PORTAL_LAUNCH_DISABLED',
      });
    }

    // Rate limit by IP
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    checkPortalRateLimit(ip);

    const { pid, secret } = req.body || {};
    if (!pid || typeof pid !== 'string') throw new ValidationError('pid is required');
    if (!secret || typeof secret !== 'string') throw new ValidationError('secret is required');

    // Verify secret against stored hash
    const { valid, profile } = await profileData.verifyProfileSecret(pid, secret);

    if (!valid || !profile) {
      log('warn', '[portal] Launch failed: invalid credentials', { pid, ip });
      throw new UnauthorizedError('Invalid or expired portal credentials');
    }

    if (!profile.isActive) {
      throw new UnauthorizedError('This portal profile has been disabled');
    }

    // Optional: check allowedOrigins (iframe origin guard)
    const origin = req.headers.origin || req.headers.referer || '';
    if (profile.allowedOrigins && profile.allowedOrigins.length > 0) {
      const originHost = (() => {
        try { return new URL(origin).origin; } catch { return origin; }
      })();
      if (!profile.allowedOrigins.includes(originHost)) {
        log('warn', '[portal] Launch rejected: origin not allowed', {
          pid,
          origin: originHost,
          allowed: profile.allowedOrigins,
        });
        throw new ForbiddenError('Launch request origin is not permitted for this portal profile');
      }
    }

    const jwtSecret = config.security?.jwtSecret;
    if (!jwtSecret) throw new Error('JWT secret is not configured');

    const profileId = profile._id.toString();
    const accessTtl = config.portal?.accessTokenTtl || '1h';
    const refreshTtl = config.portal?.refreshTokenTtl || '7d';

    // Access token — short-lived, carries all scope claims
    const accessPayload = {
      sub: `portal_${profileId}`,
      email: `portal@profile-${profileId}.local`,
      role: profile.role,
      orgId: profile.orgId,
      isPortalSession: true,
      profileId,
      allowedIntegrationIds: profile.allowedIntegrationIds || [],
      allowedTags: profile.allowedTags || [],
      allowAll: profile.allowAll === true,
      allowedViews: profile.allowedViews || ['dashboard', 'logs'],
      tokenVersion: profile.tokenVersion,
      type: 'portal_access',
    };
    const accessToken = jwt.sign(accessPayload, jwtSecret, { expiresIn: accessTtl });

    // Refresh token — longer-lived, contains only the identity needed to re-issue
    const refreshPayload = {
      sub: `portal_${profileId}`,
      profileId,
      tokenVersion: profile.tokenVersion,
      type: 'portal_refresh',
    };
    const refreshToken = jwt.sign(refreshPayload, jwtSecret, { expiresIn: refreshTtl });

    // Record usage (best-effort)
    profileData.recordProfileUsage(profileId);

    log('info', '[portal] Launch successful', {
      profileId,
      orgId: profile.orgId,
      role: profile.role,
      ip,
    });

    res.json({
      accessToken,
      refreshToken,
      expiresIn: accessTtl,
      profile: {
        id: profileId,
        orgId: profile.orgId,
        role: profile.role,
        allowedIntegrationIds: profile.allowedIntegrationIds,
        allowedTags: profile.allowedTags,
        allowAll: profile.allowAll === true,
        allowedViews: profile.allowedViews,
      },
    });
  })
);

/**
 * POST /api/v1/auth/portal/refresh
 * Exchange a portal refresh token for a new access token + rotated refresh token.
 *
 * Body: { refreshToken: string }
 */
router.post(
  '/portal/refresh',
  asyncHandler(async (req, res) => {
    if (config.portal?.launchDisabled) {
      return res.status(503).json({
        error: 'Portal is temporarily disabled',
        code: 'PORTAL_LAUNCH_DISABLED',
      });
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    checkPortalRateLimit(ip);

    const { refreshToken } = req.body || {};
    if (!refreshToken || typeof refreshToken !== 'string') {
      throw new ValidationError('refreshToken is required');
    }

    const jwtSecret = config.security?.jwtSecret;
    if (!jwtSecret) throw new Error('JWT secret is not configured');

    let payload;
    try {
      payload = jwt.verify(refreshToken, jwtSecret);
    } catch (err) {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    if (payload.type !== 'portal_refresh') {
      throw new UnauthorizedError('Token is not a portal refresh token');
    }

    // Load the profile and check it is still active and tokenVersion matches
    const profile = await profileData.getProfileWithSecret(payload.profileId);
    if (!profile || !profile.isActive) {
      throw new UnauthorizedError('Portal profile is disabled or does not exist');
    }

    if (profile.tokenVersion !== payload.tokenVersion) {
      log('warn', '[portal] Refresh rejected: tokenVersion mismatch (profile rotated/revoked)', {
        profileId: payload.profileId,
        tokenVersion: payload.tokenVersion,
        currentVersion: profile.tokenVersion,
      });
      throw new UnauthorizedError('Session has been invalidated. Please re-launch the portal.');
    }

    const profileId = profile._id.toString();
    const accessTtl = config.portal?.accessTokenTtl || '1h';
    const refreshTtl = config.portal?.refreshTokenTtl || '7d';

    const accessPayload = {
      sub: `portal_${profileId}`,
      email: `portal@profile-${profileId}.local`,
      role: profile.role,
      orgId: profile.orgId,
      isPortalSession: true,
      profileId,
      allowedIntegrationIds: profile.allowedIntegrationIds || [],
      allowedTags: profile.allowedTags || [],
      allowAll: profile.allowAll === true,
      allowedViews: profile.allowedViews || ['dashboard', 'logs'],
      tokenVersion: profile.tokenVersion,
      type: 'portal_access',
    };
    const newAccessToken = jwt.sign(accessPayload, jwtSecret, { expiresIn: accessTtl });

    // Rotate the refresh token (new token, same tokenVersion)
    const newRefreshPayload = {
      sub: `portal_${profileId}`,
      profileId,
      tokenVersion: profile.tokenVersion,
      type: 'portal_refresh',
    };
    const newRefreshToken = jwt.sign(newRefreshPayload, jwtSecret, { expiresIn: refreshTtl });

    profileData.recordProfileUsage(profileId);

    res.json({
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: accessTtl,
    });
  })
);

// ── Admin diagnostics ─────────────────────────────────────────────────────────

/**
 * GET /api/v1/auth/portal/config-diagnostics
 * Returns the resolved portal/frontend configuration for admin debugging.
 * Requires SUPER_ADMIN or ADMIN.
 */
router.get(
  '/portal/config-diagnostics',
  auth,
  asyncHandler(async (req, res) => {
    if (!['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role)) {
      throw new ForbiddenError('SUPER_ADMIN or ADMIN role required');
    }
    res.json({
      frontendUrl: config.frontendUrl,
      portalScopedAccessEnabled: config.portal?.scopedAccessEnabled ?? false,
      portalLaunchDisabled: config.portal?.launchDisabled ?? false,
      portalAccessTokenTtl: config.portal?.accessTokenTtl ?? '1h',
      portalRefreshTokenTtl: config.portal?.refreshTokenTtl ?? '7d',
    });
  })
);

module.exports = Object.assign(router, { signAccessToken, buildUserResponse });
