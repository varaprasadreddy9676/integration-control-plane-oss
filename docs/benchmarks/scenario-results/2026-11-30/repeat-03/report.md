# Crazy scenarios report

Generated: 2026-11-30T09:44:21.356Z

| ID | Family | Expected | Actual | Result | UI | Evidence | Duration |
|---|---|---|---|---|---|---|---:|
| deep-50 | 01-transformations | SUCCESS | SUCCESS | PASS | PASS — All configured checks passed; [deep-50-desktop.png](ui/deep-50-desktop.png), [deep-50-mobile.png](ui/deep-50-mobile.png) | integration=6b0d4572f8acfe658f569e06; delivery=6b0d4573f8acfe658f569e0b; attempts=1; targetRequests=1; idempotencyKey=stable; targetBodyBytes=596; order=matched; logRows=1; targetPayload=matched; trace=asserted; secretStorage=clean; boundedLogStorage=unavailable; stageTests=[]; deferredStageRuns=0; Mongo/ClickHouse=1/1 with parity=true | 2770 ms |

## Family totals

| Family | Scenarios | PASS | FAIL | BUG-SUSPECT |
|---|---:|---:|---:|---:|
| 01-transformations | 1 | 1 | 0 | 0 |

Totals: 1 PASS, 0 FAIL, 0 BUG-SUSPECT.
