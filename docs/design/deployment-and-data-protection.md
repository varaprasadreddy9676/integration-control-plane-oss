# Deployment package and data protection

Status: design record, decided. Build against it; do not reopen a decision here without a written reason and a version bump of this
document. Companion to [integration-platform-overhaul.md](./integration-platform-overhaul.md) (sections 0.1 and 9) and
[../guides/clickhouse-log-store.md](../guides/clickhouse-log-store.md).

The goal is one thing: **a customer installs Docker, runs one command, and gets a complete, safe product** with nothing else to
install, configure or remember, including backups, restores and upgrades. Everything below serves that.

---

## 0. Principles (these decide every question)

1. **One package.** Every runtime dependency ships inside it and starts with `docker compose up -d`. A customer never installs,
   sizes or tunes MongoDB, a replica set, ClickHouse, a runtime or a scheduler.
2. **Safe by default, configurable by choice.** A customer who never opens a settings page is still protected (backups on, secrets
   generated, nothing exposed). Options exist to widen or replace a default, never to make the first run harder.
3. **Classify every byte.** All stored data is exactly one of: *configuration*, *state*, *history*, *ephemeral* or *derived*
   (section 2). The class decides whether, how and for how long it is backed up. A new collection without a class fails the build.
4. **Back up the source, rebuild the copy.** MongoDB is the source of truth. ClickHouse is a derived copy and is rebuilt, not
   backed up, unless a customer opts in.
5. **A backup is not real until a restore has worked.** Restores are tested automatically, on a schedule, into a scratch database.
6. **The key is separate from the data.** A backup is useless without `GATEWAY_SECRET_KEY` and must never contain it.
7. **No UI-only recovery.** Disasters happen when the app is down. Every recovery action works from the command line; the UI is a
   convenience on top, never the only way.
8. **Extension points, not special cases.** Backup destinations, scopes and notifications are interfaces with implementations.
   Adding Google storage is a new module, as Azure was, not a change to the core (design rule 0.1.2).
9. **Nothing here names a vendor, industry or tenant** except where a product (MongoDB, ClickHouse, S3 protocol) is the subject.

---

## 1. The package

### 1.1 Services

| Service | Role | Default | Notes |
|---|---|---|---|
| `mongodb` | Source of truth | on | Single-node replica set (1.3). Named volume. Not published to the host. |
| `backend` | API, workers, scheduler, backup job | on | Role setting (`api`, `workers`, `all`) per the platform track; `all` by default. Non-root. |
| `stage-runner` | Isolated step execution | on | No network, no secrets, read-only filesystem (exists today). |
| `frontend` | Console | on | Static assets behind a reverse proxy; the API is reached through its own path. |
| `clickhouse` | Log and analytics store | **off** (profile) | Turned on with one setting; see the ClickHouse guide. |
| `backup-restore-test` | Scratch restore verification | via backend job | Not a separate long-running service; the backend runs it against a throwaway database. |

Customers run `docker compose up -d`. A single `./scripts/init-env.sh` (exists) generates secrets once.

### 1.2 Files and volumes

| Item | Location | Backed up | Notes |
|---|---|---|---|
| Secrets and settings | `.env` | **by the customer, separately** | `GATEWAY_SECRET_KEY`, `JWT_SECRET`, `API_KEY`, backup passphrase. |
| Compose files | repository / package | by version control | Image tags are pinned (1.5). |
| MongoDB data | volume `mongodb_data`, `mongodb_config` | via the backup job (not by copying the volume) | Never copy a live volume as a backup. |
| ClickHouse data | volume `clickhouse_data` | no by default (4.6) | Rebuilt from MongoDB. |
| Backups | volume `backups` | is the backup | Local destination root (3.2). |
| Logs | volume `backend_logs` | no | Rotated. |

`docker compose down -v` **deletes every volume**. The operations guide and the compose file comment both say so in the first line.

### 1.3 MongoDB as a single-node replica set

The bundled MongoDB runs as a one-member replica set (`rs0`). Reasons, all required: change streams for the ClickHouse shipper,
a consistent snapshot for backups, and transactions for future features. The package bootstraps it; customers never hear the term.

- Start command `mongod --replSet rs0 --bind_ip_all`; the healthcheck initiates the set if needed and reports healthy only when
  the member is primary, so dependants wait for a usable database.
- The backend connects with `replicaSet=rs0`. The member's host name is the compose service name.
- **Existing standalone installs** are converted once by a documented, idempotent command (`./scripts/enable-replica-set.sh`) that
  takes a backup first, restarts with `--replSet`, initiates, and verifies. Rollback is restoring that backup into the old layout.
- **External MongoDB** (a customer's own) is supported through `MONGODB_URI`. Change-stream and consistent-backup features then
  depend on that server being a replica set or a managed service; the product checks at startup, reports what is missing in plain
  words, and falls back where a fallback exists (ClickHouse polling mode, per-database dump).

### 1.4 Resource, security and network defaults

- Resource guidance in the guide: small install about 2 GB RAM (MongoDB, backend), about 4 GB with ClickHouse. Memory limits are
  set per service so one cannot starve the rest; WiredTiger cache is capped.
- No database port is published to the host. Only the console and API ports are.
- Every container runs as a non-root user where the image allows it; the stage runner keeps its restrictions.
- Healthchecks on every service; `depends_on: condition: service_healthy` orders startup.
- MongoDB has no authentication inside the private network by default (as today). An option adds a generated database user for
  installs where other containers share the network; it is documented, not default, so the first run stays one command.

### 1.5 Versioning and upgrades

- Images are tagged with the product version and **pinned by digest in release compose files**; `latest` is never used.
- Database software versions (MongoDB, ClickHouse) are pinned and tested together with the release.
- `./scripts/upgrade.sh <version>`: (1) refuses to run unless the last backup is younger than a threshold or `--skip-backup` is
  given, (2) takes a backup, (3) pulls images, (4) stops, (5) starts the new version, (6) waits for health, (7) runs post-upgrade
  checks, (8) prints the exact rollback command. Rollback = stop, restore the pre-upgrade backup, start the previous version.
- Schema/data migrations are forward-only and idempotent; a restored backup plus the previous image is the rollback path, so a
  release that needs an irreversible migration says so in its notes and requires the backup step.
- MongoDB major-version upgrades follow a documented sequence (feature compatibility version) and are a separate, announced step.

---

## 2. Data classification

Every collection belongs to exactly one class. The registry lives in code (`backend/src/backup/collection-classes.js`) and a test
fails when the database contains a collection that is not listed, so a new feature cannot silently fall outside backups.

| Class | Meaning | In every backup | Restored | Collections today |
|---|---|---|---|---|
| **configuration** | What an admin set up; loss is a disaster | yes | yes | `organizations`, `org_units`, `users`, `roles`, `api_keys`, `integration_configs`, `integration_revisions`, `inbound_integrations`, `integration_templates`, `event_types`, `event_source_configs`, `lookups`, `ui_config`, `communication_sender_profiles`, `connection_profiles`, `daily_report_config`, `alert_channels`, `gateway_secrets`, `counters` |
| **state** | Needed to resume work exactly where it stopped | yes | yes | `scheduled_integrations`, `pending_deliveries`, `pending_events`, `held_outbound_deliveries`, `failed_deliveries`, `delivery_follow_ups`, `source_checkpoints`, `worker_checkpoint`, `scheduler_state` |
| **history** | Records of what happened; large; retention-bound | by scope (3.3) | if included | `execution_logs`, `delivery_attempts`, `event_audit`, `audit_logs`, `admin_audit`, `user_activities`, `error_logs`, `alert_center_logs`, `scheduled_job_logs`, `daily_report_logs`, `failure_report_state` |
| **ephemeral** | Short-lived or per-process; meaningless after a restore | never | no (recreated) | `processed_events`, `rate_limits`, `scheduler_locks`, `scheduled_job_locks`, `log_store_lease` |
| **derived** | A copy that can be rebuilt | never | no (rebuilt) | `log_store_checkpoint`, and everything in ClickHouse |

Rules:
- **State is restored with configuration**, never alone: scheduled sends, held deliveries and the dead-letter queue refer to
  configuration that must exist.
- A restore of *configuration + state* without *history* is a valid, fast recovery; the product says what is missing.
- After a restore, the product repairs known drift automatically (counters, leases, stuck PROCESSING rows already handled by the
  workers) and reports anything it cannot.
- The registry also records, per collection, the fields that hold secrets, so the encryption-at-rest layer and the backup layer
  agree on what is sensitive.

---

## 3. Backups

### 3.1 What a backup is

A **backup set** is one directory/object prefix `backup-<UTC time>-<id>/` containing:

| File | Content |
|---|---|
| `data.archive.gz.enc` | A `mongodump --archive --gzip` stream, encrypted (3.6), of the selected scope |
| `manifest.json` | Written **last**; its presence marks the set complete (3.7) |
| `manifest.sig` | HMAC of the manifest with a key derived from `GATEWAY_SECRET_KEY` |

The manifest records: `formatVersion`, product version, MongoDB version, creation time, trigger (`schedule` / `manual` / `pre-upgrade`
/ `pre-restore`), scope (classes and history window), per-collection document counts and byte sizes, SHA-256 of every file, the
encryption parameters (algorithm, KDF and its parameters, salt, nonce scheme), and a **key check value**: an HMAC of a fixed string
under a key derived from `GATEWAY_SECRET_KEY`, which lets a restore verify it has the right key **without** the key being stored.

### 3.2 Destinations (extension point)

```
interface Destination { id, type, test(), put(name, stream, size), get(name), list(prefix), delete(name), stat(name) }
```

| Type | Config | Notes |
|---|---|---|
| `local` | sub-folder under the mounted backup volume | The host path is fixed in compose; the UI can only choose a sub-folder. Path traversal is rejected. |
| `s3` | endpoint, bucket, prefix, region, access key, secret, path-style flag | Any S3-compatible service. Multipart upload; the sample least-privilege policy in the guide allows only the bucket prefix. |
| `azure` | storage account, container, prefix, account key, endpoint | Azure Blob Storage, uploaded in blocks. |
| `sftp` | host, port, user, key or password, remote path, host-key fingerprint | Host key pinned; unknown host keys are refused. |

Rules for every destination:
- `put` writes under a temporary name and **commits only when the manifest is written last and its checksums verify** against what
  the destination reports. A crash or cut connection leaves an incomplete set that is never listed as a backup and is cleaned up.
- Several destinations can be active at once (for example local and S3). A run succeeds only if **at least one off-machine
  destination succeeded when one is configured**; otherwise the run is reported as partial, with the reason.
- Destination secrets are stored encrypted (the same at-rest layer as integration credentials), masked in every API response, and
  never logged.
- Adding a destination type is a new module implementing the interface plus a field schema; the settings page renders it from the schema.

### 3.3 Scope (what to back up)

| Scope | Includes | Typical use |
|---|---|---|
| **Essential** | configuration + state | Fast, small; the default minimum, always included |
| **Essential + history** | the above + history classes for the last *N* days (1 to 365) | Customers who need logs after a restore |

- ClickHouse is not a scope. A separate switch **"Also back up ClickHouse"** (default off) uses ClickHouse's own `BACKUP` command to
  a disk or S3-compatible destination; it exists to speed recovery, not to protect data (4.6).
- The history window is applied by creation time per collection through the registry; collections without a usable time field are
  included whole or excluded by registry rule, never guessed.

### 3.4 Strategy and schedule

- Presets: hourly, every 6 hours, daily (default, 02:00 server time), weekly; plus a custom time of day and time zone.
- **Retention** is generational and explicit: keep *D* daily, *W* weekly, *M* monthly (defaults 7, 4, 3). The most recent successful
  set is never deleted, and deletion of old sets happens only **after** a newer set has verified successfully.
- **Missed runs** (server was off): run once at the next start, not once per missed slot.
- **Concurrency:** one backup at a time, enforced by a lease document (the pattern the log shipper already uses), so several
  backend instances never run it twice.
- **Duration and resource limits:** a maximum duration (default 4 hours) after which the run is aborted and reported; the dump
  runs at low priority with a read preference for the secondary where one exists; disk space on the local destination is checked
  first (a backup is refused, with a clear message, if it could not fit).
- **Pre-event backups:** `pre-upgrade` and `pre-restore` sets are taken automatically and are exempt from generational pruning for 30 days.

### 3.5 Consistency

- Bundled MongoDB (a dedicated instance): `mongodump --oplog` of the whole instance gives a point-in-time-consistent set even
  while deliveries run. Restore uses `mongorestore --oplogReplay`.
- Shared or external MongoDB with other databases: `--oplog` cannot be combined with a single-database dump, so the product dumps
  the one database without a global point in time. The manifest records `consistency: "per-database"`; the guide recommends the
  managed service's own snapshot for such installs, and the restore flow runs the same repair steps (section 2, rules).
- The job refuses to proceed (does not silently degrade) if the consistency mode a customer selected is unavailable.

### 3.6 Encryption

- **Always encrypted before leaving the process** for any non-local destination; local backups are encrypted by default and may be
  switched off with a visible warning.
- AES-256-GCM, chunked streaming (64 MiB chunks, per-chunk nonce derived from a counter, authentication tag per chunk), so memory
  stays bounded and a flipped byte anywhere is detected on read.
- The key is derived from a **backup passphrase** (set once; stored encrypted in settings and also required in `.env` for
  command-line restores) with scrypt and a per-backup salt. The passphrase is separate from `GATEWAY_SECRET_KEY` so each can be
  rotated and escrowed independently.
- `formatVersion` in the manifest lets later versions read old backups; a restore of an unknown newer format refuses with a clear message.

### 3.7 Integrity and verification

- SHA-256 per file in the manifest; verified after upload (against the destination's reported size and checksum where available)
  and again before any restore.
- **Manifest last:** a set without a valid manifest is not a backup.
- **Scheduled test restore** (default weekly, configurable): restore the latest set into a scratch database
  `restore_test_<id>`, compare per-collection counts with the manifest, run a small integrity query set (every integration has an
  organisation, no orphan steps, key check value passes), then drop the scratch database. The result is stored and shown.
- A failed or skipped test restore raises an alert and turns the page's health indicator amber.

### 3.8 Monitoring and alerts (through the existing alert center)

| Condition | Severity |
|---|---|
| No successful backup in 24 hours (or 2× the schedule interval) | high |
| Last run failed or partial | high |
| Only the same machine is configured as a destination | warning (persistent banner) |
| Destination unreachable on **Test connection** or in a run | high |
| Test restore failed, or none for 14 days | high |
| Backup volume above 80% full | warning, above 90% high |
| Passphrase or key-confirmation missing | warning |
| Backup took more than twice its usual time | warning |

---

## 4. Restore

### 4.1 Four modes

| Mode | Where | When | Notes |
|---|---|---|---|
| **A. Full restore (CLI)** | `./scripts/restore.sh` | Disaster, new machine, migration | Works with the app down. The reference implementation; the UI calls the same code. |
| **B. Guided restore (UI)** | Settings → Backups | Fixing a mistake while the app is up | Guards below. |
| **C. Test restore** | Scheduled job or button | Verification | Scratch database only; never touches live data. |
| **D. Partial restore** | CLI or UI | One integration, one organisation | Restores into a scratch database, then imports the chosen documents through the normal import path (so validation and encryption apply). |

### 4.2 Full restore procedure (mode A)

1. Verify the backup: manifest present and signature valid; every file's checksum matches.
2. Verify the key: derive the key check value from the current `GATEWAY_SECRET_KEY` and compare with the manifest's. **Refuse to
   continue on a mismatch** and say which key is wrong (restoring unreadable credentials is worse than not restoring).
3. Verify the passphrase decrypts the first chunk.
4. Take a `pre-restore` backup of the current state (skipped only with `--no-pre-backup` on an empty target).
5. Put the backend in maintenance mode (API returns a clear 503 with a message; workers stop claiming work).
6. Restore with `mongorestore --drop --oplogReplay` (or per-collection for partial scope) into the target.
7. Run the repair step: recreate indexes, reset leases and checkpoints that point to a different era, reset `PROCESSING` rows
   older than the restore point, re-run the ClickHouse backfill window if ClickHouse is enabled.
8. Start workers, leave maintenance mode, run the post-restore health checks, print a report (counts per collection against the
   manifest, anything repaired, anything that needs a human).
9. A failed step before step 6 changes nothing; after step 6, the report states exactly where it stopped and how to resume or roll
   back to the `pre-restore` set.

### 4.3 Guided restore in the UI (mode B) adds

- A list of sets with scope, size, age and the date of the last successful test restore for that set.
- **Preview:** a test restore into a scratch database with counts and the difference from the live database.
- Typed confirmation (the organisation or product name), an automatic `pre-restore` backup, and a maintenance-mode banner while it runs.
- Only a super admin can start it; it is audited (who, which set, result).

### 4.4 Recovery targets (stated, not promised beyond them)

| Scenario | RPO (data lost) | RTO (time to recover) |
|---|---|---|
| Container or host restart | none | minutes (healthchecks) |
| Corrupted or deleted data, daily schedule | up to 24 h | minutes to an hour for typical sizes |
| Disk loss with an off-machine destination | up to the schedule interval | the time to provision a machine plus restore |
| Disk loss with only a local destination | **everything** | not recoverable; the product warns about this configuration |
| Lost `GATEWAY_SECRET_KEY` | n/a | stored credentials are unrecoverable; the key is escrowed separately (5) |
| Customer needs less than 24 h | choose hourly; or point-in-time using the retained oplog window (documented, advanced) | |

Sizes and times are measured and published per release from the restore test suite (section 8), not estimated by hand.

### 4.5 After a restore: what is not restored

Ephemeral data is recreated. In-flight HTTP requests at the moment of the backup are gone; deliveries in state `PROCESSING` are
reset and retried under their normal policy, so a restore can cause a small number of repeated sends. This is stated in the
guide and in the restore report. (Integrations that must never send twice should set their send policy to at-most-once, per the
overhaul doc.)

### 4.6 ClickHouse

- **Default: no backup.** ClickHouse is rebuilt from MongoDB by `clickhouse-backfill.js` and checked with `clickhouse-verify.js`; both
  run automatically as step 7 of a restore when ClickHouse is enabled.
- **Optional:** ClickHouse's native `BACKUP ... TO Disk|S3(...)` on a schedule, to shorten recovery when history is very large.
  Its destination and retention are configured beside the MongoDB ones and monitored the same way.
- Rebuild time is published from the benchmark suite; the guide tells customers that the console reads fall back to MongoDB
  (`LOGS_STORE=mongo`) while the rebuild runs, so the product stays usable.

---

## 5. Keys, secrets and configuration

| Secret | Where it lives | Backed up by | Loss means |
|---|---|---|---|
| `GATEWAY_SECRET_KEY` | `.env` | **customer, separately**, in a vault or password manager | stored integration credentials unrecoverable |
| Backup passphrase | `.env` and encrypted in settings | **customer, separately** | backups unreadable |
| `JWT_SECRET` | `.env` | with `.env` | users must sign in again; nothing lost |
| `API_KEY` | `.env` | with `.env` | rotate it |
| Destination credentials | settings (encrypted at rest) | the backup itself (readable only with the key) | re-enter them |

- **Key escrow prompt:** after install and after any key change the console asks an admin to confirm the key was saved
  elsewhere; the Backups page shows the confirmation date. This is a reminder, not a gate.
- **Key rotation** uses the existing re-encryption script (`backend/src/scripts/rotate-gateway-secret-key.js`, which already writes a timestamped backup of the collection before it rewrites it); the job also takes a full backup set first; backups taken
  under the old key are readable only with the old key, and the manifest's key check value tells the restore which one it needs.
- **Configuration precedence:** environment variables win, then settings in the UI, then defaults. A value set by environment is shown
  read-only in the UI with its source. This serves installs managed as code.
- **Configuration as a portable backup:** the existing export of integrations remains a second, human-readable way to keep
  configuration, useful for moving between environments. It never contains secrets in clear text.

---

## 6. Settings, API and UI

### 6.1 Settings model (`system_config`, `schemaVersion` carried)

```json
{
  "backup": {
    "enabled": true,
    "schedule": { "preset": "daily", "time": "02:00", "timeZone": "UTC" },
    "retention": { "daily": 7, "weekly": 4, "monthly": 3 },
    "scope": { "history": { "enabled": false, "days": 30 } },
    "destinations": [ { "id": "local-1", "type": "local", "path": "default", "enabled": true } ],
    "encryption": { "enabled": true },
    "testRestore": { "enabled": true, "every": "weekly" },
    "clickhouse": { "enabled": false },
    "keyEscrowConfirmedAt": null
  }
}
```

The default is a daily local backup keeping 7, test restore weekly, encryption on. Secrets inside `destinations` are stored encrypted.

### 6.2 API (all under the system-config permission family; every call audited)

| Endpoint | Purpose |
|---|---|
| `GET /backups/settings` | Settings with secrets masked and each value's source (default / ui / env) |
| `PUT /backups/settings` | Validate and save (one validator, one error envelope) |
| `POST /backups/destinations/test` | Write, read back and delete a small file; report latency and a plain-language result |
| `POST /backups/run` | Run now (rate-limited; refuses while one is running) |
| `GET /backups` | History and the list of restorable sets |
| `GET /backups/:id` | Manifest summary, verification and test-restore status |
| `POST /backups/:id/verify` | Re-verify checksums and decryptability |
| `POST /backups/:id/test-restore` | Scratch restore with the comparison report |
| `POST /backups/:id/restore` | Guided restore (super admin, typed confirmation token, maintenance mode) |
| `GET /backups/health` | The state the page and the alerts use |

Permissions: a dedicated `backup:manage` permission, held by `SUPER_ADMIN` only by default. Reading health needs `system:health`.

### 6.3 The page (Settings → Backups)

Sections in order: **Health** (last success, next run, size, last test restore, key escrow state, warnings), **What to back up**,
**When**, **Where** (destinations list with Test connection), **Encryption**, **History** table with Run now, **Restore** (guided).
Plain words, defaults pre-filled, nothing requires a decision on first view (the config-screens-stay-clean rule applies: settings
only, no log viewer).

---

## 7. Failure modes (each has a defined behaviour and a test)

| Failure | Behaviour |
|---|---|
| Destination unreachable | Run fails or is partial with the reason; retried next slot and once after 15 minutes; alert |
| Disk full on local destination | Refused before starting; clear message; alert |
| Process killed mid-backup | Incomplete set (no manifest) is ignored and cleaned up; the next run proceeds |
| Upload truncated or corrupted | Checksum mismatch after upload fails the run; the bad object is deleted |
| Wrong `GATEWAY_SECRET_KEY` at restore | Refused at step 2 with a precise message |
| Wrong or missing passphrase | Refused at step 3 |
| Backup file tampered with | Chunk authentication or signature fails; restore refuses |
| Two instances start a backup | The lease allows one; the other waits or skips |
| Clock skew or server timezone change | Schedule uses the configured zone; the last-run record prevents double runs |
| Backup of a very large collection | Streamed; bounded memory; duration cap with a clear report |
| Replica set not available | Backup mode degrades only where the manifest records it and the customer allowed it; otherwise refuses |
| ClickHouse down during restore | Restore completes on MongoDB; the backfill is queued and reported |
| Restore interrupted after the drop | Report states the stage; the `pre-restore` set is the rollback |
| New collection added without a class | The build fails (section 2 test) |

---

## 8. Test plan (the suite that makes this stay finished)

All integration tests run against **real** services in containers (MongoDB replica set, MinIO as S3, an SFTP server), never mocks of
the thing under test.

1. **Classification test:** every collection in a freshly migrated database has a class; the registry has no entry for a
   collection that does not exist.
2. **Round trip:** populate a realistic dataset, back up each scope, wipe, restore, and compare per-collection documents (counts and
   content hashes) against the original for the classes that should be restored; ephemeral and derived are absent as specified.
3. **Consistency under load:** run a backup while a writer inserts, updates and deletes continuously; restore; assert it matches one
   point in time (no document partially updated across the oplog boundary; counts equal what the manifest claims).
4. **Encryption:** wrong passphrase, wrong key, flipped byte in the first, middle and last chunk, truncated file, reordered chunks,
   replayed old manifest, edited manifest: each is detected and refused with the right message.
5. **Destinations:** local, S3, SFTP, each for put/get/list/delete/test, multipart and large objects, interrupted upload,
   permission-denied, bucket missing, host key changed; the temp-name-then-manifest commit is never visible as a complete set early.
6. **Retention:** generational pruning keeps what it should, never deletes the latest good set, never deletes before the newer set
   verifies, handles a destination that fails to delete.
7. **Scheduler:** missed runs, double starts (lease), timezone/DST, run-now during a run, duration cap.
8. **Restore:** full, guided, partial and test modes; interrupted at every numbered step; the `pre-restore` rollback; maintenance
   mode behaviour; repair step (leases, counters, stuck rows).
9. **Upgrade:** `upgrade.sh` from the previous release with a populated dataset, then rollback by restore; the converted-standalone
   path of `enable-replica-set.sh`.
10. **ClickHouse:** wipe ClickHouse, restore MongoDB, run the automatic backfill and verify, assert zero differences.
11. **Security:** secrets never appear in API responses, logs, error messages or manifests; permission checks on every endpoint;
    path traversal on the local destination; the key and passphrase are never inside a backup (grep the archive).
12. **Performance and size benchmark:** published per release: backup time, size and restore time at small, medium and large
    datasets, feeding the recovery table in 4.4.
13. **A weekly production-like drill in CI:** the whole package starts from scratch, a scenario runs, a backup is taken, the stack
    is destroyed, rebuilt from the backup, and a smoke test passes.

A change to anything in this document must come with the test that would have caught the problem.

---

## 9. Build plan

| Phase | Scope | Exit test |
|---|---|---|
| **D1: package** | Compose overlay: MongoDB replica set, backend wired to ClickHouse settings, healthchecks, pinned versions, `enable-replica-set.sh`, init and upgrade scripts, the operations guide skeleton | `docker compose up -d` from scratch works; the shipper uses a change stream; test 9 |
| **D2: classification** | Collection registry and its build-failing test | test 1 |
| **D3: backup engine** | Dump, encryption, manifest, local and S3 destinations, retention, lease, scheduler; CLI `backup.sh` | tests 2–7 |
| **D4: restore** | `restore.sh`, repair step, key and passphrase checks, scratch test restore, partial restore | tests 8 and 10 |
| **D5: settings, API, page** | Settings model, endpoints, permissions, audit, the UI, SFTP destination | tests 5, 11 and UI tests |
| **D6: monitoring** | Alerts, health endpoint, banners, key escrow prompt | alert tests |
| **D7: drills and benchmarks** | CI drill, published sizes and times, optional ClickHouse native backup | tests 12 and 13 |

Each phase ships alone, has its own rollback (feature-flagged settings; no phase changes how existing data is stored), and
D1–D4 deliver a complete, safe product before any UI exists.

---

## 10. Decisions and the reasons (so they are not reopened)

| Decision | Reason | Rejected alternative |
|---|---|---|
| MongoDB bundled as a single-node replica set | Needed for change streams, consistent backups and transactions; invisible to the customer | Standalone (blocks ClickHouse streaming and consistent dumps) |
| Back up MongoDB only; rebuild ClickHouse | One source of truth halves the surface and the restore time risk | Back up both by default (two things to keep consistent) |
| `mongodump --oplog` for bundled installs | Point-in-time consistent without stopping the app | Volume snapshot (not safe for a live database), stopping the app (downtime) |
| Application-level encryption with a separate passphrase | Works for any destination; independent rotation and escrow | Relying on destination-side encryption alone |
| Manifest written last, key check value, signatures | A partial set can never look complete; wrong-key restores are refused before they start | Trusting the presence of the archive |
| Destinations behind an interface | Google and others are additions, not changes | S3-only |
| CLI first, UI on top | Recovery must work with the app down | UI-only recovery |
| Default-on daily local backup | A customer who never visits the page is still protected; the page then nudges toward off-machine | Opt-in backups |
| Collection registry that fails the build | Prevents the quiet failure of new data missing from backups | A written list |
| Generational retention | Matches real recovery needs; bounded storage | Keep-N only |
| Test restore on a schedule | The only evidence that backups work | Trusting successful writes |

### Open questions for the owner (with a recommendation each)

1. Default history window in the "Essential + history" scope: **30 days** (matches the body retention in ClickHouse).
2. Default local retention: **7 daily, 4 weekly, 3 monthly**, about 2 GB of the local volume at typical sizes; revisit after the benchmark.
3. Include SFTP in the first release or after S3: **after** (phase D5), since S3-compatible covers most targets.
4. Optional point-in-time recovery (oplog tailing) as a supported feature: **document as advanced, do not build in this track**.
5. Hosted offering: the same package runs it; managed backups there are a product decision outside this document.

---

## 11. Out of scope

Multi-node MongoDB or ClickHouse clustering and high availability; cross-region replication; backup of customer-side systems;
per-tenant backup and restore in a shared installation (partial restore in 4.1 D covers one tenant's documents, a tenant-level
backup product is a separate design); legal retention policy tooling.
