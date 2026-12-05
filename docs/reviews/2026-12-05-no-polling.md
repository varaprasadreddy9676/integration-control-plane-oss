# No-polling migration status

**Status: incomplete.** This records the work completed in the current pass; it is not the requested closure evidence. The remaining periodic discovery loops mean the product does not yet meet Brief v2.

## Changes made

| Area | Previous behavior | Change in this pass |
| --- | --- | --- |
| MongoDB startup | Standalone MongoDB could start and realtime used a periodic collection watermark scan | Startup now requires replica-set topology and reports how to configure a single-node replica set |
| Change-stream wakeups | Disabled by default outside explicit opt-in; no catch-up on stream open | Enabled by default outside Jest; durable queue callback runs on each stream open |
| Realtime publisher | Standalone watermark scanning fallback | Removed; publisher retries change-stream failures with backoff |
| Realtime access | Collection invalidations were organization-scoped, with no super-admin gate for administrative collections | Administrative collection frames and replay are limited to super-admin stream tickets |
| Inbound pending deliveries | Repeated queue scan on a fixed fallback cadence | Queue drains on stream wakeups and only schedules another immediate pass after a full batch |
| ClickHouse log shipper | `poll` mode and periodic lag sampling | Poll mode removed; catch-up runs at startup and each stream open; lag is refreshed when status is requested |
| Export files | Hourly cleanup scans | Cleanup timers removed; startup cleanup remains and an expired file is removed when requested |
| Browser refresh controls | Storage page had an auto-refresh toggle and interval | Toggle removed; manual Refresh remains |
| Activity tracking | Fixed five-second background flush | Timer removed; batches flush when full or on page unload |

## Modes and test status

- `LOGS_SHIPPER_MODE=poll` is rejected with a replica-set instruction.
- Standalone change detection was removed from the realtime publisher.
- Frontend targeted checks: **39 passed** across the polling guard, realtime invalidation, activity unload, and storage workspace tests.
- Frontend full suite before the last two test fixes: **799 passed, 2 failed**. Both failing files were rerun after their fixes: **4 passed**. The full suite was not rerun after those fixes.
- Frontend `npm run check` and `tsc -b`: passed. Existing lint warnings remain.
- Backend targeted suites: **50 passed** across realtime, Mongo startup, queue adapters, and shipper tests.
- Backend full Jest run reached **2,230 passing tests** with 7 failures before fixes; the timed-out adapter and replica-set tests passed when rerun alone. A later full run exhausted the Jest process's 4 GB heap before producing final totals.
- Backend `npm run check`: passed with existing lint warnings.
- The backend `no-polling.guard.test.js`, required chaos suite, browser two-context run, delivery load run, and idle request/Mongo-op captures are not implemented or recorded.

## Work still required

| Component | Required next change |
| --- | --- |
| Browser data layer | Audit every query key and non-query fetch in one collection-to-view table; stop automatic API requests while SSE is disconnected; add table-driven screen refetch coverage |
| `pending_events` / `HttpPushAdapter` | Remove claim polling and recovery timer; add earliest-due stale-claim timer while preserving claim heartbeats |
| Retries and DLQ | Replace retry and DLQ scan intervals with change streams plus earliest-due timers |
| Scheduled deliveries and jobs | Replace scheduler cycle and timer near line 1418 with change-stream catch-up and next-due timers |
| Stage jobs, hold releases, ops recovery | Replace repair/release/recovery loops with change-stream wakeups and due-time timers |
| Delivery worker manager | Watch integration configuration changes instead of refreshing on a timer |
| Computed health and metrics | Move DLQ, delivery/source health, memory, analytics rollups, and shipper lag to change events or on-demand reads |
| Backend timers | Add the required reasoned allowlist and guard; classify or remove remaining repeated store checks. Lease/claim heartbeats and SSE keep-alive remain allowed |
| Exports and operations | Add expiry-on-access coverage and complete chaos tests for stream interruption, backend restart, resume-token loss, and two instances |
| Integration proof | Run local compose project `icprt1` only on ports at least 7600; verify two browser contexts, two idle minutes, 50 events, retries, and scheduled delivery timing |

`MysqlEventSource` polling remains unchanged per the owner decision and is the documented remaining source polling component after the migration is complete.

## Part B

**Status: incomplete.** This continuation attempted items 2–6 and closure. Queue wakeups and tests were added, but due-time/lease recovery and end-to-end evidence remain incomplete; do not treat this as closure approval.

| Queue | Previous discovery | Change in this pass |
| --- | --- | --- |
| `pending_events` | Claim polling plus periodic stale-claim recovery | Startup stale-claim recovery remains; queue processing wakes on change-stream events and catch-up. The next one-shot timer is armed to the earliest pending retry or stale-claim deadline. Claim heartbeats remain. |

- Focused verification: `backend/test/tests/http-push-adapter.test.js` — **10 passed**.
- Commit: `9ebc600 refactor(queue): schedule pending event recovery by due time`.
- Not completed: retries, DLQ, scheduled deliveries/jobs, stage jobs, hold releases, ops recovery, the backend no-polling guard, replica-set chaos tests, full backend Jest, local compose delivery/timing checks, and idle Mongo profiler evidence.
- `MysqlEventSource` remains the documented owner-approved polling exception.

### Continuation: items 2–6 and closure (2026-12-05)

| Item | Attempted change | Result / remaining gap |
| --- | --- | --- |
| 2. Retries + DLQ | Retry periodic interval removed; retries are awakened by the `execution_logs` change stream and an earliest calculated retry timeout. DLQ cron replaced with a `failed_deliveries` change stream and one timeout for the earliest persisted `nextRetryAt`. | Partial. Retry stale in-flight recovery still runs on every retry wake, and DLQ auto-abandon age behavior is only evaluated on a stream wake. Unit suites could not start because `supertest/lib/test` is missing from the test environment. |
| 3. Scheduled deliveries + `scheduled_jobs` discovery | Scheduler interval removed; scheduled delivery queue is awakened by changes and a timeout for earliest `scheduledFor`. `ScheduledJobWorker` now watches `integration_configs`, with startup/stream-open catch-up. | Partial. No exact-on-time delivery test ran. User-defined cron/interval schedules remain as designed. |
| 4. `stage_jobs`, hold releases, ops recovery | Removed stage repair interval and idle retry tick; stage jobs wake on stream changes and repair on stream open. Hold-release and ops-recovery periodic timers replaced with change-stream wakeups. | Partial. No single earliest-due timer was added for expired leases in these three queues. Recovery after a lost lease without another stream event is unverified. |
| 5. Backend guard | Added `backend/test/tests/no-polling.guard.test.js`; it flags unclassified `setInterval` and loop-with-sleep patterns. Each retained timer file has a one-line reason; MySQL polling has the owner-approved exception. Part A source files are skipped with a temporary Part A marker. | Guard passed in the focused run. The Part A marker must be removed when those files merge. The scan is file-classification based and does not prove runtime absence of polling. |
| 6. Chaos tests | Added real-replica-set change-stream recovery tests for stream interruption, restart/catch-up, checkpoint loss, and two concurrent workers. Driver 7 failed with `Missing required sub-document 'driver'`; the focused Jest config maps `mongodb` to the specified driver 4. | **4/4 chaos tests passed** against Mongo 4.4 on host port 7700. These exercise the shared wakeup/claim pattern with a synthetic queue; they do not run each production queue or verify retry/scheduled due-time bounds. |

### Continuation verification and closure evidence

- Focused guard + chaos run: **2 suites passed, 5 tests passed**. Chaos subset: **4 tests passed**.
- `npm run check` in `backend`: **passed**, with 232 lint warnings reported.
- `node --check` on all changed JavaScript files: **passed**.
- Existing worker/retry Jest attempt: blocked before tests ran because `supertest/lib/test` is not installed (`Cannot find module 'supertest/lib/test'` from `test/setup/loopback-test-servers.js`). Full backend Jest was attempted: **302 suites failed during setup, 0 tests ran**, for the same missing module. No individual timeout reruns were applicable.
- Local compose project `icpnpb`: config validation and `docker compose up -d --build` passed, and `/health` reported healthy. It was started with API/UI host ports 7701/7702. No synthetic organization/integration/destination was configured, so the 50-event delivery, retry timing, and scheduled-delivery timing checks were **not run**.
- Mongo profiler level 2 was observed for slightly more than two idle minutes in the local compose MongoDB. `pending_events`, `pending_deliveries`, `failed_deliveries`, `scheduled_integrations`, `scheduled_jobs`, `stage_jobs`, `integration_hold_release_jobs`, and `ops_recovery_jobs` had no recorded `find` commands. `execution_logs` had two `find` commands 30 seconds apart using an `updatedAt >` watermark (latest samples 2026-12-05 05:16:53Z and 05:17:23Z). This is periodic query evidence and means the no-periodic-queue-find criterion is **not met**; the source was not isolated in this pass and must be traced before claiming an idle pass.
- No live demo/cloud endpoints were contacted. The two temporary Docker projects used only this task's Mongo port 7700 and compose ports 7701–7702.

### Continuation commits

- `f33911f` refactor(retry): remove periodic retry scan
- `2306bd4` refactor(dlq): process retries from change stream
- `08dcdfd` refactor(scheduler): wake on changes and due times
- `10a17b7` refactor(jobs): wake recovery queues on changes
- `62283d1` test(guard): classify backend timers and polling
- `d05eb8a` test(chaos): exercise Mongo queue stream recovery
- `bd09e2a` test(guard): allow sandbox script timers

The original pending-events commits remain `9ebc600` and `3af88d8`. Remaining closure blockers: production queue due-time and lease recovery coverage, full Jest after installing the missing test dependency, all real queue chaos and within-one-second timing assertions, 50-event local delivery, and identifying/removing or explicitly owning the repeated `execution_logs` watermark finds. `MysqlEventSource` is the only owner-approved polling exception.
