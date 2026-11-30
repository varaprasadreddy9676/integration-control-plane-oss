# Initial chaos re-test — 2026-11-30 (before recovery fixes)

The committed benchmark matrix was not rerun. The checks below use the `isolated-scenario-project` project only. All test credentials came from the external benchmark env file and were not recorded.

## Results

| Check | Result | Evidence |
|---|---|---|
| ClickHouse stopped during delivery and restarted; shipper catches up | **PASS** | Both catalog probes delivered once. During outage each had Mongo `1` / ClickHouse unavailable; after restart each converged to Mongo `1` / ClickHouse `1`, matching status and delivery ID. Post-recovery traces were valid. The ClickHouse container was healthy and the shipper reported `mode=change-stream`, `failed=0`, `lagSeconds=0`. Backend health labels its ClickHouse dependency `disabled` while `logsStore.kind=mongo`; the per-delivery parity reads confirm that the shipper still wrote the tested rows. |
| Backend killed with SIGKILL during in-flight delivery | **FAIL** | With `delayed-response-chaos-probe` (8-second target delay), the target recorded one request. After `docker kill --signal=KILL isolated-scenario-project-backend-1` and `docker start isolated-scenario-project-backend-1`, backend health recovered, but execution log `6b0d1405029eb5b4f852bff6` remained `PENDING` five seconds later (`eventId=6b0d1405029eb5b4f852bff4`, org 222, attempt 1). `pending_events` had no corresponding row, so the event was stranded outside the recovery queue. No second execution-log row for the event was observed. |
| MongoDB restarted during in-flight delivery | **PASS** | With the same 8-second delayed target, the target recorded one request while `isolated-scenario-project-mongodb-1` restarted. Final execution log `6b0d14383da48948c6e54d94` was `SUCCESS`, attempt 1; target body was 40 bytes; Mongo/ClickHouse parity was `1/1`; no matching pending event or duplicate event ID was found. Backend and Mongo health returned healthy. |
| Stage-runner killed during after-response stage execution | **FAIL** | The target recorded one request. Killing and restarting `isolated-scenario-project-stage-runner-1` produced execution log `6b0d12d2c7620bc698974b43` with `FAILED`, attempt 1, error `The call was cancelled`. There were no matching pending events or duplicate event IDs. The delivery was marked failed after the downstream target had received it. |
| 5 MB and 20 MB payload deliveries; bounded logs and truncation | **PASS** | 5 MB: target received 5,242,894 bytes; one Mongo execution row, 799,157 BSON bytes, truncation marker present. 20 MB: target received 20,971,534 bytes; one Mongo execution row, 799,177 BSON bytes, truncation marker present. Both payload hashes matched, traces and Mongo/ClickHouse parity passed, and the backend remained healthy. |
| Realtime console updates and stream reconnect | **PASS** | While the logs console stayed open, a new row appeared without a page navigation/reload (`navigations=2` before and after). After backend SIGKILL/restart, the stream recorded 1 error and reopened (`opens=2`). Target received exactly one 31-byte request; backend health returned healthy. |

## Defects

### Backend restart can strand a delivery as PENDING

Minimal repro:

1. Run `node tools/scenarios/run.js --only delayed-response-chaos-probe` against `isolated-scenario-project` with the external benchmark env file.
2. Wait until `isolated-scenario-project-scn-target/__log` records `/delayed-response-chaos-probe` (the target holds the response for 8 seconds).
3. Run `docker kill --signal=KILL isolated-scenario-project-backend-1`, then `docker start isolated-scenario-project-backend-1`.
4. After backend health returns and five seconds elapse, read `integration_gateway.execution_logs` for `SCN_DELAYED_RESPONSE_CHAOS_PROBE`.

Observed: one execution log remains `PENDING` with attempt 1 while `pending_events` has no matching row. Evidence IDs: execution log `6b0d1405029eb5b4f852bff6`; event `6b0d1405029eb5b4f852bff4`. The runner reports `FAIL` because its in-flight API request loses the connection. Product code was not changed.

### Stage-runner interruption marks an already-sent delivery failed

Minimal repro:

1. Run `node tools/scenarios/run.js --only stage-runner-mid-delivery` against `isolated-scenario-project` with the external benchmark env file.
2. Wait for the scenario target to record `/stage-runner-mid-delivery`; its response is delayed six seconds and the integration has ten 200 ms `after_response` stages.
3. About 5.7 seconds after target receipt, run `docker kill --signal=KILL isolated-scenario-project-stage-runner-1`, then `docker start isolated-scenario-project-stage-runner-1`.

Observed: the target received one request, but execution log `6b0d12d2c7620bc698974b43` was marked `FAILED` with `The call was cancelled` (attempt 1). No pending row or duplicate event ID was observed. A later manual retry could send the already accepted target request again. Product code was not changed.

## Stack state

The backend, frontend, MongoDB, ClickHouse, and stage-runner containers were rebuilt from the supplied `isolated-scenario-project` compose wrapper with `up -d --build` and left running on the wrapper's standard ClickHouse profile. Final container health and backend `/health` were checked after the rebuild.

The backend-kill `PENDING` execution row remains in this local test database as defect evidence. It was not relabeled or deleted.


## Follow-up after recovery and harness fixes

The failures above are retained as the pre-fix evidence. After fix10/11/12 and the delivery recovery hardening, the final full-catalog run reported **112/112 API scenarios PASS and 112/112 UI checks PASS**, with zero failures or bug suspects. The delayed-response crash probe and stage-runner interruption probe also passed with stable idempotency keys and a single target request. See [the full scenario report](scenario-results/2026-11-30/report.md) and [recovery hardening review](../reviews/2026-11-30-recovery-hardening.md).
