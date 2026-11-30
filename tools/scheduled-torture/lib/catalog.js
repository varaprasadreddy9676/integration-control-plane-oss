'use strict';

const scenarios = [
  ['due-in-future-not-early','Delivery','No target request before due; one request within 75 seconds after due.'],
  ['past-due-burst-after-downtime','Recovery','200 due rows drain and each target identity appears once; concurrent target receipt order is not guaranteed.'],
  ['kill-9-mid-send','Crash recovery','After SIGKILL during a 5 second target response, recovery is at-least-once with a stable idempotency key.'],
  ['stuck-processing-reset','Crash recovery','A send in progress when PROCESSING is backdated for 11 minutes is recovered at-least-once with a stable idempotency key.'],
  ['slow-send-over-reset-window','Crash recovery','Backdate processingStartedAt during an in-flight slow send; overlapping recovery must not silently duplicate.'],
  ['two-backends','Concurrency','500 due rows across two icptest backend containers; every target identity appears once.'],
  ['cycle-overlap','Concurrency','A slow batch longer than one poll interval skips overlap and eventually delivers each row once.'],
  ['cancel-before-due','Cancellation','Cancelled row remains unsent after due time.'],
  ['cancel-while-processing','Cancellation race','Across 50 claim/cancel races, terminal status and target receipt are consistent and recorded.'],
  ['reschedule-same-appointment','Lifecycle','Replacement time is used; original due time causes no send.'],
  ['reschedule-in-the-past','Lifecycle','Past replacement follows the documented expiry/delivery rule and is visible in logs.'],
  ['cancel-event-before-reminder-created','Lifecycle ordering','A cancellation arriving first prevents a later matching reminder from being sent.'],
  ['duplicate-create-same-appointment','Deduplication','Repeated identical appointment events produce one active/delivered reminder.'],
  ['cancel-nonexistent','Cancellation','Cancelling an absent match is a safe no-op.'],
  ['cancel-on-events-org-boundary','Tenant isolation','Cancellation matching in one org leaves the other org row untouched.'],
  ['dst-spring-and-fall-transitions','Time semantics','Compare spring-forward and fall-back instants across Asia/Kolkata, America/New_York, Australia/Lord_Howe, Pacific/Chatham, Asia/Kathmandu; record chosen offsets/instants.'],
  ['month-end-leap-day','Time semantics','2028-02-29 and month-end calculations resolve to the expected instant.'],
  ['far-future-2100-and-2038','Time semantics','Year 2100 and 2038-01-19T03:14:08Z persist and compare without overflow.'],
  ['offset-hours-boundaries','Input validation','Fractional, negative, and very large offsetHours produce documented accepted/rejected outcomes.'],
  ['appointment-already-past','Expiry','Past appointment follows the reminder expiry rule and creates no target delivery.'],
  ['clock-skew-plus-minus-five-minutes','Clock behavior','Rows edited +/-5 minutes around now are neither early nor permanently stranded.'],
  ['invalid-scheduled-dates','Input validation','NaN, empty string, epoch zero, and string dates are rejected with 4xx and no stored row.'],
  ['scheduled-for-exactly-now','Boundary','A row due exactly at creation/current time is claimed and delivered once.'],
  ['recurring-daily-weekly-crash-window','Recurring','Daily/weekly next occurrence is created once across a crash between send and next-row creation; no drift.'],
  ['recurring-end-condition','Recurring','Count/endDate stops at the declared final occurrence.'],
  ['recurring-failing-target','Recurring','Failed target retry/terminal behavior does not advance occurrence incorrectly.'],
  ['recurring-three-day-misfire','Recurring','Three days downtime produces one catch-up send (record actual behavior) and no unintended burst.'],
  ['target-500-then-200','Retry','Retry timing honors schedule; eventual 200 leads to one successful terminal row.'],
  ['target-down-retry-window-dlq','Failure handling','Exhausted target remains FAILED, enters DLQ as designed, and appears in Scheduled UI list.'],
  ['integration-state-before-due','Pre-delivery checks','Disabled/deleted integration and rotated credentials produce the documented outcome at due time.'],
  ['org-disabled-before-due','Pre-delivery checks','Disabled org blocks delivery and leaves a visible terminal/audit outcome.'],
  ['circuit-breaker-open-at-due','Pre-delivery checks','Open breaker behavior is recorded without hidden loss or uncontrolled retry.'],
  ['ssrf-blocked-target-at-due','Pre-delivery checks','A target blocked by SSRF checks is not reached; the failure is visible.'],
  ['prototype-keys-and-5mb-payload','Payload bounds','Prototype-key payload is safe; 5 MB payload outcome, status, trace, and resource use are recorded.'],
  ['ten-thousand-due-rows','Load','10,000 due rows complete with bounded memory/time and no missing/duplicate target identities.'],
  ['mongo-restart-during-cycle','Dependency failure','Mongo restart during a cycle recovers without lost rows or unreconciled PROCESSING state.'],
  ['clickhouse-down-at-send','Dependency failure','Mongo execution log is written while ClickHouse is down and the shipper catches up after recovery.'],
  ['scheduled-job-once-two-backends','Scheduled jobs','Two workers produce one run per tick under the shared job lock.'],
  ['scheduled-job-overlap','Scheduled jobs','A job cannot overlap itself; lock and run logs establish the result.'],
  ['scheduled-job-timeout','Scheduled jobs','Timed-out execution terminates and records a visible failed run.'],
  ['scheduled-job-source-row-counts','Scheduled jobs','Source returning 0, 1, and 100,000 rows is handled with measured bounds and visible outcome.'],
  ['scheduled-job-disabled','Scheduled jobs','Disabled job produces no execution for the observed tick window.'],
  ['multi-action-reset-window-backdated','Crash recovery','Two-action send with processingStartedAt backdated beyond ten minutes reveals whether startup/worker recovery requeues an in-flight send.'],
  ['multi-action-61-real','Crash recovery','A real 61-action scheduled delivery at the 10 second inline delay boundary records all target receipts and any reset/re-send.'],
  ['scheduler-cycle-blocked-by-long-send','Scheduler throughput','A long multi-action scheduled send delays another due reminder in the same scheduler cycle; record delay and distinct request IDs.'],
].map(([id, family, expected]) => ({
  id,
  family,
  expected,
  classification: 'NOT_RUN',
  actual: null,
  evidence: [],
  uiEvidence: {
    scheduledList: 'GET /api/v1/scheduled-integrations?orgId=<suite-org>&limit=500',
    scheduledStats: 'GET /api/v1/scheduled-integrations/stats?orgId=<suite-org>',
    executionLogs: 'GET /api/v1/execution-logs?orgId=<suite-org>&integrationConfigId=<id>&limit=100',
    trace: 'GET /api/v1/logs/<execution-log-id>/trace?orgId=<suite-org>',
  },
}));

function summarize(rows) {
  return rows.reduce((counts, row) => {
    counts[row.classification] = (counts[row.classification] || 0) + 1;
    return counts;
  }, {});
}

module.exports = { scenarios, summarize };
