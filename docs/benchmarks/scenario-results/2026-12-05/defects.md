# Scenario defects

Generated: 2026-12-05T12:15:16.111Z

## inbound-missing-org (06-inbound-integrations)

Expected: HTTP 400; reject before forwarding

Actual: HTTP 400

Evidence: request=POST /api/v1/public/integrations/SCN_INBOUND_MISSING_ORG?orgId=18; expectedStatus=400; targetRequests=0; duplicateStatus=n/a; concurrentResponses=0; exactlyOnce=true; logRows=0/0; payload=true; trace=asserted and secret-free; secretStorage=leak; Mongo/ClickHouse=0/0 parity=true

Minimal repro:

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/public/integrations/SCN_INBOUND_MISSING_ORG?orgId=18",
    "body": {
      "probe": "inbound-missing-org"
    }
  },
  "expected": "HTTP 400; target requests 0",
  "actual": "HTTP 400; target requests 0"
}
```

## Notes from the 2026-12-05 run (event-driven queues, no polling)

- API: 111 of 112 passed; UI: 112 of 112 passed. LOGS_STORE kind=clickhouse (ClickHouse on by default).
- `inbound-missing-org` was flagged `secretStorage=leak`, but nothing is stored for this scenario (it is rejected before
  forwarding or logging). The harness counted a failed ClickHouse scan as a leak; the scan ran right after the
  1,000-request concurrency scenario. Re-run alone three times: clean each time. The harness now retries the scan once
  and reports a scan that still fails as `unchecked`, never as `leak`.
- Two product bugs this suite found earlier in the day were fixed before this run: a delivery's trace was read from
  ClickHouse, which receives each change about a second after MongoDB, so a just-finished delivery showed
  "Log not found" or a stale PENDING/RETRYING status. The trace now always comes from MongoDB.
