'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const auth = require('../middleware/auth');
const config = require('../config');
const mongodb = require('../mongodb');
const asyncHandler = require('../utils/async-handler');
const { log } = require('../logger');

const CODE_RATE_LIMIT = 8;
const CODE_RATE_WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map();
let setupCode = null;
let setupCodeHash = null;
let setupCodeConsumed = false;

function isLoopbackWithoutForwardingHeaders(req) {
  const headers = req.headers || {};
  if (headers['x-forwarded-for'] || headers['x-real-ip'] || headers.forwarded || headers['x-forwarded-host'] || headers['x-forwarded-proto']) return false;
  const address = String(req.socket?.remoteAddress || '').toLowerCase();
  return address === '::1' || address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

function passwordError(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return 'Use a password between 12 and 128 characters.';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return 'Include an uppercase letter, a lowercase letter, a number, and a symbol.';
  }
  return null;
}

function issueSetupCode() {
  if (setupCode) return setupCode;
  setupCode = crypto.randomBytes(24).toString('base64url');
  setupCodeHash = crypto.createHash('sha256').update(setupCode).digest();
  setupCodeConsumed = false;
  return setupCode;
}

function verifySetupCode(candidate) {
  if (!setupCodeHash || setupCodeConsumed || typeof candidate !== 'string') return false;
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  return candidateHash.length === setupCodeHash.length && crypto.timingSafeEqual(candidateHash, setupCodeHash);
}

function checkCodeRateLimit(req) {
  const key = String(req.socket?.remoteAddress || 'unknown');
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + CODE_RATE_WINDOW_MS });
    return true;
  }
  current.count += 1;
  return current.count <= CODE_RATE_LIMIT;
}

function normalizeOrgCode(name) {
  const code = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return code || 'my-organization';
}

function createSetupRouter(options = {}) {
  const router = express.Router();
  const getDb = options.db || (() => mongodb.getDbSafe());
  const getCode = options.setupCode ? () => options.setupCode : issueSetupCode;
  const authorize = options.auth || auth;

  router.get('/status', asyncHandler(async (req, res) => {
    const db = await getDb();
    const users = await db.collection('users').countDocuments({});
    const orgs = await db.collection('organizations').countDocuments({});
    const needsSetup = users === 0 || orgs === 0;
    res.json({ needsSetup, requiresSetupCode: users === 0 && !isLoopbackWithoutForwardingHeaders(req), adminExists: users > 0 });
  }));

  router.post('/admin', asyncHandler(async (req, res) => {
    if (!checkCodeRateLimit(req)) return res.status(429).json({ error: 'Too many setup attempts. Wait before trying again.', code: 'RATE_LIMITED' });
    const { name, email, password, setupCode: submittedCode } = req.body || {};
    const normalizedName = typeof name === 'string' ? name.trim().slice(0, 120) : '';
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Enter your name and a valid email address.', code: 'VALIDATION_ERROR' });
    }
    const weakPassword = passwordError(password);
    if (weakPassword) return res.status(400).json({ error: weakPassword, code: 'WEAK_PASSWORD' });
    if (!isLoopbackWithoutForwardingHeaders(req) && !verifySetupCode(submittedCode)) {
      return res.status(401).json({ error: 'The setup code is invalid or has already been used.', code: 'INVALID_SETUP_CODE' });
    }

    const db = await getDb();
    const users = db.collection('users');
    if (await users.countDocuments({})) return res.status(409).json({ error: 'Initial setup is already complete.', code: 'SETUP_CLOSED' });
    const locks = db.collection('setup_locks');
    try {
      await locks.insertOne({ _id: 'first-admin', createdAt: new Date() });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: 'Initial setup is already in progress or complete.', code: 'SETUP_CLOSED' });
      throw error;
    }

    try {
      if (await users.countDocuments({})) return res.status(409).json({ error: 'Initial setup is already complete.', code: 'SETUP_CLOSED' });
      const now = new Date();
      const user = { email: normalizedEmail, name: normalizedName, passwordHash: await bcrypt.hash(password, 12), role: 'SUPER_ADMIN', orgId: null, isActive: true, createdAt: now, updatedAt: now };
      const result = await users.insertOne(user);
      await db.collection('setup_audit').insertOne({ action: 'first_admin_created', userId: result.insertedId, email: normalizedEmail, createdAt: now, sourceIp: req.socket?.remoteAddress || null });
      setupCodeConsumed = true;
      const accessToken = jwt.sign({ sub: String(result.insertedId), email: normalizedEmail, role: 'SUPER_ADMIN', orgId: null }, config.security?.jwtSecret, { expiresIn: config.security?.jwtExpiresIn || '12h' });
      return res.status(201).json({ accessToken, user: { id: String(result.insertedId), email: normalizedEmail, name: normalizedName, role: 'SUPER_ADMIN', orgId: null, isActive: true } });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: 'An account with that email already exists.', code: 'SETUP_CLOSED' });
      await locks.deleteOne({ _id: 'first-admin' });
      throw error;
    }
  }));

  router.post('/organization', authorize, asyncHandler(async (req, res) => {
    if (req.user?.role !== 'SUPER_ADMIN' || req.authType !== 'jwt') return res.status(403).json({ error: 'Sign in as the new administrator to create the first organization.', code: 'FORBIDDEN' });
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    if (!name) return res.status(400).json({ error: 'Organization name is required.', code: 'VALIDATION_ERROR' });
    const db = await getDb();
    const organizations = db.collection('organizations');
    if (await organizations.countDocuments({})) return res.status(409).json({ error: 'An organization already exists.', code: 'SETUP_CLOSED' });
    const locks = db.collection('setup_locks');
    try {
      await locks.insertOne({ _id: 'first-organization', createdAt: new Date() });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: 'Organization setup is already complete.', code: 'SETUP_CLOSED' });
      throw error;
    }
    try {
      const counter = await db.collection('counters').findOneAndUpdate({ _id: 'orgId' }, { $inc: { sequence: 1 } }, { upsert: true, returnDocument: 'after' });
      const org = { orgId: counter.value.sequence, name, code: normalizeOrgCode(name), createdAt: new Date(), updatedAt: new Date(), internalNetworkAllowlist: [], tags: [] };
      await organizations.insertOne(org);
      await db.collection('setup_audit').insertOne({ action: 'first_organization_created', orgId: org.orgId, userId: req.user.id, createdAt: org.createdAt });
      return res.status(201).json({ org });
    } catch (error) {
      await locks.deleteOne({ _id: 'first-organization' });
      throw error;
    }
  }));

  return router;
}

async function logSetupCodeIfNeeded() {
  const db = await mongodb.getDbSafe();
  if (await db.collection('users').countDocuments({})) return;
  log('warn', `First-run setup code (one-time): ${issueSetupCode()}`);
}

module.exports = { createSetupRouter, isLoopbackWithoutForwardingHeaders, passwordError, normalizeOrgCode, issueSetupCode, logSetupCodeIfNeeded };
