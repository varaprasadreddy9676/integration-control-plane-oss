# Backups

Super admins configure backups with `GET/PUT /api/v1/admin/backups` (the console screen is coming).
Backups are **off** until you turn them on.

## What is saved, and why it stays small
| Copy | When | Contents | Kept |
|---|---|---|---|
| State | every night | every collection except the two big log ones | 14 |
| Log slice | every night | only log rows added since the last slice (plus the last hour, to catch late updates) | 35 days |
| Log baseline | first run, then monthly | full `execution_logs` and `event_audit` | 2 |

Each copy is a gzip file of JSON lines made with the database driver itself (no `mongodump` needed).
After saving, the gateway reads the file back from the destination, restores it into a scratch database,
checks the file's checksum and the document counts, and drops the scratch database. A copy that fails the
check is shown as a warning and nothing is pruned that run.

## Settings
`enabled`, `timeOfDay` (server time zone), `destination`, `keepStateCopies`, `keepLogDays`, `restoreCheck`.
`destination` is `{ "type": "local", "path": "/backups" }`. In Docker, `/backups` is a named volume;
set `BACKUP_HOST_DIR` to a folder (owned by uid 1001) or a mounted drive to keep backups elsewhere.
`POST /admin/backups/test-destination` writes and reads back a small file. `POST /admin/backups/run` starts one now.

Backups on the same disk as the database do not protect against losing the machine: point the folder at
another drive, or copy the folder off the machine.

## Restore
```bash
npm run backup:restore -- --list                         # what would be restored, in order
npm run backup:restore -- --into restored_check          # into another database, to look first
npm run backup:restore -- --into <live database> --yes   # over the live one; stop the gateway first
```
Order: newest baseline, log slices oldest to newest, newest state copy. Documents already present are left alone.

## Adding another destination (for example S3)
Add `backend/src/services/backups/destinations/<type>.js` returning `{ type, describe, put, get, list, remove, test }`
and register it in `destinations/index.js`.
