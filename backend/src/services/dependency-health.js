'use strict';

const QUEUE_LAG_WARNING_SECONDS = 30;
const QUEUE_LAG_CRITICAL_SECONDS = 300;

function withTimeoutFallback(value, timeoutMs, fallback) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    Promise.resolve(value).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

function dependencyHealth({
  mongoConnected,
  clickhouseEnabled = false,
  clickhouseAvailable = true,
  stageRunnerEnabled = false,
  stageRunnerReady = true,
  workers = {},
  queueLagSeconds = null,
} = {}) {
  const checks = {
    mongodb: { status: mongoConnected ? 'healthy' : 'critical' },
    clickhouse: clickhouseEnabled ? { status: clickhouseAvailable ? 'healthy' : 'critical' } : { status: 'disabled' },
    stageRunner: stageRunnerEnabled ? { status: stageRunnerReady ? 'healthy' : 'critical' } : { status: 'disabled' },
  };
  let hasWarning = false;
  let hasCritical = !mongoConnected || (clickhouseEnabled && !clickhouseAvailable) || (stageRunnerEnabled && !stageRunnerReady);
  const workerStates = {};
  for (const [name, worker] of Object.entries(workers || {})) {
    if (worker?.enabled === false) {
      workerStates[name] = { status: 'disabled', enabled: false };
      continue;
    }
    const alive = worker?.alive === true || worker?.status === 'healthy' || worker?.status === 'starting';
    const starting = worker?.status === 'starting';
    const status = alive ? (starting ? 'starting' : 'healthy') : 'critical';
    workerStates[name] = { status, enabled: true, alive };
    if (status === 'critical') hasCritical = true;
    if (status === 'warning') hasWarning = true;
  }

  const lag = Number(queueLagSeconds);
  let queueStatus = 'healthy';
  if (Number.isFinite(lag) && lag >= QUEUE_LAG_CRITICAL_SECONDS) queueStatus = 'critical';
  else if (Number.isFinite(lag) && lag >= QUEUE_LAG_WARNING_SECONDS) queueStatus = 'warning';
  checks.queueLag = { status: queueStatus, seconds: Number.isFinite(lag) ? lag : null, warningThresholdSeconds: QUEUE_LAG_WARNING_SECONDS, criticalThresholdSeconds: QUEUE_LAG_CRITICAL_SECONDS };
  if (queueStatus === 'critical') hasCritical = true;
  if (queueStatus === 'warning') hasWarning = true;
  checks.workers = workerStates;

  const status = hasCritical ? 'critical' : hasWarning ? 'warning' : 'healthy';
  return { status, statusCode: hasCritical ? 503 : 200, timestamp: new Date().toISOString(), checks };
}

module.exports = { dependencyHealth, withTimeoutFallback, QUEUE_LAG_WARNING_SECONDS, QUEUE_LAG_CRITICAL_SECONDS };
