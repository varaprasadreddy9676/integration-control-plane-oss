# Realtime service load benchmark

Raw measurements are in [2026-11-30-service-load.json](./2026-11-30-service-load.json).

## Run

- 1,000 simulated console clients, 10 polling rounds at 1 request/client/second,
  and 10,000 total HTTP polling requests.
- 1,000 concurrent HTTP SSE connections, then 10,000 same-view invalidations
  published as one burst. The server coalesced the burst to one SSE frame per
  client.
- Local service process on Node v26.3.1 / macOS arm64. Stub auth; no MongoDB or
  reverse proxy in this harness.

## Measurements

| Measure | Polling baseline | SSE burst |
| --- | ---: | ---: |
| Requests or notifications | 10,000 HTTP polls | 10,000 notifications |
| Wall time | 9,848 ms for ten 1 Hz rounds | 1,030 ms from burst to last client |
| Process CPU | 1,460 ms for the polling phase | 44 ms for the burst phase; 262 ms to connect the 1,000 clients |
| p95 | 12.28 ms HTTP response; estimated 950 ms update visibility at a 1 s poll interval | 1,029.61 ms event visibility |
| RSS | 90.1 MB before polling; 181.6 MB after | 181.6 MB before opening SSE clients; 228.5 MB with 1,000 open streams |

The phases do different work: the polling measurement includes ten polling
rounds, while the SSE burst measurement covers one coalesced burst. Treat the
CPU figures as workload observations, not as a normalized capacity claim. The
open streams used about 46.9 MB additional RSS in this process. The harness
does not model MongoDB, TLS, a production proxy, browser query refetches, or
multi-process connection caps.
