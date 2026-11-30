# Cleanup evidence

- The original run's `finally` block removed temporary organizations but left
  scheduled rows in Mongo. The runner now deletes only rows whose `orgId` and
  exact generated `payload.marker` belong to the active suite run.
- Before the cleanup fix was exercised, `isolated-historical-project` contained 424 suite rows
  under deleted org IDs 27–48: 422 scenario rows and two long-send companion
  reminders. All 22 organization documents were absent, and all rows matched
  the suite's scenario marker shape. Deleted exactly those 424 rows.
- During the initial 45-scenario Group A + B run, `mongoDeleteSuiteRows`
  rejected underscore suffixes in `invalid-scheduled-dates` markers (e.g.
  `empty_string`), leaving 28 rows in deleted org 63. Fixed the marker suffix
  pattern in `helpers.js` (`[a-z0-9_-]+`), deleted those exact 28 suite rows
  via `mongoDeleteSuiteRows(63, markers)`, and re-ran `invalid-scheduled-dates`
  live (org 67: 2 suite scheduled rows deleted in `finally`).
- Verified in MongoDB after the final run:
  - `db.organizations.find({ name: /scheduled torture/i }).count()` -> `0`
  - `db.scheduled_integrations.find({ 'payload.marker': { $exists: true } }).count()` -> `0`
  - `db.scheduled_integrations.find({ orgId: { $gte: 63 } }).count()` -> `0`
  - `db.system_config.findOne({ _id: 'main' })` -> `null` (restored cleanly)
- Verified all five `isolated-historical-project` services healthy (`isolated-historical-project-backend-1`,
  `isolated-historical-project-mongodb-1`, `isolated-historical-project-clickhouse-1`, `isolated-historical-project-frontend-1`,
  `isolated-historical-project-stage-runner-1`) and no leftover `isolated-historical-project-sched-target` or
  `isolated-historical-project-sched-backend-2` containers.
