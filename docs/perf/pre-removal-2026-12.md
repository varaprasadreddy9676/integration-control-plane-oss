# Console performance baseline (pre-removal-2026-12)

Measured before the redesign so later phases compare against numbers, not memory. Rerun with `npm run perf:baseline` from `frontend/`; method in [README.md](README.md).

## Setup

- Commit: `3451c49` · measured 2026-12-18T11:24:33.405Z
- Machine: 12th Gen Intel(R) Core(TM) i5-12400, 12 logical cores, 15.7 GB RAM, Windows_NT 10.0.26300 (x64)
- Browser: 159.0.8154.58 at C:\Program Files\Google\Chrome\Application\chrome.exe (headless, fresh context per cold run, 1440×900)
- Network profile: none: loopback, no throttling, no added latency (relative comparisons only)
- CPU throttling: none
- Fixture scenario: `busy` (12 integrations, 4,800 deliveries in 24 h)
- Build: `vite build` + `vite preview` (production, 18.9 s to build)
- Runs: 5 cold loads per route, 15 warm opens, 5 typing rounds, 30 min idle, 100 open/close cycles

## Cold first useful data (ms, no cache)

| Route | p50 | p75 | max | runs |
|---|---|---|---|---|
| dashboard | 784.1 | 904.5 | 922.1 | 5 |
| integrations | 879.6 | 912.8 | 1124.8 | 5 |
| logs | 875.5 | 927.6 | 1353.2 | 5 |

Target later: < 2000 ms.

## Per route load: requests, bytes, long tasks

| Route | Requests (median) | Transferred KB | API requests | API KB | Long tasks > 50 ms | Total blocking ms (p50) |
|---|---|---|---|---|---|---|
| dashboard | 61 | 1055.6 | 28 | 17 | 4 | 174 |
| integrations | 53 | 940.4 | 22 | 8.2 | 5 | 340 |
| logs | 78 | 1100.9 | 26 | 13 | 6 | 452 |

## Interaction

| Measure | p50 | p75 | max | note |
|---|---|---|---|---|
| Typing in logs search, event response (ms) | 80 | 112 | 240 | target later p75 < 100; events under 16 ms counted as 16 |
| Opening a row, event response (ms) | 120 | 176 | 216 | target later p75 < 100 |
| Warm list → detail usable (ms) | 196.8 | 405.6 | 581.4 | target later < 500 |

API requests per update: logs search **6** per search (median; the first search after load made 38), dashboard refresh **12** per refresh.

## Memory (logs page, after forced garbage collection)

| Point | JS heap MB | DOM nodes | Event listeners |
|---|---|---|---|
| After first load | 19.75 | 1867 | 1321 |
| After 100 open/close cycles | 24.71 | 6877 | 1721 |
| After 30 min idle | 24.52 | 6877 | 1721 |

Heap change over the cycles: 4.96 MB. Heap change while idle: -0.19 MB. API requests made by the browser while idle: **120** (/realtime/ticket ×120). The fixture has no realtime stream, so these are reconnect attempts, not data polling.

