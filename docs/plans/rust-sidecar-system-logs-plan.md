# Rust Sidecar Plan For System Logs And Adjacent Export/IO Work

## Purpose

This document sketches a practical Rust sidecar plan for the backend, starting with the system logs path and then evaluating where the same pattern can be reused safely.

The goal is not a broad backend rewrite. The goal is to carve out isolated, CPU- or file-heavy work from Node, keep the existing HTTP and Mongo contracts intact, and introduce Rust only where it has a clear performance and operational payoff.

## Why Start Here

The current backend is primarily an I/O-heavy Node service:

- Express HTTP server
- MongoDB and MySQL access
- external HTTP delivery
- cron-like background workers
- async export job handling

That means a large Rust rewrite would add cost faster than it adds value. The right move is a sidecar for selected workloads.

The best first target is the system logs route because it already performs:

- file discovery
- gzip decompression
- line-by-line parsing
- JSON parsing
- regex parsing
- in-memory filtering
- in-memory grouping
- in-memory sorting
- CSV and JSON materialization

Relevant code today:

- `backend/src/routes/system-logs.js`
- `backend/src/routes/system-logs.js:265`
- `backend/src/routes/system-logs.js:422`
- `backend/src/routes/system-logs.js:593`

## Current Hotspots

### 1. System Logs

`backend/src/routes/system-logs.js` currently:

- walks rotated log files
- reads them into JS strings
- parses every line in Node
- builds large in-memory arrays
- sorts and groups in JS
- writes export files in JS

This is the clearest file/CPU candidate for a Rust worker.

### 2. Spreadsheet Import/Export

`backend/src/services/lookup-import-export.js` currently:

- parses XLSX/CSV with `xlsx`
- builds large JS objects row-by-row
- serializes XLSX/CSV back to buffers in-process

Relevant code today:

- `backend/src/services/lookup-import-export.js`
- `backend/src/services/lookup-import-export.js:8`
- `backend/src/services/lookup-import-export.js:120`
- `backend/src/services/lookup-import-export.js:188`

This is a good second candidate for a Rust sidecar.

### 3. Admin Audit Export

`backend/src/routes/admin.js` is a good third candidate because the export path is structurally simple:

- Mongo cursor or aggregate
- CSV row rendering
- file writing
- job-state updates

Relevant code today:

- `backend/src/routes/admin.js`
- `backend/src/routes/admin.js:356`

This is lower payoff than system logs, but lower risk than delivery-log export.

## Not Good First Targets

These should stay in Node for now:

### Delivery Engine

`backend/src/processor/delivery-engine.js`

Why not:

- dominated by outbound network I/O
- tightly coupled to Mongo state
- tightly coupled to existing JS transformation model
- business logic is already dense and not cleanly isolated

### Transformation Engine / Secure VM

- `backend/src/services/transformer.js`
- `backend/src/utils/secure-vm.js`

Why not:

- transformations are JS-based by design
- a Rust rewrite would require embedding or proxying another JS runtime
- complexity goes up sharply with limited performance gain

### Delivery Logs Export As First Rust Target

- `backend/src/routes/logs.js`
- `backend/src/data/logs.js`

This path is tempting because export sizes are large. But the main cost is still Mongo scan/sort/filter behavior and per-row enrichment. Rust helps only if serialization or file writing is the real bottleneck. That should be treated as a later phase, not the first sidecar.

## Recommended Rollout Order

1. `system-logs` sidecar
2. `spreadsheets` sidecar
3. optional `admin-audit-export` sidecar
4. only then consider a shared generic export writer

## Target Architecture

### Principle

Node remains the control plane.

Node keeps:

- Express routes
- auth and authorization
- Mongo job creation and status APIs
- existing REST contracts
- download endpoints
- feature flags and rollout logic

Rust sidecar owns only bounded heavy work:

- file scanning
- parsing
- CSV/JSON writing
- spreadsheet parsing/generation
- optionally some generic row-to-file export work

### Deployment Model

Use a subprocess sidecar first, not a network service.

That means Node invokes a local binary such as:

```bash
icp-sidecar system-logs
```

Advantages:

- no extra service discovery
- no extra port management
- simpler rollout
- easy local fallback to the JS path
- easy to kill on timeout

## Exact Sidecar Contract For System Logs

### Binary Name

```text
icp-sidecar
```

### Primary Command

```bash
icp-sidecar system-logs
```

No separate long-running daemon is required in v1.

### Invocation Model

- Node spawns the binary with `child_process.spawn`
- Node sends one JSON request over stdin
- Rust emits newline-delimited JSON events over stdout
- Rust writes diagnostics only to stderr
- Node closes stdin after sending the request

### stdin Request Contract

All requests are JSON objects.

Common fields:

```json
{
  "op": "list|export|tail",
  "requestId": "req_or_job_id",
  "logDir": "/abs/path/to/backend/logs",
  "processLogFile": "/abs/path/to/nohup.out"
}
```

#### `list`

```json
{
  "op": "list",
  "requestId": "req_123",
  "logDir": "/app/backend/logs",
  "processLogFile": "/app/nohup.out",
  "filters": {
    "limit": 1000,
    "level": "error",
    "search": "timeout",
    "pollId": "1452",
    "errorCategory": "network",
    "source": "app"
  },
  "options": {
    "groupByPoll": true,
    "lookbackMs": 86400000
  }
}
```

#### `export`

```json
{
  "op": "export",
  "requestId": "job_slexp_123",
  "format": "csv",
  "outputPath": "/tmp/integration-control-plane-system-log-exports/job_slexp_123.csv",
  "logDir": "/app/backend/logs",
  "processLogFile": "/app/nohup.out",
  "filters": {
    "limit": 50000,
    "level": "",
    "search": "",
    "pollId": "",
    "errorCategory": "",
    "source": "all"
  },
  "options": {
    "lookbackMs": 86400000,
    "progressEvery": 1000
  }
}
```

#### `tail`

```json
{
  "op": "tail",
  "requestId": "tail_123",
  "processLogFile": "/app/nohup.out",
  "options": {
    "lines": 200,
    "maxBytes": 262144
  }
}
```

### stdout Event Contract

The sidecar writes NDJSON events.

Allowed event types:

- `started`
- `progress`
- `result`
- `completed`
- `error`

#### `started`

```json
{"type":"started","requestId":"job_slexp_123","op":"export"}
```

#### `progress`

```json
{"type":"progress","requestId":"job_slexp_123","processedRecords":1000}
```

#### `result`

Used for `list` and `tail`.

```json
{
  "type": "result",
  "requestId": "req_123",
  "payload": {
    "logs": [],
    "stats": {},
    "pollGroups": []
  }
}
```

#### `completed`

Used for all ops.

```json
{
  "type": "completed",
  "requestId": "job_slexp_123",
  "processedRecords": 52413,
  "fileSizeBytes": 132145221,
  "outputPath": "/tmp/integration-control-plane-system-log-exports/job_slexp_123.csv"
}
```

#### `error`

```json
{
  "type": "error",
  "requestId": "job_slexp_123",
  "code": "PARSE_ERROR",
  "message": "invalid JSON log line",
  "details": {
    "file": "app-2026-03-27.log.gz",
    "line": 10291
  }
}
```

### Exit Codes

- `0`: successful completion with a terminal `completed` event
- `1`: handled failure with a terminal `error` event
- nonzero without terminal event: infrastructure failure or crash

## Failure Model

There are only two categories Node should care about:

### Structured Failure

The sidecar emits an `error` event, then exits.

Node behavior:

- mark job failed
- persist `errorMessage`
- return the existing REST error contract

### Hard Failure

Examples:

- spawn failed
- timeout
- panic / crash
- invalid stdout stream

Node behavior:

- kill the child if needed
- mark job failed with a generic sidecar failure reason
- write stderr output to backend logs

### Timeout Policy

Recommended defaults:

- `list`: 30 seconds
- `tail`: 10 seconds
- `export`: 30 minutes

### Cancellation

Sync request:

- if the client disconnects, Node kills the child

Async job:

- if a later cancel mechanism is added, Node can send `SIGTERM`
- sidecar should terminate cleanly and not leave partial output marked as complete

## Node Integration Plan

### New Backend Helper

Add a Node helper module, for example:

```text
backend/src/services/system-log-sidecar.js
```

Responsibilities:

- spawn process
- serialize stdin request
- parse NDJSON stdout
- collect stderr
- enforce timeout
- translate sidecar errors into JS `Error` objects

### Feature Flag

Add an env flag:

```text
SYSTEM_LOG_SIDECAR_ENABLED=true|false
SYSTEM_LOG_SIDECAR_BIN=/absolute/path/to/icp-sidecar
SYSTEM_LOG_SIDECAR_TIMEOUT_MS=...
```

Default rollout:

- off by default in local/dev initially
- on in staging after validation
- on in prod only after comparison runs

### Fallback Model

Keep the current JS implementation in `backend/src/routes/system-logs.js`.

Routing logic:

- if sidecar disabled, use current JS path
- if sidecar enabled but spawn fails, optionally fall back to JS for sync reads
- for async export jobs, fail closed rather than silently mixing implementations after partial progress

### Mongo Job Updates

For async export:

- Node still creates the export job in Mongo
- Node still owns `/export/jobs/:jobId`
- Node still owns `/export/jobs/:jobId/download`
- Node updates `processedRecords` when the sidecar emits `progress`
- Node marks `COMPLETED` only after `completed`

This keeps the frontend unchanged.

## Suggested Rust Internal Modules

```text
src/main.rs
src/system_logs/mod.rs
src/system_logs/contract.rs
src/system_logs/files.rs
src/system_logs/parser.rs
src/system_logs/filter.rs
src/system_logs/grouping.rs
src/system_logs/export.rs
src/system_logs/tail.rs
```

### Parser Responsibilities

- app log JSON parsing
- access log regex parsing
- metadata extraction
- timestamp normalization
- error-category inference

### Export Responsibilities

- streaming JSON writer
- streaming CSV writer
- escaped output
- progress emission

### Tail Responsibilities

- efficient last-N-lines read
- bounded byte read
- line-number assignment

## Recommended Testing Strategy

### Node-Side Tests

- malformed stdout handling
- stderr-only failure handling
- timeout handling
- client disconnect cancellation
- feature flag fallback

### Rust-Side Tests

- access-log parser tests
- app-log JSON parse tests
- gzip file read tests
- poll grouping tests
- CSV escaping tests
- JSON export tests
- large-file progress tests
- tail semantics tests

### End-To-End Tests

- system logs list with sidecar enabled
- system logs export CSV async job
- system logs export JSON async job
- process tail request
- same outputs compared against current JS behavior on sample fixture logs

## Rollout Plan

### Phase 1

Document and build the sidecar skeleton.

Deliverables:

- Rust binary
- contract parser
- Node spawn helper
- feature flags

### Phase 2

Implement `tail` only.

Why:

- smallest surface area
- low risk
- fast validation of subprocess contract

### Phase 3

Implement `export`.

Why:

- highest user-visible payoff
- currently allocates whole export payloads in JS

### Phase 4

Implement `list`.

Why:

- more logic-heavy than `tail`
- easiest to validate after export path is stable

### Phase 5

Turn on in staging and compare:

- output equality
- memory
- CPU
- elapsed time

### Phase 6

Prod rollout behind flag, org-scoped if needed.

## Reuse Potential In Other Export Or IO Paths

The same sidecar pattern can be reused, but not always with the same binary.

### Strong Reuse Candidates

#### 1. Spreadsheet Sidecar

Target:

- `backend/src/services/lookup-import-export.js`

Why:

- pure buffer-in / buffer-out boundary
- large XLSX parsing/generation is exactly where Rust helps
- no coupling to auth or delivery logic

Recommended command family:

```bash
icp-sidecar spreadsheets
```

Operations:

- `parse-lookups`
- `export-lookups`
- `generate-template`

#### 2. Generic Export Writer Sidecar

Potential targets:

- `backend/src/routes/admin.js`
- `backend/src/routes/alert-center.js`
- `backend/src/routes/events.js`
- optionally later `backend/src/routes/logs.js`

Pattern:

- Node owns DB query
- Node streams rows to sidecar via stdin as NDJSON
- Rust writes CSV/JSON file to output path
- sidecar emits progress and completion events

This is useful only if serialization and file writing are measured bottlenecks.

### Moderate Reuse Candidates

#### Admin Audit Export

Target:

- `backend/src/routes/admin.js`

Why:

- simple record shape
- clean file-writing loop
- predictable CSV output

#### Event Audit Export

Target:

- `backend/src/routes/events.js`

Why:

- cursor-based export already exists
- clean row model
- still lower payoff than system logs

#### Alert Center Export

Target:

- `backend/src/routes/alert-center.js`

Why:

- very similar structure to other exports
- easy to move once a shared writer exists

### Not Good Reuse Candidates

#### Delivery Engine

- `backend/src/processor/delivery-engine.js`

Not a sidecar fit in the first phase because the dominant costs are DB and network, not serialization.

#### Transformation / Secure VM

- `backend/src/services/transformer.js`
- `backend/src/utils/secure-vm.js`

Do not push JS script execution into Rust unless the product is also willing to redesign the transformation model.

## Practical Recommendation

If the team wants the highest chance of success:

1. build only `system-logs` first
2. keep the Node fallback path
3. prove parity and performance in staging
4. then consider `spreadsheets`
5. only after that evaluate whether a shared export writer is worth the operational complexity

## Open Questions For Review

1. Should the first sidecar be checked into this repo or built in a sibling repo?
2. Is the deployment environment comfortable shipping a Rust binary with the Node app artifact?
3. Do we want Node to update Mongo on every progress event, or coalesce updates on a timer?
4. Should sidecar errors be surfaced verbatim to users, or only logged internally?
5. For output equality, do we require byte-identical CSV/JSON, or only semantically equivalent output?
6. Do we want one binary with subcommands, or separate binaries per domain (`system-logs`, `spreadsheets`)?

## Proposed Next Step

When this plan is revisited, the next concrete artifact should be a small implementation RFC for:

```text
Phase 1 + Phase 2:
- system-log-sidecar Node wrapper
- Rust binary skeleton
- `tail` operation
- feature flag and smoke tests
```
