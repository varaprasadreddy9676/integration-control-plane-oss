# Realtime console and worker wakeups

## Decision

The console uses one authenticated Server-Sent Events (SSE) stream per browser
session. The browser exchanges its normal bearer token for a short-lived,
single-use ticket because `EventSource` cannot set authorization headers. The
ticket is redeemed once, and the stream is scoped to the authenticated user's
organization. No event payload contains tenant data; events are invalidation
signals. The browser refetches through the existing authenticated APIs.

The stream has a bounded global and per-organization connection count, an
in-memory replay buffer with event IDs, `Last-Event-ID` replay, heartbeat
comments, and burst coalescing to at most one invalidation per view per second.
Logout and token expiry close the connection. `X-Accel-Buffering: no` is set;
reverse proxy guidance requires buffering to be disabled and the read timeout
to exceed the heartbeat interval. A missing/unavailable stream automatically
returns the console to its existing interval polling.

MongoDB change streams wake workers watching durable queue collections. They
do not claim or process work themselves. Existing `findOneAndUpdate` claims
remain atomic and preserve duplicate safety across processes. Each worker keeps
a 30–60 second safety poll and stale-lease repair path. Standalone MongoDB and
change-stream errors use the existing poll loop; reconnects resume from a
persisted resume token when supported and catch up through the durable queue.
Change streams are optional behind `REALTIME_CHANGE_STREAMS`; SSE is optional
behind `REALTIME_SSE`. Both are enabled in Docker and disabled when unset on
legacy installs. There is no WebSocket path.

## Scope

- SSE ticket and stream endpoints, with tenant authorization, replay,
  coalescing, heartbeats, caps, expiry, and graceful shutdown.
- Shared frontend invalidation connection for the six existing polling
  surfaces; their current polling intervals remain the unavailable-stream
  fallback. No layout changes.
- Change-stream wakeups for HTTP push events, pending deliveries, follow-ups,
  and stage jobs, retaining safety polling and atomic queue claims.
- Unit tests for ticket/auth, tenant isolation, coalescing, replay, and fallback;
  throwaway replica-set MongoDB tests for wakeup, recovery, and concurrent
  claims; and a 1,000-client / 10,000-event benchmark with polling baseline.
- Docker feature flags, proxy and operations documentation, and live checks on
  an isolated local Compose stack.

## Operational constraints

Only the caller's authorized organization is eligible for an SSE session.
Queue notifications are hints, so disconnects, expired resume tokens, and
unsupported standalone servers must still make forward progress through the
bounded safety poll. Never weaken queue claims or mark work complete based on
a stream notification.
