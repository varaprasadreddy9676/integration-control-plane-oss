# Replay eligibility (issue #18)

One server function decides whether a delivery may be sent again: `replayEligibility(orgId, record, user, options)` in `backend/src/processor/replay-eligibility.js`.

It returns `{ eligible, verdict, reasons, reasonCodes, requires, original, current }`.

| Verdict | Meaning |
|---|---|
| `safe` | Nothing stands in the way. |
| `check_first` | May be sent, once the person has done what `requires` lists: `partner_check` (the last attempt was sent and the answer was lost) and/or `confirm_changed_target` (the destination now points somewhere else). |
| `blocked` | Must not be sent. `eligible` is false. |

Reason codes: `ALREADY_ACCEPTED`, `PROVIDER_HAS_IT`, `OUTCOME_UNKNOWN`, `TARGET_CHANGED`, `DESTINATION_CHANGED`, `PAYLOAD_REDACTED`, `PAYLOAD_MISSING`, `INTEGRATION_UNAVAILABLE`, `INTEGRATION_PAUSED`, `INTEGRATION_HELD`, `SENDING_PAUSED`, `NO_PERMISSION`, `NOT_REPLAYABLE`. Every reason that applies is listed, not just the first.

## Read only

`GET /logs/:id/replay-eligibility` and `GET /dlq/:dlqId/replay-eligibility` run the policy and nothing else. They send nothing, write nothing and never run the combined check-and-send. Tests: `replay-eligibility-readonly.test.js`, `replay-entry-points.test.js`.

## Entry points

Each one asks the policy before offering the action, and the server asks again when the action runs (`assertReplayAllowed`: `REPLAY_BLOCKED`, or `REPLAY_NEEDS_CHECK` when a requirement is not met).

| Entry point | Server | Screen |
|---|---|---|
| Log list row, force retry | `POST /logs/:id/replay` | `ReplayConfirmModal` |
| Log detail | `POST /logs/:id/replay` | `ReplayConfirmModal` |
| Canvas failure panel | `POST /stages/deliveries/:id/check-and-replay` (the partner check counts as met) | `ReplayVerdict` in its dialog |
| Bulk retry (logs) | `POST /logs/bulk/retry`: only `safe` logs are marked; the rest come back in `skipped` with reasons | message with the first reason |
| Dead letters, single and bulk | `POST /dlq/:id/retry`, `POST /dlq/bulk/retry` | `ReplayConfirmModal`, bulk message |
| Ops replay | `POST /ops/logs/:id/replay` | none |

Not covered, as the issue's out-of-scope says: unifying how the automatic retry worker and scheduled sends decide. They keep their own checks (#15 and #16 made them use destination ids).
