# Crazy scenarios integration suite

This suite is an opt-in adversarial harness for the already-running local `icp-qa` stack. It creates a throwaway organization, configures outbound integrations through the real HTTP API, pushes events, reads execution logs/traces, samples MongoDB and ClickHouse for parity, then removes the integrations, event-source config, organization, and its own target container.

## Run

```sh
node tools/scenarios/run.js --dry-run
node --test tools/scenarios/test/*.test.js
BENCH_ENV_FILE=/secure/path/icp-qa-bench.env node tools/scenarios/run.js --only identity
BENCH_ENV_FILE=/secure/path/icp-qa-bench.env node tools/scenarios/run.js --family 03 --concurrency 2
BENCH_ENV_FILE=/secure/path/icp-qa-bench.env node tools/scenarios/run.js --chaos --repeat 3
BENCH_ENV_FILE=/secure/path/icp-qa-bench.env node tools/scenarios/run.js --ui --chaos
```

Dry run lists every selected spec without reading credentials or making network or Docker calls. Live runs require `BENCH_ENV_FILE` outside the repository with a Super Admin JWT in `BENCH_SUPER_ADMIN_TOKEN` or `ICP_AUTH_TOKEN`. Optional values are `BENCH_API_URL` (default `http://localhost:4788/api/v1`), `BENCH_CLICKHOUSE_URL` (default `http://localhost:4723`), `BENCH_CLICKHOUSE_USER`, `BENCH_CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_LOGS_TABLE`, `DOCKER_PROJECT` (must be `icp-qa`), and `BENCH_TARGET_IMAGE` (default `node:20-alpine`). The runner does not read any repository `.env` file and does not print credentials.

The API and ClickHouse guards accept only `localhost`, `127.0.0.1`, or `::1`. The Docker project and network are fixed to `icp-qa` and `icp-qa_integration-gateway-network`. Routine runs only create/remove the exact `icp-qa-scn-target` container. `--chaos` is reserved for the exact `icp-qa-clickhouse-1` container and restores it in a `finally` path. The harness never targets an external internet host; SSRF cases use documented internal/private address strings as negative config probes.

Each live scenario and each API call has a finite deadline. The entire run has a 30-minute watchdog. `--repeat N` creates a fresh throwaway org for each repetition and writes separate `repeat-NN` output directories. `--ui` runs the scenario suite first and then checks the resulting delivery rows in the local UI; API-only rejection probes are recorded as UI not applicable. UI failures make the command fail. Results include `results.json`, `report.md`, and `defects.md`; the report includes per-family totals. Classification is PASS, FAIL, or BUG-SUSPECT. A missing target payload match, delivery trace, parity row, secret leak, or isolation check fails the scenario instead of being reported as observed-only.

## Catalogue

The catalogue has 112 JSON specs in 12 families:

| Family | Specs | Coverage focus |
|---|---:|---|
| 01 Transformations | 13 | Identity, deep objects, arrays, Unicode/control characters, numeric extremes, date forms, prototype keys, duplicate JSON keys, 5 MB, zero-byte inbound, empty and null payloads |
| 02 Auth to target | 9 | No auth, API key, bearer, basic, HMAC, rejected credentials, OAuth expiry, custom credential header, rotation |
| 03 Target behaviours | 18 | Statuses, redirects, retries, timeout, reset, slow drip, gzip ratio, large/binary/malformed responses, HTTP/1.0 and keep-alive churn |
| 04 Stage engine | 16 | Four hooks, throw/loop/require/process denial/frozen mutation/undefined/circular results, 20-step chain, dry-run outcomes |
| 05 Multi-delivery | 8 | 1/10/100 fan-out, partial failure, order, idempotency reuse/race/conflict |
| 06 Inbound | 11 | NONE/API key/basic/HMAC, bad signature, replay, header size, concurrency, org boundary cases |
| 07 Scheduled reminders | 9 | T−3h/T−24h, past/far-future dates, duplicate and out-of-order booking, cancel/reschedule with new and reused IDs, timezone/DST/midnight |
| 08 Tenant isolation and abuse | 13 | Cross-tenant reads and replay, org mass assignment, operator injection, oversized queries, regex, traversal, SSRF schemes/hosts |
| 09 Redaction | 3 | Secret-like payload/header/error values |
| 10 Logging and ClickHouse | 5 | Mongo/ClickHouse parity, trace, bounded 5 MB and 20 MB delivery logs, retries |
| 11 Concurrency and ordering | 3 | 500 same-entity events, burst/idle, timestamp skew |
| 12 Chaos | 4 | ClickHouse outage and recovery parity, delayed backend/Mongo interruption probes, and stage-runner interruption |

The programmable target is dependency-free and is tested in-process for delay, status, flaky patterns, redirect chains, gzip, malformed JSON, reset, empty, binary, drip and request-log behavior. The live runner executes each spec's declared request against the running API and target, asserts canonical target JSON, fetches `GET /api/v1/logs/<id>/trace`, checks stage outcomes, and compares MongoDB with ClickHouse. It provisions a second organization and org user for tenant tests, exercises inbound auth/replay/concurrency cases, credential placeholder rotation, OAuth2 token expiry, and stage dry-runs. Reminder specs submit `metadata.appointmentReminder` and the checkout's actual `deliveryMode=DELAYED`/`schedulingConfig.script` contract, calculate appointment times relative to the run, and require scheduled-row state, lifecycle outcomes, parity, and due-delivery evidence. The referenced `docs/APPOINTMENT-REMINDERS.md` and `appointment-reminders.js` are absent in this checkout, so the suite records both metadata and the live scheduler result in `defects.md`. Chaos specs require `--chaos`; the runner checks the ClickHouse container's compose project label and restores its prior running state in a `finally` path.

`delayed-response-chaos-probe` and `stage-runner-mid-delivery` are external interruption probes: start the named scenario, wait for its request in `isolated-historical-project-scn-target/__log`, then stop/restart the named service while the target response is delayed. They do not stop services themselves. `tools/scenarios/ui/realtime-chaos.js` opens the console, verifies a live log update, kills/restarts the backend, and checks EventSource reconnect behavior.

## API contract references

The harness uses `POST /api/v1/admin/orgs`, `POST /api/v1/auth/impersonate`, `PUT /api/v1/event-sources/:orgId`, outbound/inbound integration routes, credentials and stage routes, `POST /api/v1/events/push`, `GET /api/v1/execution-logs`, `GET /api/v1/logs/:id/trace`, and `GET /api/v1/scheduled-integrations`. MongoDB reads are limited to `docker exec icp-qa-mongodb-1 mongosh integration_gateway`; ClickHouse reads use the supplied localhost endpoint. The runner never edits backend/frontend files or starts/stops the application stack.
