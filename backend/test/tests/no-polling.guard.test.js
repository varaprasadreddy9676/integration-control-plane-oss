'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../../src');
const PART_A = new Set([
  'services/realtime-change-publisher.js',
  'services/dlq-backlog-health.js',
  'services/delivery-failure-health.js',
  'services/event-source-health.js',
  'services/memory-monitor.js',
  'services/dashboard-analytics-rollups.js',
  'processor/delivery-worker-manager.js',
]);

// One entry per source file; reasons describe the specific retained timer class.
const ALLOW = {
  'adapters/HttpPushAdapter.js': 'Claim heartbeat renews ownership of an in-flight event.',
  'adapters/Hl7MllpEventSource.js': 'Listener lock heartbeat renews source ownership.',
  'adapters/MysqlEventSource.js': 'Owner-approved MysqlEventSource polling exception remains unchanged.',
  'data/index.js': 'Mongo reconnect backoff retries a failed connection.',
  'log-store/clickhouse/writer.js': 'Batch flush timer bounds log write latency.',
  'log-store/shipper.js': 'Lease heartbeat and reconnect standby protect an active shipper.',
  'processor/retry-handler.js': 'Retry lease heartbeat renews a claimed delivery.',
  'processor/scheduler-worker.js': 'Scheduled delivery heartbeat renews a claimed delivery lease.',
  'processor/scheduled-job-worker.js': 'User-defined cron and interval schedules plus worker heartbeat.',
  'services/base64-redact-scheduler.js': 'User-configured daily redaction schedule.',
  'services/node-script-runner.js': 'Configured script output flush interval.',
  'services/realtime.js': 'SSE keep-alive frame maintains the client connection.',
  'services/ops-recovery-jobs.js': 'Configured wait spaces bulk replay destinations.',
  'stages/integration-hold-release-jobs.js': 'Configured wait spaces held delivery destinations.',
  'stages/job-worker.js': 'One-shot due-time timeout schedules a known queued stage job.',
  'utils/execution-logger.js': 'Delivery lease heartbeat renews an in-flight log claim.',
  'utils/secure-vm.js': 'The sandbox exposes timers to user-defined scripts.',
  'processor/worker.js': 'Optional failure-report schedule and due-time retry timer.',
  'services/mongo-change-wakeup.js': 'Reconnect backoff retries a failed change stream.',
  'log-store/initial-backfill.js': 'Bounded retry backoff follows a failed initial backfill.',
  'processor/dlq-worker.js': 'One-shot timeout schedules a persisted DLQ retry deadline.',
};

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : full.endsWith('.js') ? [full] : [];
  });
}

test('backend source contains no unclassified periodic polling', () => {
  const failures = [];
  for (const file of filesUnder(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    if (PART_A.has(relative)) continue; // Part A owns this file; merge removes this marker.
    const source = fs.readFileSync(file, 'utf8');
    const hasInterval = /\bsetInterval\s*\(/.test(source);
    const hasSleepLoop = /while\s*\([^)]*(?:running|stopped|active|true)[^)]*\)[\s\S]{0,500}?await\s+(?:sleep|wait)\s*\(/i.test(source);
    if ((hasInterval || hasSleepLoop) && !ALLOW[relative]) failures.push(`${relative}: unclassified timer or loop-with-sleep`);
    if (ALLOW[relative] && !ALLOW[relative].trim()) failures.push(`${relative}: missing one-line reason`);
  }
  expect(failures).toEqual([]);
  for (const [file, reason] of Object.entries(ALLOW)) {
    expect(reason).toMatch(/\S/);
    expect(fs.existsSync(path.join(SRC, file))).toBe(true);
  }
});
