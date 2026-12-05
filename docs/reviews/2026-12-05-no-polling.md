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

**Status: incomplete.** This pass completed only the `pending_events` / `HttpPushAdapter` queue. Do not treat this section as closure evidence.

| Queue | Previous discovery | Change in this pass |
| --- | --- | --- |
| `pending_events` | Claim polling plus periodic stale-claim recovery | Startup stale-claim recovery remains; queue processing wakes on change-stream events and catch-up. The next one-shot timer is armed to the earliest pending retry or stale-claim deadline. Claim heartbeats remain. |

- Focused verification: `backend/test/tests/http-push-adapter.test.js` — **10 passed**.
- Commit: `9ebc600 refactor(queue): schedule pending event recovery by due time`.
- Not completed: retries, DLQ, scheduled deliveries/jobs, stage jobs, hold releases, ops recovery, the backend no-polling guard, replica-set chaos tests, full backend Jest, local compose delivery/timing checks, and idle Mongo profiler evidence.
- `MysqlEventSource` remains the documented owner-approved polling exception.
