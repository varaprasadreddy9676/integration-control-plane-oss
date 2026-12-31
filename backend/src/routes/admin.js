const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const data = require('../data');
const { log } = require('../logger');
const auth = require('../middleware/auth');
const asyncHandler = require('../utils/async-handler');
const { ValidationError, NotFoundError, ConflictError, ForbiddenError } = require('../utils/errors');
const config = require('../config');
const mongodb = require('../mongodb');
const { resetRateLimit } = require('../middleware/rate-limiter');
const { MemoryMonitor } = require('../services/memory-monitor');
const { auditUser, auditOrg, auditConfig, auditAdmin, auditData } = require('../middleware/audit');
const {
  getEffectiveRequestPolicy,
  getTrafficRateLimit,
  normalizeRequestPolicy,
  validateRequestPolicy,
} = require('../services/request-policy');
const { canAccessAllOrgs } = require('../rbac/permissions');
const { passwordError } = require('../utils/password-rule');
const { createExportJobStore, exportSettings, parseBooleanQuery, writeFileChunk } = require('../services/export-jobs');
const { applyCursorHint } = require('../utils/index-hints');
const { passwordChangeFields } = require('../utils/password-change');
const accountEmails = require('../services/account-emails');
const mfa = require('../services/mfa');
const { logAudit } = require('../services/audit-logger');

const router = express.Router();
const { asyncThreshold: ADMIN_AUDIT_EXPORT_ASYNC_THRESHOLD, ttlMs: ADMIN_AUDIT_EXPORT_JOB_TTL_MS } = exportSettings('ADMIN_AUDIT');
const adminAuditExports = createExportJobStore({
  collection: 'admin_audit_export_jobs',
  idPrefix: 'aaexp',
  basePath: '/api/v1/admin/audit-logs',
  tmpDirName: 'integration-control-plane-admin-audit-exports',
  ttlMs: ADMIN_AUDIT_EXPORT_JOB_TTL_MS,
  label: 'admin audit',
});

const sanitizeUser = (user) => ({
  id: user._id ? user._id.toString() : user.id,
  email: user.email,
  role: user.role,
  orgId: user.orgId || null,
  isActive: user.isActive !== false,
  lastLoginAt: user.lastLoginAt || null,
  createdAt: user.createdAt || null,
  updatedAt: user.updatedAt || null,
  mfaEnabled: user.mfa?.enabled === true,
});

// Only a super admin may create, change or sign out another super admin.
const assertMayManageSuperAdmin = (req, ...roles) => {
  // Compared as text: a role sent as ['SUPER_ADMIN'] is looked up the same way.
  if (roles.some((role) => String(role) === 'SUPER_ADMIN') && req.user?.role !== 'SUPER_ADMIN') {
    throw new ForbiddenError('Only a super admin can manage super admin accounts');
  }
};

// ADMIN works across every organization, so, as in routes/users.js, only a super admin may hand it out.
const assertMayGrantAdmin = (req, role) => {
  if (String(role) === 'ADMIN' && req.user?.role !== 'SUPER_ADMIN') {
    throw new ForbiddenError('Only a super admin can give someone the Admin role');
  }
};

const emailNotAvailable = () => {
  const error = new ValidationError('Account emails are not available');
  error.code = 'EMAIL_NOT_AVAILABLE';
  return error;
};

const assertNotLastActiveSuperAdmin = async (targetUser) => {
  if (!targetUser || targetUser.role !== 'SUPER_ADMIN' || targetUser.isActive === false) {
    return;
  }

  const result = await data.listUsers({ role: 'SUPER_ADMIN', isActive: true, page: 1, limit: 2 });
  if (result.total <= 1) {
    throw new ValidationError('At least one active SUPER_ADMIN user is required');
  }
};

const normalizeRateLimits = (input = {}, fallback = {}) => {
  const base = { ...fallback, ...(input || {}) };
  const enabled = base.enabled === undefined ? false : !!base.enabled;
  const maxRequestsRaw = base.maxRequests ?? fallback.maxRequests ?? 100;
  const windowSecondsRaw = base.windowSeconds ?? fallback.windowSeconds ?? 60;

  const maxRequests = Number.isFinite(Number(maxRequestsRaw)) ? Math.max(1, Number(maxRequestsRaw)) : 100;
  const windowSeconds = Number.isFinite(Number(windowSecondsRaw)) ? Math.max(1, Number(windowSecondsRaw)) : 60;

  return {
    enabled,
    maxRequests,
    windowSeconds,
  };
};

const normalizeRateLimitStatus = (status) => {
  if (!status) return null;
  return {
    enabled: !!status.enabled,
    current: status.current ?? 0,
    limit: Number.isFinite(status.limit) ? status.limit : null,
    remaining: Number.isFinite(status.remaining) ? status.remaining : null,
    resetAt: status.resetAt || null,
    windowSeconds: status.windowSeconds ?? null,
  };
};

/** Where a new limit is stored: inbound traffic reads it from the request policy once an integration has one. */
const rateLimitFields = (doc, limits) => ({
  rateLimits: limits,
  ...(doc.requestPolicy && typeof doc.requestPolicy === 'object' ? { 'requestPolicy.rateLimit': limits } : {}),
});

/** Requests counted in the current window, against the limit the traffic really uses. */
const readRateLimitUsage = async (db, doc, limits) => {
  if (!limits?.enabled) {
    return normalizeRateLimitStatus({ enabled: false, windowSeconds: limits?.windowSeconds });
  }
  const windowMs = (limits.windowSeconds || 60) * 1000;
  const maxRequests = limits.maxRequests || 100;
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const entry = await db
    .collection('rate_limits')
    .findOne({ integrationConfigId: doc._id, orgId: doc.orgId, windowStart });
  const current = entry?.requestCount || 0;
  return normalizeRateLimitStatus({
    enabled: true,
    current,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - current),
    resetAt: new Date(windowStart.getTime() + windowMs),
    windowSeconds: limits.windowSeconds,
  });
};

/** A bulk change that is not limited to one organization must say so on purpose. */
const assertBulkScope = (filters, confirmAll) => {
  if (filters.orgId && !parsePositiveInt(filters.orgId)) {
    throw new ValidationError('orgId must be a positive integer');
  }
  if (!filters.orgId && !confirmAll) {
    throw new ValidationError('confirmAll is required when the change reaches every organization');
  }
};

const findBulkTargets = (db, query) =>
  db
    .collection('integration_configs')
    .find(query, { projection: { orgId: 1, direction: 1, requestPolicy: 1, rateLimits: 1 } })
    .toArray();

const countOrganizations = (docs) => new Set(docs.map((doc) => doc.orgId)).size;

// Matches the limit in use (see getTrafficRateLimit), not a stored copy that inbound traffic ignores.
const RATE_LIMIT_ON = [
  { direction: 'INBOUND', 'requestPolicy.rateLimit.enabled': true },
  { direction: 'INBOUND', 'requestPolicy.rateLimit': { $exists: false }, 'rateLimits.enabled': true },
  { direction: { $ne: 'INBOUND' }, 'rateLimits.enabled': true },
];

const buildRateLimitQuery = (filters = {}) => {
  const conditions = [];
  const orgId = filters.orgId ? Number(filters.orgId) : undefined;
  const direction = filters.direction ? String(filters.direction).toUpperCase() : undefined;
  const enabledFilter = filters.enabled;
  const search = filters.search ? String(filters.search).trim() : undefined;

  if (orgId) {
    conditions.push({ orgId });
  }

  if (direction) {
    conditions.push({ direction });
  }

  if (enabledFilter !== undefined) {
    const enabled = enabledFilter === 'true' || enabledFilter === true;
    conditions.push(enabled ? { $or: RATE_LIMIT_ON } : { $nor: RATE_LIMIT_ON });
  }

  if (search) {
    const regex = new RegExp(search, 'i');
    conditions.push({
      $or: [{ name: regex }, { type: regex }, { eventType: regex }],
    });
  }

  if (conditions.length === 0) {
    return {};
  }

  if (conditions.length === 1) {
    return conditions[0];
  }

  return { $and: conditions };
};

const escapeCsv = (value) => {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  // Spreadsheet applications evaluate formulas even when the value was only
  // meant to be a configuration or audit field. Preserve visible whitespace
  // while neutralising formula prefixes after it.
  const str = /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

const parsePositiveInt = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || !Number.isInteger(num)) {
    return null;
  }
  return num;
};

const buildAdminAuditQuery = ({ action, role, adminId, search, startDate, endDate }) => {
  const conditions = [];
  if (action) conditions.push({ action });
  if (role) conditions.push({ adminRole: role });
  if (adminId) conditions.push({ adminId });
  if (search) {
    conditions.push({
      $or: [
        { action: new RegExp(search, 'i') },
        { adminEmail: new RegExp(search, 'i') },
        { adminId: new RegExp(search, 'i') },
      ],
    });
  }
  if (startDate || endDate) {
    const dateClause = {};
    if (startDate && !Number.isNaN(startDate.getTime())) {
      dateClause.$gte = startDate;
    }
    if (endDate && !Number.isNaN(endDate.getTime())) {
      dateClause.$lte = endDate;
    }
    if (Object.keys(dateClause).length > 0) {
      conditions.push({ createdAt: dateClause });
    }
  }
  return conditions.length > 1 ? { $and: conditions } : conditions[0] || {};
};

const buildAdminAuditTrendQuery = ({ action, role, adminId, search, startDate, endDate, days }) => {
  const trendStart = new Date();
  trendStart.setHours(0, 0, 0, 0);
  trendStart.setDate(trendStart.getDate() - (days - 1));

  const effectiveStartDate =
    startDate && !Number.isNaN(startDate.getTime()) && startDate > trendStart ? startDate : trendStart;

  return buildAdminAuditQuery({
    action,
    role,
    adminId,
    search,
    startDate: effectiveStartDate,
    endDate,
  });
};

const ADMIN_AUDIT_EXPORT_HEADERS = [
  'createdAt',
  'action',
  'adminEmail',
  'adminId',
  'adminRole',
  'matched',
  'modified',
  'integrations',
  'deleted',
  'count',
  'filters',
  'rateLimits',
  'mode',
];

const buildAdminAuditCsvRow = (doc) =>
  ADMIN_AUDIT_EXPORT_HEADERS.map((key) => {
    let value = doc[key];
    if (key === 'createdAt' && value) {
      value = new Date(value).toISOString();
    }
    if (key === 'filters' || key === 'rateLimits') {
      value = value ? JSON.stringify(value) : '';
    }
    return escapeCsv(value);
  }).join(',');

const buildAdminAuditTrendRows = (rows, days) => {
  const dailyMap = new Map();
  rows.forEach((row) => {
    if (row?._id) {
      dailyMap.set(row._id, row.count || 0);
    }
  });

  const dailyCounts = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(now);
    date.setDate(now.getDate() - i);
    const key = date.toISOString().slice(0, 10);
    dailyCounts.push({
      date: key,
      count: dailyMap.get(key) || 0,
    });
  }

  return dailyCounts;
};

const ADMIN_AUDIT_TREND_HEADERS = ['date', 'count'];

const buildAdminAuditTrendCsvRow = (row) => `${escapeCsv(row.date)},${row.count}`;

/** What a background admin-audit export writes: the audit rows, or the daily trend, as CSV. */
const writeAdminAuditExport = async ({ job, openStream, progress }) => {
  const stream = openStream();
  const dbConn = await mongodb.getDbSafe();
  let count = 0;

  if (job.exportType === 'trend') {
    await writeFileChunk(stream, `${ADMIN_AUDIT_TREND_HEADERS.join(',')}\n`);
    const rows = await dbConn
      .collection('admin_audit')
      .aggregate(
        [
          { $match: job.query || {} },
          { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ],
        { allowDiskUse: true }
      )
      .toArray();
    for (const row of buildAdminAuditTrendRows(rows, job.trendDays || 7)) {
      await writeFileChunk(stream, `${buildAdminAuditTrendCsvRow(row)}\n`);
      count += 1;
      await progress(count);
    }
  } else {
    await writeFileChunk(stream, `${ADMIN_AUDIT_EXPORT_HEADERS.join(',')}\n`);
    const cursor = dbConn
      .collection('admin_audit')
      .find(job.query || {}, { noCursorTimeout: true, allowDiskUse: true })
      .sort({ createdAt: -1 })
      .batchSize(100);
    for await (const doc of cursor) {
      await writeFileChunk(stream, `${buildAdminAuditCsvRow(doc)}\n`);
      count += 1;
      await progress(count);
    }
  }
  return { processedRecords: count };
};

const startAdminAuditExportJob = async ({ orgId, format, exportType = 'audit-logs', query = {}, totalRecords = 0, fileNamePrefix = 'admin-audit-logs', trendDays = null }) =>
  adminAuditExports.start(
    await adminAuditExports.create({ orgId, format, fileStem: fileNamePrefix, totalRecords, fields: { exportType, query, trendDays } }),
    writeAdminAuditExport
  );

const normalizeTags = (value) => {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  value.forEach((tag) => {
    const normalized = String(tag).trim();
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  });
  return result;
};

const isValidPhone = (value) => {
  if (!value) return true;
  const normalized = String(value).trim();
  if (!normalized) return true;
  return /^[+]?[\d\s().-]{6,20}$/.test(normalized);
};

// ---------------------------------------------------------------------------
// Storage stats — accessible to SUPER_ADMIN, ADMIN, and ORG_ADMIN
// Must be registered before the blanket SUPER_ADMIN/ADMIN guard below
// ---------------------------------------------------------------------------

const COLLECTION_LABELS = {
  integration_configs: 'Integrations',
  execution_logs: 'Execution Logs',
  delivery_attempts: 'Delivery Attempts',
  failed_deliveries: 'Failed Deliveries',
  dlq: 'Dead Letter Queue',
  pending_events: 'Pending Events',
  processed_events: 'Processed Events',
  lookups: 'Lookup Tables',
  organizations: 'Organizations',
  org_units: 'Org Units',
  users: 'Users',
  scheduled_job_logs: 'Scheduled Job Logs',
  scheduled_integrations: 'Scheduled Integrations',
  scheduler_state: 'Scheduler State',
  audit_logs: 'Audit Logs',
  alert_center_logs: 'Alert Center Logs',
  integration_templates: 'Integration Templates',
  event_audit: 'Event Audit',
  event_types: 'Event Types',
  event_source_configs: 'Event Source Configs',
  source_checkpoints: 'Source Checkpoints',
  system_config: 'System Config',
  admin_audit: 'Admin Audit',
  rate_limits: 'Rate Limits',
  ui_config: 'UI Config',
  worker_checkpoint: 'Worker Checkpoint',
};

// Collections that carry orgId — visible to ORG_ADMIN with per-org counts
const ORG_SCOPED_COLLECTIONS = new Set([
  'integration_configs',
  'execution_logs',
  'delivery_attempts',
  'failed_deliveries',
  'dlq',
  'pending_events',
  'processed_events',
  'lookups',
  'scheduled_job_logs',
  'scheduled_integrations',
  'audit_logs',
  'alert_center_logs',
  'event_audit',
  'event_types',
  'event_source_configs',
  'source_checkpoints',
]);

// Cache is keyed by 'global' (SUPER_ADMIN/ADMIN) or orgId (ORG_ADMIN)
const _storageStatsCaches = new Map();
const STORAGE_STATS_TTL_MS = 60_000;

function _getCached(key) {
  const entry = _storageStatsCaches.get(key);
  if (entry && Date.now() - entry.at < STORAGE_STATS_TTL_MS) return entry.data;
  return null;
}

function _setCached(key, data) {
  _storageStatsCaches.set(key, { data, at: Date.now() });
}

router.get(
  '/storage-stats',
  auth.requireRole(['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN']),
  asyncHandler(async (req, res) => {
    const isOrgAdmin = req.user?.role === 'ORG_ADMIN';
    const orgId = req.user?.orgId ?? null;
    const cacheKey = isOrgAdmin ? `org:${orgId}` : 'global';

    const cached = _getCached(cacheKey);
    if (cached) return res.json(cached);

    const db = await mongodb.getDbSafe();

    const [dbStats, collectionList] = await Promise.all([db.command({ dbStats: 1 }), db.listCollections().toArray()]);

    // ORG_ADMIN sees only org-scoped collections; others see all
    const userCollections = collectionList.filter(
      (c) => !c.name.startsWith('system.') && (isOrgAdmin ? ORG_SCOPED_COLLECTIONS.has(c.name) : true)
    );

    const results = await Promise.allSettled(userCollections.map((c) => db.command({ collStats: c.name })));

    // For ORG_ADMIN: replace global document counts with per-org counts
    const orgCounts = isOrgAdmin
      ? await Promise.allSettled(userCollections.map((c) => db.collection(c.name).countDocuments({ orgId })))
      : null;

    const totalStorageSize = results.reduce(
      (sum, r) => (r.status === 'fulfilled' ? sum + (r.value.storageSize || 0) : sum),
      0
    );

    const collections = results
      .map((r, i) => {
        if (r.status !== 'fulfilled') return null;
        const s = r.value;
        const name = userCollections[i].name;
        const orgCount = orgCounts?.[i]?.status === 'fulfilled' ? orgCounts[i].value : (s.count ?? 0);
        return {
          name,
          label: COLLECTION_LABELS[name] ?? name,
          count: isOrgAdmin ? orgCount : (s.count ?? 0),
          dataSize: s.size ?? 0,
          storageSize: s.storageSize ?? 0,
          indexSize: s.totalIndexSize ?? 0,
          totalSize: (s.storageSize ?? 0) + (s.totalIndexSize ?? 0),
          avgObjSize: Math.round(s.avgObjSize ?? 0),
          percentOfTotal: totalStorageSize ? +(((s.storageSize ?? 0) / totalStorageSize) * 100).toFixed(1) : 0,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.storageSize - a.storageSize);

    const payload = {
      db: {
        dataSize: dbStats.dataSize ?? 0,
        storageSize: dbStats.storageSize ?? 0,
        indexSize: dbStats.indexSize ?? 0,
        objects: isOrgAdmin ? collections.reduce((s, c) => s + c.count, 0) : (dbStats.objects ?? 0),
        collections: collections.length,
        avgObjSize: Math.round(dbStats.avgObjSize ?? 0),
      },
      collections,
      // Signals to the frontend that storage sizes are platform-wide, not org-scoped
      isOrgView: isOrgAdmin,
      generatedAt: new Date().toISOString(),
    };

    _setCached(cacheKey, payload);
    res.json(payload);
  })
);

// All other admin routes require SUPER_ADMIN or ADMIN role
router.use(auth.requireRole(['SUPER_ADMIN', 'ADMIN']));

// GET /api/v1/admin/users
router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const orgId = req.query.orgId ? Number(req.query.orgId) : undefined;
    const role = req.query.role ? String(req.query.role) : undefined;
    const search = req.query.search ? String(req.query.search) : undefined;
    const isActive =
      req.query.isActive !== undefined ? req.query.isActive === 'true' || req.query.isActive === true : undefined;
    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = req.query.limit ? Number(req.query.limit) : 50;

    const result = await data.listUsers({ orgId, role, search, isActive, page, limit });
    res.json({
      users: result.users.map(sanitizeUser),
      total: result.total,
      page: result.page,
      limit: result.limit,
    });
  })
);

// POST /api/v1/admin/users
router.post(
  '/users',
  asyncHandler(async (req, res) => {
    const { email, password, role, orgId } = req.body || {};
    const sendInvite = req.body?.sendInvite === true;

    if (!email || !role || (!sendInvite && !password)) {
      throw new ValidationError('email, password, and role are required');
    }
    assertMayManageSuperAdmin(req, role);
    assertMayGrantAdmin(req, role);

    const normalizedEmail = String(email).trim().toLowerCase();
    if (!normalizedEmail.includes('@')) {
      throw new ValidationError('Invalid email');
    }

    if (!canAccessAllOrgs(role) && (!orgId || !Number.isFinite(Number(orgId)))) {
      throw new ValidationError('orgId is required for organization-scoped users');
    }

    const existing = await data.getUserByEmail(normalizedEmail);
    if (existing) {
      throw new ValidationError('User already exists');
    }

    if (sendInvite && !accountEmails.isPasswordEmailEnabled()) throw emailNotAvailable();
    if (!sendInvite) {
      const weakPassword = passwordError(password);
      if (weakPassword) throw new ValidationError(weakPassword);
    }
    const passwordHash = sendInvite
      ? await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10)
      : await bcrypt.hash(password, 10);
    const created = await data.createUser({
      email: normalizedEmail,
      passwordHash,
      role,
      orgId: canAccessAllOrgs(role) ? null : Number(orgId),
    });

    log('info', 'Admin created user', {
      adminId: req.user?.id,
      userId: created._id.toString(),
      role: created.role,
      orgId: created.orgId || null,
    });

    await auditUser.created(req, created);
    const response = { user: sanitizeUser(created) };
    if (sendInvite) response.inviteSent = await accountEmails.sendPasswordLink(created, 'invite');
    res.status(201).json(response);
  })
);

// PUT /api/v1/admin/users/:id
router.put(
  '/users/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { email, role, orgId, isActive } = req.body || {};

    const existing = await data.getUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }
    assertMayManageSuperAdmin(req, existing.role, role);
    if (existing.role !== 'ADMIN') assertMayGrantAdmin(req, role);

    const updates = {};
    if (email) updates.email = String(email).trim().toLowerCase();
    if (role) updates.role = role;
    if (isActive !== undefined) updates.isActive = !!isActive;

    const nextRole = role || existing.role;
    const nextActive = isActive !== undefined ? !!isActive : existing.isActive !== false;
    let nextOrgId = existing.orgId ?? null;
    if (orgId !== undefined) {
      nextOrgId = orgId ? Number(orgId) : null;
    }

    if (existing.role === 'SUPER_ADMIN' && existing.isActive !== false) {
      if (nextRole !== 'SUPER_ADMIN' || nextActive === false) {
        await assertNotLastActiveSuperAdmin(existing);
      }
    }

    if (!canAccessAllOrgs(nextRole) && (!nextOrgId || !Number.isFinite(Number(nextOrgId)))) {
      throw new ValidationError('orgId is required for organization-scoped users');
    }

    const becomesGlobal = canAccessAllOrgs(nextRole) && nextRole !== existing.role;
    if (nextRole === 'SUPER_ADMIN' || becomesGlobal) {
      nextOrgId = null;
    }

    if (orgId !== undefined || nextRole === 'SUPER_ADMIN' || becomesGlobal) {
      updates.orgId = nextOrgId;
    }

    const updated = await data.updateUser(id, updates);
    if (!updated) {
      throw new NotFoundError('User not found');
    }

    await auditUser.updated(req, id, { before: sanitizeUser(existing), after: sanitizeUser(updated) });
    res.json({ user: sanitizeUser(updated) });
  })
);

// PATCH /api/v1/admin/users/:id/disable
router.patch(
  '/users/:id/disable',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { isActive } = req.body || {};

    if (isActive === undefined) {
      throw new ValidationError('isActive is required');
    }

    const existing = await data.getUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }
    assertMayManageSuperAdmin(req, existing.role);

    if (existing.role === 'SUPER_ADMIN' && existing.isActive !== false && isActive === false) {
      await assertNotLastActiveSuperAdmin(existing);
    }

    const updated = await data.updateUser(id, { isActive: !!isActive });
    if (!updated) {
      throw new NotFoundError('User not found');
    }

    if (isActive) {
      await auditAdmin.userEnabled(req, id, existing);
    } else {
      await auditAdmin.userDisabled(req, id, existing);
    }
    res.json({ user: sanitizeUser(updated) });
  })
);

// POST /api/v1/admin/users/:id/reset-password
router.post(
  '/users/:id/reset-password',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { password, sendLink } = req.body || {};

    const existing = await data.getUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }
    assertMayManageSuperAdmin(req, existing.role);

    if (sendLink === true) {
      const linkSent = accountEmails.isPasswordEmailEnabled()
        ? await accountEmails.sendPasswordLink(existing, 'reset')
        : false;
      return res.json({ message: linkSent ? 'Password reset link sent.' : 'The reset link could not be sent.', linkSent });
    }

    if (!password) {
      throw new ValidationError('password is required');
    }

    const weakPassword = passwordError(password);
    if (weakPassword) throw new ValidationError(weakPassword);
    const passwordHash = await bcrypt.hash(password, 10);
    const updated = await data.updateUser(id, { passwordHash, ...passwordChangeFields(req, id) });
    if (!updated) {
      throw new NotFoundError('User not found');
    }

    await auditAdmin.passwordReset(req, id);
    res.json({ message: 'Password reset successfully' });
  })
);

// POST /api/v1/admin/users/:id/reset-mfa
router.post(
  '/users/:id/reset-mfa',
  asyncHandler(async (req, res) => {
    const existing = await data.getUserById(req.params.id);
    if (!existing) throw new NotFoundError('User not found');
    assertMayManageSuperAdmin(req, existing.role);
    // Your own is turned off with your password and a code, not from here.
    if (String(req.user.id) === String(req.params.id)) throw new ValidationError('Turn your own two-step sign-in off from the account menu');
    const reset = await mfa.reset(req.params.id, passwordChangeFields(req, req.params.id));
    if (!reset) throw new NotFoundError('User not found');
    auth.clearUserStatusCache?.();
    await logAudit({
      action: 'mfa_reset',
      resourceType: 'user',
      resourceId: String(req.params.id),
      user: { id: req.user.id, email: req.user.email, role: req.user.role, orgId: req.user.orgId || null },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      success: true,
    });
    res.json({ ok: true });
  })
);

// GET /api/v1/admin/orgs
router.get(
  '/orgs',
  asyncHandler(async (_req, res) => {
    const orgs = await data.listTenantIds();
    res.json({ orgs });
  })
);

// GET /api/v1/admin/orgs/summary
router.get(
  '/orgs/summary',
  asyncHandler(async (_req, res) => {
    const orgs = await data.listTenantSummaries();
    res.json({ orgs });
  })
);

// GET /api/v1/admin/orgs/:orgId
router.get(
  '/orgs/:orgId',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    if (!orgId) {
      throw new ValidationError('orgId must be a positive integer');
    }

    const org = await data.getOrganization(orgId);
    if (!org) {
      throw new NotFoundError('Organization not found');
    }
    res.json({ org });
  })
);

// POST /api/v1/admin/orgs
router.post(
  '/orgs',
  asyncHandler(async (req, res) => {
    const demoOrganizationCap = Number(process.env.DEMO_MAX_ORGANIZATIONS || 0);
    if (Number.isInteger(demoOrganizationCap) && demoOrganizationCap > 0) {
      const dbClient = await mongodb.getDbSafe();
      const organizationCount = await dbClient.collection('organizations').countDocuments();
      if (organizationCount >= demoOrganizationCap) {
        return res.status(429).json({ error: 'This demo has reached its organization limit', code: 'DEMO_ORGANIZATION_LIMIT' });
      }
    }
    const { orgId, name, code, email, phone, address, tags, region, timezone } = req.body || {};

    // orgId is now optional - will be auto-generated if not provided
    let parsedOrgId = null;
    if (orgId !== undefined && orgId !== null && orgId !== '') {
      parsedOrgId = parsePositiveInt(orgId);
      if (!parsedOrgId) {
        throw new ValidationError('orgId must be a positive integer if provided');
      }
    }

    const normalizedName = name ? String(name).trim() : '';
    const normalizedCode = code ? String(code).trim() : '';
    if (!normalizedName) {
      throw new ValidationError('name is required');
    }
    if (!normalizedCode) {
      throw new ValidationError('code is required');
    }
    if (!isValidPhone(phone)) {
      throw new ValidationError('phone format is invalid');
    }

    // Only check for existing org if orgId was provided
    if (parsedOrgId) {
      const existing = await data.getOrganization(parsedOrgId);
      if (existing) {
        throw new ValidationError('Organization already exists');
      }

      const unitCollision = await mongodb
        .getDbSafe()
        .then((dbClient) => dbClient.collection('org_units').findOne({ rid: parsedOrgId }));
      if (unitCollision) {
        throw new ValidationError('orgId conflicts with an existing unit rid');
      }
    }

    const created = await data.createOrganization({
      orgId: parsedOrgId,
      name: normalizedName,
      code: normalizedCode,
      email: email ? String(email).trim() : null,
      phone: phone ? String(phone).trim() : null,
      address: address ? String(address).trim() : null,
      tags: normalizeTags(tags),
      region: region ? String(region).trim() : null,
      timezone: timezone ? String(timezone).trim() : null,
    });

    await auditOrg.created(req, created);
    res.status(201).json({ org: created });
  })
);

// PUT /api/v1/admin/orgs/:orgId
router.put(
  '/orgs/:orgId',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    if (!orgId) {
      throw new ValidationError('orgId must be a positive integer');
    }

    const beforeOrg = await data.getOrganization(orgId);
    const { name, code, email, phone, address, tags, region, timezone, internalNetworkAllowlist } = req.body || {};
    const updates = {};
    if (name !== undefined) {
      const normalizedName = name ? String(name).trim() : '';
      if (!normalizedName) {
        throw new ValidationError('name must not be empty');
      }
      updates.name = normalizedName;
    }
    if (code !== undefined) {
      const normalizedCode = code ? String(code).trim() : '';
      if (!normalizedCode) {
        throw new ValidationError('code must not be empty');
      }
      updates.code = normalizedCode;
    }
    if (email !== undefined) updates.email = email ? String(email).trim() : null;
    if (phone !== undefined) {
      if (!isValidPhone(phone)) {
        throw new ValidationError('phone format is invalid');
      }
      updates.phone = phone ? String(phone).trim() : null;
    }
    if (address !== undefined) updates.address = address ? String(address).trim() : null;
    if (tags !== undefined) {
      updates.tags = normalizeTags(tags);
    }
    if (region !== undefined) updates.region = region ? String(region).trim() : null;
    if (timezone !== undefined) updates.timezone = timezone ? String(timezone).trim() : null;
    if (internalNetworkAllowlist !== undefined) {
      if (req.user?.role !== 'SUPER_ADMIN') throw new ForbiddenError('Only SUPER_ADMIN may change the internal network allowlist');
      if (config.security.demoMode && Array.isArray(internalNetworkAllowlist) && internalNetworkAllowlist.length > 0) {
        throw new ValidationError('Internal network allowlists are disabled in demo mode');
      }
      try {
        updates.internalNetworkAllowlist = require('../services/destination-http-client').normalizeAllowlist(internalNetworkAllowlist);
      } catch (error) {
        throw new ValidationError(error.message);
      }
    }

    const updated = await data.updateOrganization(orgId, updates);
    if (!updated) {
      throw new NotFoundError('Organization not found');
    }

    await auditOrg.updated(req, orgId, { before: beforeOrg, after: updated });
    res.json({ org: updated });
  })
);

function pluralize(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

// DELETE /api/v1/admin/orgs/:orgId
router.delete(
  '/orgs/:orgId',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    if (!orgId) {
      throw new ValidationError('orgId must be a positive integer');
    }

    const beforeOrg = await data.getOrganization(orgId);
    if (!beforeOrg) {
      throw new NotFoundError('Organization not found');
    }

    // Deleting an org that still has users or integrations orphans them: users
    // can sign in to an org that no longer exists. Refuse unless force=true,
    // which deactivates the users and disables the integrations first.
    const dependents = await data.countOrganizationDependents(orgId);
    const force = req.query.force === 'true';
    if (!force && (dependents.activeUsers > 0 || dependents.integrations > 0)) {
      throw new ConflictError(
        `Organization still has ${pluralize(dependents.activeUsers, 'active user')} and ` +
          `${pluralize(dependents.integrations, 'integration')}. Reassign or remove them, ` +
          'or delete with force=true to deactivate the users and disable the integrations.',
        dependents
      );
    }

    const deactivated = force ? await data.deactivateOrganizationDependents(orgId) : null;
    const deleted = await data.deleteOrganization(orgId);
    if (!deleted) {
      throw new NotFoundError('Organization not found');
    }

    await auditOrg.deleted(req, orgId, beforeOrg, deactivated);
    res.json({ message: 'Organization deleted', ...deactivated });
  })
);

// GET /api/v1/admin/orgs/:orgId/units
router.get(
  '/orgs/:orgId/units',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    if (!orgId) {
      throw new ValidationError('orgId must be a positive integer');
    }

    const org = await data.getOrganization(orgId);
    if (!org) {
      throw new NotFoundError('Organization not found');
    }

    const units = await data.listOrgUnits(orgId);
    res.json({ units });
  })
);

// POST /api/v1/admin/orgs/:orgId/units
router.post(
  '/orgs/:orgId/units',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    if (!orgId) {
      throw new ValidationError('orgId must be a positive integer');
    }

    const { rid, name, code, email, phone, address, tags, region, timezone } = req.body || {};

    // rid is now optional - will be auto-generated if not provided
    let parsedRid = null;
    if (rid !== undefined && rid !== null && rid !== '') {
      parsedRid = parsePositiveInt(rid);
      if (!parsedRid) {
        throw new ValidationError('rid must be a positive integer if provided');
      }
    }

    const normalizedName = name ? String(name).trim() : '';
    const normalizedCode = code ? String(code).trim() : '';
    if (!normalizedName) {
      throw new ValidationError('name is required');
    }
    if (!normalizedCode) {
      throw new ValidationError('code is required');
    }
    if (!isValidPhone(phone)) {
      throw new ValidationError('phone format is invalid');
    }

    // Only check rid conflicts if rid was provided
    if (parsedRid) {
      if (parsedRid === orgId) {
        throw new ValidationError('rid must be different from orgId');
      }

      const existingUnit = await mongodb
        .getDbSafe()
        .then((dbClient) => dbClient.collection('org_units').findOne({ rid: parsedRid }));
      if (existingUnit) {
        throw new ValidationError('rid already exists');
      }

      const orgIdCollision = await mongodb
        .getDbSafe()
        .then((dbClient) => dbClient.collection('organizations').findOne({ orgId: parsedRid }));
      if (orgIdCollision) {
        throw new ValidationError('rid conflicts with an existing orgId');
      }
    }

    const org = await data.getOrganization(orgId);
    if (!org) {
      throw new NotFoundError('Organization not found');
    }

    const created = await data.createOrgUnit(orgId, {
      rid: parsedRid,
      name: normalizedName,
      code: normalizedCode,
      email: email ? String(email).trim() : null,
      phone: phone ? String(phone).trim() : null,
      address: address ? String(address).trim() : null,
      tags: normalizeTags(tags),
      region: region ? String(region).trim() : null,
      timezone: timezone ? String(timezone).trim() : null,
    });

    await auditOrg.unitCreated(req, orgId, created);
    res.status(201).json({ unit: created });
  })
);

// PUT /api/v1/admin/orgs/:orgId/units/:rid
router.put(
  '/orgs/:orgId/units/:rid',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    const rid = parsePositiveInt(req.params.rid);
    if (!orgId || !rid) {
      throw new ValidationError('orgId and rid must be positive integers');
    }

    const beforeUnit = await data.getOrgUnit(orgId, rid).catch(() => null);
    const { name, code, email, phone, address, tags, region, timezone } = req.body || {};
    const updates = {};
    if (name !== undefined) {
      const normalizedName = name ? String(name).trim() : '';
      if (!normalizedName) {
        throw new ValidationError('name must not be empty');
      }
      updates.name = normalizedName;
    }
    if (code !== undefined) {
      const normalizedCode = code ? String(code).trim() : '';
      if (!normalizedCode) {
        throw new ValidationError('code must not be empty');
      }
      updates.code = normalizedCode;
    }
    if (email !== undefined) updates.email = email ? String(email).trim() : null;
    if (phone !== undefined) {
      if (!isValidPhone(phone)) {
        throw new ValidationError('phone format is invalid');
      }
      updates.phone = phone ? String(phone).trim() : null;
    }
    if (address !== undefined) updates.address = address ? String(address).trim() : null;
    if (tags !== undefined) {
      updates.tags = normalizeTags(tags);
    }
    if (region !== undefined) updates.region = region ? String(region).trim() : null;
    if (timezone !== undefined) updates.timezone = timezone ? String(timezone).trim() : null;

    const updated = await data.updateOrgUnit(orgId, rid, updates);
    if (!updated) {
      throw new NotFoundError('Org unit not found');
    }

    await auditOrg.unitUpdated(req, orgId, rid, { before: beforeUnit, after: updated });
    res.json({ unit: updated });
  })
);

// DELETE /api/v1/admin/orgs/:orgId/units/:rid
router.delete(
  '/orgs/:orgId/units/:rid',
  asyncHandler(async (req, res) => {
    const orgId = parsePositiveInt(req.params.orgId);
    const rid = parsePositiveInt(req.params.rid);
    if (!orgId || !rid) {
      throw new ValidationError('orgId and rid must be positive integers');
    }

    const beforeUnit = await data.getOrgUnit(orgId, rid).catch(() => null);
    const deleted = await data.deleteOrgUnit(orgId, rid);
    if (!deleted) {
      throw new NotFoundError('Org unit not found');
    }

    await auditOrg.unitDeleted(req, orgId, rid, beforeUnit);
    res.json({ message: 'Org unit deleted' });
  })
);

// GET /api/v1/admin/rate-limits
router.get(
  '/rate-limits',
  asyncHandler(async (req, res) => {
    const orgId = req.query.orgId ? Number(req.query.orgId) : undefined;
    const direction = req.query.direction ? String(req.query.direction).toUpperCase() : undefined;
    const enabledFilter = req.query.enabled;
    const search = req.query.search ? String(req.query.search).trim() : undefined;
    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = Math.min(req.query.limit ? Number(req.query.limit) : 50, 200);
    const offset = (page - 1) * limit;
    const _days = parseDayCount(req.query.days, 7);

    const query = buildRateLimitQuery({ orgId, direction, enabled: enabledFilter, search });

    const db = await mongodb.getDbSafe();
    const [items, total, orgIds] = await Promise.all([
      db.collection('integration_configs').find(query).sort({ updatedAt: -1 }).skip(offset).limit(limit).toArray(),
      db.collection('integration_configs').countDocuments(query),
      db.collection('integration_configs').distinct('orgId', query),
    ]);

    const results = await Promise.all(
      items.map(async (doc) => {
        const rateLimits = getTrafficRateLimit(doc);
        const status = await readRateLimitUsage(db, doc, rateLimits);

        return {
          id: doc._id.toString(),
          name: doc.name,
          type: doc.type || doc.eventType,
          direction: doc.direction || 'OUTBOUND',
          orgId: doc.orgId,
          isActive: doc.isActive !== false,
          requestPolicy: doc.requestPolicy || null,
          rateLimits,
          updatedAt: doc.updatedAt || doc.createdAt || null,
          status,
        };
      })
    );

    res.json({
      items: results,
      total,
      organizations: orgIds.length,
      page,
      limit,
    });
  })
);

// POST /api/v1/admin/request-policies/bulk-apply
router.post(
  '/request-policies/bulk-apply',
  asyncHandler(async (req, res) => {
    const input = req.body || {};
    const requestPolicy = input.requestPolicy;
    const filters = input.filters || {};
    const mode = input.mode === 'merge' ? 'merge' : 'override';
    const confirmAll = input.confirmAll === true;

    if (!requestPolicy || typeof requestPolicy !== 'object') {
      throw new ValidationError('requestPolicy object required');
    }

    if (filters.direction && String(filters.direction).toUpperCase() === 'OUTBOUND') {
      throw new ValidationError('Request policies can only be bulk applied to INBOUND integrations');
    }

    const invalid = validateRequestPolicy(requestPolicy);
    if (invalid) {
      throw new ValidationError(invalid);
    }
    assertBulkScope(filters, confirmAll);

    // Only what was sent is changed. A missing allowlist keeps the one each integration has: clearing it
    // would open the integration to every caller, so that takes an explicit empty list.
    const normalized = normalizeRequestPolicy(requestPolicy);
    const applied = {};
    for (const key of ['allowedIpCidrs', 'allowedBrowserOrigins', 'rateLimit']) {
      if (requestPolicy[key] === undefined) continue;
      if (Array.isArray(requestPolicy[key]) && requestPolicy[key].length > 0 && normalized[key].length === 0) {
        throw new ValidationError(`requestPolicy.${key} has no usable entry`);
      }
      applied[key] = normalized[key];
    }
    if (Object.keys(applied).length === 0) {
      throw new ValidationError('requestPolicy must contain an allowlist or a rate limit');
    }

    const db = await mongodb.getDbSafe();
    const targets = await findBulkTargets(db, buildRateLimitQuery({ ...filters, direction: 'INBOUND' }));
    const matched = targets.length;
    const updatedAt = new Date();
    let modified = 0;

    for (const doc of targets) {
      const current = getEffectiveRequestPolicy(doc);
      const nextPolicy = { ...current, ...applied };
      if (applied.rateLimit && mode === 'merge') {
        nextPolicy.rateLimit = normalizeRateLimits(requestPolicy.rateLimit, current.rateLimit);
      }
      const result = await db
        .collection('integration_configs')
        .updateOne(
          { _id: doc._id },
          { $set: { requestPolicy: nextPolicy, rateLimits: nextPolicy.rateLimit, updatedAt } }
        );
      modified += result.modifiedCount || 0;
    }

    log('info', 'Admin bulk request policy update', {
      adminId: req.user?.id,
      matched,
      modified,
      mode,
    });

    await db.collection('admin_audit').insertOne({
      action: 'REQUEST_POLICIES_BULK_APPLY',
      adminId: req.user?.id,
      adminEmail: req.user?.email || null,
      adminRole: req.user?.role || null,
      filters: { ...filters, direction: 'INBOUND' },
      mode,
      requestPolicy: applied,
      matched,
      modified,
      createdAt: new Date(),
    });
    await auditConfig.rateLimitBulkApplied(
      req,
      targets.map((doc) => doc._id.toString()),
      { requestPolicy: applied }
    );

    res.json({
      matched,
      modified,
      organizations: countOrganizations(targets),
      mode,
      requestPolicy: applied,
      direction: 'INBOUND',
    });
  })
);

// POST /api/v1/admin/rate-limits/bulk-apply
router.post(
  '/rate-limits/bulk-apply',
  asyncHandler(async (req, res) => {
    const input = req.body || {};
    const rateLimits = input.rateLimits;
    const filters = input.filters || {};
    const mode = input.mode === 'merge' ? 'merge' : 'override';
    const confirmAll = input.confirmAll === true;

    if (!rateLimits || typeof rateLimits !== 'object') {
      throw new ValidationError('rateLimits object required');
    }

    assertBulkScope(filters, confirmAll);

    // Merge keeps each integration's own value for a field that was not sent.
    const sent = Object.fromEntries(
      ['enabled', 'maxRequests', 'windowSeconds']
        .filter((key) => rateLimits[key] !== undefined)
        .map((key) => [key, rateLimits[key]])
    );
    if (mode === 'merge' && Object.keys(sent).length === 0) {
      throw new ValidationError('rateLimits fields required for merge mode');
    }
    const payload = mode === 'merge' ? sent : normalizeRateLimits(rateLimits);

    const db = await mongodb.getDbSafe();
    // Read first: once the limits change, a filter such as "enabled" no longer finds the same integrations.
    const targets = await findBulkTargets(db, buildRateLimitQuery(filters));
    const updatedAt = new Date();
    let modified = 0;
    for (const doc of targets) {
      const limits = mode === 'merge' ? normalizeRateLimits(sent, getTrafficRateLimit(doc) || {}) : payload;
      const updated = await db
        .collection('integration_configs')
        .updateOne({ _id: doc._id }, { $set: { ...rateLimitFields(doc, limits), updatedAt } });
      modified += updated.modifiedCount || 0;
    }
    const matched = targets.length;

    log('info', 'Admin bulk rate limit update', {
      adminId: req.user?.id,
      matched,
      modified,
      mode,
    });

    await db.collection('admin_audit').insertOne({
      action: 'RATE_LIMITS_BULK_APPLY',
      adminId: req.user?.id,
      adminEmail: req.user?.email || null,
      adminRole: req.user?.role || null,
      filters,
      mode,
      rateLimits: payload,
      matched,
      modified,
      createdAt: new Date(),
    });

    await auditConfig.rateLimitBulkApplied(
      req,
      targets.map((doc) => doc._id.toString()),
      payload
    );

    res.json({
      matched,
      modified,
      organizations: countOrganizations(targets),
      mode,
      rateLimits: payload,
    });
  })
);

// POST /api/v1/admin/rate-limits/bulk-reset
router.post(
  '/rate-limits/bulk-reset',
  asyncHandler(async (req, res) => {
    const filters = req.body?.filters || {};
    const confirmAll = req.body?.confirmAll === true;
    const query = buildRateLimitQuery(filters);
    const db = await mongodb.getDbSafe();
    assertBulkScope(filters, confirmAll);

    const integrations = await db
      .collection('integration_configs')
      .find(query, { projection: { _id: 1 } })
      .toArray();

    if (!integrations.length) {
      return res.json({ integrations: 0, deleted: 0 });
    }

    const ids = integrations.map((doc) => doc._id);
    const result = await db.collection('rate_limits').deleteMany({
      integrationConfigId: { $in: ids },
    });

    log('info', 'Admin bulk rate limit reset', {
      adminId: req.user?.id,
      integrations: ids.length,
      deleted: result.deletedCount,
    });

    await db.collection('admin_audit').insertOne({
      action: 'RATE_LIMITS_BULK_RESET',
      adminId: req.user?.id,
      adminEmail: req.user?.email || null,
      adminRole: req.user?.role || null,
      filters,
      integrations: ids.length,
      deleted: result.deletedCount,
      createdAt: new Date(),
    });

    await auditConfig.rateLimitBulkReset(
      req,
      ids.map((id) => id.toString())
    );
    res.json({ integrations: ids.length, deleted: result.deletedCount });
  })
);

// GET /api/v1/admin/rate-limits/export
router.get(
  '/rate-limits/export',
  asyncHandler(async (req, res) => {
    const orgId = req.query.orgId ? Number(req.query.orgId) : undefined;
    const direction = req.query.direction ? String(req.query.direction).toUpperCase() : undefined;
    const enabledFilter = req.query.enabled;
    const search = req.query.search ? String(req.query.search).trim() : undefined;

    const query = buildRateLimitQuery({ orgId, direction, enabled: enabledFilter, search });
    const db = await mongodb.getDbSafe();

    const headers = [
      'id',
      'name',
      'type',
      'direction',
      'orgId',
      'isActive',
      'rateLimitEnabled',
      'maxRequests',
      'windowSeconds',
      'current',
      'remaining',
      'resetAt',
      'updatedAt',
    ];

    const auditEntry = await db.collection('admin_audit').insertOne({
      action: 'RATE_LIMITS_EXPORT',
      adminId: req.user?.id,
      adminEmail: req.user?.email || null,
      adminRole: req.user?.role || null,
      filters: { orgId, direction, enabled: enabledFilter, search },
      count: null,
      createdAt: new Date(),
    });
    await auditData.exported(req, 'rate_limit', { filters: { orgId, direction, enabled: enabledFilter, search } });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rate-limits.csv"');
    res.write(`${headers.join(',')}\n`);

    const cursor = db.collection('integration_configs')
      .find(query, { noCursorTimeout: true })
      .sort({ updatedAt: -1, _id: -1 })
      .batchSize(100);
    let count = 0;
    let disconnected = false;
    res.once('close', () => { if (!res.writableEnded) disconnected = true; });
    try {
      for await (const doc of cursor) {
        if (disconnected) break;
        const rateLimits = getTrafficRateLimit(doc) || {};
        let status = null;
        if (rateLimits.enabled) {
          try {
            status = await readRateLimitUsage(db, doc, rateLimits);
          } catch (error) {
            // A stale counter must not make a configuration export unusable.
            log('warn', 'Rate-limit status unavailable during export', { integrationId: doc._id.toString(), error: error.message });
          }
        }
        const row = {
          id: doc._id.toString(),
          name: doc.name || '',
          type: doc.type || doc.eventType || '',
          direction: doc.direction || 'OUTBOUND',
          orgId: doc.orgId || '',
          isActive: doc.isActive !== false,
          rateLimitEnabled: rateLimits.enabled === true,
          maxRequests: rateLimits.maxRequests ?? '',
          windowSeconds: rateLimits.windowSeconds ?? '',
          current: status?.current ?? '',
          remaining: status?.remaining ?? '',
          resetAt: status?.resetAt ? new Date(status.resetAt).toISOString() : '',
          updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : '',
        };
        if (!res.write(`${headers.map((key) => escapeCsv(row[key])).join(',')}\n`)) {
          await new Promise((resolve) => res.once('drain', resolve));
        }
        count += 1;
      }
    } finally {
      await cursor.close?.();
    }
    await db.collection('admin_audit').updateOne({ _id: auditEntry.insertedId }, { $set: { count } }).catch((error) => {
      log('warn', 'Failed to finalize rate-limit export audit', { error: error.message });
    });
    if (!disconnected) res.end();
  })
);

// GET /api/v1/admin/audit-logs
router.get(
  '/audit-logs',
  asyncHandler(async (req, res) => {
    const action = req.query.action ? String(req.query.action).trim() : undefined;
    const role = req.query.role ? String(req.query.role).trim() : undefined;
    const adminId = req.query.adminId ? String(req.query.adminId).trim() : undefined;
    const search = req.query.search ? String(req.query.search).trim() : undefined;
    const startDate = req.query.startDate ? new Date(String(req.query.startDate)) : undefined;
    const endDate = req.query.endDate ? new Date(String(req.query.endDate)) : undefined;
    const days = parseDayCount(req.query.days, 7);
    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = Math.min(req.query.limit ? Number(req.query.limit) : 50, 200);
    const offset = (page - 1) * limit;
    const query = buildAdminAuditQuery({ action, role, adminId, search, startDate, endDate });
    const trendQuery = buildAdminAuditTrendQuery({ action, role, adminId, search, startDate, endDate, days });

    const db = await mongodb.getDbSafe();
    const [items, total, summaryResult] = await Promise.all([
      applyCursorHint(db.collection('admin_audit').find(query), 'admin_audit_created_idx')
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
      db.collection('admin_audit').countDocuments(query, { hint: 'admin_audit_created_idx' }),
      db
        .collection('admin_audit')
        .aggregate(
          [
            // MongoDB does not allow a $facet inside a $facet: each summary filters on its own.
            {
              $facet: {
                total: [{ $match: query }, { $count: 'count' }],
                topActions: [
                  { $match: query },
                  { $group: { _id: '$action', count: { $sum: 1 } } },
                  { $sort: { count: -1 } },
                  { $limit: 5 },
                ],
                topAdmins: [
                  { $match: query },
                  { $group: { _id: '$adminEmail', count: { $sum: 1 } } },
                  { $sort: { count: -1 } },
                  { $limit: 5 },
                ],
                actionBreakdown: [
                  { $match: query },
                  { $group: { _id: '$action', count: { $sum: 1 } } },
                  { $sort: { count: -1 } },
                  { $limit: 10 },
                ],
                trend: [
                  { $match: trendQuery },
                  {
                    $group: {
                      _id: {
                        $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
                      },
                      count: { $sum: 1 },
                    },
                  },
                  { $sort: { _id: 1 } },
                ],
              },
            },
          ],
          { allowDiskUse: false, hint: 'admin_audit_created_idx' }
        )
        .toArray(),
    ]);

    const mapped = items.map((doc) => ({
      id: doc._id?.toString?.() || doc.id,
      action: doc.action,
      adminId: doc.adminId || null,
      adminEmail: doc.adminEmail || null,
      adminRole: doc.adminRole || null,
      filters: doc.filters || null,
      mode: doc.mode || null,
      rateLimits: doc.rateLimits || null,
      matched: doc.matched ?? null,
      modified: doc.modified ?? null,
      integrations: doc.integrations ?? null,
      deleted: doc.deleted ?? null,
      count: doc.count ?? null,
      createdAt: doc.createdAt || null,
    }));

    const summary = summaryResult?.[0] || {};
    const totalSummary = summary.total?.[0]?.count ?? total;
    const topActions = (summary.topActions || []).map((row) => ({
      action: row._id || 'unknown',
      count: row.count || 0,
    }));
    const topAdmins = (summary.topAdmins || []).map((row) => ({
      adminEmail: row._id || 'unknown',
      count: row.count || 0,
    }));
    const actionBreakdown = (summary.actionBreakdown || []).map((row) => ({
      action: row._id || 'unknown',
      count: row.count || 0,
    }));

    const dailyMap = new Map();
    (summary.trend || []).forEach((row) => {
      if (row._id) {
        dailyMap.set(row._id, row.count || 0);
      }
    });

    const dailyCounts = [];
    const now = new Date();
    for (let i = days - 1; i >= 0; i -= 1) {
      const date = new Date(now);
      date.setDate(now.getDate() - i);
      const key = date.toISOString().slice(0, 10);
      dailyCounts.push({
        date: key,
        count: dailyMap.get(key) || 0,
      });
    }

    res.json({
      items: mapped,
      summary: {
        total: totalSummary,
        topActions,
        topAdmins,
        actionBreakdown,
        dailyCounts,
        days,
      },
      total,
      page,
      limit,
    });
  })
);

// GET /api/v1/admin/audit-logs/export
router.get(
  '/audit-logs/export',
  asyncHandler(async (req, res) => {
    const action = req.query.action ? String(req.query.action).trim() : undefined;
    const role = req.query.role ? String(req.query.role).trim() : undefined;
    const adminId = req.query.adminId ? String(req.query.adminId).trim() : undefined;
    const search = req.query.search ? String(req.query.search).trim() : undefined;
    const startDate = req.query.startDate ? new Date(String(req.query.startDate)) : undefined;
    const endDate = req.query.endDate ? new Date(String(req.query.endDate)) : undefined;
    const query = buildAdminAuditQuery({ action, role, adminId, search, startDate, endDate });
    const dbConn = await mongodb.getDbSafe();
    const totalRecords = await dbConn.collection('admin_audit').countDocuments(query);
    const useAsyncExport = parseBooleanQuery(req.query.async) || totalRecords >= ADMIN_AUDIT_EXPORT_ASYNC_THRESHOLD;

    if (useAsyncExport) {
      const job = await startAdminAuditExportJob({
        orgId: req.orgId,
        format: 'csv',
        exportType: 'audit-logs',
        query,
        totalRecords,
        fileNamePrefix: 'admin-audit-logs',
      });
      return res.status(202).json({
        ...adminAuditExports.toResponse(job),
        message: `Admin audit export queued (${totalRecords.toLocaleString()} rows).`,
      });
    }

    const items = await applyCursorHint(dbConn.collection('admin_audit').find(query), 'admin_audit_created_idx')
      .sort({ createdAt: -1 })
      .limit(5000)
      .toArray();

    const csv = [ADMIN_AUDIT_EXPORT_HEADERS.join(','), ...items.map((doc) => buildAdminAuditCsvRow(doc))].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="admin-audit-logs.csv"');
    res.send(csv);
  })
);

router.get(
  '/audit-logs/export/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const job = await adminAuditExports.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: 'Export job not found', code: 'NOT_FOUND' });
    }
    return res.json(adminAuditExports.toResponse(job));
  })
);

router.get('/audit-logs/export/jobs/:jobId/download', adminAuditExports.downloadHandler({ contentType: 'text/csv; charset=utf-8' }));

// GET /api/v1/admin/audit-logs/export-trend
router.get(
  '/audit-logs/export-trend',
  asyncHandler(async (req, res) => {
    const action = req.query.action ? String(req.query.action).trim() : undefined;
    const role = req.query.role ? String(req.query.role).trim() : undefined;
    const adminId = req.query.adminId ? String(req.query.adminId).trim() : undefined;
    const search = req.query.search ? String(req.query.search).trim() : undefined;
    const startDate = req.query.startDate ? new Date(String(req.query.startDate)) : undefined;
    const endDate = req.query.endDate ? new Date(String(req.query.endDate)) : undefined;
    const days = parseDayCount(req.query.days, 7);
    const trendQuery = buildAdminAuditTrendQuery({ action, role, adminId, search, startDate, endDate, days });

    const db = await mongodb.getDbSafe();
    const matchingRecords = await db.collection('admin_audit').countDocuments(trendQuery);
    const useAsyncExport = parseBooleanQuery(req.query.async) || matchingRecords >= ADMIN_AUDIT_EXPORT_ASYNC_THRESHOLD;

    if (useAsyncExport) {
      const job = await startAdminAuditExportJob({
        orgId: req.orgId,
        format: 'csv',
        exportType: 'trend',
        query: trendQuery,
        totalRecords: days,
        fileNamePrefix: 'admin-audit-trend',
        trendDays: days,
      });
      return res.status(202).json({
        ...adminAuditExports.toResponse(job),
        message: `Admin audit trend export queued (${matchingRecords.toLocaleString()} matching records).`,
      });
    }

    const rows = await db
      .collection('admin_audit')
      .aggregate(
        [
          { $match: trendQuery },
          {
            $group: {
              _id: {
                $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
              },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ],
        { allowDiskUse: false, hint: 'admin_audit_created_idx' }
      )
      .toArray();

    const dailyCounts = buildAdminAuditTrendRows(rows, days);
    const csv = [
      ADMIN_AUDIT_TREND_HEADERS.join(','),
      ...dailyCounts.map((row) => buildAdminAuditTrendCsvRow(row)),
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="admin-audit-trend.csv"');
    res.send(csv);
  })
);

// PATCH /api/v1/admin/rate-limits/:id
router.patch(
  '/rate-limits/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const input = req.body?.rateLimits || req.body;

    if (!input || typeof input !== 'object') {
      throw new ValidationError('rateLimits object required');
    }

    const db = await mongodb.getDbSafe();
    const existing = await db.collection('integration_configs').findOne({
      _id: mongodb.toObjectId(id),
    });

    if (!existing) {
      throw new NotFoundError('Integration not found');
    }

    const currentLimits = getTrafficRateLimit(existing);
    const nextLimits = normalizeRateLimits(input, currentLimits || {});

    await db
      .collection('integration_configs')
      .updateOne({ _id: mongodb.toObjectId(id) }, { $set: { ...rateLimitFields(existing, nextLimits), updatedAt: new Date() } });

    log('info', 'Admin updated rate limits', {
      adminId: req.user?.id,
      integrationId: id,
      orgId: existing.orgId,
      enabled: nextLimits.enabled,
    });

    await auditConfig.rateLimitUpdated(req, id, { before: currentLimits, after: nextLimits });
    res.json({ rateLimits: nextLimits });
  })
);

// POST /api/v1/admin/rate-limits/:id/reset
router.post(
  '/rate-limits/:id/reset',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const db = await mongodb.getDbSafe();
    const integration = await db.collection('integration_configs').findOne({
      _id: mongodb.toObjectId(id),
    });

    if (!integration) {
      throw new NotFoundError('Integration not found');
    }

    const result = await resetRateLimit(id, integration.orgId);
    await auditConfig.rateLimitReset(req, id);
    res.json({ success: true, ...result });
  })
);

// GET /api/v1/admin/ui-config
router.get(
  '/ui-config',
  asyncHandler(async (_req, res) => {
    const config = await data.getUiConfigDefault();
    res.json({ config });
  })
);

// PATCH /api/v1/admin/ui-config
router.patch(
  '/ui-config',
  asyncHandler(async (req, res) => {
    const input = req.body?.config || req.body || {};
    if (!input || typeof input !== 'object') {
      throw new ValidationError('config object required');
    }

    const beforeConfig = await data.getUiConfigDefault().catch(() => null);
    const updated = await data.updateUiConfigDefault(input);
    await auditConfig.uiConfigUpdated(req, { before: beforeConfig, after: updated });
    res.json({ config: updated });
  })
);

// GET /api/v1/admin/system-config
router.get(
  '/system-config',
  asyncHandler(async (_req, res) => {
    const systemConfigData = require('../data/system-config');
    const stored = (await systemConfigData.getSystemConfig()) || {};

    // Merge stored DB values on top of current in-memory config (which already
    // reflects any previous DB overrides applied at startup or last PATCH).
    const safeConfig = {
      security: {
        enforceHttps: stored.security?.enforceHttps ?? config.security?.enforceHttps,
        blockPrivateNetworks: stored.security?.blockPrivateNetworks ?? config.security?.blockPrivateNetworks,
      },
      worker: { ...config.worker, ...(stored.worker || {}) },
      scheduler: { ...config.scheduler, ...(stored.scheduler || {}) },
      eventSource: { ...config.eventSource, ...(stored.eventSource || {}) },
      kafka: { ...config.kafka, ...(stored.kafka || {}) },
      eventAudit: { ...(config.eventAudit || {}), ...(stored.eventAudit || {}) },
      communicationServiceUrl: stored.communicationServiceUrl ?? config.communicationServiceUrl,
      frontendUrl: stored.frontendUrl ?? config.frontendUrl,
    };
    res.json({ config: safeConfig });
  })
);

// PATCH /api/v1/admin/system-config
router.patch(
  '/system-config',
  asyncHandler(async (req, res) => {
    const input = req.body?.config || req.body || {};
    if (!input || typeof input !== 'object') {
      throw new ValidationError('config object required');
    }

    const systemConfigData = require('../data/system-config');
    const stored = (await systemConfigData.getSystemConfig()) || {};

    const patch = {};

    if (input.security && typeof input.security === 'object') {
      if (config.security.demoMode && input.security.blockPrivateNetworks === false) {
        throw new ValidationError('Private network destinations are always blocked in demo mode');
      }
      patch.security = {
        ...(stored.security || {}),
        enforceHttps: input.security.enforceHttps ?? stored.security?.enforceHttps ?? config.security.enforceHttps,
        blockPrivateNetworks:
          input.security.blockPrivateNetworks ??
          stored.security?.blockPrivateNetworks ??
          config.security.blockPrivateNetworks,
      };
    }

    if (input.worker && typeof input.worker === 'object') {
      patch.worker = { ...(stored.worker || {}), ...input.worker };
    }

    if (input.scheduler && typeof input.scheduler === 'object') {
      patch.scheduler = { ...(stored.scheduler || {}), ...input.scheduler };
    }

    if (input.eventSource && typeof input.eventSource === 'object') {
      patch.eventSource = { ...(stored.eventSource || {}), ...input.eventSource };
    }

    if (input.kafka && typeof input.kafka === 'object') {
      patch.kafka = { ...(stored.kafka || {}), ...input.kafka };
    }

    if (input.eventAudit && typeof input.eventAudit === 'object') {
      patch.eventAudit = { ...(stored.eventAudit || {}), ...input.eventAudit };
    }

    if (typeof input.communicationServiceUrl === 'string') {
      patch.communicationServiceUrl = input.communicationServiceUrl;
    }

    if (typeof input.frontendUrl === 'string') {
      patch.frontendUrl = input.frontendUrl;
    }

    // Persist to MongoDB
    await systemConfigData.updateSystemConfig(patch);

    // Apply to in-memory config immediately — no restart required
    await systemConfigData.applyRuntimeConfig();

    log('info', 'System config updated via admin', { adminId: req.user?.id });

    await auditConfig.systemConfigUpdated(req, { before: stored, after: patch });
    res.json({ message: 'Config updated and applied immediately.' });
  })
);

// GET /api/v1/admin/mysql-pool
router.get(
  '/mysql-pool',
  asyncHandler(async (_req, res) => {
    const systemConfigData = require('../data/system-config');
    const cfg = await systemConfigData.getMysqlPoolConfig();
    res.json({
      config: cfg || {},
      isConfigured: !!cfg?.host,
    });
  })
);

/**
 * Read connection details from a request. A blank password means the saved one, but only for the same
 * server and user: it must never be sent anywhere else.
 */
const readMysqlCredentials = async (body) => {
  const { host, user, password, database, port, connectionLimit, queueLimit } = body || {};

  if (!host || typeof host !== 'string') throw new ValidationError('host is required');
  if (!user || typeof user !== 'string') throw new ValidationError('user is required');
  if (!database || typeof database !== 'string') throw new ValidationError('database is required');
  if (password && typeof password !== 'string') throw new ValidationError('password is required');

  const credentials = {
    host: host.trim(),
    port: port ? Number(port) : 3306,
    user: user.trim(),
    password: password || '',
    database: database.trim(),
  };
  if (!credentials.password) {
    const saved = (await require('../data/system-config').getSystemConfig())?.db;
    const sameLogin =
      saved?.host === credentials.host &&
      Number(saved?.port || 3306) === credentials.port &&
      saved?.user === credentials.user;
    if (!saved?.password || !sameLogin) {
      throw new ValidationError('Enter the password. The saved one is only used for the same host, port and username.');
    }
    credentials.password = saved.password;
  }
  if (connectionLimit !== undefined) credentials.connectionLimit = Math.min(20, Math.max(1, Number(connectionLimit)));
  if (queueLimit !== undefined) credentials.queueLimit = Math.min(200, Math.max(0, Number(queueLimit)));
  return credentials;
};

/** Try the details on a connection of their own. Throws when the database does not answer. */
const tryMysqlConnection = async ({ host, port, user, password, database }) => {
  // Not event-source-tester: that needs a full event source (table, columnMapping, etc.).
  const pool = require('mysql2/promise').createPool({
    host,
    port,
    user,
    password,
    database,
    connectionLimit: 2,
    waitForConnections: true,
    connectTimeout: 10000,
  });
  try {
    const conn = await pool.getConnection();
    await conn.query('SELECT 1');
    conn.release();
  } finally {
    await pool.end().catch(() => {});
  }
};

// PUT /api/v1/admin/mysql-pool
router.put(
  '/mysql-pool',
  asyncHandler(async (req, res) => {
    const credentials = await readMysqlCredentials(req.body);
    const unchanged = (reason) =>
      res.status(400).json({
        success: false,
        error: `Nothing was saved, and the old connection is still used. The new details did not work: ${reason}`,
      });

    try {
      await tryMysqlConnection(credentials);
    } catch (err) {
      return unchanged(err.message);
    }

    const systemConfigData = require('../data/system-config');
    const before = await systemConfigData.getMysqlPoolConfig();

    // Switch first and store last, so a failure at either step leaves the old details in use and on record.
    const db = require('../db');
    const previous = { ...(config.db || {}) };
    const goBack = async () => {
      // reinitPool merges into the shared settings, so take out what the new details added first.
      for (const key of Object.keys(config.db || {})) if (!(key in previous)) delete config.db[key];
      if (previous.host) await db.reinitPool(previous);
      else {
        Object.assign(config.db || {}, previous);
        await db.closePool();
      }
    };
    const result = await db.reinitPool(credentials);
    if (!result.success) {
      await goBack();
      return unchanged(result.error);
    }
    try {
      await systemConfigData.upsertMysqlPoolConfig(credentials);
    } catch (err) {
      await goBack();
      throw err;
    }

    await require('../data').refreshMysqlAvailability();

    // Restart shared-pool based MySQL event-source adapters immediately.
    const { getDeliveryWorkerManager } = require('../processor/delivery-worker-manager');
    const manager = getDeliveryWorkerManager();
    await manager._syncAdapters();

    await auditConfig.systemConfigUpdated(req, {
      before,
      after: { ...credentials, password: '****' },
    });

    res.json({ success: true, message: 'MySQL pool reconfigured and connected.' });
  })
);

// POST /api/v1/admin/mysql-pool/test
router.post(
  '/mysql-pool/test',
  asyncHandler(async (req, res) => {
    const credentials = await readMysqlCredentials(req.body);
    try {
      await tryMysqlConnection(credentials);
      res.json({ success: true, message: `Connected to ${credentials.database} on ${credentials.host} successfully.` });
    } catch (err) {
      res.json({ success: false, error: err.message, code: err.code || 'CONNECTION_FAILED' });
    }
  })
);

/**
 * GET /api/v1/admin/memory-stats
 * Get current memory usage statistics
 */
router.get(
  '/memory-stats',
  asyncHandler(async (_req, res) => {
    const memoryMonitor = new MemoryMonitor();
    memoryMonitor.checkMemory();
    const stats = memoryMonitor.getMemoryStats();
    const report = memoryMonitor.getMemoryReport();
    memoryMonitor.stop();

    res.json({
      stats,
      report,
      timestamp: new Date().toISOString(),
    });
  })
);

/**
 * POST /api/v1/admin/force-gc
 * Force garbage collection (requires --expose-gc flag)
 */
router.post(
  '/force-gc',
  asyncHandler(async (_req, res) => {
    const memoryMonitor = new MemoryMonitor();
    const result = memoryMonitor.forceGC();

    if (result) {
      res.json({
        success: true,
        message: 'Garbage collection forced',
        result,
        timestamp: new Date().toISOString(),
      });
    } else {
      res.status(400).json({
        success: false,
        error: 'Garbage collection not available. Start Node.js with --expose-gc flag.',
        timestamp: new Date().toISOString(),
      });
    }
  })
);

module.exports = router;
const parseDayCount = (value, fallback = 7) => {
  const num = Number(value);
  if (Number.isFinite(num) && num > 0 && num <= 365) {
    return Math.floor(num);
  }
  return fallback;
};
