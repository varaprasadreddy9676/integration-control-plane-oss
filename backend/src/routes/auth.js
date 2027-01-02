const express = require('express');
// OIDC/GitHub requests authenticate a console user and are intentionally allowed while sending is paused.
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
const ssoProviders = require('../services/sso-providers');
const { passwordError } = require('../utils/password-rule');
const { passwordChangeFields } = require('../utils/password-change');
const accountEmails = require('../services/account-emails');
const { resolveClientIp } = require('../utils/client-ip');
const mongodb = require('../mongodb');
const mfa = require('../services/mfa');
const { logAudit } = require('../services/audit-logger');

const router = express.Router();

const SSO_STATE_TTL_MS = 10 * 60 * 1000;
const SSO_EXCHANGE_TTL_MS = 60 * 1000;
const ssoProviderPromises = new Map();
let ssoIndexesPromise = null;
const forgotPasswordAttempts = new Map();
const FORGOT_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const FORGOT_PASSWORD_MAX = 10;
const mfaAttempts = new Map();
const MFA_WINDOW_MS = 15 * 60 * 1000;
// Generous: a whole office can share one address. The per-person lock does the guarding.
const MFA_MAX = 200;

function environmentProvider() { return ssoProviders.envProvider(config); }
async function listSsoProviders() {
  const db = await require('../mongodb').getDbSafe();
  return ssoProviders.list(db, environmentProvider());
}
async function getSsoProvider(id) {
  if (id === 'environment') return environmentProvider();
  const db = await require('../mongodb').getDbSafe();
  return ssoProviders.get(db, id, environmentProvider());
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

async function getSsoClient(provider) {
  const signature = crypto.createHash('sha256').update(JSON.stringify([provider.issuerUrl, provider.clientId, provider.clientSecret])).digest('hex');
  if (ssoProviderPromises.get(provider.id)?.signature !== signature) {
    const pending = getOidcClient().then((oidcClient) => {
      const issuer = new URL(provider.issuerUrl);
      const discoveryOptions = issuer.protocol === 'http:' ? { execute: [oidcClient.allowInsecureRequests] } : undefined;
      return oidcClient.discovery(issuer, provider.clientId, provider.clientSecret, undefined, discoveryOptions);
    }).catch((error) => {
      ssoProviderPromises.delete(provider.id);
      throw error;
    });
    ssoProviderPromises.set(provider.id, { signature, pending });
  }
  return ssoProviderPromises.get(provider.id).pending;
}

function normalizedEmailDomain(email) {
  const pieces = String(email || '').trim().toLowerCase().split('@');
  return pieces.length === 2 ? pieces[1] : '';
}

function allowedSsoEmail(email, provider) {
  const domains = provider.allowedDomains || [];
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

function unwrapFindAndDelete(result) {
  return result && Object.hasOwn(result, 'value') ? result.value : result;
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

router.get('/sso/config', asyncHandler(async (_req, res) => {
  const providers = (await listSsoProviders()).filter((item) => item.enabled).map(({ id, type, label }) => ({ id, type, label }));
  res.json({ providers });
}));

router.get('/sso/start', asyncHandler(async (req, res) => {
  const providerId = String(req.query.provider || 'environment');
  const provider = await getSsoProvider(providerId);
  if (!provider?.enabled) return res.sendStatus(404);
  const redirect = req.query.redirect === undefined ? '/dashboard' : req.query.redirect;
  if (!validLocalRedirect(redirect)) {
    await recordSsoFailure(req, 'redirect_invalid');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=redirect_invalid`);
  }

  try {
    const client = provider.type === 'github' ? null : await getSsoClient(provider);
    const oidcClient = await getOidcClient();
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const browserBinding = crypto.randomBytes(32).toString('base64url');
    const { states } = await ssoCollections();
    await states.insertOne({
      state,
      providerId,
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
    const authorizationUrl = provider.type === 'github'
      ? new URL('https://github.com/login/oauth/authorize')
      : oidcClient.buildAuthorizationUrl(client, { scope: provider.scopes || 'openid email profile', redirect_uri: ssoRedirectUri(), state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256' });
    if (provider.type === 'github') {
      authorizationUrl.searchParams.set('client_id', provider.clientId);
      authorizationUrl.searchParams.set('redirect_uri', ssoRedirectUri());
      authorizationUrl.searchParams.set('state', state);
      authorizationUrl.searchParams.set('code_challenge', codeChallenge);
      authorizationUrl.searchParams.set('code_challenge_method', 'S256');
      authorizationUrl.searchParams.set('scope', 'read:user user:email');
    }
    return res.redirect(authorizationUrl.href);
  } catch (_error) {
    await recordSsoFailure(req, 'provider_unavailable');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=provider_unavailable`);
  }
}));

router.get('/sso/callback', asyncHandler(async (req, res) => {
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!state) {
    await recordSsoFailure(req, 'state_invalid');
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=state_invalid`);
  }

  let providerIdForLog = null;
  try {
    const { states } = await ssoCollections();
    const stored = unwrapFindAndDelete(await states.findOneAndDelete({ state, expiresAt: { $gt: new Date() } }));
    if (!stored) throw Object.assign(new Error('Invalid state'), { ssoCode: 'state_invalid' });
    providerIdForLog = stored.providerId || null;
    const browserBinding = readRequestCookie(req, stateCookieName(state));
    if (!browserBinding || browserBinding.length !== stored.browserBinding.length ||
        !crypto.timingSafeEqual(Buffer.from(browserBinding), Buffer.from(stored.browserBinding))) {
      throw Object.assign(new Error('State browser binding mismatch'), { ssoCode: 'state_invalid' });
    }
    clearSsoStateCookie(req, res, state);
    const provider = await getSsoProvider(stored.providerId);
    if (!provider?.enabled || provider.id !== stored.providerId) throw Object.assign(new Error('Provider is disabled'), { ssoCode: 'provider_unavailable' });
    if (req.query.error) throw Object.assign(new Error('Provider denied sign-in'), { ssoCode: 'provider_denied' });
    if (typeof req.query.code !== 'string' || !req.query.code) {
      throw Object.assign(new Error('Missing authorization code'), { ssoCode: 'state_invalid' });
    }

    const callbackUrl = new URL(ssoRedirectUri());
    const callbackParams = new URLSearchParams(callbackUrl.search);
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value === 'string') callbackParams.set(key, value);
    }
    callbackUrl.search = callbackParams.toString();
    let claims;
    if (provider.type === 'github') {
      const tokenResponse = await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: provider.clientId, client_secret: provider.clientSecret, code: req.query.code, redirect_uri: ssoRedirectUri(), state, code_verifier: stored.codeVerifier }) });
      const tokenBody = await tokenResponse.json();
      if (!tokenResponse.ok || !tokenBody.access_token) throw new Error('GitHub token exchange failed');
      const headers = { Authorization: `Bearer ${tokenBody.access_token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Integration-Control-Plane' };
      const [profileResponse, emailsResponse] = await Promise.all([fetch('https://api.github.com/user', { headers }), fetch('https://api.github.com/user/emails', { headers })]);
      if (!profileResponse.ok || !emailsResponse.ok) throw new Error('GitHub profile lookup failed');
      claims = { ...(await profileResponse.json()), emails: await emailsResponse.json() };
    } else {
      const client = await getSsoClient(provider);
      const oidcClient = await getOidcClient();
      const tokenSet = await oidcClient.authorizationCodeGrant(client, callbackUrl, { pkceCodeVerifier: stored.codeVerifier, expectedState: state, expectedNonce: stored.nonce });
      claims = tokenSet.claims();
    }
    const githubEmail = provider.type === 'github' ? claims.emails?.find((entry) => entry.primary && entry.verified)?.email : null;
    const email = (typeof (githubEmail || claims.email) === 'string' ? (githubEmail || claims.email).trim().toLowerCase() : '');
    const verifiedEmail = provider.type === 'github' ? Boolean(githubEmail) : claims.email_verified === true || (claims.email_verified === undefined && isTenantSpecificEntraIssuer(provider.issuerUrl));
    if (!email || !verifiedEmail) {
      throw Object.assign(new Error('Verified email required'), { ssoCode: 'email_unverified' });
    }
    if (!allowedSsoEmail(email, provider)) {
      throw Object.assign(new Error('Email domain is not allowed'), { ssoCode: 'domain_not_allowed' });
    }

    let user = await data.getUserByEmail(email);
    if (!user) {
      const rule = provider.autoJoinRules?.find((entry) => entry.domain === normalizedEmailDomain(email));
      if (!rule) throw Object.assign(new Error('Account not provisioned'), { ssoCode: 'user_not_found' });
      if (!ssoProviders.ALLOWED_ROLES.includes(rule.role) || rule.role === 'SUPER_ADMIN') throw Object.assign(new Error('Invalid join rule'), { ssoCode: 'login_failed' });
      user = await data.createUser({ email, passwordHash: null, role: rule.role, orgId: rule.orgId, isActive: true, createdBy: 'sso' });
      const db = await require('../mongodb').getDbSafe();
      await db.collection('audit_logs').insertOne({ timestamp: new Date(), action: 'user_created', resourceType: 'user', resourceId: String(user._id), userId: String(user._id), userEmail: email, userRole: rule.role, orgId: rule.orgId, metadata: { method: 'sso', providerId: provider.id, ruleId: rule.id }, success: true });
    }
    if (user.isActive === false) throw Object.assign(new Error('Account inactive'), { ssoCode: 'user_inactive' });
    if (user.role !== 'SUPER_ADMIN' && !user.orgId) {
      throw Object.assign(new Error('Organization scope missing'), { ssoCode: 'login_failed' });
    }

    const exchangeCode = crypto.randomBytes(32).toString('base64url');
    const { codes } = await ssoCollections();
    await codes.insertOne({
      codeHash: hashSsoCode(exchangeCode),
      userId: user._id,
      providerId: provider.id,
      redirect: stored.redirect,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + SSO_EXCHANGE_TTL_MS),
    });
    const redirectParam = `&redirect=${encodeURIComponent(stored.redirect)}`;
    return res.redirect(302, `${ssoFrontendUrl(`/login/sso?code=${encodeURIComponent(exchangeCode)}`)}${redirectParam}`);
  } catch (error) {
    const code = ssoFailureCode(error);
    log('warn', 'SSO callback rejected', { code, providerId: providerIdForLog, errorName: error?.name || 'Error' });
    clearSsoStateCookie(req, res, state);
    await recordSsoFailure(req, code);
    return res.redirect(302, `${ssoFrontendUrl('/login')}?sso_error=${encodeURIComponent(code)}`);
  }
}));

router.post('/sso/exchange', asyncHandler(async (req, res) => {
  let failureAudited = false;
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!code || code.length > 128) {
      await recordSsoFailure(req, 'exchange_invalid');
      failureAudited = true;
      throw new UnauthorizedError('SSO exchange code is invalid or expired');
    }

    const { codes } = await ssoCollections();
    const entry = unwrapFindAndDelete(await codes.findOneAndDelete({ codeHash: hashSsoCode(code), expiresAt: { $gt: new Date() } }));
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

function mfaRateLimited(ip) {
  const now = Date.now();
  for (const [key, entry] of mfaAttempts) if (now >= entry.resetAt) mfaAttempts.delete(key);
  const entry = mfaAttempts.get(ip) || { count: 0, resetAt: now + MFA_WINDOW_MS };
  if (now >= entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + MFA_WINDOW_MS;
  }
  entry.count += 1;
  mfaAttempts.set(ip, entry);
  return entry.count > MFA_MAX;
}

function checkMfaRateLimit(req) {
  if (mfaRateLimited(resolveClientIp(req) || 'unknown')) {
    const error = new Error('Too many MFA requests');
    error.statusCode = 429;
    error.code = 'RATE_LIMIT_EXCEEDED';
    error.name = 'RateLimitError';
    throw error;
  }
}

function auditMfa(req, action, user, metadata = {}, success = true, errorMessage = null) {
  return logAudit({
    action,
    resourceType: 'user',
    resourceId: user?._id?.toString?.() || user?.id || null,
    user: user ? { id: user._id?.toString?.() || user.id, email: user.email, role: user.role, orgId: user.orgId || null } : null,
    orgId: user?.orgId || null,
    metadata,
    ipAddress: resolveClientIp(req),
    userAgent: req.headers['user-agent'],
    success,
    errorMessage,
  });
}

/** Starts a signed-in session for a user who has passed every step. */
async function startSession(req, res, user) {
  const accessToken = signAccessToken({
    sub: user._id.toString(),
    email: user.email,
    role: user.role,
    orgId: user.orgId || null,
  });
  await data.setUserLastLogin(user._id);
  await auditAuth.login(true, user)(req, res);
  log('info', 'User login success', {
    userId: user._id.toString(),
    role: user.role,
    orgId: user.orgId || null,
  });
  return { accessToken, user: buildUserResponse(user) };
}

/** A person's own console session: not an API key, a portal visit or someone impersonating them. */
function ownSession(req, _res, next) {
  if (req.authType !== 'jwt' || req.user?.impersonated || req.user?.impersonatedBy || req.user?.isPortalSession) {
    return next(new ForbiddenError('Sign in as yourself to manage two-step sign-in'));
  }
  return next();
}

function authOrMfaToken(req, res, next) {
  if (req.body?.mfaToken) return next();
  return auth(req, res, (error) => (error ? next(error) : ownSession(req, res, next)));
}

async function getMfaSettings(db) {
  const values = await require('../services/instance-settings').getEffectiveValues(db);
  return { requiredFor: values.mfaRequiredFor || 'off', onByDefault: values.mfaOnByDefault !== false };
}

const getMfaRequiredFor = async (db) => (await getMfaSettings(db)).requiredFor;

function signAccessToken(payload) {
  const jwtSecret = config.security?.jwtSecret;
  const expiresIn = config.security?.jwtExpiresIn || '12h';

  if (!jwtSecret) {
    throw new Error('JWT secret is not configured');
  }

  return jwt.sign(payload, jwtSecret, { expiresIn });
}

function forgotPasswordRateLimited(ip) {
  const now = Date.now();
  // Forget addresses whose window has ended, so the list cannot grow without limit.
  for (const [address, seen] of forgotPasswordAttempts) if (now >= seen.resetAt) forgotPasswordAttempts.delete(address);
  const entry = forgotPasswordAttempts.get(ip) || { count: 0, resetAt: now + FORGOT_PASSWORD_WINDOW_MS };
  if (now >= entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + FORGOT_PASSWORD_WINDOW_MS;
  }
  entry.count += 1;
  forgotPasswordAttempts.set(ip, entry);
  return entry.count > FORGOT_PASSWORD_MAX;
}

function invalidPasswordLinkError() {
  const error = new ValidationError('This password link is invalid or expired');
  error.code = 'LINK_INVALID';
  return error;
}

router.get('/password-emails', (_req, res) => {
  res.json({ enabled: accountEmails.isPasswordEmailEnabled() });
});

router.post('/forgot-password', asyncHandler(async (req, res) => {
  // Send the generic response before doing any lookup so account existence does
  // not affect the observable response path.
  res.json({ message: 'If an account exists for that address, we have emailed a link.' });

  const ip = resolveClientIp(req) || 'unknown';
  if (forgotPasswordRateLimited(ip)) return;

  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const user = await data.getUserByEmail(email);
    if (!user || user.isActive === false) return;
    await accountEmails.sendForgotPasswordLink(user);
  } catch (error) {
    // The generic response is already sent. Keep failure logs free of link data.
    log('warn', 'Forgot-password processing failed', { errorName: error?.name || 'Error' });
  }
}));

router.post('/set-password', asyncHandler(async (req, res) => {
  const { token, password } = req.body || {};
  const weakPassword = passwordError(password);
  if (weakPassword) throw new ValidationError(weakPassword);

  const link = await accountEmails.consumePasswordLink(token);
  if (!link) throw invalidPasswordLinkError();

  const user = await data.getUserById(link.userId);
  if (!user || user.isActive === false) throw invalidPasswordLinkError();

  const passwordHash = await bcrypt.hash(password, 10);
  const updated = await data.updateUser(user._id, {
    passwordHash,
    ...passwordChangeFields(req, user._id),
    keptSessionHash: null,
  });
  if (!updated) throw invalidPasswordLinkError();
  await accountEmails.deletePasswordLinks(user._id);
  if (typeof auditAuth.passwordSet === 'function') await auditAuth.passwordSet(req, user._id.toString());

  res.json({ message: 'Password set. You can sign in now.' });
}));

// POST /api/v1/auth/login
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    let user = null;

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

      const mfaSettings = await getMfaSettings(await mongodb.getDbSafe());
      const mfaState = mfa.status(user, mfaSettings.requiredFor);
      if (mfaState.enabled) {
        return res.json({ mfaRequired: true, mfaToken: await mfa.createChallenge(user._id, 'verify') });
      }
      // Asked to set it up, unless they turned it off for their own account. Never when this server cannot store it.
      const asked = mfaState.required || (mfaSettings.onByDefault && user.mfaOptOut !== true);
      if (asked && mfaState.available) {
        return res.json({ mfaSetupRequired: true, canSkip: !mfaState.required, mfaToken: await mfa.createChallenge(user._id, 'setup') });
      }
    } catch (error) {
      // Audit failed login if we have user info
      if (user && error.statusCode === 401) {
        await auditAuth.login(false, user, error.message)(req, res);
      }
      throw error;
    }

    return res.json(await startSession(req, res, user));
  })
);

// POST /api/v1/auth/mfa/verify
router.post('/mfa/verify', asyncHandler(async (req, res) => {
  const { mfaToken, code } = req.body || {};
  const challenge = await mfa.findChallenge(mfaToken, 'verify');
  if (!challenge) {
    checkMfaRateLimit(req);
    throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA sign-in has expired');
  }
  const user = await mfa.getUser(challenge.userId);
  if (!user || user.isActive === false) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA sign-in has expired');
  if (user.mfa?.lockedUntil && new Date(user.mfa.lockedUntil).getTime() > Date.now()) throw mfa.mfaError(429, 'MFA_LOCKED', 'MFA code checks are temporarily locked');
  checkMfaRateLimit(req);
  try {
    const result = await mfa.verifyCode(challenge.userId, code);
    if (!(await mfa.consumeChallenge(challenge))) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA sign-in has expired');
    if (result.kind === 'backup') await auditMfa(req, 'mfa_backup_code_used', result.user);
    await auditMfa(req, 'mfa_verified', result.user);
    return res.json(await startSession(req, res, result.user));
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID') {
      await mfa.useChallengeAttempt(challenge);
      await auditMfa(req, 'mfa_failed_code', user, {}, false, error.code);
    }
    throw error;
  }
}));

// POST /api/v1/auth/mfa/skip - "don't use it for my account", from the set-up step at sign-in
router.post('/mfa/skip', asyncHandler(async (req, res) => {
  checkMfaRateLimit(req);
  const challenge = await mfa.findChallenge(req.body?.mfaToken, 'setup');
  const user = challenge ? await mfa.getUser(challenge.userId) : null;
  if (!user || user.isActive === false) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
  if (mfa.isRequiredForUser(user, await getMfaRequiredFor(await mongodb.getDbSafe()))) throw mfa.mfaError(403, 'MFA_REQUIRED_BY_POLICY', 'MFA is required by policy');
  // One who has it on cannot skip their own code this way.
  if (user.mfa?.enabled === true || !(await mfa.consumeChallenge(challenge))) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
  await mfa.optOut(user._id);
  await auditMfa(req, 'mfa_skipped', user);
  res.json(await startSession(req, res, user));
}));

// GET /api/v1/auth/mfa
router.get('/mfa', auth, ownSession, asyncHandler(async (req, res) => {
  const user = await mfa.getUser(req.user.id);
  res.json(mfa.status(user || req.user, await getMfaRequiredFor(await mongodb.getDbSafe())));
}));

// POST /api/v1/auth/mfa/setup
router.post('/mfa/setup', authOrMfaToken, asyncHandler(async (req, res) => {
  checkMfaRateLimit(req);
  let user;
  if (req.body?.mfaToken) {
    const challenge = await mfa.findChallenge(req.body.mfaToken, 'setup');
    if (!challenge) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
    user = await mfa.getUser(challenge.userId);
    if (!user || user.isActive === false) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
  } else {
    user = await mfa.getUser(req.user.id);
  }
  res.json(await mfa.startSetup(user._id, user.email));
}));

// POST /api/v1/auth/mfa/enable
router.post('/mfa/enable', authOrMfaToken, asyncHandler(async (req, res) => {
  checkMfaRateLimit(req);
  const { code, mfaToken } = req.body || {};
  let user;
  let challenge = null;
  if (mfaToken) {
    challenge = await mfa.findChallenge(mfaToken, 'setup');
    if (!challenge) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
    user = await mfa.getUser(challenge.userId);
  } else {
    user = await mfa.getUser(req.user.id);
  }
  if (!user || user.isActive === false) throw mfa.mfaError(400, 'MFA_CODE_INVALID', 'MFA code is invalid');
  try {
    const result = await mfa.enable(user._id, code, passwordChangeFields(req, user._id));
    auth.clearUserStatusCache?.();
    if (challenge && !(await mfa.consumeChallenge(challenge))) throw mfa.mfaError(401, 'MFA_EXPIRED', 'MFA setup has expired');
    await auditMfa(req, 'mfa_enabled', result.user);
    const response = { backupCodes: result.backupCodes };
    if (challenge) {
      Object.assign(response, await startSession(req, res, result.user));
    }
    res.json(response);
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID') {
      if (challenge) await mfa.useChallengeAttempt(challenge);
      await auditMfa(req, 'mfa_failed_code', user, {}, false, error.code);
    }
    throw error;
  }
}));

// POST /api/v1/auth/mfa/disable
router.post('/mfa/disable', auth, ownSession, asyncHandler(async (req, res) => {
  checkMfaRateLimit(req);
  const { password, code } = req.body || {};
  const user = await mfa.getUser(req.user.id);
  if (mfa.isRequiredForUser(user || req.user, await getMfaRequiredFor(await mongodb.getDbSafe()))) throw mfa.mfaError(403, 'MFA_REQUIRED_BY_POLICY', 'MFA is required by policy');
  if (!user || user.isActive === false || !(await bcrypt.compare(password || '', user.passwordHash || ''))) throw new UnauthorizedError('Invalid credentials');
  try {
    const result = await mfa.verifyCode(user._id, code);
    await mfa.disable(user._id, passwordChangeFields(req, user._id));
    auth.clearUserStatusCache?.();
    if (result.kind === 'backup') await auditMfa(req, 'mfa_backup_code_used', result.user);
    await auditMfa(req, 'mfa_disabled', user);
    res.json({ ok: true });
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID') await auditMfa(req, 'mfa_failed_code', user, {}, false, error.code);
    throw error;
  }
}));

// POST /api/v1/auth/mfa/backup-codes
router.post('/mfa/backup-codes', auth, ownSession, asyncHandler(async (req, res) => {
  checkMfaRateLimit(req);
  const user = await mfa.getUser(req.user.id);
  try {
    await mfa.verifyCode(user?._id, req.body?.code, { allowBackup: false });
    const backupCodes = await mfa.replaceBackupCodes(user._id);
    await auditMfa(req, 'mfa_backup_codes_regenerated', user);
    res.json({ backupCodes });
  } catch (error) {
    if (error.code === 'MFA_CODE_INVALID') await auditMfa(req, 'mfa_failed_code', user, {}, false, error.code);
    throw error;
  }
}));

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
