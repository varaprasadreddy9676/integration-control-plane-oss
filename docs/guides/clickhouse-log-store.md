# The ClickHouse delivery-log store

MongoDB `execution_logs` remains the source of truth. One background shipper
copies complete Mongo documents and `delivery_attempts` into ClickHouse; request
handlers and delivery writers never call ClickHouse. The trace and health reads
can use the ClickHouse projection when `LOGS_STORE=clickhouse`.

The decision record is [the overhaul document §9.1](../design/integration-platform-overhaul.md).

## Data flow and modes

On a replica set, the shipper watches inserts, updates and replacements with
`fullDocument: updateLookup`. It ignores Mongo delete events; ClickHouse rows
expire through table TTL. A resume token is stored in `log_store_checkpoint`
after ClickHouse accepts a batch. Replaying after a crash or outage is therefore
at-least-once; `ReplacingMergeTree(version)` and explicit `argMax` reads make
replays safe without `FINAL` or background merges.

Change streams require MongoDB replica-set mode. On a standalone MongoDB server,
or when change streams are unavailable, the shipper falls back to polling
`execution_logs` by `(updatedAt, _id)` and `delivery_attempts` by
`(attemptedAt, _id)`. Polling uses a short overlap and relies on versioned
deduplication. The Mongo index `{ updatedAt: 1, _id: 1 }` supports this scan.
Log mutations, including stage and follow-up updates and maintenance scripts,
must update `updatedAt` for the poll fallback to observe them.

Only one backend instance holds the Mongo lease at a time. Lease expiry allows
another instance to take over. If the saved resume token expires with the oplog,
the shipper logs a warning and gap event, catches up from its last shipped
watermark, then opens a fresh stream.

## Setup and cutover

1. Configure ClickHouse and create the schema. The setup script creates the
   database, versioned `delivery_logs` table and `delivery_attempts` table. If
   it finds the earlier plain `MergeTree` layout or missing columns, it copies
   the old rows into a new versioned table and exchanges the tables. The old
   table is retained as `<table>_legacy` for inspection.
2. Set `LOGS_STORE=mongo`, set `CLICKHOUSE_URL`, and leave `LOGS_SHIPPER` enabled.
   The shipper populates the analytics copy while reads stay on MongoDB.
3. Backfill existing history, then verify counts and sampled traces:

   ```bash
   node backend/scripts/clickhouse-backfill.js --since 2026-01-01 --rate 2000
   node backend/scripts/clickhouse-verify.js --since 2026-01-01 --sample 50
   ```

   Both scripts accept `--org`; backfill also supports `--until` and `--dry-run`.
   Backfill is checkpointed in Mongo and can run while the shipper is active.
4. Set `LOGS_STORE=clickhouse` only after the verifier reports no differences.
   MongoDB remains authoritative and available for rollback.

## Configuration

| Variable | Default | Meaning |
|---|---:|---|
| `LOGS_STORE` | `mongo` | Store for supported analytics reads |
| `LOGS_SHIPPER` | `true` | Start the background shipper when ClickHouse is selected |
| `LOGS_SHIPPER_MODE` | `auto` | `auto`/`change-stream` or `poll` |
| `LOGS_SHIPPER_INTERVAL_MS` | `2000` | Poll interval and retry base delay |
| `LOGS_SHIPPER_LEASE_MS` | `15000` | Mongo lease lifetime |
| `CLICKHOUSE_URL` | unset | ClickHouse HTTP endpoint; required when ClickHouse is selected |
| `CLICKHOUSE_DATABASE` | `integration_gateway` | Database to create/use |
| `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` | `default` / empty | ClickHouse credentials |
| `CLICKHOUSE_TABLE` | `delivery_logs` | Versioned delivery table |
| `CLICKHOUSE_BATCH_SIZE` | `200` | Maximum rows shipped in a batch |
| `CLICKHOUSE_TIMEOUT_MS` | `15000` | Per-request timeout |

Health output exposes shipper mode, queue/write/failure counts, lag, lease owner
and last error. It does not expose ClickHouse credentials.

## Outages, retention and rollback

ClickHouse errors leave the Mongo checkpoint unchanged. The shipper stops
pulling, retries with exponential backoff capped at 60 seconds, and resumes from
the stored token or watermark when ClickHouse is available. Since delivery
writers only write MongoDB, a slow or unavailable ClickHouse cannot delay or
fail a delivery. The shipper holds only a bounded batch in memory.

The demo installer starts with Mongo reads, then runs schema setup, backfill,
and verification before switching `LOGS_STORE` to ClickHouse. In the running
demo, each log read checks ClickHouse availability and falls back to MongoDB
when the copy is unavailable; it returns to ClickHouse reads after recovery.
The Services strip reports ClickHouse as degraded while MongoDB serves reads.
Checkpoint lag over one minute is shown as a warning with its age. Backend
health remains HTTP 200 for a ClickHouse-only outage.

The demo ClickHouse container has a 768 MiB memory limit. Its server memory cap
is 307 MiB (about 40% of that limit), mark cache is 64 MiB, and merge and
background schedule pools each use one thread. Combined configured service
limits are about 3.02 GiB with ClickHouse enabled, leaving about 0.98 GiB of a
4 GiB VM for the operating system and short-lived activity. These are configured
container limits, not a measured 4 GiB VM workload guarantee; the local Docker
host used for this work has more than 4 GiB available.

The delivery table retains rows for 13 months. Request, response, payload,
step, stage and follow-up body columns expire after 30 days. Mongo deletions are
not mirrored; ClickHouse TTL controls the analytics copy's retention.

### Bounded body storage

Mongo log writes redact configured sensitive values first, then bound every stored
body-like field (request/response bodies, payload copies, steps, traces and results).
The default is 256 KiB per field and 1 MiB of body content per document. Oversized
values keep a UTF-8-safe head and tail plus `truncated`, `originalBytes` and a SHA-256
digest; truncated JSON is represented by a JSON marker object with
`contentType: "application/json"`. Delivery still uses the original in-memory
request and response. Set `LOG_BODY_FIELD_LIMIT_BYTES` or
`LOG_BODY_DOCUMENT_BUDGET_BYTES` to override the byte limits. The final document
safety limit is 12 MiB (`LOG_DOCUMENT_SAFETY_LIMIT_BYTES`); if optional fields
still exceed it, the largest are omitted and listed in `logTruncation`.

Replay of a stored, truncated request is refused with HTTP 409 and
`REPLAY_TRUNCATED` unless the original event can be loaded from its event store.
ClickHouse mapping treats truncation markers as ordinary JSON and keeps the
existing 30-day body-column retention.

To roll back, set `LOGS_STORE=mongo`. This changes reads immediately; the
shipper can remain enabled to keep the ClickHouse copy current. No Mongo data is
removed. Stop the shipper with `LOGS_SHIPPER=false` if the ClickHouse copy is no
longer needed. Keep the legacy table until its copied rows and schema have been
reviewed; it is not automatically dropped.

## Tests

The live ClickHouse and MongoDB tests use per-suite throwaway databases. The
MongoDB test URI must point to a disposable replica set for change-stream tests.
The required run is:

```bash
cd backend/test
CLICKHOUSE_URL=http://127.0.0.1:4723 npx jest tests/clickhouse tests/logs-store
```

## Known limits (read before turning it on)

These came out of an adversarial review of the shipper. None loses a delivery (MongoDB stays the source of truth), but each
changes what ClickHouse shows or how you roll it out.

- **First start needs a backfill.** A fresh shipper has no saved position, so it only sees changes from now on. Start the shipper
  first, then run `clickhouse-backfill.js`, then `clickhouse-verify.js`. Starting the backfill before the shipper can miss changes
  made in between.
- **Change streams need a MongoDB replica set.** Without one the shipper falls back to polling `updatedAt`. In polling mode a
  change to a `delivery_attempts` document that does not move its `attemptedAt` (for example the base64 scrub) is not seen; use the
  replica set for full coverage.
- **Deletes are not copied.** Deleting a log in MongoDB leaves its ClickHouse row until the 13-month TTL removes it.
- **Bodies age out at 30 days** (request, response, payloads, steps). Searching response text only matches rows younger than that.
- **Long integration lists in filters** are sent as one query parameter per id. Keep a single filter under about 200 ids.
- **A document ClickHouse refuses** is skipped and counted (`skipped` in the shipper status) and logged with its id, so one bad
  document cannot block shipping. Investigate any non-zero `skipped`.
- **Versions** are the document's own `updatedAt` in milliseconds. Every writer that changes a log must set `updatedAt`
  (the ones found so far were fixed; a new writer that forgets will not be picked up in polling mode).
- **Reads are bounded, not free.** Trace is keyed by organisation and creation time; health, stats and summary read only the
  columns they need. On very large organisations keep date windows tight.

How MongoDB and ClickHouse are packaged, backed up, restored and upgraded (including why ClickHouse needs no backup of its own
and the MongoDB replica set this guide assumes) is in
[the deployment and data protection design](../design/deployment-and-data-protection.md).
