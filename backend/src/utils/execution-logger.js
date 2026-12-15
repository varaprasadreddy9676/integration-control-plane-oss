const executionLogsData = require('../data/execution-logs');
const dlqData = require('../data/dlq');
const { log } = require('../logger');
const config = require('../config');
const { uuidv4 } = require('./runtime');

/**
 * Execution Logger Utility
 *
 * Helper module to integrate execution logging and DLQ into existing workers
 * without major refactoring. Provides a simple API to track execution.
 */

class ExecutionLogger {
  constructor(options) {
    this.traceId = options.traceId || null;
    this.executionLogId = options.executionLogId || null;
    this.direction = options.direction; // 'OUTBOUND' | 'INBOUND' | 'SCHEDULED'
    this.triggerType = options.triggerType || 'EVENT'; // 'EVENT' | 'SCHEDULE' | 'MANUAL' | 'REPLAY'
    this.integrationConfigId = options.integrationConfigId;
    this.integrationName = options.integrationName || null;
    this.eventType = options.eventType || null;
    this.eventId = options.eventId || null;
    this.orgId = options.orgId;
    this.messageId = options.messageId || null;
    this.request = options.request || {};
    this.startTime = Date.now();
    this.deliveryLeaseOwner = this.direction === 'OUTBOUND' ? `${process.pid}:${uuidv4()}` : null;
    this.deliveryLeaseTimer = null;
    this.deliveryAbortController = null;
    this.deliveryLeaseLost = false;
    this.deliveryLeaseMs = Math.max(Number(options.deliveryLeaseMs) || 0, Number(config.worker?.inFlightRecoveryAfterMs) || 120_000, (Number(config.worker?.timeoutMs) || 10_000) + 30_000);
  }

  getLogReference() {
    return {
      executionLogId: this.executionLogId,
      traceId: this.traceId,
      orgId: this.orgId,
      // Lets the data layer apply this integration's redaction policy to updates.
      integrationConfigId: this.integrationConfigId,
    };
  }

  /**
   * Initialize execution log (call at start of execution)
   */
  async start() {
    if (this.executionLogId) {
      return this.traceId;
    }

    try {
      const createdLog = await executionLogsData.createExecutionLog({
        traceId: this.traceId,
        direction: this.direction,
        triggerType: this.triggerType,
        integrationConfigId: this.integrationConfigId,
        integrationName: this.integrationName,
        eventType: this.eventType,
        eventId: this.eventId,
        orgId: this.orgId,
        messageId: this.messageId,
        request: this.request,
        status: 'pending',
        startedAt: new Date(this.startTime),
        ...(this.deliveryLeaseOwner ? { deliveryLeaseOwner: this.deliveryLeaseOwner, deliveryLeaseUntil: new Date(Date.now() + this.deliveryLeaseMs) } : {}),
      });
      this.traceId = createdLog?.traceId || this.traceId;
      this.executionLogId = createdLog?.executionLogId || this.executionLogId;
      if (this.deliveryLeaseOwner && this.executionLogId) {
        this.deliveryLeaseTimer = setInterval(() => {
          executionLogsData.renewDeliveryLease(this.getLogReference(), this.deliveryLeaseOwner, new Date(Date.now() + this.deliveryLeaseMs))
            .then((renewed) => {
              if (renewed === false) {
                this.deliveryLeaseLost = true;
                this.stopDeliveryLeaseRenewal();
                if (this.deliveryAbortController && !this.deliveryAbortController.signal.aborted) this.deliveryAbortController.abort();
              }
            })
            .catch((error) => {
              this.deliveryLeaseLost = true;
              this.stopDeliveryLeaseRenewal();
              if (this.deliveryAbortController && !this.deliveryAbortController.signal.aborted) this.deliveryAbortController.abort();
              log('warn', 'Could not renew outbound delivery lease', { traceId: this.traceId, error: error.message });
            });
        }, Math.max(1000, Math.floor(this.deliveryLeaseMs / 3)));
        if (this.deliveryLeaseTimer.unref) this.deliveryLeaseTimer.unref();
      }

      log('debug', 'Execution log started', {
        traceId: this.traceId,
        executionLogId: this.executionLogId,
        direction: this.direction,
        integrationName: this.integrationName,
        orgId: this.orgId,
      });

      return this.traceId;
    } catch (error) {
      log('error', 'Failed to create execution log', {
        error: error.message,
        direction: this.direction,
        orgId: this.orgId,
      });
      // Don't fail the main execution if logging fails
      return null;
    }
  }

  async releaseDeliveryLease() {
    this.stopDeliveryLeaseRenewal();
    if (!this.deliveryLeaseOwner || !this.executionLogId) return;
    try {
      await executionLogsData.releaseDeliveryLease(this.getLogReference(), this.deliveryLeaseOwner);
    } catch (error) {
      log('warn', 'Could not release outbound delivery lease', { traceId: this.traceId, error: error.message });
    }
  }

  stopDeliveryLeaseRenewal() {
    if (this.deliveryLeaseTimer) clearInterval(this.deliveryLeaseTimer);
    this.deliveryLeaseTimer = null;
  }

  attachDeliveryAbortController(controller) {
    this.deliveryAbortController = controller || null;
    if (this.deliveryLeaseLost && this.deliveryAbortController && !this.deliveryAbortController.signal.aborted) {
      this.deliveryAbortController.abort();
    }
  }

  /**
   * Add a step to the execution log
   */
  async addStep(name, options = {}) {
    if (!this.traceId) return;

    try {
      await executionLogsData.addExecutionStep(this.getLogReference(), {
        name,
        timestamp: options.timestamp || new Date(),
        durationMs: options.durationMs || null,
        status: options.status || 'success',
        metadata: options.metadata || {},
        error: options.error || null,
      });
    } catch (error) {
      log('error', 'Failed to add execution step', {
        traceId: this.traceId,
        stepName: name,
        error: error.message,
      });
    }
  }

  /**
   * Put the output of a still-running job on its log so it can be watched live.
   * Replaced by the final output when the run ends; a failure here is harmless.
   */
  async showLiveOutput(scriptLogs) {
    if (!this.traceId) return;
    try {
      await executionLogsData.updateRunningExecutionLogMetadata(this.getLogReference(), {
        scriptLogs,
        live: true,
        outputUpdatedAt: new Date(),
      });
    } catch (error) {
      log('debug', 'Could not update live output', { traceId: this.traceId, error: error.message });
    }
  }

  /**
   * Put the output of a still-running job on its log so it can be watched live.
   * Replaced by the final output when the run ends; a failure here is harmless.
   */
  async showLiveOutput(scriptLogs) {
    if (!this.traceId) return;
    try {
      await executionLogsData.updateRunningExecutionLogMetadata(this.getLogReference(), {
        scriptLogs,
        live: true,
        outputUpdatedAt: new Date(),
      });
    } catch (error) {
      log('debug', 'Could not update live output', { traceId: this.traceId, error: error.message });
    }
  }

  /**
   * Mark execution as successful
   */
  async success(options = {}) {
    if (!this.traceId) return;

    try {
      const finishedAt = new Date();
      const durationMs = finishedAt - this.startTime;

      await executionLogsData.updateExecutionLog(this.getLogReference(), {
        status: 'success',
        finishedAt,
        durationMs,
        response: options.response || {},
        metadata: options.metadata || {},
        // The request known at start() can be a placeholder (scheduled jobs only
        // build their payload later); record what was actually sent when given.
        ...(options.request ? { request: options.request } : {}),
        ...(options.responseTimeMs != null ? { responseTimeMs: options.responseTimeMs } : {}),
      });
      await this.releaseDeliveryLease();

      log('debug', 'Execution log completed successfully', {
        traceId: this.traceId,
        durationMs,
      });
    } catch (error) {
      log('error', 'Failed to mark execution as success', {
        traceId: this.traceId,
        error: error.message,
      });
    }
  }

  /**
   * Mark execution as failed and create DLQ entry
   */
  async fail(error, options = {}) {
    if (!this.traceId) return;

    try {
      const finishedAt = new Date();
      const durationMs = finishedAt - this.startTime;

      // Update execution log
      await executionLogsData.updateExecutionLog(this.getLogReference(), {
        status: 'failed',
        finishedAt,
        durationMs,
        error: {
          message: error.message || 'Unknown error',
          stack: error.stack || null,
          code: error.code || 'UNKNOWN_ERROR',
        },
        // Top-level convenience field — several list/detail views read
        // `errorMessage` directly rather than `error.message`.
        errorMessage: error.message || 'Unknown error',
        response: options.response || {},
        // Unlike success(), this was previously dropped entirely, silently
        // losing scriptLogs/replay metadata/etc. on every failed execution.
        metadata: options.metadata || {},
        ...(options.request ? { request: options.request } : {}),
      });
      await this.releaseDeliveryLease();

      // Create DLQ entry for automatic retry (unless disabled)
      if (options.createDLQ !== false) {
        await dlqData.createDLQEntry({
          traceId: this.traceId,
          executionLogId: this.executionLogId,
          messageId: this.messageId,
          integrationConfigId: this.integrationConfigId,
          orgId: this.orgId,
          direction: this.direction,
          payload: options.payload || this.request.body || {},
          error: {
            message: error.message || 'Unknown error',
            stack: error.stack || null,
            code: error.code || 'UNKNOWN_ERROR',
            statusCode: error.statusCode || options.statusCode || null,
          },
          maxRetries: options.maxRetries || 5,
          retryStrategy: options.retryStrategy || 'exponential',
          metadata: options.metadata || {},
        });

        log('info', 'DLQ entry created for failed execution', {
          traceId: this.traceId,
          errorCode: error.code,
        });
      }
    } catch (logError) {
      log('error', 'Failed to mark execution as failed', {
        traceId: this.traceId,
        error: logError.message,
      });
    }
  }

  /**
   * Update execution status (for custom states)
   */
  async updateStatus(status) {
    if (!this.traceId) return;

    try {
      await executionLogsData.updateExecutionLog(this.getLogReference(), {
        status,
        updatedAt: new Date(),
      });
      if (!['pending', 'processing'].includes(String(status).toLowerCase())) await this.releaseDeliveryLease();
    } catch (error) {
      log('error', 'Failed to update execution status', {
        traceId: this.traceId,
        status,
        error: error.message,
      });
    }
  }
}

/**
 * Factory function to create an execution logger
 *
 * @param {Object} options - Logger configuration
 * @returns {ExecutionLogger} Logger instance
 *
 * @example
 * const logger = createExecutionLogger({
 *   direction: 'OUTBOUND',
 *   triggerType: 'EVENT',
 *   integrationConfigId: integration._id,
 *   integrationName: integration.name,
 *   eventType: 'appointment.created',
 *   eventId: event._id,
 *   orgId: integration.orgId,
 *   messageId: eventId,
 *   request: { url, method: 'POST', headers, body: payload }
 * });
 *
 * await logger.start();
 * await logger.addStep('validation', { status: 'success', durationMs: 5 });
 * await logger.addStep('transformation', { status: 'success', durationMs: 50 });
 *
 * // On success:
 * await logger.success({ response: { statusCode: 200, body: result } });
 *
 * // On failure:
 * await logger.fail(error, { payload, statusCode: 500 });
 */
function createExecutionLogger(options) {
  return new ExecutionLogger(options);
}

/**
 * Simple wrapper for one-off execution logging
 * (for cases where you don't need step tracking)
 *
 * @example
 * await logExecution({
 *   direction: 'OUTBOUND',
 *   integrationConfigId,
 *   orgId,
 *   request,
 *   response,
 *   status: 'success',
 *   durationMs: 250
 * });
 */
async function logExecution(options) {
  try {
    await executionLogsData.createExecutionLog({
      direction: options.direction,
      triggerType: options.triggerType || 'EVENT',
      integrationConfigId: options.integrationConfigId,
      orgId: options.orgId,
      messageId: options.messageId || null,
      status: options.status || 'success',
      startedAt: options.startedAt || new Date(),
      finishedAt: options.finishedAt || new Date(),
      durationMs: options.durationMs || null,
      steps: options.steps || [],
      request: options.request || {},
      response: options.response || {},
      error: options.error || null,
      metadata: options.metadata || {},
    });
  } catch (error) {
    log('error', 'Failed to log execution', {
      error: error.message,
      direction: options.direction,
      orgId: options.orgId,
    });
  }
}

module.exports = {
  ExecutionLogger,
  createExecutionLogger,
  logExecution,
};
