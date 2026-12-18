# Known delivery bugs, pinned by tests

These tests were added in issue #14 before phase 1 changes anything. Two kinds:

- **current**: asserts what the system does today. If a fix changes it, the test fails and the diff shows the change; update it on purpose.
- **known-wrong** (`test.failing` in Jest, `it.fails` in Vitest): asserts the *correct* behaviour and passes only while the bug exists. When the fix lands the test starts failing with "expected to fail"; remove the marker in the same pull request.

Backend: `cd backend/test && npx jest tests/characterisation`. Frontend: `cd frontend && npx vitest run src/tests/characterisation`.

| Finding | Where | Test (known-wrong) | Fixed by |
|---|---|---|---|
| Replay always answers `queued` | `routes/logs.js` ~493-508 | `characterisation-replay-route.test.js` › reports the partner's answer… and never says queued | #17 (fixed; the tests now assert the correct behaviour) |
| Automatic retry picks the destination by position | `processor/retry-handler.js` ~130 | `retry-destination-by-id.test.js` › should retry Partner A after a reorder | #16 (fixed; the test now asserts the correct behaviour) |
| Manual replay picks the destination by position | `processor/retry-handler.js` ~318 | `retry-destination-by-id.test.js` › should replay to Partner A after a reorder | #16 (fixed; the test now asserts the correct behaviour) |
| Dead-letter recovery picks the destination by position | `processor/dlq-worker.js` ~690 | `characterisation-dlq-destination.test.js` › retries the destination that failed after a reorder… | #16 (fixed; the test now asserts the correct behaviour) |
| Scheduled "all destinations succeeded" compares index lists | `processor/scheduler-worker.js` ~393 | `scheduler-destination-ids.test.js` › after a reorder, sends only the destination that has not succeeded | #16 (fixed; the test now asserts the correct behaviour) |
| Provider check chosen by position | `stages/verified-replay.js` ~38 | `verified-replay-destination-ids.test.js` › uses the check of the destination in the record, even after a reorder | #16 (fixed; the test now asserts the correct behaviour) |
| Held event logged with `responseStatus: 202` | `processor/event-processor.js` ~389 | `characterisation-held-outcome-codes.test.js` › should not record an HTTP status for a held event | fixed by #19 (see `delivery-outcomes.md`) |
| Condition-held event logged `PENDING` with 202 | `processor/event-processor.js` ~479 | same file › … for an event held for conditions | fixed by #19 (see `delivery-outcomes.md`) |
| HL7 acknowledgement stored as 200 / 422 | `processor/delivery-engine.js` ~651 | `characterisation-hl7-outcome.test.js` › should not record an HTTP status for an HL7 acknowledgement | fixed by #19 (see `delivery-outcomes.md`) |
| "Pending" filter dropped from the server query and applied per page in the browser | `LogsRoute.tsx` ~623, ~902 | `characterisation-logs-route.test.tsx` › should send the pending filter to the server | fixed by #20 (see `filters-counts-exports.md`) |
| Export completion label uses the loaded page length, not the written count | `LogsRoute.tsx` handleExport | `characterisation-logs-route.test.tsx` › should report the number of rows the export wrote | fixed by #20 (see `filters-counts-exports.md`) |
| Lookups export says only "Export complete" | `LookupsRoute.tsx` ~183 | `characterisation-lookups-export.test.tsx` › should report the number of rows the export wrote | fixed by #20 (see `filters-counts-exports.md`) |
| Dashboard "vs previous period" compares two halves of one series | `DashboardRoute.tsx` ~670-764 | `characterisation-dashboard-trends.test.tsx` › should request the previous equal window to compare against | fixed by #21 (see `dashboard-trends.md`) |

## Differences from the issue text, and extra findings

- **Lookups export**: the issue says its label uses a page length or pagination total. It uses neither: it never shows a count. Pinned as such.
- **Dashboard trend label**: the tile shows the percentage change with an arrow, but the "vs previous period" text is replaced by the tile's own detail line (`delta || trendLabel`), so it is mostly not visible. The route still builds it from two halves of one series.
- **Skipped held events** are logged `SKIPPED` with `responseStatus: 204` (`event-processor.js` ~431), another made-up code. Pinned as current behaviour; not in the issue list. Fixed by #19: skipped logs now carry `gatewayOutcome: skipped` and no HTTP status.
