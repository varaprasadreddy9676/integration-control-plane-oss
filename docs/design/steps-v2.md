# Steps v2: send, wait and condition

## Decisions

Steps v2 adds three registered runners to the existing stage engine. `send`
performs a delivery through the existing outbound delivery engine, `wait` stores
a future due time on a deferred stage job, and `condition` evaluates the existing
safe expression grammar and chooses a forward path. The console remains data
driven: it discovers each runner's `configSchema` and `presentation` through the
stage authoring API, so adding these runner modules requires no console code
change. This is verified by the runner registry, authoring guide and canvas facts
contract tests.

The existing `stage_jobs` document remains the durable unit of deferred work.
It already has an atomic claim, lease-fenced commit, retry/backoff, run
projection and repair path. A deferred sequence therefore persists its cursor,
outputs and due time on the job; it never keeps a worker asleep. A job is keyed
by its original delivery and sequence identity so reclaiming a lease resumes the
same logical step. Per-step records continue through the recorder and stage run
projection, with `traceId` and parent delivery IDs carried as metadata.

Runner configuration is additive and contains no secret values. `send` config
contains a target (URL, method, auth mode, credential reference, headers and
body template), retry/timeout settings, and optional `delay.afterSeconds`.
Authentication uses existing credential references and the delivery engine's
auth, HMAC signing, destination policy, circuit breaker, bounded response and
DLQ/replay paths. Each send has its own execution log row. It uses a stable
Idempotency-Key derived from the parent delivery and immutable step instance;
every retry or worker reclaim for that instance reuses the key. Exactly-once
remote effects still require the receiver to honor that key; the engine cannot
guarantee a remote side effect after an ambiguous network failure by itself.

Scheduled integration sends follow the same at-least-once boundary. A crash after
the receiver accepts a request but before Mongo records `SENT` can cause the row
to be delivered again. Retries and stale-row recovery reuse an `Idempotency-Key`
derived from the scheduled row, action index and send generation. Receivers should
deduplicate that key; the scheduler cannot determine whether an ambiguous first
attempt took effect unless the receiver offers a separate status lookup.

Recurring scheduled rows calculate each due time from `firstOccurrence` and
`intervalMs`. After downtime, missed slots are skipped to the next future point
on that same anchor; the completion time does not move the series, and missed
occurrences are not sent as a burst.

`wait` accepts one of `afterSeconds`, `untilTime` (`HH:MM` and `patient`, org
default or IANA timezone), or a `window` (`start`, `end`, timezone and
`onOutside: delay|skip`). Time conversion uses `Intl` and IANA zone rules rather
than fixed offsets. A missing/invalid patient timezone falls back to the org
default, then UTC. DST gaps resolve to the first valid local instant after the
gap; repeated local times resolve to the earlier instant. Midnight-spanning
windows are supported. An opening already in the past means run now. Future
times are capped by the stage engine's maximum deferred age. Downtime does not
cause missed wait slots to run in a burst.

`condition` accepts `{ if, then, else }`; `if` uses the existing safe condition
parser, with the step context exposed as names rooted at `ctx` and without
`eval`/`new Function`. Branch destinations are `continue`, `skip_rest` or
`goto:<stageId>`. Validation requires a known forward destination, preventing
cycles. The engine enforces the existing maximum of 20 stages for each run.
Outputs from a completed send are stored in the job context and exposed at
`ctx.stages.<id>.output` to subsequent steps.

Legacy multi-action integrations are opt-in through
`useStepsForActions: true`; absent/false retains the current loop and its
`resolveActionDelay` behaviour unchanged. The opt-in mapper constructs an
in-memory sequential send chain from `actions[]`, applies the resolved delay
between sends, and leaves the stored integration untouched. The chain cursor is
durable so a worker restart resumes at the next action. `multiActionDelayMs`
defaults and storage are unchanged.

Scheduled rows in `PROCESSING` receive a 30-second heartbeat while an action
send is alive. The existing 10-minute stale-row recovery remains the dead-worker
path; only rows still owned by a live send have their `processingStartedAt`
refreshed.

## Data and control flow

```text
delivery log (traceId, parent delivery id)
  -> outbox intent
  -> stage_jobs { cursor, context, nextRunAt, lease, projection }
       claim -> execute one runner -> fenced commit -> project masked run
          wait/delay: PENDING at computed due time
          condition: persist forward cursor / finish chain
          send: call delivery engine with stable step idempotency key
```

The existing action array, stage definitions and credential store are the
sources of truth. `useStepsForActions` only selects the runtime mapping; it does
not rewrite integrations or alter default behavior. New persisted stage state is
limited to the chain cursor/context and existing scheduling fields. HTTP send
logs retain the delivery engine's redaction rules; stage results and context use
the existing output validation and masked projection. The send body and resolved
credentials are not copied into stage job records.

## Compatibility and acceptance

Legacy action execution remains the default and its golden request/log tests
must remain unchanged. With the flag on, action sends must preserve target
requests and delivery log shape while eliminating inline inter-action sleep and
resuming exactly once from a simulated worker loss. The required validation
covers runner schemas, safe conditions, timeout/retry and idempotency behavior,
window/DST calculations (including non-hour offsets), durable scheduling,
Mongo-backed stage persistence, authoring-guide/canvas facts, and scheduler
heartbeat versus truly stale recovery. No console, frontend, migration, or
production files are in scope.

## Part 2 addendum: controls, event waits and replay

Runner configuration stays data-driven. `throttle` and `dedupe` are gates in
the stage sequence. Throttle uses an atomic per-org, per-integration,
per-recipient counter with a fixed TTL window; the first accepted execution
opens the window. An optional rendered key narrows the bucket. A missing key
skips the gate with a trace reason. The default threshold is one and the
default excess outcome is `skip_rest`; `continue` records `THROTTLED` and
continues. Dedupe uses a rendered key scoped by org and integration, with a
TTL-backed unique claim so concurrent duplicates cannot both pass.

`wait_for_event` is a durable stage suspension. The stage job retains its
cursor and context and a waiter record is indexed by org, subject key and
timeout. Inbound event processing evaluates only waiters in the same org and
subject scope. A conditional state transition claims the first matching event;
the winner stores the event and schedules the existing stage job immediately.
Timeout uses the same claim transition with `matched: false`. Later events
cannot change the completed waiter. Cancellation marks the waiter cancelled
and removes its timeout work. A restarted worker can continue from the
persisted waiter and stage job; no in-memory timer is authoritative.

`wait` can compute its due time from a fixed duration, an ISO timestamp or
duration/window value at a configured data path, a timestamp plus a signed
offset, an absolute local time, or a recipient-local weekly window. Dynamic
missing/invalid values follow the configured `skip` or `fail` policy and leave
a trace reason. All deferred times are bounded to 365 days; a larger wait
fails with an explicit error. Time zone resolution preserves the existing
patient, org, IANA fallback and DST gap/fold rules.

Newly created scheduled jobs capture an integration revision reference and
version mode. `pinned` resolves the immutable saved integration revision when
the job runs; `latest` resolves the current integration configuration. The
default for newly created integrations is pinned. Existing jobs without a
version-mode marker keep their historical definition-hash behavior. A missing
pinned revision fails closed and is visible in the trace rather than silently
switching to a different target.

Holding an outbound integration queues new accepted events in an ordered
`HELD` state. The hold flag and queue transition are persisted so multiple
backend workers cannot release the same event. Resume drains in acceptance
order, respecting an optional per-second release rate; scheduled stage jobs
remain pending while held and are released through the same rate-limited path.
Hold and resume require `integrations:write` and write an audit record.

Bulk recovery is org-scoped and bounded to 10,000 originals per request. A dry
run returns candidate counts without creating work. A live recovery replays
failed or missing originals in the requested time range at a bounded rate,
using a stable idempotency key derived from each original delivery so retrying
an interrupted recovery request cannot enqueue duplicate replays. Recovery
requests are audited; the endpoint returns counts and per-status results, not
payloads or credentials.

The trace records gate decisions (`THROTTLED`, duplicate, missing key), event
wait match/timeout, and dynamic wait resolution or skip/failure reason. Runner
schemas and `presentation` remain the console contract. Authoring guide and
canvas facts document these controls without requiring a console code change.
