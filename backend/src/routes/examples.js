'use strict';

const express = require('express');
const asyncHandler = require('../utils/async-handler');
const catalog = require('../examples/catalog');
const demoTarget = require('../examples/demo-target');
const { requirePermission } = require('../middleware/permission');
const { logAudit } = require('../services/audit-logger');
const { assertSendingAllowed } = require('../services/sending-guard');

const router = express.Router();
// Sample execution is local demo traffic and its target is restricted to demo.invalid.
async function runInboundSample(example, integration, orgId, runKey) {
  assertSendingAllowed('example runtime request');
  // Run the normal public inbound runtime in an isolated in-process HTTP server.
  // Its only outbound destination is the fixed demo.invalid receiver.
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use((req, _res, next) => { req.id = runKey; next(); });
  app.use('/api/v1/public/integrations', require('./inbound-runtime-public'));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  try {
    const address = server.address();
    const target = `http://127.0.0.1:${address.port}/api/v1/public/integrations/${encodeURIComponent(integration.type)}?orgId=${encodeURIComponent(orgId)}`;
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-demo-run-key': runKey },
      body: JSON.stringify(example.sampleEvent.payload),
    });
    const logsDb = await require('../mongodb').getDbSafe();
    const log = await logsDb.collection('execution_logs').findOne({ orgId: Number(orgId), traceId: runKey });
    return { status: response.ok ? 'SUCCESS' : 'FAILED', logId: log?._id?.toString() || null };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const presentIntegration = (integration) => ({
  id: integration.id,
  name: integration.name,
  eventType: integration.eventType || integration.type,
  direction: integration.direction,
  isActive: integration.isActive,
});

router.get('/', (_req, res) => res.json({ examples: catalog.listExamples() }));

router.post('/:id/install', requirePermission('integration:create'), asyncHandler(async (req, res) => {
  if (require('../config').sending.paused) return res.status(503).json({ error: 'Sending is paused on this instance', code: 'SENDING_PAUSED' });
  const example = catalog.byId.get(req.params.id);
  if (!example) return res.status(404).json({ error: 'Example not found', code: 'NOT_FOUND' });
  if (!req.orgId) return res.status(400).json({ error: 'An organization is required', code: 'ORG_REQUIRED' });
  if (!demoTarget.isEnabled()) return res.status(503).json({ error: 'The demo target is disabled', code: 'DEMO_DISABLED' });

  const db = require('../mongodb');
  const integrations = require('../data/integrations');
  const rawDb = await db.getDbSafe();
  const collection = rawDb.collection('integration_configs');
  if (collection.createIndex) {
    // Only installed examples carry their settings. The sample organization's own integrations share one
    // galleryExampleId, so a rule on that field alone could never be built there.
    await collection.dropIndex?.('gallery_example_org_unique').catch(() => {});
    await collection.createIndex({ orgId: 1, galleryExampleId: 1 }, {
      unique: true,
      partialFilterExpression: { galleryExampleId: { $type: 'string' }, galleryExampleConfig: { $type: 'object' } },
      name: 'gallery_example_installed_unique',
    });
  }
  const found = await collection.findOne({ orgId: Number(req.orgId), galleryExampleId: example.id });
  if (found) {
    const existing = await integrations.getOrgIntegration(req.orgId, String(found._id));
    await logAudit({ action: 'example_installed', resourceType: 'integration', resourceId: existing?.id || String(found._id), user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id, existing: true } });
    return res.json({ integration: presentIntegration(existing), existing: true });
  }

  const endpoint = example.integration.endpoint;
  let integration;
  try {
    integration = await integrations.addIntegration(req.orgId, {
    name: `Example: ${example.title}`,
    type: example.sampleEvent.event_type,
    eventType: example.sampleEvent.event_type,
    direction: example.integration.direction || 'OUTBOUND',
    targetUrl: `http://demo.invalid/demo-target/${endpoint}`,
    httpMethod: example.integration.httpMethod || 'POST',
    scope: 'ENTITY_ONLY',
    orgUnitRid: Number(req.orgId),
    isActive: true,
    galleryExampleId: example.id,
    galleryExampleConfig: example.integration,
    ...(example.integration.direction === 'INBOUND' ? {
      inboundAuthType: 'NONE',
      inboundAuthConfig: {},
      contentType: 'application/json',
    } : {}),
    transformationMode: example.integration.transformationMode || 'NONE',
    transformation: example.integration.transformation || null,
    retryCount: example.integration.retryCount || 0,
    retryDelayMs: example.integration.retryDelayMs || 50,
    outgoingAuthType: example.integration.outgoingAuthType || 'NONE',
    outgoingAuthConfig: example.integration.outgoingAuthConfig || null,
    timeoutMs: 5000,
    stageBudgetMs: 3000,
    ...(example.integration.triggerType === 'SCHEDULED' ? {
      deliveryMode: 'RECURRING',
      schedulingConfig: {
        timezone: example.integration.timezone || 'UTC',
        script: "const next = new Date(); next.setUTCHours(9, 0, 0, 0); if (next <= new Date()) next.setUTCDate(next.getUTCDate() + 1); return next.getTime();",
      },
    } : {}),
    stages: example.integration.stages || [],
    actions: Array.isArray(example.integration.actions)
      ? example.integration.actions.map((action) => ({
          ...action,
          targetUrl: `http://demo.invalid/demo-target/${action.endpoint || 'echo'}`,
          httpMethod: 'POST',
          outgoingAuthType: 'NONE',
        }))
      : null,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const raced = await collection.findOne({ orgId: Number(req.orgId), galleryExampleId: example.id });
    if (!raced) throw error;
    const existing = await integrations.getOrgIntegration(req.orgId, String(raced._id));
    await logAudit({ action: 'example_installed', resourceType: 'integration', resourceId: existing?.id || String(raced._id), user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id, existing: true } });
    return res.json({ integration: presentIntegration(existing), existing: true });
  }
  await logAudit({ action: 'example_installed', resourceType: 'integration', resourceId: integration.id, user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id } });
  return res.status(201).json({ integration: presentIntegration(integration), existing: false });
}));

router.post('/:id/run', requirePermission('integration:test'), asyncHandler(async (req, res) => {
  const example = catalog.byId.get(req.params.id);
  if (!example) return res.status(404).json({ error: 'Example not found', code: 'NOT_FOUND' });
  if (!req.orgId) return res.status(400).json({ error: 'An organization is required', code: 'ORG_REQUIRED' });
  if (!demoTarget.isEnabled()) return res.status(503).json({ error: 'The demo target is disabled', code: 'DEMO_DISABLED' });

  const integrations = require('../data/integrations');
  const integration = req.body?.integrationId
    ? await integrations.getOrgIntegration(req.orgId, req.body.integrationId)
    : null;
  if (!integration || integration.galleryExampleId !== example.id) return res.status(404).json({ error: 'Installed example not found in this organization', code: 'NOT_FOUND' });
  if (req.body?.replayLogId) {
    const mongodb = require('../mongodb');
    const logsDb = await mongodb.getDbSafe();
    const objectId = mongodb.toObjectId(req.body.replayLogId);
    const integrationObjectId = mongodb.toObjectId(integration.id);
    const log = objectId && integrationObjectId
      ? await logsDb.collection('execution_logs').findOne({ _id: objectId, orgId: Number(req.orgId), integrationConfigId: integrationObjectId, status: 'FAILED' })
      : null;
    if (!log) return res.status(404).json({ error: 'Failed example delivery not found in this organization', code: 'NOT_FOUND' });
    const replay = await require('../processor/retry-handler').replayEvent(req.body.replayLogId, req.orgId, { forceDelivery: true, reason: 'Example gallery replay' });
    const replayUrl = replay.logId ? `/logs/${encodeURIComponent(replay.logId)}` : null;
    await logAudit({ action: 'example_replay', resourceType: 'integration', resourceId: integration.id, user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id, logId: replay.logId, status: replay.result } });
    return res.json({ logId: replay.logId, status: replay.result, traceUrl: replayUrl });
  }
  const { deliverToIntegration } = require('../processor/delivery-engine');
  const runKey = `${req.orgId}:${integration.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  if (example.integration.direction === 'INBOUND') {
    const result = await runInboundSample(example, integration, req.orgId, runKey);
    const traceUrl = result.logId ? `/logs/${encodeURIComponent(result.logId)}` : null;
    await logAudit({ action: 'example_run', resourceType: 'integration', resourceId: integration.id, user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id, logId: result.logId, status: result.status } });
    return res.json({ logId: result.logId, status: result.status, traceUrl });
  }
  const event = {
    id: runKey,
    eventId: runKey,
    event_type: example.sampleEvent.event_type,
    payload: example.sampleEvent.payload,
    orgId: Number(req.orgId),
    isTest: true,
    forceDelivery: true,
    demoRunKey: runKey,
  };
  const result = await deliverToIntegration(integration, event, false, 0, null, null, true, { forceDelivery: true, demoRunKey: runKey });
  const logId = result.logId || (result.logIds && result.logIds[0]) || null;
  await logAudit({ action: 'example_run', resourceType: 'integration', resourceId: integration.id, user: req.user, orgId: req.orgId, ipAddress: req.ip, userAgent: req.headers['user-agent'], metadata: { exampleId: example.id, logId, status: result.status } });
  return res.json({ logId, status: result.status, traceUrl: logId ? `/logs/${encodeURIComponent(logId)}` : null });
}));

module.exports = router;
