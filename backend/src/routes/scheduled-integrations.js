const express = require('express');
const data = require('../data');
const { log } = require('../logger');
const asyncHandler = require('../utils/async-handler');
const { executeSchedulingScript } = require('../services/scheduler');
const { auditScheduledIntegration } = require('../middleware/audit');
const mongodb = require('../mongodb');
const config = require('../config');
const { sendingPausedResponse } = require('../services/sending-guard');
const eligibility = require('../processor/replay-eligibility');
const { scheduledRetryEligibility, assertScheduledRetryAllowed } = require('../services/scheduled-retry-eligibility');

const router = express.Router();
require('./route-authorization').authorizeRouter(router, {
  GET: 'scheduled:view', POST: 'scheduled:create', PUT: 'scheduled:edit', PATCH: 'scheduled:edit', DELETE: 'scheduled:delete',
}, { permissionForPath(method, path, fallback) {
  if (method === 'POST' && (path.indexOf('run') !== -1 || path.indexOf('execute') !== -1)) return 'scheduled:execute';
  return fallback;
} });

const SCHEDULED_EXPORT_HEADERS = [
  'Schedule ID',
  'Scheduled For',
  'Integration Name',
  'Event Type',
  'Status',
  'Target URL',
  'HTTP Method',
  'Original Event ID',
  'Delivery Log ID',
  'Recurring Occurrence',
  'Error Message',
  'Created At',
  'Updated At',
];

const escapeCsvCell = (value) => {
  if (value == null) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  text = text.replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
  if (/^[\t ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[,"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const writeWithBackpressure = (res, chunk) =>
  new Promise((resolve, reject) => {
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      res.off('error', onError);
      res.off('drain', onDrain);
      res.off('close', onClose);
    };

    res.once('error', onError);
    res.once('close', onClose);
    if (res.write(chunk)) {
      cleanup();
      resolve(true);
      return;
    }
    res.once('drain', onDrain);
  });

const recurringOccurrenceLabel = (recurringConfig) => {
  if (!recurringConfig) return '';
  const occurrence = recurringConfig.occurrenceNumber;
  const max = recurringConfig.maxOccurrences;
  if (occurrence != null && max != null) return `${occurrence} of ${max}`;
  return occurrence != null ? String(occurrence) : '';
};

/**
 * GET /api/v1/scheduled-integrations/export
 * Streams all historical rows matching the requested filters; it never exports
 * only the operational page currently held in the browser.
 */
router.get(
  '/export',
  asyncHandler(async (req, res) => {
    const filters = {
      status: req.query.status,
      integrationConfigId: req.query.integrationConfigId,
      eventType: req.query.eventType,
    };
    let aborted = false;
    const markAborted = () => {
      aborted = true;
    };
    req.on('close', markAborted);
    req.on('aborted', markAborted);

    const filename = `scheduled-deliveries-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Transfer-Encoding', 'chunked');
    const headerWritten = await writeWithBackpressure(res, `${SCHEDULED_EXPORT_HEADERS.map(escapeCsvCell).join(',')}\r\n`);
    if (!headerWritten) return;

    let exported = 0;
    await data.streamScheduledIntegrationsForExport(
      req.orgId,
      filters,
      async (scheduledIntegration) => {
        if (aborted) return;
        const row = [
          scheduledIntegration.id,
          scheduledIntegration.scheduledFor,
          scheduledIntegration.integrationName,
          scheduledIntegration.eventType,
          scheduledIntegration.status,
          scheduledIntegration.targetUrl,
          scheduledIntegration.httpMethod,
          scheduledIntegration.originalEventId,
          scheduledIntegration.deliveryLogId,
          recurringOccurrenceLabel(scheduledIntegration.recurringConfig),
          scheduledIntegration.errorMessage,
          scheduledIntegration.createdAt,
          scheduledIntegration.updatedAt,
        ];
        const rowWritten = await writeWithBackpressure(res, `${row.map(escapeCsvCell).join(',')}\r\n`);
        if (!rowWritten) {
          aborted = true;
          return;
        }
        exported += 1;
      },
      { shouldStop: () => aborted }
    );

    if (!aborted) {
      res.end();
      log('info', 'Scheduled deliveries exported', { orgId: req.orgId, exported, filters });
    }
  })
);

/**
 * GET /api/v1/scheduled-integrations
 * Lists active rows at any age and terminal rows from the last 2 days by default.
 * terminalWindowDays expands or contracts the terminal history window.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filters = {
      status: req.query.status, // PENDING | OVERDUE | PROCESSING | SENT | FAILED | CANCELLED
      integrationConfigId: req.query.integrationConfigId,
      eventType: req.query.eventType,
      terminalWindowDays: req.query.terminalWindowDays,
      limit: parseInt(req.query.limit, 10) || 500,
    };

    const scheduledIntegrations = await data.listScheduledIntegrations(req.orgId, filters);

    log('info', 'Listed scheduled integrations', {
      orgId: req.orgId,
      count: scheduledIntegrations.length,
      filters,
    });

    res.json({ scheduledIntegrations });
  })
);

/**
 * GET /api/v1/scheduled-integrations/stats
 * Get status counts for stats cards using the same active/terminal history window.
 */
router.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const filters = {
      integrationConfigId: req.query.integrationConfigId,
      eventType: req.query.eventType,
      terminalWindowDays: req.query.terminalWindowDays,
    };

    const stats = await data.getScheduledIntegrationsStats(req.orgId, filters);

    res.json({ stats });
  })
);

/**
 * POST /api/v1/scheduled-integrations/validate
 * Validate a scheduling script without saving
 */
router.post(
  '/validate',
  asyncHandler(async (req, res) => {
    const { script, deliveryMode, timezone = 'UTC', eventType } = req.body;

    if (!script) {
      return res.status(400).json({
        success: false,
        error: 'Script is required',
        code: 'VALIDATION_ERROR',
      });
    }

    if (!deliveryMode || !['DELAYED', 'RECURRING'].includes(deliveryMode)) {
      return res.status(400).json({
        success: false,
        error: 'deliveryMode must be DELAYED or RECURRING',
        code: 'VALIDATION_ERROR',
      });
    }

    // Get event-specific sample payload if eventType is provided
    let mockEvent = null;
    if (eventType) {
      const eventTypeSample = await data.getEventTypeSamplePayload(eventType);
      if (eventTypeSample) {
        mockEvent = {
          ...eventTypeSample,
          sample: true,
          testMode: true,
          timestamp: eventTypeSample.timestamp || new Date().toISOString(),
          createdAt: eventTypeSample.createdAt || new Date().toISOString(),
        };
        log('info', 'Using event-specific sample payload for validation', { eventType });
      }
    }

    // Fallback to generic appointment-based sample if no event-specific sample found
    if (!mockEvent) {
      const futureApptTime = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000); // 3 days from now
      mockEvent = {
        sample: true,
        testMode: true,
        timestamp: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        arrivedAt: new Date().toISOString(),
        // Generic appointment data (for templates when event type is unknown)
        appt: {
          apptDate: futureApptTime.toISOString().split('T')[0],
          fromDate: futureApptTime.toISOString().split('T')[0],
          apptTime: '14:00:00',
          fromTime: '14:00:00',
          patientName: 'Test Patient',
          reasonForVisit: 'new consult',
        },
        patient: {
          fullName: 'Test Patient',
          phone: '9876543210',
          uhid: 'TEST_UHID_001',
        },
        appointmentDateTime: futureApptTime.toISOString(),
        patientRid: 12345,
        eventType: 'TEST_EVENT',
        patientName: 'Test Patient',
      };
      log('debug', 'Using generic appointment sample payload for validation', { eventType });
    }

    try {
      const result = await executeSchedulingScript(script, mockEvent, { timezone });

      // Validate result based on delivery mode
      if (deliveryMode === 'DELAYED') {
        if (typeof result !== 'number') {
          return res.status(400).json({
            success: false,
            error: `DELAYED mode must return a number (timestamp). Got: ${typeof result}`,
            code: 'VALIDATION_ERROR',
          });
        }
        const isOverdue = result <= Date.now();

        log('info', 'Scheduling script validated (DELAYED)', {
          orgId: req.orgId,
          scheduledFor: new Date(result).toISOString(),
          isOverdue,
        });

        return res.json({
          success: true,
          message: isOverdue
            ? `Valid DELAYED script. Sample calculation shows scheduled time in the past (would be marked OVERDUE): ${new Date(result).toISOString()}`
            : `Valid DELAYED script. Sample calculation schedules for: ${new Date(result).toISOString()} (actual time depends on real event data)`,
          result: {
            type: 'DELAYED',
            scheduledFor: new Date(result).toISOString(),
            timestamp: result,
            isOverdue,
          },
        });
      }

      if (deliveryMode === 'RECURRING') {
        if (typeof result !== 'object' || result === null) {
          return res.status(400).json({
            success: false,
            error: `RECURRING mode must return an object. Got: ${typeof result}`,
            code: 'VALIDATION_ERROR',
          });
        }
        if (!result.firstOccurrence || typeof result.firstOccurrence !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'RECURRING config missing valid firstOccurrence (number)',
            code: 'VALIDATION_ERROR',
          });
        }
        if (!result.intervalMs || typeof result.intervalMs !== 'number' || result.intervalMs < 60000) {
          return res.status(400).json({
            success: false,
            error: 'RECURRING config missing valid intervalMs (number >= 60000)',
            code: 'VALIDATION_ERROR',
          });
        }
        if (!result.maxOccurrences && !result.endDate) {
          return res.status(400).json({
            success: false,
            error: 'RECURRING config must have either maxOccurrences or endDate',
            code: 'VALIDATION_ERROR',
          });
        }
        if (result.maxOccurrences && (result.maxOccurrences < 2 || result.maxOccurrences > 365)) {
          return res.status(400).json({
            success: false,
            error: 'RECURRING maxOccurrences must be between 2-365',
            code: 'VALIDATION_ERROR',
          });
        }

        log('info', 'Scheduling script validated (RECURRING)', {
          orgId: req.orgId,
          firstOccurrence: new Date(result.firstOccurrence).toISOString(),
          intervalMs: result.intervalMs,
          maxOccurrences: result.maxOccurrences,
        });

        return res.json({
          success: true,
          message: `Valid RECURRING script. Sample calculation - First: ${new Date(result.firstOccurrence).toISOString()}, Interval: ${result.intervalMs}ms, Max: ${result.maxOccurrences || 'until endDate'} (actual times depend on real event data)`,
          result: {
            type: 'RECURRING',
            firstOccurrence: new Date(result.firstOccurrence).toISOString(),
            intervalMs: result.intervalMs,
            maxOccurrences: result.maxOccurrences,
            endDate: result.endDate ? new Date(result.endDate).toISOString() : null,
          },
        });
      }
    } catch (err) {
      log('error', 'Scheduling script validation failed', {
        orgId: req.orgId,
        error: err.message,
      });

      return res.status(400).json({
        success: false,
        error: err.message || 'Script execution failed',
        code: 'SCRIPT_ERROR',
      });
    }
  })
);

/**
 * DELETE /api/v1/scheduled-integrations/bulk
 * Bulk delete/cancel scheduled integrations
 * NOTE: Must be before /:id route to avoid matching "bulk" as an ID
 */
router.delete(
  '/bulk',
  asyncHandler(async (req, res) => {
    const { ids } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        error: 'ids array is required',
        code: 'VALIDATION_ERROR',
      });
    }

    let deletedCount = 0;
    const failedIds = [];

    for (const id of ids) {
      try {
        const success = await data.deleteScheduledIntegration(req.orgId, id);
        if (success === true) {
          deletedCount++;
        } else {
          failedIds.push(id);
        }
      } catch (_err) {
        failedIds.push(id);
      }
    }

    log('info', 'Bulk scheduled integrations deletion', {
      orgId: req.orgId,
      total: ids.length,
      deleted: deletedCount,
      failed: failedIds.length,
    });

    const succeededIds = ids.filter((id) => !failedIds.includes(id));
    await auditScheduledIntegration.bulkCancelled(req, succeededIds);

    res.json({
      message: `Successfully deleted ${deletedCount} scheduled integration(s)`,
      deletedCount,
      failedIds,
    });
  })
);

/**
 * PATCH /api/v1/scheduled-integrations/:id
 * Update a scheduled integration (e.g., change scheduled time)
 */
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { scheduledFor } = req.body;

    if (!scheduledFor) {
      return res.status(400).json({
        error: 'scheduledFor is required',
        code: 'VALIDATION_ERROR',
      });
    }

    // Validate scheduledFor is a valid date
    const scheduledForDate = new Date(scheduledFor);
    if (Number.isNaN(scheduledForDate.getTime())) {
      return res.status(400).json({
        error: 'Invalid scheduledFor date',
        code: 'VALIDATION_ERROR',
      });
    }

    const success = await data.updateScheduledIntegration(req.orgId, id, {
      scheduledFor: scheduledForDate,
    });

    if (success?.code === 'NOT_WAITING') {
      const error = success.status === 'PROCESSING'
        ? 'This delivery is being sent now, so its time cannot be changed.'
        : success.status === 'FAILED'
          ? 'This delivery was already tried and failed. Use Retry to send it again.'
          : 'This delivery was already sent or cancelled. Nothing was changed.';
      return res.status(409).json({ error, code: 'NOT_WAITING' });
    }
    if (!success) {
      return res.status(404).json({
        error: 'Scheduled integration not found',
        code: 'NOT_FOUND',
      });
    }

    log('info', 'Scheduled integration updated', {
      orgId: req.orgId,
      scheduledIntegrationId: id,
      scheduledFor: scheduledForDate.toISOString(),
    });

    res.json({
      message: 'Scheduled integration updated successfully',
      scheduledFor: scheduledForDate.toISOString(),
    });
  })
);

/** The failed row a person asked to send again, or the answer that says why there is none. */
async function findScheduledRow(req) {
  const { ObjectId } = require('mongodb');
  if (!ObjectId.isValid(req.params.id)) return { status: 400, body: { error: 'Invalid id', code: 'VALIDATION_ERROR' } };
  const db = await mongodb.getDbSafe();
  if (!db) return { status: 503, body: { error: 'Database unavailable', code: 'DB_UNAVAILABLE' } };
  const collection = db.collection('scheduled_integrations');
  const row = await collection.findOne({ _id: new ObjectId(req.params.id), orgId: req.orgId });
  if (!row) return { status: 404, body: { error: 'Scheduled integration not found', code: 'NOT_FOUND' } };
  return { row, collection };
}

/**
 * GET /api/v1/scheduled-integrations/:id/retry-eligibility
 * May this delivery be sent again, and what would the person need to do first? Read only.
 */
router.get(
  '/:id/retry-eligibility',
  asyncHandler(async (req, res) => {
    const found = await findScheduledRow(req);
    if (!found.row) return res.status(found.status).json(found.body);
    const { integration: _integration, ...result } = await scheduledRetryEligibility(req.orgId, found.row, req.user);
    return res.json({ scheduledId: req.params.id, ...result });
  })
);

/**
 * POST /api/v1/scheduled-integrations/:id/retry
 * Retry a FAILED scheduled integration by rescheduling it to run immediately.
 * Requires a reason string for audit purposes.
 */
router.post(
  '/:id/retry',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;

    if (!reason || typeof reason !== 'string' || reason.trim().length < 3) {
      return res.status(400).json({
        error: 'A reason of at least 3 characters is required for retry',
        code: 'VALIDATION_ERROR',
      });
    }

    if (config.sending?.paused) return sendingPausedResponse(res);

    const found = await findScheduledRow(req);
    if (!found.row) return res.status(found.status).json(found.body);
    const { row: existing, collection } = found;

    if (existing.status !== 'FAILED') {
      return res.status(400).json({
        error: `Cannot retry a delivery with status "${existing.status}". Only FAILED deliveries can be retried.`,
        code: 'INVALID_STATUS',
      });
    }

    // The same check every resend gets, whatever the screen showed: the partner may already have this message.
    let verdict;
    try {
      verdict = await assertScheduledRetryAllowed(req.orgId, existing, req.user, { satisfied: eligibility.satisfiedBy(req.body) });
    } catch (error) {
      if (error instanceof eligibility.ReplayBlockedError) return res.status(error.status || 409).json(eligibility.blockedBody(error));
      throw error;
    }
    // A single send goes to the address stored on the row. The person confirmed the current destination, so use that one.
    const currentTarget = verdict.reasonCodes.includes('TARGET_CHANGED') && !verdict.integration.actions?.length
      ? { targetUrl: verdict.integration.targetUrl, httpMethod: verdict.integration.httpMethod || existing.httpMethod }
      : {};

    // Reschedule to 30 seconds from now so it fires on the next worker tick
    const retryAt = new Date(Date.now() + 30_000);

    // Still failed, and still the row that was checked: two clicks or an automatic resend must not queue it twice.
    const updated = await collection.updateOne(
      { _id: existing._id, orgId: req.orgId, status: 'FAILED', updatedAt: existing.updatedAt ?? null },
      {
        $set: {
          ...currentTarget,
          status: 'PENDING',
          scheduledFor: retryAt,
          errorMessage: null,
          attemptCount: 0,
          retryReason: reason.trim(),
          retriedAt: new Date(),
          retriedBy: req.user?.id || null,
          updatedAt: new Date(),
        },
      }
    );
    if (updated.matchedCount === 0) {
      return res.status(409).json({
        error: 'This delivery changed while you were looking at it. Nothing was queued. Refresh the list and check its status.',
        code: 'CHANGED_MEANWHILE',
      });
    }

    log('info', 'Scheduled integration retried', {
      orgId: req.orgId,
      scheduledIntegrationId: id,
      retryAt: retryAt.toISOString(),
      reason: reason.trim(),
    });

    res.json({
      message: 'Scheduled integration queued for retry',
      scheduledFor: retryAt.toISOString(),
    });
  })
);

/**
 * DELETE /api/v1/scheduled-integrations/:id
 * Cancel a scheduled integration
 */
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const reason = req.body?.reason;

    const success = await data.deleteScheduledIntegration(req.orgId, id, { reason });

    if (success?.code === 'ALREADY_PROCESSING') {
      return res.status(409).json({
        error: success.seriesStopped
          ? 'This occurrence is already being sent and cannot be cancelled. The later occurrences of its series are cancelled.'
          : 'Scheduled integration is already processing and cannot be cancelled',
        code: 'ALREADY_PROCESSING',
        ...(success.seriesStopped ? { seriesStopped: true } : {}),
      });
    }

    if (success !== true) {
      return res.status(404).json({
        error: 'Scheduled integration not found',
        code: 'NOT_FOUND',
      });
    }

    log('info', 'Scheduled integration cancelled', {
      orgId: req.orgId,
      scheduledIntegrationId: id,
      reason: reason || null,
    });

    await auditScheduledIntegration.cancelled(req, id);

    res.json({
      message: 'Scheduled integration cancelled successfully',
    });
  })
);

module.exports = router;
