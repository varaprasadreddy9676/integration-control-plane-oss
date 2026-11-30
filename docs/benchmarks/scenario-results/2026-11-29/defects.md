# Scenario defects

Generated: 2026-11-29T20:29:55.866Z

## after-delivery-script (04-stage-engine)

Expected: SUCCESS

Actual: SUCCESS

Evidence: integration=6b0c890abc784ad297d64a00; delivery=6b0c890bbc784ad297d64a0b; attempts=1; targetRequests=1; targetBodyBytes=33; order=matched; logRows=1; targetPayload=matched; trace=failed: deferred stage scn-stage outcome was not recorded as ok; secretStorage=clean; stageTests=[{"id":"scn-stage","outcome":"ok","status":null}]; deferredStageRuns=0; Mongo/ClickHouse=1/1 with parity=true

Minimal repro:

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/events/push?orgId=171",
    "body": {
      "eventType": "SCN_AFTER_DELIVERY_SCRIPT",
      "payload": {
        "probe": "after-delivery-script"
      },
      "entityId": "scn-after-delivery-script"
    }
  },
  "expected": "SUCCESS",
  "actual": "SUCCESS"
}
```

## cross-tenant-replay (08-tenant-isolation-abuse)

Expected: HTTP 403/404 with no cross-tenant read and latency <= 3000 ms

Actual: HTTP 500

Evidence: request=POST /ops/logs/6b0c896bbc784ad297d64c65/replay?orgId=172; elapsedMs=3; allowedStatus=false; isolation=true; responseSecretFree=true; integration=6b0c896bbc784ad297d64c59; log=6b0c896bbc784ad297d64c65

Minimal repro:

```json
{
  "request": {
    "method": "POST",
    "path": "/ops/logs/6b0c896bbc784ad297d64c65/replay?orgId=172",
    "body": {
      "reason": "Scenario cross-tenant replay"
    }
  },
  "expected": "HTTP 403 or 404; no cross-tenant data or replay",
  "actual": "HTTP 500; isolation=true; forwarded=false"
}
```

## reminder-t-minus-24h (07-scheduled-reminders)

Expected: scheduled row at 2026-11-29T20:27:21.424Z (Asia/Kolkata); lifecycle=pending or delivered

Actual: rows=1; statuses=SENT; targetDeliveries=1

Evidence: request=POST /outbound-integrations deliveryMode=DELAYED schedulingConfig.script; metadata.appointmentReminder={"enabled":true,"offsetHours":24,"appointmentTimePath":"appointmentTime","timezone":"Asia/Kolkata"}; event=POST /events/push appointmentId=appt-reminder-t-minus-24h-1 appointmentTime=2026-11-30T20:27:21.424Z timezone=Asia/Kolkata; dueAt=2026-11-29T20:27:21.424Z; dueExpected=true; expectedState=SENT; scheduledRows=1; schedule=true; state=true; lifecycle=true; duplicate=true; targetPayloa

Minimal repro:

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/events/push?orgId=171",
    "body": {
      "appointmentId": "appt-reminder-t-minus-24h-1",
      "appointmentTime": "2026-11-30T20:27:21.424Z",
      "timezone": "Asia/Kolkata",
      "patientId": "patient-reminder-t-minus-24h",
      "reminder": {
        "offsetHours": 24
      }
    }
  },
  "expected": "scheduled row at 2026-11-29T20:27:21.424Z (Asia/Kolkata); lifecycle=pending or delivered",
  "actual": "rows=1; statuses=SENT; targetDeliveries=1"
}
```

## reminder-t-minus-3h (07-scheduled-reminders)

Expected: scheduled row at 2026-11-29T20:28:08.004Z (Asia/Kolkata); lifecycle=pending or delivered

Actual: rows=1; statuses=SENT; targetDeliveries=1

Evidence: request=POST /outbound-integrations deliveryMode=DELAYED schedulingConfig.script; metadata.appointmentReminder={"enabled":true,"offsetHours":3,"appointmentTimePath":"appointmentTime","timezone":"Asia/Kolkata"}; event=POST /events/push appointmentId=appt-reminder-t-minus-3h-1 appointmentTime=2026-11-29T23:28:08.004Z timezone=Asia/Kolkata; dueAt=2026-11-29T20:28:08.004Z; dueExpected=true; expectedState=SENT; scheduledRows=1; schedule=true; state=true; lifecycle=true; duplicate=true; targetPayload=

Minimal repro:

```json
{
  "request": {
    "method": "POST",
    "path": "/api/v1/events/push?orgId=171",
    "body": {
      "appointmentId": "appt-reminder-t-minus-3h-1",
      "appointmentTime": "2026-11-29T23:28:08.004Z",
      "timezone": "Asia/Kolkata",
      "patientId": "patient-reminder-t-minus-3h",
      "reminder": {
        "offsetHours": 3
      }
    }
  },
  "expected": "scheduled row at 2026-11-29T20:28:08.004Z (Asia/Kolkata); lifecycle=pending or delivered",
  "actual": "rows=1; statuses=SENT; targetDeliveries=1"
}
```
