# Scheduled backups (settings screen, pluggable destinations)

Status: design. Replaces any hand-written backup script on a server.

## What the operator sees
Settings, then Backups. One screen, plain words:
- **Backups on/off** and **time of day** (server time zone).
- **Where to keep them**: a folder on this server (default) or, later, S3 / any S3-compatible store.
  A "Test this place" button writes and reads back a small file.
- **How long to keep them**: settings and state copies (default 14), recent logs (default 100 days).
- **Check each backup by restoring it** (default on): the gateway restores into a scratch database,
  compares counts, drops it, and shows pass or fail.
- **Back up now** button, and a list of recent runs: when, size, kept where, restore check result.
No collection names, no cron syntax, no tool paths.

## What gets backed up (kept small on purpose)
Three kinds of copy, because most of the size is logs that never change after a few days:
1. **State copy** (nightly): every collection except the big append-only log ones. Small.
2. **Log slice** (nightly): only log rows from the last 3 days (late status updates are caught by the overlap), by `_id` time.
3. **Log baseline** (first run, then monthly): the full log collections, so slices have something to sit on.
Which collections count as "big logs" is a code default (`execution_logs`, `event_audit`), not a UI question.
Restore order: newest baseline, then slices oldest to newest, then newest state copy.

## How (no external tools)
- Engine uses the MongoDB driver only: stream documents as Extended JSON lines, gzip, hand the stream to the destination.
  Works the same in Docker and on a bare install; no `mongodump` needed in the backend image.
- **Destination interface**: `put(name, stream)`, `get(name)`, `list(prefix)`, `remove(name)`, `test()`.
  Built in: `local` (folder) and `s3` (bucket, prefix, region, optional endpoint; the secret key is stored encrypted with the backup settings and never returned).
- **Scheduling**: one due-time timer for the next run (no polling; follows the no-polling guard), re-armed after each run and when settings change.
- **Settings** live in instance settings key `backups` (history kept by the existing settings history). Secrets via the existing secret store.
- **Runs** are recorded in `backup_runs` (start, end, kind, destination, bytes, counts, restore check, error). A failed run or failed restore check raises an alert-center alert.
- **Restore** stays a command line step for now (`npm run restore-backup -- <run>`), because it is destructive; the UI shows the exact command. A guided UI restore can follow.
- Prune after a successful run only, per kind, by the retention numbers.

## Phases (each shippable)
1. Engine, local destination, `backup_runs`, API (`GET/PUT /api/v1/backups/settings`, `POST /backups/run`, `GET /backups/runs`, `POST /backups/test-destination`), timer, restore check, CLI restore, tests.
2. Settings screen.
3. S3 destination (adds the AWS SDK client; the only new dependency).
4. Alert on failure; setup docs; changelog.

## Out of scope
Encrypting archives with a passphrase (destination-level encryption such as S3 SSE is enough to start), point-in-time recovery, restoring from the UI.
