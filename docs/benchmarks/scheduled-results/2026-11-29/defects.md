# Defects and minimal repros

## Confirmed: one long multi-action scheduled send blocks a due reminder

**Observed:** A standalone 61-action scheduled integration took 627.7 seconds.
A second row made due in the same scheduler batch reached its target 657.9 seconds after its
scheduled time. Each of the 61 action calls and the reminder had a distinct
target request ID. Both rows ended `SENT`, and the Scheduled API status and time
matched Mongo.

**Minimal repro:** In an isolated org with the default 10,000 ms
`worker.multiActionDelayMs`, create two delayed integrations and push one event
for each. Give the first integration 61 HTTP actions, make its row sort first,
and make both rows due together. Record target receipt times and compare the
second row's first receipt with its `scheduledFor` value. On the tested
single-backend stack, the reminder was delayed by 657.9 seconds.

This is scheduler head-of-line blocking. It did not cause a duplicate in this
single-backend run: the 61-action row produced 61 unique action receipts once.
Multi-backend reset/replay behavior remains unverified.

## Confirmed: stale PROCESSING recovery resends an accepted delivery

**Observed:** Both stale-row injection and a real backend crash reproduced a
re-send. In the crash run, the target recorded the request while its response
was delayed, the runner killed and restarted `isolated-historical-project-backend-1`, then backdated
only that suite row past the 10-minute recovery threshold. The target recorded
two distinct request IDs for the one scheduled row; it returned to `SENT`, and
the Scheduled API agreed with Mongo. The recovery path is at-least-once and has
no receiver-facing idempotency in this path.

**Minimal repro:** Create one delayed integration with a unique marker and a
target that accepts the request but delays its response. Make the row due and,
after the target records the request, SIGKILL and restart the backend. Backdate
only that row to `{status:'PROCESSING', processingStartedAt: now - 11 minutes}`.
Within the next scheduler poll, read the target and the same row through
Scheduled list/stats. The tested result was two distinct target request IDs,
one `SENT` row, and matching API/Mongo status and scheduled time.

**Boundary check:** An uninterrupted real 61-action delivery took 627.7 seconds
and produced exactly 61 distinct action receipts for its row, with no second
pass observed. The two-action in-flight backdate case likewise produced two
receipts total. The tested stack did not show the stale-row resend during those
live sends; the resend was reproduced after explicit stale-state injection and
after a backend crash.

## Confirmed: cancellation received before reminder creation is lost

**Observed:** The suite sent a `CANCEL` lifecycle event for an appointment before
creating its delayed reminder, then pushed the matching appointment event. The
reminder was created and delivered once; its row ended `SENT` instead of being
suppressed. The Scheduled API agreed with Mongo.

**Minimal repro:** Create a delayed appointment integration with a
`CANCEL_PENDING` lifecycle rule matching `appointmentId`. Push the matching
cancellation event before any scheduled row exists, then push the appointment
event with the same `appointmentId` and a due time in the future. Make that
suite-owned row due. The tested result was one target receipt and one `SENT`
scheduled row.

## Confirmed: cancel-while-processing leaves row CANCELLED after target delivery

**Observed:** Across 50 claim/cancel races during a 1.5-second delayed target
send (`cancel-while-processing`), 43 rows ended `CANCELLED` in both MongoDB and
`GET /scheduled-integrations`, yet the HTTP target still received 43 distinct
requests (`cancelledWithCalls=43`, `sentWith1Call=0`, `cancelledWith0Calls=7`,
`inconsistent=43`). `deleteScheduledIntegration` updates `status: 'CANCELLED'`
without requiring `status: { $in: ['PENDING', 'OVERDUE'] }`, overwriting
in-flight `PROCESSING` rows so the worker's subsequent `PROCESSING -> SENT`
update matches 0 rows.

**Minimal repro:** Configure a delayed integration pointing to a target that
delays responses by 1,500 ms. Push 50 events, set all 50 rows due, and issue
`DELETE /api/v1/scheduled-integrations/:id` as each row enters `PROCESSING`.
Wait for all rows and in-flight HTTP calls to finish, then compare MongoDB row
status against target receipts. On the tested stack, 43 of 50 rows ended
`CANCELLED` despite having delivered to the target.

## Confirmed: recurring integrations never create occurrence 2 (`recurrenceConfig` vs `recurringConfig`)

**Observed:** All three recurring scenarios
(`recurring-daily-weekly-crash-window`, `recurring-end-condition`, and
`recurring-three-day-misfire`) created only occurrence 1 with
`recurringConfig: null` in MongoDB. After occurrence 1 became `SENT` and
delivered once to the target, occurrence 2 was never created (`rowsAfterOcc1Sent=1`,
`rowsTotal=1`). `event-processor.js` passes `recurrenceConfig: { interval, until, count }`
to `createScheduledIntegration`, whereas `createScheduledIntegration` and
`scheduler-worker.js` read `recurringConfig` with `{ firstOccurrence, intervalMs,
maxOccurrences, endDate, occurrenceNumber }`.

**Minimal repro:** Create an outbound integration with `deliveryMode: 'RECURRING'`
and script `return { firstOccurrence: Date.now() + 5000, intervalMs: 60000, maxOccurrences: 2 };`.
Push one event, wait for the scheduled row to appear, make it due, and wait
for it to become `SENT`. Inspect MongoDB for that `integrationConfigId`: the
row has `recurringConfig: null` and only 1 row exists (no occurrence 2).

## Confirmed: Scheduled UI list hides overdue/misfired rows older than 2 days

**Observed:** In `recurring-three-day-misfire`, after backdating `scheduledFor`
by 3 days (`now - 3 * 86400000 ms`), the scheduler delivered one catch-up send
(`mongoStatus=SENT`, `catchUpCalls=1`), but `GET /api/v1/scheduled-integrations?orgId=<id>&integrationConfigId=<id>&limit=500`
returned zero matching rows (`visibleInUiList=false`) because
`listScheduledIntegrations` unconditionally filters `scheduledFor >= now - 2 days`.

**Minimal repro:** Create a delayed (or recurring) scheduled row, backdate its
`scheduledFor` in MongoDB by 3 days, wait for delivery (`SENT`), and call
`GET /api/v1/scheduled-integrations?orgId=<orgId>&integrationConfigId=<id>&limit=500`.
The delivered row is omitted from `scheduledIntegrations`.

## Confirmed: `return NaN;` creates and sends a scheduled row; `return 0;` passes `/validate`

**Observed:** In `invalid-scheduled-dates`:
1. `POST /api/v1/events/push` against a `DELAYED` integration whose scheduling
   script is `return NaN;` created 1 `scheduled_integrations` row
   (`liveRows.NaN=1`) instead of rejecting/skipping, and that row delivered and
   became `SENT` in MongoDB. (`return '';`, `return 0;`, and `return '2027-01-01T00:00:00Z';`
   created 0 live rows.)
2. `POST /api/v1/scheduled-integrations/validate` with `deliveryMode: 'DELAYED'`
   and `script: 'return 0;'` returned HTTP `200` with
   `scheduledFor: '1970-01-01T00:00:00.000Z'` instead of `4xx`.

**Minimal repro:**
1. Call `POST /api/v1/scheduled-integrations/validate` with
   `{ deliveryMode: 'DELAYED', script: 'return 0;' }` -> observes HTTP `200`.
2. Create a `DELAYED` outbound integration with `schedulingConfig: { script: 'return NaN;' }`
   and push one event via `POST /api/v1/events/push` -> observes 1 created row
   in `scheduled_integrations` (rather than 0 rows / skipped).

## Confirmed: `subtractHours(date, 1.5)` truncates fractional hours (and `datetime` ignores IANA zones)

**Observed:** In `offset-hours-boundaries`, `POST /api/v1/scheduled-integrations/validate`
for `return toTimestamp(subtractHours(parseDate('<apptIso>'), 1.5));` returned
`2026-12-01T05:52:46.773Z`, while `return parseDate('<apptIso>').getTime() - 1.5 * 3600000;`
returned `2026-12-01T06:22:46.773Z` (a 30-minute truncation because `subtractHours`
uses `Date.prototype.setHours`, which truncates fractional hours to integer).
Additionally, `validate` accepted a 100,000-hour past offset (`2015-07-05T15:52:46.773Z`,
HTTP `200`) while rejecting a 100,000-hour future offset (`400`), and in
`dst-spring-and-fall-transitions`, `datetime(date, time, context.timezone)`
did not resolve IANA zone names (`ianaContextIgnoredByDatetime=true`; explicit
offsets such as `'-04:00'` and `'+12:45'` matched all 10 tested instants).

**Minimal repro:** Call `POST /api/v1/scheduled-integrations/validate` with
`{ deliveryMode: 'DELAYED', script: "return toTimestamp(subtractHours(parseDate('2026-12-01T07:52:46.773Z'), 1.5));" }`
and compare with `parseDate('2026-12-01T07:52:46.773Z').getTime() - 1.5 * 3600000`.
`subtractHours` returns `2026-12-01T05:52:46.773Z` instead of `2026-12-01T06:22:46.773Z`.
