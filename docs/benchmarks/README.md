# Integration Control Plane benchmark harness

The harness runs against an already running local Docker Compose project named `icp-qa`. It never starts, stops, rebuilds, or recreates the application stack. A live profile run temporarily applies resource limits to that project's backend, MongoDB, and ClickHouse containers, runs a temporary mock target on the project network, and resets the limits in a `finally` path. The runner does not read the repository `.env` file.

## Prerequisites and provisioning

- The dedicated benchmark stack is already running with ClickHouse enabled. The project and environment file must be supplied explicitly.
- The backend API is local: `http://localhost:4788` by default. `BENCH_BACKEND_URL` accepts only `localhost` or `127.0.0.1`; `BENCH_PROJECT` must be `icp-qa`.
- Provide a dedicated Compose env file with `--env-file` or `BENCH_ENV_FILE`. A `BENCH_COMPOSE` prefix must contain project `icp-qa` and an explicit `--env-file`. The harness passes the file path to Compose without reading or displaying its contents.
- Provisioning needs a bootstrap admin bearer token in `BENCH_ADMIN_TOKEN`; set it in the shell or secure secret store, never in the repository `.env`.

Provision the organization, org admin, API key, HTTP Push source, and three outbound integrations:

```sh
BENCH_ENV_FILE=/secure/path/icp-qa.env BENCH_ADMIN_TOKEN="$BENCH_ADMIN_TOKEN" node tools/bench/provision.js
```

The generated credentials and token are saved with mode `0600` under `tools/bench/.state/credentials.json`. The public state file at `tools/bench/.state/state.json` contains the organization ID, integration IDs, and event type names; both files are ignored by git. Provisioning prints paths and non-secret identifiers only. The event push runner sends `x-api-key` and the explicit `orgId` query parameter. Load the generated key into the shell without displaying it:

```sh
export BENCH_API_KEY="$(node -p "require('./tools/bench/.state/credentials.json').apiKey")"
export BENCH_ORG_ID="$(node -p "require('./tools/bench/.state/state.json').orgId")"
```

Read-latency calls target synthetic org `999999`, so that scenario also needs a cross-org admin bearer token in `BENCH_ADMIN_TOKEN`. It refuses to seed or clean up if that ID exists in the MongoDB `organizations` collection. Synthetic Mongo rows are tagged `integrationConfigId: "bench-synthetic"`; ClickHouse cleanup is scoped to the synthetic org ID and waits for zero remaining rows.

The state file is reusable and provisioning is idempotent by organization code, user email, and integration name. If the generated credentials file is removed, provisioning creates a replacement API key. The integration URLs are `http://icp-qa-bench-target:8099/ok`, `/flaky`, and `/slow`, and use event types `BENCHMARK_OK`, `BENCHMARK_FLAKY`, and `BENCHMARK_SLOW` respectively.

## Run

```sh
node tools/bench/run.js --profile s --scenario outbound --dry-run
node tools/bench/run.js --profile s --scenario outbound --smoke --env-file /secure/path/icp-qa.env
node tools/bench/run.js --profile all --scenario all --env-file /secure/path/icp-qa.env
node tools/bench/report.js
```

`--dry-run` validates arguments and prints the plan without Docker/API actions. `--smoke` uses five seconds for warmup, measured load, and cooldown. Normal defaults are 15 seconds warmup, 30 seconds measured, and 10 seconds cooldown; configure them with `BENCH_WARMUP_SECONDS`, `BENCH_DURATION_SECONDS`, and `BENCH_COOLDOWN_SECONDS`. `BENCH_DRAIN_TIMEOUT_MS` bounds delivery and shipper drain waits. `BENCH_READ_REPEATS` defaults to 25 API/ClickHouse query pairs. `--big` adds the 1M synthetic read-latency cohort.

An `outbound` ramp establishes the best sustainable rate as the highest offered step with at least 99% completion, passing per-event parity, and under 2% enqueue errors. It is stored in the state file. A `soak` in the same invocation uses `BENCH_SOAK_FRACTION` (default `0.5`) of that rate. A standalone soak must supply `BENCH_SUSTAINABLE_RATE` explicitly.

Each profile is applied to existing labeled `icp-qa` containers, health must stabilize before workload begins, and all limits are reset even on failure. The harness samples `docker stats` and readable cgroup-v2 `cpu.stat` throttling counters once per second. It does not run Compose `up`, `down`, or `build`.

Results are written to `docs/benchmarks/results/<UTC-date>/<profile>-<scenario>.json`. The report generator writes `RESULTS.md` and `results.csv` in this directory. Preserve raw JSON with any published report.

## Event flow and measurements

`POST /api/v1/events/push?orgId=<org>` authenticates with the generated `x-api-key`, enqueues the event in MongoDB `pending_events`, and returns HTTP 202 with its server event ID. The active `http_push` adapter polls that queue, invokes the event handler, matches active outbound integrations by event type, and sends the transformed payload through the delivery engine. Execution records are written to `execution_logs`; the ClickHouse log shipper publishes delivery-log versions to `integration_gateway.delivery_logs`. The runner waits on terminal log status, joins server event IDs to unique payload IDs, and reads target receipt timestamps from the mock's `GET /__log` endpoint.

The offered event rate is open-loop: the next request is scheduled from its intended timestamp while prior requests may still be in flight. Every event records intended and actual send time. The report includes the send drift distribution as a coordinated-omission diagnostic; completion latency starts at the actual send and ends at the successful mock-target receipt. Completion rate and goodput are reported separately from HTTP 202 enqueue acknowledgements.

For each event step the parity check compares scheduled sends, accepted 202 responses, distinct successful target receipts, terminal Mongo execution-log rows, and ClickHouse rows deduplicated with `argMax(status, version)` by event ID. Any gap or duplicate marks the JSON and report `FAIL`. In the faulty-target scenario, retries and DLQ stats are sampled through the API, while queue backlog is sampled over time. Shipper lag is sampled from `/health` once per second; the result reports maximum/p95 lag and time until both lag and the pending-event backlog reach zero. The soak result records per-minute container memory, first-to-last memory growth, and a growth flag per container.

Read-latency seeds 10k and 100k synthetic Mongo execution rows, waits until the ClickHouse row count matches, then measures the health, summary, and trace API endpoints plus equivalent ClickHouse summary and trace queries over HTTP at `http://localhost:4723`. It cleans both stores in `finally`. The health endpoint is a process-health check and has no ClickHouse query equivalent.

## Report fields

`results.csv` columns are: `profile`, `scenario`, `step`, `status`, `offeredRate`, `achievedRate`, `completionRate`, `goodputPerSecond`, `sentCount`, `acceptedCount`, `targetReceivedCount`, `executionLogCount`, `deliveryLogsApiTerminalCount`, `clickHouseRowCount`, `p50Ms`, `p90Ms`, `p95Ms`, `p99Ms`, `maxMs`, `readApiSummaryP95Ms`, `readApiTraceP95Ms`, `readClickHouseSummaryP95Ms`, `readClickHouseTraceP95Ms`, `drainMs`, `shipperDrainSeconds`, `shipperLagP95Seconds`, `maxBacklog`, `eventsPerBackendCpuCore`, and `limitingFactor`. Limiting factors name the container near its configured CPU cap, the container near its memory cap, or observed shipper lag. Efficiency uses completed events/s divided by average backend CPU cores consumed.

## Publication caveats

These are indicative measurements from one host and its Docker Desktop VM. The mock shares the VM network and host with the application. The results do not model independent partner infrastructure, production traffic distributions, external-network latency, multi-host contention, or production capacity. One-second CPU/memory sampling can miss short spikes. cgroup throttling evidence may be unavailable when Docker exposes a non-v2 or unreadable cgroup path. ClickHouse mutation cleanup is asynchronous and the harness waits for zero synthetic rows, but a timeout is reported as an error. A `FAIL` parity result is not publishable as a complete-delivery benchmark; retain it as a diagnostic instead.

Percentiles use nearest-rank selection. Each JSON captures source commit, image identifiers, runtime versions, profile limits, send drift, per-event delivery data, resource samples, parity, and scenario parameters. Reported rates and timings include benchmark-client and mock overhead.

## Safety

Backend access is limited to localhost/127.0.0.1 and the Compose project is fixed to `icp-qa`. Credentials are accepted only from explicitly supplied shell environment variables or the ignored 0600 generated credential file. Never point Compose at the repository `.env`. MongoDB and ClickHouse commands are scoped to validated `icp-qa` project services. Read-latency uses a synthetic org ID guard and refuses destructive operations for any other ID. No live data is targeted by the synthetic cleanup.
