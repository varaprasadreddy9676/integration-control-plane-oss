const express = require('express');
const cors = require('cors');
const fs = require('fs/promises');

const { requestLogger, log, logError } = require('./logger');
const { closeLogStreams } = require('./logger');
const { armForcedExit } = require('./utils/forced-exit');
const errorHandler = require('./middleware/error-handler');
const auth = require('./middleware/auth');
const rateLimit = require('./middleware/rate-limit');
const { hideDeliveryBodies, refuseBodyExport } = require('./middleware/hide-delivery-bodies');
const requestIdMiddleware = require('./middleware/request-id');
const data = require('./data');
const config = require('./config');
const { assertSendingAllowed } = require('./services/sending-guard');
const db = require('./db');
const { describeMysqlHealth } = require('./utils/mysql-health');
const { withTimeoutFallback } = require('./services/dependency-health');
const { requestContextMiddleware } = require('./utils/request-context');
const { describeRejection } = require('./utils/secure-vm');
const mongodb = require('./mongodb');
const { stopLogStoreBeforeMongo } = require('./log-store/shutdown');
const { startDeliveryWorker } = require('./processor/worker');
const { startSelfRestart } = require('./services/self-restart');
const { startEventLoopWatchdog } = require('./services/event-loop-watchdog');
const { startPendingDeliveriesWorker, stopPendingDeliveriesWorker } = require('./processor/pending-deliveries-worker');
const { startSchedulerWorker } = require('./processor/scheduler-worker');
const { getScheduledJobWorker } = require('./processor/scheduled-job-worker');
const { startDLQWorker, stopDLQWorker } = require('./processor/dlq-worker');
const { startFollowUpWorker, stopFollowUpWorker } = require('./processor/follow-up-worker');
const { startStageRuntime, stopStageRuntime } = require('./stages/runtime');
const { createJobWorker: createStageJobWorker } = require('./stages/job-worker');
const { createDeadLetterAlerter } = require('./stages/alerts');
const { startFailureEmailReportScheduler, sendAlertEmail } = require('./services/notifications/failure-report');
const { raiseAlert } = require('./services/notifications/raise-alert');
const { startAlertChecks } = require('./services/alert-checks');
const emailService = require('./services/email-service');
const dailyReportsScheduler = require('./services/daily-reports-scheduler');
const { startDashboardAnalyticsRollupWorker } = require('./services/dashboard-analytics-rollups');
const recoveryJobs = require('./services/ops-recovery-jobs');
const holdReleaseJobs = require('./stages/integration-hold-release-jobs');
const { dependencyHealth } = require('./services/dependency-health');

const authRouter = require('./routes/auth');
const demoLoginRouter = require('./routes/demo-login');
const usersRouter = require('./routes/users');
const adminRouter = require('./routes/admin');
const instanceSettingsRouter = require('./routes/instance-settings');
const { createBackupsRouter } = require('./routes/backups');
const { createUpdatesRouter } = require('./routes/updates');
const { createUpdaterClient } = require('./services/updates/updater-client');
const { createHealthCheckRouter } = require('./routes/health-check');
const { createBackupAlerter } = require('./services/backups/alerts');
const { resolveInstanceAlertOrg } = require('./services/instance-alert-org');
const { createCheckRunner } = require('./services/health-check-runs');
const { prepareActiveJobDependencies } = require('./services/script-job-dependencies');
const { createBackupScheduler } = require('./services/backups/scheduler');
const componentsOpsRouter = require('./routes/components-ops').createComponentsOpsRouter();
const internalRouter = require('./routes/internal');
const rolesRouter = require('./routes/roles');
const apiKeysRouter = require('./routes/api-keys');
const mcpServerRouter = require('./routes/mcp-server');
const auditRouter = require('./routes/audit');
const outboundIntegrationsRouter = require('./routes/outbound-integrations');
const inboundIntegrationsRouter = require('./routes/integrations');
const inboundRuntimePublicRouter = require('./routes/inbound-runtime-public');
const logsRouter = require('./routes/logs');
const stagesRouter = require('./routes/stages');
const systemLogsRouter = require('./routes/system-logs');
const systemStatusRouter = require('./routes/system-status');
const clientErrorsRouter = require('./routes/client-errors');
const dashboardRouter = require('./routes/dashboard');
const tenantRouter = require('./routes/tenant');
const analyticsRouter = require('./routes/analytics');
const templatesRouter = require('./routes/templates');
const bulkRouter = require('./routes/bulk');
const importExportRouter = require('./routes/import-export');
const versionsRouter = require('./routes/versions');
const integrationHistoryRouter = require('./routes/integration-history');
const alertChannelsRouter = require('./routes/alert-channels');
const fieldSchemasRouter = require('./routes/field-schemas');
const configRouter = require('./routes/config');
const scheduledIntegrationsRouter = require('./routes/scheduled-integrations');
const scheduledJobsRouter = require('./routes/scheduled-jobs');
const alertCenterRouter = require('./routes/alert-center');
const lookupsRouter = require('./routes/lookups');
const dailyReportsRouter = require('./routes/daily-reports');
const eventsRouter = require('./routes/events');
const eventSourcesRouter = require('./routes/event-sources');
const senderProfilesRouter = require('./routes/sender-profiles');
const providersRouter = require('./routes/providers');
const credentialsRouter = require('./routes/credentials');
const opsRouter = require('./routes/ops');
const { createHealthRouter } = require('./routes/health');
const { requirePermission } = require('./middleware/permission');
const executionLogsRouter = require('./routes/execution-logs');
const dlqRouter = require('./routes/dlq');
const portalProfilesRouter = require('./routes/portal-profiles');
const connectionProfilesRouter = require('./routes/connection-profiles');
const gatewaySecretsRouter = require('./routes/gateway-secrets');
const workspacePreferencesRouter = require('./routes/workspace-preferences');
const savedViewsRouter = require('./routes/saved-views');
const searchRouter = require('./routes/search');
const setupRouter = require('./routes/setup');
const { createRealtimeRouter } = require('./services/realtime');
const healthMonitor = require('./services/health-monitor');
const { initializeCommunicationAdapters } = require('./services/communication/bootstrap');
const { assertSecretKeyHealth } = require('./services/gateway-secrets');
const { MemoryMonitor } = require('./services/memory-monitor');
const processLifecycle = require('./services/process-lifecycle');

let server = null;
// Grace period for a natural exit after the drain before it is forced.
const FORCED_EXIT_AFTER_DRAIN_MS = 10000;
const WORKERS_STOP_MS = 35000;
let memoryMonitor = null;
let backupScheduler = null;
let stopDeliveryWorker = async () => {};
let stopSchedulerWorker = () => {};
let stopFailureEmailReportScheduler = () => {};
let stopAlertChecks = async () => {};
let stopDashboardAnalyticsRollupWorker = () => {};
let stopRecoveryJobsWorker = () => {};
let dailyCleanupTimer = null;
let stageJobWorker = null;
let logsStore = null;
let stopRealtimePublisher = async () => {};
let stopComputedViewChanges = () => {};
let dashboardRollupRefreshTimer = null;

let shutdownState = {
  draining: false,
  reason: null,
  startedAt: null,
};

function captureRawJsonBody(req, _res, buf, encoding) {
  if (!buf) return;
  req.rawBody = buf.length > 0 ? buf.toString(encoding || 'utf8') : '';
}

const healthRouter = createHealthRouter({
  apiPrefix: config.api.basePrefix,
  authMiddleware: auth,
  deliveryPermission: requirePermission('system:health'),
  async getDependencies() {
    if (shutdownState.draining) {
      return { status: 'draining', statusCode: 503, timestamp: new Date().toISOString(), reason: shutdownState.reason, startedAt: shutdownState.startedAt };
    }
    const { checkWorkers } = require('./worker-heartbeat');
    const workers = checkWorkers();
    const activeLogsStore = logsStore || require('./log-store').getLogsStore();
    const [mongoConnected, queue] = await Promise.all([
      withTimeoutFallback(mongodb.ping(), 3000, false),
      activeLogsStore.status().catch(() => ({ lagSeconds: null, unavailable: true })),
    ]);
    const clickhouseEnabled = Boolean(config.logs?.clickhouse?.enabled || String(config.logs?.store || '').toLowerCase() === 'clickhouse');
    let clickhouseAvailable = true;
    if (clickhouseEnabled) {
      try { clickhouseAvailable = Boolean(activeLogsStore._client && await activeLogsStore._client.ping()); }
      catch (_error) { clickhouseAvailable = false; }
    }
    let diskUsagePercent = null;
    try {
      const filesystem = await fs.statfs('/');
      if (filesystem.blocks > 0) diskUsagePercent = ((filesystem.blocks - filesystem.bfree) / filesystem.blocks) * 100;
    } catch (_error) { /* Disk usage is informational when the runtime cannot inspect it. */ }
    const stageRunner = require('./stages/runtime').getStageRuntime();
    const result = dependencyHealth({
      mongoConnected,
      clickhouseEnabled,
      clickhouseAvailable,
      stageRunnerEnabled: config.stages?.disabled !== true && !config.sending.paused, // not started while paused
      stageRunnerReady: Boolean(stageRunner.ready),
      workers,
      queueLagSeconds: null,
      logCopyLagSeconds: queue.lagSeconds,
      diskUsagePercent,
    });
    const mysql = describeMysqlHealth({ configured: db.isConfigured(), available: data.isMysqlAvailable() });
    return {
      ...result,
      workers,
      workerSummary: result.checks.workers,
      mysql: mysql.report,
      logShipper: queue,
      logsStore: { kind: activeLogsStore.kind },
      checks: { ...result.checks, realtime: { mode: require('./services/realtime').mode } },
      metrics: { system: { ...healthMonitor.getMemoryStats(), uptime: healthMonitor.getUptimeStats() } },
    };
  },
  async getDelivery(orgId) {
    return healthMonitor.getSystemHealth(orgId);
  },
});


async function closeHttpServer() {
  if (!server) return;

  await new Promise((resolve) => {
    try {
      server.close(() => resolve());
      setTimeout(resolve, 5000);
    } catch (_error) {
      resolve();
    }
  });
}

async function initiateGracefulDrain(reason, error = null, options = {}) {
  if (shutdownState.draining) {
    return;
  }

  shutdownState = {
    draining: true,
    reason,
    startedAt: new Date().toISOString(),
  };

  const severity = error ? 'error' : 'warn';
  log(severity, 'Initiating graceful drain', {
    reason,
    error: error?.message || null,
  });

  await processLifecycle
    .markProcessDraining(reason, error, {
      pid: process.pid,
      allowNaturalExit: true,
    })
    .catch((markerError) => {
      log('error', 'Failed to write draining process marker', { error: markerError.message, reason });
    });

  if (memoryMonitor) {
    memoryMonitor.stop();
  }

  if (dailyCleanupTimer) {
    clearTimeout(dailyCleanupTimer);
    dailyCleanupTimer = null;
  }

  dailyReportsScheduler.stop();

  // Work in progress gets this long to finish. The steps after it are bounded too, so the whole
  // drain ends within the 60 s stop_grace_period in the compose files: 35 + 3 + 8 + 10 (forced exit).
  const stopping = Promise.allSettled([
    Promise.resolve().then(() => stopAlertChecks()),
    Promise.resolve().then(() => stopDeliveryWorker()),
    Promise.resolve().then(() => stopSchedulerWorker()),
    Promise.resolve().then(() => stopPendingDeliveriesWorker()),
    Promise.resolve().then(() => stopDLQWorker()),
    Promise.resolve().then(() => stopFollowUpWorker()),
    Promise.resolve().then(() => backupScheduler && backupScheduler.stop()),
    Promise.resolve().then(() => stageJobWorker && stageJobWorker.stop()),
    Promise.resolve().then(() => stopStageRuntime()),
    Promise.resolve().then(() => stopDashboardAnalyticsRollupWorker()),
    Promise.resolve().then(() => stopComputedViewChanges()),
    Promise.resolve().then(() => stopRecoveryJobsWorker()),
    Promise.resolve().then(() => holdReleaseJobs.stop()),
    Promise.resolve().then(() => getScheduledJobWorker().stop()),
    Promise.resolve().then(() => stopFailureEmailReportScheduler()),
    Promise.resolve().then(() => stopRealtimePublisher()),
    Promise.resolve().then(() => closeHttpServer()),
  ]);
  if ((await withTimeoutFallback(stopping, WORKERS_STOP_MS, null)) === null) {
    log('warn', 'Some work was still running when the shutdown time ran out');
  }
  // Only now: jobs and deliveries that were finishing may still have needed MySQL and MongoDB.
  await withTimeoutFallback(Promise.resolve().then(() => db.closePool?.()), 3000, null);
  await withTimeoutFallback(stopLogStoreBeforeMongo(logsStore, mongodb), 8000, null);

  await processLifecycle
    .markProcessStopped(reason, error, {
      pid: process.pid,
      naturalExitExpected: true,
    })
    .catch((markerError) => {
      log('error', 'Failed to write stopped process marker', { error: markerError.message, reason });
    });

  closeLogStreams();

  if (options.exitCode !== undefined) {
    process.exitCode = options.exitCode;
  }

  armForcedExit({ afterMs: FORCED_EXIT_AFTER_DRAIN_MS, exitCode: process.exitCode ?? 0 });
}

async function bootstrap() {
  config.validateProductionSecrets(process.env);
  const lifecycleInfo = await processLifecycle.markProcessStart({
    status: 'starting',
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  if (lifecycleInfo.crashMarker) {
    log('error', 'Detected previous abrupt process stop', {
      markerPath: lifecycleInfo.crashMarker.markerPath,
      previousPid: lifecycleInfo.crashMarker.previousState?.pid || null,
      previousStatus: lifecycleInfo.crashMarker.previousState?.status || null,
      previousStartedAt: lifecycleInfo.crashMarker.previousState?.startedAt || null,
      detectedAt: lifecycleInfo.crashMarker.detectedAt,
    });
  }

  await data.initDataLayer();
  await require('./services/instance-settings').initialize(mongodb.getDb());
  // The Sending screen's choice (saved in the database) wins over SENDING_PAUSED, which is only the default.
  if (config.sending.paused) log('warn', 'Sending is paused on this instance: no deliveries, jobs, polling or emails will run');

  // Nightly backups follow the Backups screen; they run even while sending is paused (they send nothing).
  const resolveInstanceOrg = async () => {
    const values = await require('./services/instance-settings').getEffectiveValues(mongodb.getDb());
    return resolveInstanceAlertOrg({ db: mongodb.getDb(), setting: values.instanceAlertOrgId });
  };
  const backupAlerter = createBackupAlerter({ getDb: () => mongodb.getDb(), raise: raiseAlert, resolveOrg: resolveInstanceOrg });
  backupScheduler = createBackupScheduler({ getDb: () => mongodb.getDb(), onFinished: (result, trigger) => backupAlerter.notify(result, trigger) });
  backupScheduler.arm().catch((error) => log('warn', 'Could not schedule backups', { error: error.message }));
  // Active script jobs need their npm packages on disk; install any that are missing (new server, rebuilt container).
  if (config.security.allowNodeProcessJobs) {
    prepareActiveJobDependencies(mongodb.getDb(), {
      trigger: require('./routes/scheduled-jobs').triggerDependencyInstall,
      isReady: require('./services/node-script-runner').dependenciesReady,
    })
      .then((result) => result.installing && log('info', 'Installing missing script job packages', result))
      .catch((error) => log('warn', 'Could not check script job packages', { error: error.message }));
  }

  // Only emits the one-time bootstrap code while the database has no accounts.
  // The code is held as a hash by the setup route and is never logged again.
  await setupRouter.logSetupCodeIfNeeded();

  logsStore = require('./log-store').initLogsStore();
  if (logsStore.shipperEnabled && config.logs.clickhouse.shipperEnabled !== false) {
    logsStore.startShipper().catch((error) => log('warn', 'ClickHouse log shipper failed to start', { error: error.message }));
    // Logs written before the copy was on are copied once, in the background (never blocks start-up).
    require('./log-store/initial-backfill')
      .runInitialBackfillOnce({ db: mongodb.getDb(), backfill: require('../scripts/clickhouse-backfill').backfill, log })
      .catch((error) => log('warn', 'ClickHouse initial copy could not start', { error: error.message }));
  }

  // Initialize communication adapters (email, SMS, WhatsApp, etc.)
  initializeCommunicationAdapters();

  // Initialize audit log indexes
  const { ensureAuditIndexes } = require('./services/audit-logger');
  ensureAuditIndexes();

  // Initialize user activity indexes
  const { ensureActivityIndexes } = require('./services/user-activity-tracker');
  ensureActivityIndexes();

  // Apply runtime system config from MongoDB, overriding config.json defaults in-place
  const { applyRuntimeConfig } = require('./data/system-config');
  await applyRuntimeConfig();

  // A fresh database has no UI config; create the default so the console works out of the box.
  await require('./data/ui-config')
    .ensureDefaultUiConfig()
    .then((created) => created && log('info', 'Created default UI configuration'))
    .catch((err) => log('warn', 'Failed to ensure default UI configuration', { error: err.message }));

  // Core collection indexes (delivery, logs, audits, scheduled jobs — 21 collections).
  // This was previously only reachable via src/scripts/ensure-mongodb-indexes.js, so
  // dropping a collection left hinted queries failing until someone ran that script by
  // hand; a restart did not help. It is idempotent, so running it every boot is safe.
  // Large production datasets can make index builds take minutes; don't block
  // HTTP startup on that maintenance work.
  mongodb.ensureIndexes().catch((err) => {
    log('warn', 'Failed to ensure core MongoDB indexes', { error: err.message });
  });

  // Initialize portal access profile indexes
  const portalProfileData = require('./data/portal-access-profiles');
  await portalProfileData.ensureIndexes().catch((err) => {
    log('warn', 'Failed to ensure portal_access_profiles indexes', { error: err.message });
  });
  const providerData = require('./data/providers');
  await providerData.ensureIndexes().catch((err) => {
    log('warn', 'Failed to ensure integration_providers indexes', { error: err.message });
  });
  const senderProfileData = require('./data/sender-profiles');
  await senderProfileData.ensureIndexes().catch((err) => {
    log('warn', 'Failed to ensure communication_sender_profiles indexes', { error: err.message });
  });
  // event_audit indexes are created with the others in mongodb.ensureIndexes.
  const credentialData = require('./data/credentials');
  await credentialData.ensureIndexes().catch((err) => {
    log('warn', 'Failed to ensure credential_placeholders indexes', { error: err.message });
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.server?.trustProxy ?? false);
  app.use(config.securityHeadersMiddleware);
  app.use(
    cors({
      origin: (origin, callback) => callback(null, config.isCorsOriginAllowed(origin, config.corsAllowedOrigins) ? origin : false),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'X-API-Key',
        'Authorization',
        'X-Integration-Signature',
        'X-Integration-Timestamp',
        'X-Integration-ID',
      ],
      exposedHeaders: ['X-Request-Id', 'X-Total-Count'],
    })
  );
  app.use(express.json({ limit: config.http.jsonBodyLimitMb * 1024 * 1024, verify: captureRawJsonBody }));
  app.use(requestIdMiddleware); // Add request ID first for tracking
  app.use(requestContextMiddleware); // Lets the data layer see who is making a change
  app.use(requestLogger);
  app.use(require('./utils/request-actor').rememberRequest);
  app.use(rateLimit); // Rate limiting before auth
  app.use(require('./middleware/search-length-cap'));

  // Public inbound runtime endpoint. Uses per-integration inbound auth inside the runtime handler.
  app.use(`${config.api.basePrefix}/public/integrations`, inboundRuntimePublicRouter);

  // Auth routes (no API key required)
  app.use(`${config.api.basePrefix}/setup`, setupRouter.createSetupRouter());
  // Post-restart check: only from the machine itself (no proxy headers), so a
  // deploy script or an operator inside the container can run it with no login.
  app.get(`${config.api.basePrefix}/internal/post-restart-gate`, async (req, res) => {
    const remote = String(req.socket?.remoteAddress || '').toLowerCase();
    const proxied = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded || req.headers['x-forwarded-host'];
    if (proxied || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const observeSeconds = Math.min(600, Math.max(0, Number(req.query.observeSeconds ?? 60) || 0));
    const result = await require('./services/post-restart-gate').runPostRestartGate({ observeMs: observeSeconds * 1000 });
    return res.status(result.ok ? 200 : 503).json(result);
  });
  app.use(`${config.api.basePrefix}/auth/demo-login`, demoLoginRouter);
  app.use(`${config.api.basePrefix}/auth`, authRouter);
  app.use(`${config.api.basePrefix}/realtime`, createRealtimeRouter());
  app.use(`${config.api.basePrefix}/users`, usersRouter); // User management (auth required inside routes)
  // IMPORTANT: Mount more specific routes BEFORE general routes
  app.use(`${config.api.basePrefix}/admin/audit`, auth, auditRouter);
  app.use(`${config.api.basePrefix}/admin/roles`, auth, rolesRouter);
  app.use(`${config.api.basePrefix}/admin/instance-settings`, auth, instanceSettingsRouter);
  app.use(`${config.api.basePrefix}/admin/backups`, auth, createBackupsRouter({ getScheduler: () => backupScheduler }));
  app.use(`${config.api.basePrefix}/admin/updates`, auth, createUpdatesRouter({ client: createUpdaterClient() }));
  app.use(
    `${config.api.basePrefix}/admin/health-check`,
    auth,
    createHealthCheckRouter({
      runner: createCheckRunner({ getDb: () => mongodb.getDb(), runGate: (options) => require('./services/post-restart-gate').runPostRestartGate(options) }),
    })
  );
  app.use(`${config.api.basePrefix}/admin/components`, auth, componentsOpsRouter);
  app.use(`${config.api.basePrefix}/api-keys`, auth, apiKeysRouter);
  app.use(`${config.api.basePrefix}/mcp-server`, auth, mcpServerRouter);
  app.use(`${config.api.basePrefix}/admin`, auth, adminRouter);

  // Liveness and dependency readiness remain separate from customer delivery outcomes.
  app.get('/', (req, res) => {
    res.json({ status: 'ok', service: 'integration-gateway' });
  });
  app.use(healthRouter);

  app.use(`${config.api.basePrefix}/outbound-integrations`, auth, outboundIntegrationsRouter);
  app.use('/demo-target', require('./routes/demo-target'));
  app.use(`${config.api.basePrefix}/examples`, auth, require('./routes/examples'));
  app.use(`${config.api.basePrefix}/inbound-integrations`, auth, inboundIntegrationsRouter);
  app.use(`${config.api.basePrefix}/integrations`, auth, inboundIntegrationsRouter); // Runtime proxy endpoint
  app.use(`${config.api.basePrefix}/logs/export`, auth, refuseBodyExport);
  app.use(`${config.api.basePrefix}/logs`, auth, hideDeliveryBodies, logsRouter);
  app.use(`${config.api.basePrefix}/operations`, auth, require('./routes/operations'));
  // Only what the steps did: testing a step has to show its editor the result.
  app.use([`${config.api.basePrefix}/stages/deliveries`, `${config.api.basePrefix}/stages/runs`], auth, hideDeliveryBodies);
  app.use(`${config.api.basePrefix}/stages`, auth, stagesRouter);
  app.use(`${config.api.basePrefix}/system-status`, auth, systemStatusRouter);
  app.use(`${config.api.basePrefix}/events`, auth, hideDeliveryBodies, eventsRouter);
  app.use(`${config.api.basePrefix}/event-sources`, auth, eventSourcesRouter);
  app.use(`${config.api.basePrefix}/system-logs`, auth, systemLogsRouter);
  app.use(`${config.api.basePrefix}/client-errors`, auth, clientErrorsRouter);
  app.use(`${config.api.basePrefix}/dashboard`, auth, hideDeliveryBodies, dashboardRouter);
  app.use(`${config.api.basePrefix}/tenant`, auth, tenantRouter);
  app.use(`${config.api.basePrefix}/analytics`, auth, hideDeliveryBodies, analyticsRouter);
  app.use(`${config.api.basePrefix}/templates`, auth, templatesRouter);
  app.use(`${config.api.basePrefix}/bulk`, auth, bulkRouter);
  app.use(`${config.api.basePrefix}/import-export`, auth, importExportRouter);
  app.use(`${config.api.basePrefix}/versions`, auth, versionsRouter);
  app.use(`${config.api.basePrefix}/integration-history`, auth, integrationHistoryRouter);
  app.use(`${config.api.basePrefix}/alert-channels`, auth, alertChannelsRouter);
  app.use(`${config.api.basePrefix}/field-schemas`, auth, fieldSchemasRouter);
  app.use(`${config.api.basePrefix}/config`, auth, configRouter);
  app.use(`${config.api.basePrefix}/scheduled-integrations/export`, auth, refuseBodyExport);
  app.use(`${config.api.basePrefix}/scheduled-integrations`, auth, hideDeliveryBodies, scheduledIntegrationsRouter);
  // Only the runs: a job's own settings use some of the same names.
  app.use(`${config.api.basePrefix}/scheduled-jobs/:id/logs`, auth, hideDeliveryBodies);
  app.use(`${config.api.basePrefix}/scheduled-jobs`, auth, scheduledJobsRouter);
  app.use(`${config.api.basePrefix}/alert-center`, auth, alertCenterRouter);
  app.use(`${config.api.basePrefix}/lookups`, auth, lookupsRouter);
  app.use(`${config.api.basePrefix}/sender-profiles`, auth, senderProfilesRouter);
  app.use(`${config.api.basePrefix}/providers`, auth, providersRouter);
  app.use(`${config.api.basePrefix}/credentials`, auth, credentialsRouter);
  app.use(`${config.api.basePrefix}/ops`, auth, hideDeliveryBodies, opsRouter);
  app.use(`${config.api.basePrefix}/daily-reports`, auth, dailyReportsRouter);
  app.use(`${config.api.basePrefix}/execution-logs`, auth, hideDeliveryBodies, executionLogsRouter);
  app.use(`${config.api.basePrefix}/dlq`, auth, hideDeliveryBodies, dlqRouter);
  // Portal Access Profile management (auth inside routes, supports SUPER_ADMIN / ADMIN / ORG_ADMIN)
  app.use(`${config.api.basePrefix}/portal-profiles`, portalProfilesRouter);
  app.use(`${config.api.basePrefix}/connection-profiles`, auth, connectionProfilesRouter);
  app.use(`${config.api.basePrefix}/gateway-secrets`, auth, gatewaySecretsRouter);
  app.use(`${config.api.basePrefix}/workspace-preferences`, auth, workspacePreferencesRouter);
  app.use(`${config.api.basePrefix}/saved-views`, auth, savedViewsRouter);
  app.use(`${config.api.basePrefix}/search`, auth, searchRouter);

  // Internal routes — no auth, localhost-only use by transform scripts
  // Callable only from this machine: it answers questions about patient
  // records and has no authentication of its own.
  app.use('/internal', require('./middleware/local-only'), internalRouter);

  app.use((req, res) => {
    log('warn', 'Route not found', { path: req.path });
    res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
  });

  app.use(errorHandler);

  // Surface a dangerous secret-key configuration at boot. The failure mode
  // otherwise stays invisible until a Mongo credential change makes every
  // stored secret undecryptable, with no way back.
  assertSecretKeyHealth();
  if (config.security?.apiKey && !config.security?.apiKeyOrgIds) {
    log(
      'warn',
      'The shared API_KEY can act for every organization. Set API_KEY_ORG_IDS to the orgs that use it, or give each caller its own integration key.',
      {
        remediation: 'API_KEY_ORG_IDS=33,84 (comma-separated org ids)',
      }
    );
  }

  server = app.listen(config.port, async () => {
    log('info', `Integration Gateway API listening on port ${config.port}`);

    // Initialize memory monitor for production stability
    memoryMonitor = new MemoryMonitor({
      heapThresholdMB: config.memory?.heapThresholdMB || undefined, // Auto-detect if not configured
      gracefulShutdown: config.memory?.gracefulShutdown !== false, // Default true
    });
    memoryMonitor.start();
    startEventLoopWatchdog();

    // Log initial memory stats
    log('info', 'Memory monitor initialized', memoryMonitor.getMemoryReport());
    await processLifecycle
      .markProcessRunning({
        port: config.port,
        pid: process.pid,
        memoryGracefulShutdownEnabled: config.memory?.gracefulShutdown !== false,
      })
      .catch((markerError) => {
        log('error', 'Failed to write running process marker', { error: markerError.message });
      });
    const publisher = require('./services/realtime-change-publisher').realtimeChangePublisher;
    publisher.start();
    stopRealtimePublisher = () => publisher.stop();
  });

  // Paused instances keep data/read paths and monitoring alive without claiming work.
  if (config.sending.paused) {
    getScheduledJobWorker().noteSendingPaused().catch((error) => log('warn', 'Could not note that scheduled jobs are paused', { error: error.message }));
    // Mark every worker as paused (not failed) so health and System status read correctly.
    require('./worker-heartbeat').pauseAllWorkers(['deliveryWorker', 'schedulerWorker', 'pendingDeliveriesWorker', 'scheduledJobWorker', 'dlqWorker']);
    emailService.initialize();
    stopDashboardAnalyticsRollupWorker = startDashboardAnalyticsRollupWorker({ mongodb, config, logger: log });
    scheduleDailyCleanup();
    return;
  }

  // Prove stage isolation before any stage may run; stages stay off if it fails.
  startStageRuntime(config.stages)
    .then((stageRuntime) => {
      const level = stageRuntime.ready && stageRuntime.isolated ? 'info' : 'warn';
      log(level, `Stage runtime ${stageRuntime.ready ? 'ready' : 'not available'}`, {
        mode: stageRuntime.mode,
        isolated: stageRuntime.isolated,
        checks: stageRuntime.checks,
        problems: stageRuntime.problems,
      });
    })
    .catch((error) => log('error', 'Stage runtime failed to start', { error: error.message }));

  // Deferred stages (after delivery, on failure) and the repair of left-behind outbox work.
  stageJobWorker = createStageJobWorker({
    concurrency: config.stages.poolSize,
    onDeadLetter: createDeadLetterAlerter({ raise: raiseAlert, log }),
  });
  stageJobWorker.start();
  recoveryJobs.start();
  holdReleaseJobs.start();
  stopRecoveryJobsWorker = () => recoveryJobs.stop();

  stopDeliveryWorker = await startDeliveryWorker();
  stopSchedulerWorker = startSchedulerWorker(); // Start scheduler for delayed/recurring integrations
  startDLQWorker(); // Start DLQ worker for automatic retries
  startFollowUpWorker(); // Check what became of accepted sends (integrations with a follow-up script)
  stopFailureEmailReportScheduler = startFailureEmailReportScheduler(); // Periodic failure report emails

  startPendingDeliveriesWorker(); // Start worker for INBOUND COMMUNICATION jobs

  // Start scheduled job worker for cron-based batch integrations
  const scheduledJobWorker = getScheduledJobWorker();
  await scheduledJobWorker.start();

  // Materialize dashboard analytics outside the request path. The analytics
  // routes retain a raw aggregation fallback until each org has full coverage.
  stopDashboardAnalyticsRollupWorker = startDashboardAnalyticsRollupWorker({
    mongodb,
    config,
    logger: log,
  });

  const { realtimeChangePublisher: publisher } = require('./services/realtime-change-publisher');
  const unsubscribeComputedViews = publisher.onChange(({ collection }) => {
    if (collection === 'execution_logs' && stopDashboardAnalyticsRollupWorker.refresh) {
      if (dashboardRollupRefreshTimer) clearTimeout(dashboardRollupRefreshTimer);
      dashboardRollupRefreshTimer = setTimeout(() => {
        dashboardRollupRefreshTimer = null;
        void stopDashboardAnalyticsRollupWorker.refresh();
      }, 500);
      dashboardRollupRefreshTimer.unref?.();
    }
  });
  stopComputedViewChanges = () => {
    unsubscribeComputedViews();
    if (dashboardRollupRefreshTimer) clearTimeout(dashboardRollupRefreshTimer);
    dashboardRollupRefreshTimer = null;
  };

  // Failing integrations, dead-letter backlog, unfinished events and stopped workers raise alerts.
  stopAlertChecks = startAlertChecks({
    data,
    countBacklogByOrg: () => require('./data/dlq').countDlqBacklogByOrg(),
    getDb: () => mongodb.getDbSafe(),
    raise: raiseAlert,
    sendAlertEmail,
    resolveOrg: resolveInstanceOrg,
    getWorkers: () => require('./worker-heartbeat').getWorkersStatus(),
    isPaused: () => Boolean(config.sending.paused) || shutdownState.draining,
    log,
  });

  // Docker restarts a process that exits, not one that hangs: exit when work has stopped finishing.
  const restartStuckProcess = async (stuck) => {
    const reason = `Work did not finish for over 20 minutes (${stuck.join(', ')}). The gateway is restarting itself.`;
    log('error', reason);
    const orgId = await resolveInstanceOrg().catch(() => null);
    // Told first, while the process can still send; never waits longer than this.
    if (orgId) {
      await withTimeoutFallback(raiseAlert(orgId, { type: 'WORKER_DOWN', subject: 'The gateway restarted itself', errorMessage: reason }), 15000, null);
    }
    await initiateGracefulDrain('stuck-work', new Error(reason), { exitCode: 1 });
  };
  startSelfRestart({
    getSources: () => require('./processor/delivery-worker-manager').getDeliveryWorkerManager().getPollsInProgress(),
    isPaused: () => Boolean(config.sending.paused) || shutdownState.draining,
    onStuck: restartStuckProcess,
  });

  // Initialize email service for daily reports
  emailService.initialize();

  // Start daily reports scheduler (11:59 PM by default)
  dailyReportsScheduler.start();

  // Schedule daily cleanup at 2 AM
  scheduleDailyCleanup();
}

function scheduleDailyCleanup() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(2, 0, 0, 0); // 2:00 AM

  const msUntil2AM = tomorrow.getTime() - now.getTime();

  dailyCleanupTimer = setTimeout(() => {
    runDailyCleanup();
    // Schedule again for next day
    scheduleDailyCleanup();
  }, msUntil2AM);

  log('info', `Daily cleanup scheduled for ${tomorrow.toISOString()}`);
}

async function runDailyCleanup() {
  try {
    log('info', 'Starting daily data cleanup');
    await data.cleanupOldData();
    log('info', 'Daily data cleanup completed');
  } catch (err) {
    logError(err, { scope: 'dailyCleanup' });
  }
}

bootstrap().catch((err) => {
  logError(err, { scope: 'bootstrap' });
  processLifecycle.markProcessStopped('bootstrap_failed', err, { pid: process.pid }).finally(() => {
    process.exit(1);
  });
});

process.on('unhandledRejection', (reason) => {
  log('error', 'Unhandled promise rejection', { reason: describeRejection(reason) });
});

process.on('uncaughtException', (err) => {
  logError(err, { scope: 'uncaughtException' });
  initiateGracefulDrain('uncaughtException', err, { exitCode: 1 }).catch((drainError) => {
    logError(drainError, { scope: 'uncaughtExceptionDrain' });
    process.exitCode = 1;
  });
});

process.on('SIGTERM', () => {
  initiateGracefulDrain('SIGTERM', null, { exitCode: 0 }).catch((err) => {
    logError(err, { scope: 'sigtermDrain' });
  });
});

process.on('SIGINT', () => {
  initiateGracefulDrain('SIGINT', null, { exitCode: 0 }).catch((err) => {
    logError(err, { scope: 'sigintDrain' });
  });
});
