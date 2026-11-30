# Realtime console and worker operations

## Runtime behavior

- The default Docker Compose stack runs MongoDB as a self-initialising
  single-node replica set (`rs0`) and marks it healthy only after it is PRIMARY.
  Its generated `MONGODB_URI` selects `replicaSet=rs0`; no manual MongoDB
  configuration is needed for realtime features.
- `POST /api/v1/realtime/ticket` requires the normal bearer session and an
  organization context. It returns a single-use ticket valid for 30 seconds.
- `GET /api/v1/realtime/stream?ticket=…` redeems the ticket once. The stream
  carries view invalidation hints, never record payloads. It honors
  `Last-Event-ID` (and the equivalent query value on a fresh EventSource
  reconnect), sends a heartbeat comment every 15 seconds, and closes when the
  session expires.
- Replayed events older than the bounded buffer cause a full view invalidation
  so the browser refreshes its current snapshot.
- Default connection caps are 1,000 globally and 100 per organization. Set
  `REALTIME_MAX_CONNECTIONS` and `REALTIME_MAX_CONNECTIONS_PER_ORG` to adjust
  them for the deployment.
- The frontend keeps its current polling intervals until SSE opens. It retries
  with exponential backoff and switches back to polling on connection errors,
  expired auth, or a standalone MongoDB server.
- Deployments using an external standalone MongoDB keep the polling fallback;
  the Docker replica-set setup does not change those backend paths.

## Feature flags

Docker Compose sets `REALTIME_SSE=true` and `REALTIME_CHANGE_STREAMS=true` by
default. Set either value to `false` to turn off that feature. Legacy installs
that do not define the flags remain off-safe. With change streams disabled or
unavailable, workers use their original cadence; when streams are healthy they
retain 30-second safety passes, with the scheduler retaining its configured
60-second safety pass. The console's realtime queries keep a five-minute safety
poll while SSE is healthy. Atomic queue claims remain the source of truth.

## Reverse proxy requirements

The API response sets `X-Accel-Buffering: no`. Reverse proxies must forward
SSE chunks as they arrive, must not gzip or cache the stream, and must allow a
read timeout longer than the 15-second heartbeat. The ticket is a temporary
bearer credential in the stream URL; keep it out of access logs. The supplied
Nginx locations disable access logging for the stream, and backend Morgan logs
redact ticket query values.

### Nginx

The repository's `frontend/nginx.conf` has a dedicated SSE location. For an
external Nginx proxy, place this before a broader `/api/` location and adjust
the upstream name:

```nginx
location ^~ /api/v1/realtime/stream {
    proxy_pass http://integration_gateway_backend;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 60s;
    proxy_send_timeout 60s;
    gzip off;
    access_log off;
}
```

### Apache httpd

Declare the stream mapping before a broader `/api/` mapping, keep the timeout
above the heartbeat interval, and leave response compression and caching off
for this path:

```apache
ProxyPass        "/api/v1/realtime/stream" "http://127.0.0.1:3545/api/v1/realtime/stream" connectiontimeout=5 timeout=60
ProxyPassReverse "/api/v1/realtime/stream" "http://127.0.0.1:3545/api/v1/realtime/stream"
SetEnvIf Request_URI "^/api/v1/realtime/stream" realtime_stream
<LocationMatch "^/api/v1/realtime/stream$">
    SetEnv no-gzip 1
    Header set Cache-Control "no-cache, no-transform"
</LocationMatch>
# Add `env=!realtime_stream` to the vhost CustomLog directive so query tickets
# are never written into Apache access logs.
```

Confirm your enabled Apache modules include `mod_proxy`, `mod_proxy_http`,
`mod_headers`, and `mod_env`. Check through the actual proxy that the response
has `Content-Type: text/event-stream`, `X-Accel-Buffering: no`, and heartbeat
comments arrive within 20 seconds. Do not treat a successful direct backend
connection as proof that the external proxy streams correctly.

## Change-stream troubleshooting

The backend logs `Realtime Mongo change stream connected` once the database
watch has opened. A standalone server or stream error logs
`Mongo change-stream wakeup unavailable; polling fallback is active` and
`Realtime Mongo change stream unavailable; console polling fallback is
active`. Check that the MongoDB URI selects the intended replica set and that
its oplog window covers the outage. The durable queues remain authoritative;
the worker catch-up pass and safety polling process work after stream recovery.

Resume tokens are stored in `realtime_checkpoints`. If MongoDB reports that a
token fell outside the oplog history, the worker should clear that unusable
token and resume from a fresh watch; queue polling repairs missed wakeups. Never
mark a queued event complete based only on a notification.

## Local load harness

Run the service-level SSE benchmark from `backend/test`:

```sh
node scripts/realtime-load-benchmark.js
```

It creates 1,000 local HTTP SSE connections, sends a 10,000-notification burst,
and compares CPU, RSS, and latency with 10 rounds of 1,000 polling requests.
The harness uses stub authentication and no MongoDB; record it as a
service-level benchmark, not as a proxy or database capacity result.
