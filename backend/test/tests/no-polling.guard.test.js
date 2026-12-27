'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '../../src');
// One entry per source file; reasons describe the specific retained timer class.
// One entry per source file: why it may keep a timer, and exactly how many setInterval calls that is. A new
// interval in an allowed file fails too, so one reason cannot cover a second, unrelated poll.
const ALLOW = {
  'adapters/HttpPushAdapter.js': ['Claim heartbeat renews ownership of an in-flight event.', 1],
  'adapters/Hl7MllpEventSource.js': ['Listener lock heartbeat renews source ownership.', 1],
  'adapters/MysqlEventSource.js': ['Owner-approved exception: the MySQL source reads its table on a timer.', 1],
  'data/index.js': ['MySQL reconnect monitor; only checks an in-memory flag while MySQL is down.', 1],
  'log-store/shipper.js': ['Lease renewal keeps the active shipper the leader.', 1],
  'processor/retry-handler.js': ['Retry lease heartbeat renews a claimed delivery.', 1],
  'processor/pending-deliveries-worker.js': ['Heartbeat renews the lease of an inbound job being sent.', 1],
  'processor/scheduler-worker.js': ['Heartbeat renews the lease of a scheduled delivery being sent.', 1],
  'processor/scheduled-job-worker.js': ['Renews the lock of a running job, plus an in-memory worker heartbeat.', 2],
  'services/node-script-runner.js': ['Flushes a running script\'s output to its job while it runs.', 1],
  'services/self-restart.js': ['Looks for work that never finished, in memory only: a hang raises no event.', 1],
  'services/event-loop-watchdog.js': ['A frozen event loop raises no event: one heartbeat and one check of it, in memory.', 2],
  'services/realtime.js': ['SSE keep-alive frame maintains the client connection.', 1],
  'services/worker-health.js': ['Reads in-memory worker heartbeats: only the passing of time shows that a worker stopped.', 1],
  'utils/execution-logger.js': ['Delivery lease heartbeat renews an in-flight log claim.', 1],
  'utils/secure-vm.js': ['The sandbox exposes timers to user-defined scripts.', 1],
  'utils/secure-vm-inside.js': ['Defines the setInterval those scripts call; secure-vm.js runs the timer.', 1],
  // Sleep-based waits (no setInterval): rate spacing, configured waits, reconnect backoff.
  'services/ops-recovery-jobs.js': ['Configured rate spacing between bulk replays.', 0],
  'stages/integration-hold-release-jobs.js': ['Configured rate spacing between held deliveries.', 0],
  'services/mongo-change-wakeup.js': ['Reconnect backoff after a failed change stream.', 0],
  'log-store/initial-backfill.js': ['Bounded retry backoff after a failed initial backfill.', 0],
  'processor/dlq-worker.js': ['Backoff between delivery attempts inside one DLQ retry.', 0],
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
    const source = fs.readFileSync(file, 'utf8');
    const intervals = (source.match(/\bsetInterval\s*\(/g) || []).length;
    const hasSleepLoop = /while\s*\([^)]*(?:running|stopped|active|true)[^)]*\)[\s\S]{0,500}?await\s+(?:sleep|wait)\s*\(/i.test(source);
    const allowed = ALLOW[relative];
    if ((intervals || hasSleepLoop) && !allowed) failures.push(`${relative}: unclassified timer or loop-with-sleep`);
    if (allowed && intervals > allowed[1]) failures.push(`${relative}: ${intervals} setInterval calls, ${allowed[1]} allowed`);
  }
  expect(failures).toEqual([]);
  for (const [file, [reason]] of Object.entries(ALLOW)) {
    expect(reason).toMatch(/\S/);
    expect(fs.existsSync(path.join(SRC, file))).toBe(true);
  }
});
