const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

// CLI scripts run with `docker compose exec`, which bypasses the container
// entrypoint. Load the shared generated values before any config is read.
require('./utils/load-generated-secrets').loadGeneratedSecrets();

const ROOT_ENV_PATH = path.join(__dirname, '..', '..', '.env');
const BACKEND_ENV_PATH = path.join(__dirname, '..', '.env');

// Keep tests hermetic; loading repository dotenv files can expose developer secrets.
if (process.env.NODE_ENV !== 'test') {
  if (fs.existsSync(ROOT_ENV_PATH)) {
    dotenv.config({ path: ROOT_ENV_PATH });
  }

  if (fs.existsSync(BACKEND_ENV_PATH)) {
    dotenv.config({ path: BACKEND_ENV_PATH });
  }
}

const parseBoolean = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
};

const parsePositiveNumber = (value, fallback) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
};

function validateProductionSecrets(env) {
  if ((env.NODE_ENV || '') !== 'production') return;
  const jwt = env.JWT_SECRET || '';
  if (Buffer.byteLength(jwt, 'utf8') < 32 || jwt === 'change_me_dev_jwt_secret') {
    throw new Error('Production requires JWT_SECRET with at least 32 bytes and no development default');
  }
  if (!/^[a-f0-9]{64}$/i.test(env.GATEWAY_SECRET_KEY || '')) {
    throw new Error('Production requires GATEWAY_SECRET_KEY as exactly 64 hexadecimal characters');
  }
  if (!env.FRONTEND_URL) throw new Error('Production requires FRONTEND_URL for the CORS allowlist');
  if (String(env.MONGODB_AUTH_REQUIRED || '').toLowerCase() === 'true') {
    let mongoUri;
    try { mongoUri = new URL(env.MONGODB_URI || ''); } catch (_error) { mongoUri = null; }
    if (!mongoUri || !mongoUri.username || !mongoUri.password || !/^mongodb(\+srv)?:$/.test(mongoUri.protocol)) {
      throw new Error('This production deployment requires an authenticated MONGODB_URI');
    }
  }
}

// FRONTEND_URL is a full URL (it may carry a base path such as /event-gateway);
// only its origin matters for CORS. CORS_ALLOWED_ORIGINS entries stay strict.
function normalizeOrigin(raw, { allowPath = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch (_error) {
    throw new Error(`Invalid CORS origin: ${raw}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      (!allowPath && ((parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash))) {
    throw new Error(`CORS entries must be HTTP(S) origins without paths: ${raw}`);
  }
  return parsed.origin;
}

function getCorsOrigins(env) {
  const present = (value) => String(value || '').trim();
  const frontend = [env.FRONTEND_URL].filter(present).map((value) => normalizeOrigin(value, { allowPath: true }));
  const extra = String(env.CORS_ALLOWED_ORIGINS || '').split(',').filter(present).map((value) => normalizeOrigin(value));
  return Array.from(new Set(frontend.concat(extra)));
}

function isCorsOriginAllowed(origin, allowlist) {
  return Boolean(origin) && allowlist.indexOf(origin) !== -1;
}

function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

const defaultConfig = {
  port: process.env.PORT || 4000,
  api: { basePrefix: process.env.API_PREFIX || '/api/v1' },
  http: { jsonBodyLimitMb: 1 },
  limits: { traceTruncationChars: 3000 },
  server: {
    trustProxy: process.env.TRUST_PROXY === undefined ? false : (Number.isInteger(Number(process.env.TRUST_PROXY)) ? Number(process.env.TRUST_PROXY) : parseBoolean(process.env.TRUST_PROXY, false)),
  },
  communicationServiceUrl: process.env.COMMUNICATION_SERVICE_URL || '',
  // Send the gateway's own emails through an existing email integration's SMTP
  // account (its id and org). Takes precedence over communicationServiceUrl.
  mail: {
    viaIntegrationId: process.env.MAIL_VIA_INTEGRATION_ID || null,
    viaIntegrationOrgId: Number(process.env.MAIL_VIA_INTEGRATION_ORG_ID) || null,
  },
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5174',
  oidc: {
    issuerUrl: process.env.OIDC_ISSUER_URL || '',
    clientId: process.env.OIDC_CLIENT_ID || '',
    clientSecret: process.env.OIDC_CLIENT_SECRET || '',
    buttonLabel: process.env.OIDC_BUTTON_LABEL || 'SSO',
    scopes: process.env.OIDC_SCOPES || 'openid email profile',
    allowedDomains: String(process.env.OIDC_ALLOWED_DOMAINS || '')
      .split(',')
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
    autoProvisionRole: process.env.OIDC_AUTO_PROVISION_ROLE || '',
    redirectUri: process.env.OIDC_REDIRECT_URI || '',
  },
  db: {
    host: '',
    port: 3306,
    user: '',
    password: '',
    database: '',
    connectionLimit: 10,
    queueLimit: 50, // Max queued connection requests (prevents memory bloat)
    // Note: mysql2 doesn't support acquireTimeout, idleTimeout, maxIdle
    // Pool limits controlled via connectionLimit + queueLimit only
  },
  mongodb: {
    uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/integration_gateway',
    database: process.env.MONGODB_DATABASE || 'integration_gateway',
    options: {
      maxPoolSize: 100,
      minPoolSize: 10,
    },
  },
  security: {
    enforceHttps: false,
    blockPrivateNetworks: parseBoolean(process.env.BLOCK_PRIVATE_NETWORKS, true),
    demoMode: parseBoolean(process.env.DEMO_MODE, false),
    allowNodeProcessJobs: parseBoolean(process.env.ALLOW_NODE_PROCESS_JOBS, false),
    internalNetworkAllowlist: [],
    // No built-in default: without API_KEY there is no shared system key and
    // callers use personal API keys or a signed-in session instead.
    apiKey: process.env.API_KEY || null,
    // Orgs the shared API_KEY may act for, e.g. "33,84". Unset: any org (the
    // old behaviour), which lets one leaked key reach every tenant.
    apiKeyOrgIds: process.env.API_KEY_ORG_IDS
      ? process.env.API_KEY_ORG_IDS.split(',')
          .map((v) => Number(v.trim()))
          .filter((v) => Number.isInteger(v) && v > 0)
      : null,
    jwtSecret: process.env.JWT_SECRET || 'change_me_dev_jwt_secret',
    jwtExpiresIn: '12h',
  },
  eventSource: {
    // Optional global default. Leave unset to rely only on per-org
    // configuration from event_source_configs.
    type: undefined,
    // Safety default: do not auto-apply global defaults to every org
    // unless explicitly enabled.
    applyGlobalDefaultToAllOrgs: false,
  },
  kafka: {
    brokers: ['localhost:9092'],
    topic: 'integration-events',
    groupId: 'integration-processor',
    clientId: 'integration-gateway',
    fromBeginning: false,
    sessionTimeout: 30000,
    heartbeatInterval: 3000,
    maxBytesPerPartition: 26214400, // 25MB
    autoCommit: false,
  },
  worker: {
    enabled: true,
    intervalMs: 5000,
    batchSize: 5,
    timeoutMs: 10000,
    multiActionDelayMs: 0,
    maxEventAgeDays: 1,
    allowedParentsFromIntegrations: true,
    bootstrapCheckpoint: true,
    dbOperationTimeoutMs: 30000,
    retryIntervalMs: 60000, // Interval for retry processor (default: 60000ms = 1 minute)
    retryBatchSize: 3,
    maxRetryProcessingTimeMs: 120000,
    inFlightRecoveryAfterMs: parsePositiveNumber(process.env.DELIVERY_IN_FLIGHT_RECOVERY_AFTER_MS, 120000),
  },
  scheduler: {
    enabled: true,
    intervalMs: 60000,
    batchSize: 10,
    concurrency: 4,
    dbOperationTimeoutMs: 30000,
  },
  eventAudit: {
    enabled: true,
    retentionDays: 30,
    storeFullPayload: true, // base64 blobs are redacted before storing (utils/redact-base64)
    storeSummaryPayload: true,
    maxPayloadSize: 10000000, // 10MB
    allowedSummaryFields: ['entityId', 'recordId', 'orgUnitId', 'eventType', 'timestamp'],
    trackSourceMetadata: true,
    enableGapDetection: true,
    watchdogEnabled: true,
    watchdogIntervalMs: 300000, // 5 minutes
    stuckThresholdMs: 300000, // 5 minutes
  },
  logging: {
    level: process.env.LOG_LEVEL || 'info', // override via LOG_LEVEL env var
    maxSize: '20m', // rotate when file hits 20 MB
    maxFiles: '14d', // keep 14 days of rotated files
    compress: true, // gzip rotated files
    inboundMinimalMode: parseBoolean(process.env.INBOUND_MINIMAL_LOGGING, false),
  },
  memory: {
    heapThresholdMB: parsePositiveNumber(process.env.MEMORY_HEAP_THRESHOLD_MB, undefined),
    checkIntervalMs: parsePositiveNumber(process.env.MEMORY_CHECK_INTERVAL_MS, 60000),
    // Until the service is under a real process manager, production should not self-exit on memory alerts.
    gracefulShutdown: parseBoolean(process.env.MEMORY_GRACEFUL_SHUTDOWN, process.env.NODE_ENV !== 'production'),
  },
  rateLimit: {
    enabled: parseBoolean(process.env.API_RATE_LIMIT_ENABLED, true),
    maxRequests: parsePositiveNumber(process.env.API_RATE_LIMIT_MAX_REQUESTS, 100),
    windowSeconds: parsePositiveNumber(process.env.API_RATE_LIMIT_WINDOW_SECONDS, 60),
  },
  portal: {
    // Master switch: set PORTAL_SCOPED_ACCESS_ENABLED=true to activate new profile-based flow.
    // Legacy /auth/portal-session remains active until this flag is true and migration complete.
    scopedAccessEnabled: parseBoolean(process.env.PORTAL_SCOPED_ACCESS_ENABLED, false),
    // Emergency kill-switch: set PORTAL_LAUNCH_DISABLED=true to block all portal launches instantly.
    launchDisabled: parseBoolean(process.env.PORTAL_LAUNCH_DISABLED, false),
    // Short-lived access token TTL (e.g. '1h', '30m')
    accessTokenTtl: process.env.PORTAL_ACCESS_TOKEN_TTL || '1h',
    // Refresh token TTL (e.g. '7d', '24h')
    refreshTokenTtl: process.env.PORTAL_REFRESH_TOKEN_TTL || '7d',
    // Rate limit: max launch attempts per IP per window
    launchRateLimitMax: parsePositiveNumber(process.env.PORTAL_LAUNCH_RATE_LIMIT_MAX, 20),
    launchRateLimitWindowSeconds: parsePositiveNumber(process.env.PORTAL_LAUNCH_RATE_LIMIT_WINDOW_SECONDS, 60),
  },
  stages: {
    // Where stage scripts run: host | sidecar | none (see src/stages/runtime/isolation.js).
    isolation: process.env.STAGE_ISOLATION || 'none',
    // host mode: one uid per runner from this range, e.g. "61000-61031".
    runnerUids: process.env.STAGE_RUNNER_UIDS || null,
    // sidecar mode: the stage-runner container's socket.
    runnerSocket: process.env.STAGE_RUNNER_SOCKET || '/run/stage-runner/runner.sock',
    // Without isolation, stage scripts run only when this is true; never by default in production.
    allowUnisolated: parseBoolean(process.env.STAGE_ALLOW_UNISOLATED, process.env.NODE_ENV !== 'production'),
    // A file runners must not be able to read (the backend's .env, for example); checked at startup.
    protectedFile: process.env.STAGE_PROTECTED_FILE || null,
    // New integrations start with their provider's stage templates (and not the
    // old follow-up). Switch on per environment once stages run there.
    templatesByDefault: parseBoolean(process.env.STAGE_TEMPLATES_BY_DEFAULT, false),
    poolSize: parsePositiveNumber(process.env.STAGE_POOL_SIZE, 4),
    memoryMb: parsePositiveNumber(process.env.STAGE_MEMORY_MB, 128),
  },
  logs: {
    // Which store answers delivery-log reads: mongo (today) | clickhouse.
    // MongoDB stays authoritative: a ClickHouse outage never loses a delivery,
    // it only delays what the log screens read.
    store: (process.env.LOGS_STORE || 'mongo').toLowerCase(),
    clickhouse: {
      url: process.env.CLICKHOUSE_URL || '',
      database: process.env.CLICKHOUSE_DATABASE || 'integration_gateway',
      user: process.env.CLICKHOUSE_USER || 'default',
      password: process.env.CLICKHOUSE_PASSWORD || '',
      table: process.env.CLICKHOUSE_TABLE || 'delivery_logs',
      timeoutMs: parsePositiveNumber(process.env.CLICKHOUSE_TIMEOUT_MS, 15000),
      batchSize: parsePositiveNumber(process.env.CLICKHOUSE_BATCH_SIZE, 200),
      flushIntervalMs: parsePositiveNumber(process.env.CLICKHOUSE_FLUSH_INTERVAL_MS, 2000),
      // Bounded so a ClickHouse outage costs memory, never deliveries.
      maxPending: parsePositiveNumber(process.env.CLICKHOUSE_MAX_PENDING, 5000),
      shipperEnabled: parseBoolean(process.env.LOGS_SHIPPER, true),
      shipperRetryBackoffMs: parsePositiveNumber(process.env.LOGS_SHIPPER_RETRY_BACKOFF_MS, 2000),
      shipperLeaseMs: parsePositiveNumber(process.env.LOGS_SHIPPER_LEASE_MS, 15000),
      enabled: parseBoolean(process.env.CLICKHOUSE_ENABLED, false),
    },
  },
  // NOTE: Event types are now managed in MongoDB 'event_types' collection (56 events)
  // Do not specify eventTypes here - use the populate-event-types.js script instead
};

const configPath = path.join(__dirname, '..', 'config.json');
// Informational startup notices are skipped when LOG_LEVEL asks for warnings
// only, so CLI scripts such as create-user print just their result.
const showStartupNotices = !['warn', 'error'].includes(String(process.env.LOG_LEVEL || '').toLowerCase());
let fileConfig = {};
if (fs.existsSync(configPath)) {
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    fileConfig = JSON.parse(raw);
  } catch (err) {
    console.warn('Failed to read config.json; using defaults', err.message);
  }
} else if (showStartupNotices) {
  console.warn('config.json not found; using defaults in src/config.js');
}

// Shallow merge with defaults, with nested object overrides
const merged = {
  ...defaultConfig,
  ...fileConfig,
  api: { ...defaultConfig.api, ...(fileConfig.api || {}) },
  http: { ...defaultConfig.http, ...(fileConfig.http || {}) },
  limits: { ...defaultConfig.limits, ...(fileConfig.limits || {}) },
  server: { ...defaultConfig.server, ...(fileConfig.server || {}) },
  db: { ...defaultConfig.db, ...(fileConfig.db || {}) },
  mongodb: {
    ...defaultConfig.mongodb,
    ...(fileConfig.mongodb || {}),
    options: {
      ...(defaultConfig.mongodb?.options || {}),
      ...(fileConfig.mongodb?.options || {}),
    },
  },
  security: { ...defaultConfig.security, ...(fileConfig.security || {}) },
  eventSource: { ...defaultConfig.eventSource, ...(fileConfig.eventSource || {}) },
  kafka: { ...defaultConfig.kafka, ...(fileConfig.kafka || {}) },
  worker: { ...defaultConfig.worker, ...(fileConfig.worker || {}) },
  scheduler: { ...defaultConfig.scheduler, ...(fileConfig.scheduler || {}) },
  eventAudit: { ...defaultConfig.eventAudit, ...(fileConfig.eventAudit || {}) },
  logging: { ...defaultConfig.logging, ...(fileConfig.logging || {}) },
  logs: {
    ...defaultConfig.logs,
    ...(fileConfig.logs || {}),
    clickhouse: { ...defaultConfig.logs.clickhouse, ...((fileConfig.logs || {}).clickhouse || {}) },
  },
  memory: { ...defaultConfig.memory, ...(fileConfig.memory || {}) },
  rateLimit: { ...defaultConfig.rateLimit, ...(fileConfig.rateLimit || {}) },
  portal: { ...defaultConfig.portal, ...(fileConfig.portal || {}) },
  mail: { ...defaultConfig.mail, ...(fileConfig.mail || {}) },
  // communicationServiceUrl and frontendUrl: file overrides default if present
  communicationServiceUrl: fileConfig.communicationServiceUrl || defaultConfig.communicationServiceUrl,
  frontendUrl: fileConfig.frontendUrl || defaultConfig.frontendUrl,
};

// ── Startup validation: log resolved FRONTEND_URL so ops can confirm it is correct ──
const resolvedFrontendUrl = merged.frontendUrl;
if (String(process.env.LOGS_SHIPPER_MODE || '').toLowerCase() === 'poll') {
  throw new Error('LOGS_SHIPPER_MODE=poll was removed. Run MongoDB as a single-node replica set (mongod --replSet rs0, then rs.initiate()) to use change streams.');
}
const isDefaultFrontendUrl = resolvedFrontendUrl === 'http://localhost:5174';
if (isDefaultFrontendUrl && process.env.NODE_ENV === 'production') {
  console.warn(
    '[config] WARNING: FRONTEND_URL is still the localhost default in a production environment. ' +
      'Set FRONTEND_URL env var to your actual frontend origin to ensure portal magic links work correctly.'
  );
} else if (showStartupNotices) {
  console.info(`[config] Effective FRONTEND_URL: ${resolvedFrontendUrl}`);
}

merged.corsAllowedOrigins = getCorsOrigins({
  FRONTEND_URL: merged.frontendUrl,
  CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
});
merged.validateProductionSecrets = validateProductionSecrets;
merged.getCorsOrigins = getCorsOrigins;
merged.isCorsOriginAllowed = isCorsOriginAllowed;
merged.securityHeadersMiddleware = securityHeadersMiddleware;

module.exports = merged;
