# Known delivery bugs, pinned by tests

These tests were added in issue #14 before phase 1 changes anything. Two kinds:

- **current**: asserts what the system does today. If a fix changes it, the test fails and the diff shows the change; update it on purpose.
- **known-wrong** (`test.failing` in Jest, `it.fails` in Vitest): asserts the *correct* behaviour and passes only while the bug exists. When the fix lands the test starts failing with "expected to fail"; remove the marker in the same pull request.

Backend: `cd backend/test && npx jest tests/characterisation`. Frontend: `cd frontend && npx vitest run src/tests/characterisation`.

| Finding | Where | Test (known-wrong) | Fixed by |
|---|---|---|---|
| Replay always answers `queued` | `routes/logs.js` ~493-508 | `characterisation-replay-route.test.js` › should not say "queued" when the replay failed | #17 |
| Automatic retry picks the destination by position | `processor/retry-handler.js` ~130 | `characterisation-retry-destination.test.js` › should retry Partner A after a reorder | #16 |
| Manual replay picks the destination by position | `processor/retry-handler.js` ~318 | `characterisation-retry-destination.test.js` › should replay to Partner A after a reorder | #16 |
| Dead-letter recovery picks the destination by position | `processor/dlq-worker.js` ~690 | `characterisation-dlq-destination.test.js` › resolves reordered retry by stable destination id… | #16 |
| Scheduled "all destinations succeeded" compares index lists | `processor/scheduler-worker.js` ~393 | `characterisation-scheduler-destinations.test.js` (see the file) | #16 |
| Provider check chosen by position | `stages/verified-replay.js` ~38 | `characterisation-verified-replay-destination.test.js` › should keep using Partner A check after a reorder | #16 |
| Held event logged with `responseStatus: 202` | `processor/event-processor.js` ~389 | `characterisation-held-outcome-codes.test.js` › should not record an HTTP status for a held event | #19 |
| Condition-held event logged `PENDING` with 202 | `processor/event-processor.js` ~479 | same file › … for an event held for conditions | #19 |
| HL7 acknowledgement stored as 200 / 422 | `processor/delivery-engine.js` ~651 | `characterisation-hl7-outcome.test.js` › should not record an HTTP status for an HL7 acknowledgement | #19 |
| "Pending" filter dropped from the server query and applied per page in the browser | `LogsRoute.tsx` ~623, ~902 | `characterisation-logs-route.test.tsx` › should send the pending filter to the server | #20 |
| Export completion label uses the loaded page length, not the written count | `LogsRoute.tsx` handleExport | `characterisation-logs-route.test.tsx` › should report the number of rows the export wrote | #20 |
| Lookups export says only "Export complete" | `LookupsRoute.tsx` ~183 | `characterisation-lookups-export.test.tsx` › should report the number of rows the export wrote | #20 |
| Dashboard "vs previous period" compares two halves of one series | `DashboardRoute.tsx` ~670-764 | `characterisation-dashboard-trends.test.tsx` › should request the previous equal window to compare against | #21 |

## Differences from the issue text, and extra findings

- **Lookups export**: the issue says its label uses a page length or pagination total. It uses neither: it never shows a count. Pinned as such.
- **Dashboard trend label**: the tile shows the percentage change with an arrow, but the "vs previous period" text is replaced by the tile's own detail line (`delta || trendLabel`), so it is mostly not visible. The route still builds it from two halves of one series.
- **Skipped held events** are logged `SKIPPED` with `responseStatus: 204` (`event-processor.js` ~431), another made-up code. Pinned as current behaviour; not in the issue list.
