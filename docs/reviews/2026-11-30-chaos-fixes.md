# Chaos re-test fixes — 2026-11-30

## Root causes

1. `deliverToIntegration` created its execution trace as `PENDING` before sending, but the trace had no claim owner or expiration. If the backend died during the HTTP request, the `pending_events` work item could already be gone and the execution log remained outside `getFailedLogsForRetry` indefinitely.
2. The HTTP, communication, and MLLP send paths treated a failing `after_response` gate as a failed delivery. If the target had already accepted the request and the stage runner then failed or was cancelled, the persisted delivery status could invite a manual resend.

## Design

- New outbound execution logs carry an owner and an expiring delivery lease. The lease is renewed while a delivery is active and released after a terminal status is recorded. Its duration is at least `DELIVERY_IN_FLIGHT_RECOVERY_AFTER_MS` (default 120 seconds) and at least the request timeout plus a 30-second margin. Integrations with a longer request timeout get a correspondingly longer lease.
- The delivery worker periodically scans outbound `PENDING`/`PROCESSING` logs. It atomically changes only expired or sufficiently old lease-free rows to `RETRYING` with `shouldRetry: true`, a `WORKER_INTERRUPTED` reason, and the original event identity. A live lease prevents recovery. The recovery uses ordinary Mongo reads and conditional updates, so it also works on standalone Mongo. Older lease-free rows use their integration timeout when available and exclude held rows with an error message.
- HTTP attempts send a stable `Idempotency-Key` based on the event ID. Retry handling preserves that event ID, allowing a receiver that supports idempotency to deduplicate at-least-once recovery attempts.
- Once a target has answered, `after_response` errors and classifier failures remain stage outcomes on the delivery trace; they no longer change an accepted delivery to `FAILED` or cause automatic resend. Existing `retry_stage` behavior can retry a stage within its inline budget. The console row shows `Error` or `Timed out` for stage-only failures.
- The delayed response chaos probe allows time for bounded recovery and checks idempotency-key stability across target attempts. The stage-runner probe allows the intentionally delayed response to arrive before its request timeout, then requires `SUCCESS` and exactly one target request.

## Tests and evidence

- Regression-first checks were added/updated for stale recovery, active leases, an accepted send with a failed `after_response` stage, a cancelled stage runner with no automatic main-request resend, and stable idempotency keys on manual retry.
- `cd backend/test && npx --no-install jest`: **252 passed, 34 skipped; 2,195 tests passed, 312 skipped**. The normal run skips opt-in real-Mongo suites.
- Real-Mongo recovery regression against a separate throwaway MongoDB 4.4 on port 27381: **passed**. Concurrent recovery passes recovered the stale row once and left the live lease untouched.
- `frontend` `npx --no-install vitest run --reporter=dot src/tests/stages-ui.test.tsx`: **27 passed**.
- `node --test tools/scenarios/test/specs.test.js`, `node --check tools/scenarios/run.js`, and `git diff --check`: **passed**.

## Live follow-up

- The supplied `stage-runner-mid-delivery` log (`6b0d2d8037b4e657479cf894`) was `FAILED` with `The call was cancelled`. Its `http_request` step ended after 5,041 ms with code `ABORTED`; the log had no stage records. The delivery never reached `after_response`, so the stage runner did not write the failure.
- The live root cause was a fixture timeout mismatch: `tools/scenarios/run.js` defaults the integration timeout to 5,000 ms, while this scenario's target intentionally waits 6,000 ms before responding. The request was cancelled before the target response; the scenario's expected `SUCCESS` and one-target-delivery contract could not be met.
- `stage-runner-mid-delivery.json` now sets `integration.timeoutMs` to 12,000 ms. A regression assertion requires a delayed successful scenario's integration timeout to exceed the configured target delay. This assertion failed against the old fixture and passed after the correction.
- Rebuilt `isolated-scenario-project` from this worktree. `stage-runner-mid-delivery` passed live with `SUCCESS`, one target request, a stable idempotency key, and Mongo/ClickHouse parity `1/1`. The ten preflight stage-test calls returned `OK`. The first corrected delivery recorded an `OUT_OF_MEMORY` stage outcome while keeping the execution log `SUCCESS`; the later full-catalog delivery recorded stage outcome `ok` and `SUCCESS`.
- `delayed-response-chaos-probe` also passed live with one target request, a stable idempotency key, and parity `1/1`.
- The full `node tools/scenarios/run.js --ui --chaos` catalog completed: **108 PASS, 0 FAIL, 4 BUG-SUSPECT** across 112 API scenarios. The flagged cases were `after-delivery-script`, `cross-tenant-replay` (HTTP 500), `reminder-t-minus-24h`, and `reminder-t-minus-3h`.
- UI checks completed with **111 PASS, 1 FAIL** across 112 scenarios. The single UI failure was `secret-in-payload`: the audit activity batch POST returned HTTP 401 during the preferences check.

## Residual risk

- Recovery is at-least-once. A receiver must honor `Idempotency-Key` to prevent duplicate business effects if it accepted a request before the worker died.
- `after_response` stage-only retries are available through existing inline `retry_stage` policy. An interrupted stage outside that policy remains visible as a failed stage result; manually retrying the delivery uses the same idempotency key, but may still issue another HTTP request to receivers that do not deduplicate.
- The maximum automatic recovery latency is bounded by the lease plus the delivery worker's retry polling interval. The live chaos scenario should be rerun on a dedicated, disposable stack to confirm container-level behavior.

## Full-catalog regression triage and final rerun

Run 11's reported cases were traced to these causes:

| Scenario(s) | Classification | Evidence and change |
| --- | --- | --- |
| `after-delivery-script` | Harness timing artifact | The deferred job was created for a five-second delay and completed with outcome `ok`, but the harness stopped polling after 20 seconds. Live Mongo evidence showed the job completed about 30 seconds after creation. Deferred-stage polling now allows 60 seconds. |
| `cross-tenant-replay` | Product regression | `/ops/logs/:id/replay` called `replayEvent` without importing it, producing a `ReferenceError` and HTTP 500. The route now imports the handler; route regressions cover scoped replay and foreign-org rejection. Live scenario returned an allowed 403/404 with no extra target request. |
| `reminder-t-minus-24h`, `reminder-t-minus-3h` | Harness timing artifact | Both appointment times made the reminder due at the runner's exact wall-clock instant, so the scheduler delivered immediately while the harness expected to inspect a stable scheduled row. The fixture now places the due time one minute in the future. Both pass with pending lifecycle evidence. |
| `clickhouse-outage-recovery-parity`, `redirect-chain-3` | Product regression | The unload path used `sendBeacon`, which cannot send the bearer `Authorization` header, and the authenticated activity endpoint correctly returned 401. It now uses an authenticated `fetch` with `keepalive`; a Vitest regression checks the header and transport. Both cases pass in the focused and full UI reruns. |
| `deep-50` | Timing flake | The original UI measurement was 3,042 ms. Three UI reruns measured 1,193 ms, 1,120 ms, and 1,583 ms; the final full run measured 1,389 ms. No systematic slowdown was reproduced. |
| `after-response-script` | Harness projection timing artifact | The inline stage run was persisted as `ok` (`SEEN`), but the first trace read preceded its `stageSummary` projection. The harness now retries trace reads for up to 10 seconds when only an expected inline-stage outcome is missing. The scenario passes in the focused and final full run. |
| `reset-mid-body` UI timestamp check | Harness assertion scope | The list view did not include the full year-bearing timestamp, while the delivery detail showed the expected Asia/Kolkata time. The check now accepts the timestamp from either view; the targeted and full UI reruns pass. |

Verification after the fixes:

- `cd backend/test && npx --no-install jest`: 252 suites passed, 34 skipped; 2,197 tests passed, 312 skipped.
- `cd frontend && npx vitest run src/tests/activity-tracker-unload.test.ts`: 1 test passed.
- `node --test tools/scenarios/test/timing.test.js tools/scenarios/test/specs.test.js`: 8 tests passed; `node --check` for both scenario runner files and `git diff --check` passed.
- Focused API rerun: `after-delivery-script`, `cross-tenant-replay`, both t-minus reminders passed. Focused UI rerun: ClickHouse outage recovery, redirect chain, and `deep-50` passed. Focused follow-up: `after-response-script` and `reset-mid-body` passed in API and UI.
- Final `node tools/scenarios/run.js --ui --chaos`: 112/112 API PASS and 112/112 UI PASS, with zero FAIL and zero BUG-SUSPECT. Full report, JSON, defects list, screenshots, and the three `deep-50` UI repetitions are stored under `docs/benchmarks/scenario-results/2026-11-30/`.
- The `isolated-scenario-project` frontend, backend, MongoDB, and ClickHouse containers were healthy after the run; the stage-runner container remained up. No other compose project or host MongoDB was changed.
