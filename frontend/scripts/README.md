# Review fixture server

`npm run dev:review` starts the console against a synthetic API (no backend, no
real data). Everything is invented; hosts end in `.example.test`.

| Command | Data |
|---|---|
| `npm run dev:review` | The original two-integration fixture |
| `REVIEW_SCENARIO=quiet npm run dev:review` | Quiet organization: 6 deliveries, nothing failing |
| `REVIEW_SCENARIO=busy npm run dev:review` | 12 integrations, thousands of deliveries in 24 h |
| `REVIEW_SCENARIO=cases npm run dev:review` | The hard cases below |
| `REVIEW_SCENARIO=cases REVIEW_ROLE=viewer npm run dev:review` | Same, signed in as a user who can view but not replay or edit |

(On PowerShell: `$env:REVIEW_SCENARIO='cases'; npm run dev:review`.)

In a scenario, dashboard totals, per-integration health, the hourly series, log
stats and the log list are all derived from one delivery list, so they agree.
`src/tests/review-fixture-scenarios.test.ts` asserts that.

## Stable ids (scenario `cases`)

| Case | Where to find it |
|---|---|
| Inherited rule (parent org 30, not editable from 33) | integration `case-inherited-rule` |
| Two destinations: one event, two partners, three sends | integration `case-two-destinations`; destinations `dest-partner-a`, `dest-partner-b`; event `case-two-dest-event`; logs `case-two-dest-a-1`, `case-two-dest-b-1`, `case-two-dest-b-2` |
| Queued and retrying, beyond page one | integration `case-queued-retrying`; logs `case-retrying-1`..`30`, `case-queued-1`..`8` (filter status RETRYING / PENDING) |
| Outcome unknown (timeout, partner may have accepted) | integration `case-outcome-unknown`; log `case-log-outcome-unknown` |
| Held integration with 14 waiting events | integration `case-held`; logs `case-held-1`..`14` |
| Credential refused (401 since 5 h ago) | integration `case-credential-refused` |
| Quiet for days (usually busy) | integration `case-quiet-for-days` |
| Paused | integration `case-paused` |
| Never run | integration `case-never-run` |
| Revoked permission | `REVIEW_ROLE=viewer`, user `review-viewer` |
| Two editors, same integration | integration `case-two-editors` (revision 8; both editors started from 7). A save with `baseRevision` other than 8 gets a 409 |
| HL7 accepted / rejected | integration `case-hl7`; logs `case-log-hl7-accepted`, `case-log-hl7-rejected` |
| Scheduled jobs | `job-succeeded`, `job-failed` (with a reason), `job-disabled`, `job-never-run` |

Scenarios `quiet` and `busy` use integration `quiet-calendar-sync` and
`busy-integration-01`..`12`.
