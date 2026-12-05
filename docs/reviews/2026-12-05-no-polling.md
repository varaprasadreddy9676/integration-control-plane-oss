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

`MysqlEventSource` polling remains outside Part A and is still an outstanding polling path. It does not align with the owner's no-polling direction and needs a separate scoped change.

## Part A — browser data layer and computed views

**Part A status: complete.** Part B queue-worker changes are owned separately and are not included here.

### Browser collection-to-view crosswalk

`frontend/src/hooks/useRealtimeInvalidation.ts` now exports the client crosswalk. Each watched collection identifies the invalidation view(s) and the active React Query key prefixes refreshed by a frame. Direct endpoint work is listed in the final column where it has progress state outside React Query.

| Collection(s) | View(s) | Query key prefixes | Direct request / progress path |
| --- | --- | --- | --- |
| `execution_logs`, `pending_events`, `pending_deliveries`, `delivery_follow_ups` | logs, dashboard, system-status | logs, log, delivery-stages, delivery-trace, execution-log-timeline, stats, analytics, dashboard delivery/log keys | Retry/replay mutations; update frames refresh active log views |
| `ops_recovery_jobs` | logs, system-status | bulk-recovery-job, logs | Bulk recovery job progress is read after job change frames |
| `log_export_jobs` | logs | logs | Export job status is requested only on SSE connection/reopen or an export-job frame |
| `scheduled_jobs`, `scheduled_integrations`, `scheduled_job_logs` | scheduled-jobs, system-status | scheduled-job(s), scheduled-job-logs, scheduled-integrations and stats, dashboard scheduled keys | Job run status updates through the existing job/log collections |
| `stage_jobs` | scheduled-jobs, stages, system-status | scheduled job keys, stage outcomes/issues, delivery stages, stage runtime/library keys | Test and stage job changes invalidate open views |
| `integration_configs`, `event_source_configs`, `inbound_integrations`, `integration_revisions` | integrations, system-status | integration/detail/history, inbound, provider, flow builder, compatibility/version/sample, follow-up preset keys | Integration tests and mutations remain explicit user actions |
| `event_types` | event-catalog | catalog, event type, received sample/type keys | Import and schema mutations emit collection changes |
| `lookups`, `lookup_types` | lookups | lookup list/detail/types/stats | Lookup changes emit collection changes |
| `integration_templates` | templates | template list/detail/catalog, gallery examples | Template changes emit collection changes |
| `failed_deliveries`, `delivery_failure_health`, `dlq_backlog_health` | dlq, system-status | failed deliveries, DLQ, delivery health, logs and failure header stats | Resolution/retry mutations refresh through delivery changes |
| `alert_center_logs`, `alert_channels`, `alert_center_export_jobs` | alerts | alert center, status/stats, channels/plugins | Export progress is stream-triggered |
| `audit_logs`, `admin_audit`, `event_audit`, `event_audit_export_jobs`, `admin_audit_export_jobs` | audit | audit/event audit list/detail/stats, admin audit keys, received event types | Admin audit export frames are super-admin-only |
| `user_activities` | user-activity | activity events/categories/stats, user activity | The collection is super-admin-only on the stream |
| `users`, `roles`, `api_keys`, `organizations`, `org_units` | admin | users, roles, API keys, org summaries/units, rate limits | Admin collection frames are super-admin-only |
| `ui_config`, `instance_settings`, `instance_settings_history`, `sender_profiles` | settings | UI config/override, tenant info, branding, checkpoint, sender profiles | Configuration changes refresh active settings views |
| `error_logs`, `system_log_export_jobs` | system-logs | system/admin system logs | System-log export frames are super-admin-only |
| `dashboard_analytics_rollups`, `dashboard_analytics_rollup_meta` | dashboard | overview, timeseries, errors, performance | Rollup documents are refreshed after execution log changes |

The browser key audit found 101 concrete query prefixes; the `items` prefix occurs only in a generic hook example comment and has no active query caller. Non-query requests in `frontend/src` were audited as well: authentication/setup requests are user/session flows, activity tracking flushes on unload, export progress waits for SSE frames, and export downloads, tests, imports, and recovery calls are user-triggered operations. Debounced API triggers and delayed post-mutation refetches were removed. Clock-only timers remain for relative time, scheduled-run countdowns, visual transitions, and request abort deadlines.

### Polling replacements

| Area | Previous behavior | Part A replacement |
| --- | --- | --- |
| Active React Query requests while SSE is down | Queries could run on mount/retry while disconnected | React Query enters offline mode until SSE opens; active queries resume on open, and active queries invalidate on later reconnects |
| Scheduling preview and search filters | Timers delayed API calls after edits | Scheduling preview is an explicit Run preview action; filters update from user input without a timer |
| Retry and recovery result refresh | One-shot delayed API refetches | The backend change stream invalidates active views from the changed collection |
| Export progress | Status endpoint polled every 1.5 seconds | SSE export-job frames trigger one status read; no status read is made while the stream is disconnected |
| Auto-refresh preference | Settings/config field and countdown styling | Removed from frontend settings, API types, backend override validation, seed config, and theme rules |
| Delivery worker manager | Two-minute config refresh interval | Startup sync plus `event_source_configs`/`organizations` change stream; catch-up sync runs on every stream open |
| DLQ/delivery/source health | Fixed intervals | On-demand start/health requests and relevant collection/config changes |
| Memory monitor | One-minute process timer | Memory stats and threshold check run on system-status or admin memory requests |
| Dashboard rollups | Initial delay followed by fixed interval | One startup materialization and debounced refreshes on execution-log changes; raw route aggregation remains on-demand fallback |

Org scoping stays in the publisher and hub. Administrative event collections, including admin/system export jobs, are delivered and replayed only to super-admin stream tickets. The worker-manager config stream watches `event_source_configs` and `organizations`; it does not refresh on a cadence.

### Part A verification

### Part A verification results

- Frontend: Vitest passed 194 files and 845 tests; `npx tsc -b --pretty false` passed; `npm run check` passed on 638 files with 21 warnings.
- Backend: touched Jest suites passed 83 tests across 11 suites. `npm run check` passed on 353 files with 239 warnings.
- Browser proof: local compose project `icpnpa` used API port 7600 and frontend port 7601. Two isolated Chrome contexts signed in as the synthetic local admin and opened Lookup Tables. Creating a mapping in one context made it appear in the second without navigation or reload.
- Idle proof: after the two streams were open and the view settled, both contexts remained idle for 120 seconds. Backend access logs recorded the two long-lived SSE stream GETs when the contexts closed; there were no other browser API requests in that window. Docker's independent `/health` probes continued during the capture.
- Runtime note: the local `/health` endpoint returned 503 because `pendingDeliveriesWorker` reported `critical` / `alive: false`; the other reported checks, including MongoDB, change streams, ClickHouse, stage runner, and the other workers, were healthy. The pending-deliveries worker is part of Part B's protected scope and was not changed here.
- Scope note: `MysqlEventSource` still has polling and remains outside Part A; this is recorded as outstanding work, not as an owner-approved exception.
