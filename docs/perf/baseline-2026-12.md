# Console performance baseline (baseline-2026-12)

Measured before the redesign so later phases compare against numbers, not memory. Rerun with `npm run perf:baseline` from `frontend/`; method in [README.md](README.md).

## Setup

- Commit: `99c9328` · measured 2026-12-18T03:28:14.110Z
- Machine: 12th Gen Intel(R) Core(TM) i5-12400, 12 logical cores, 15.7 GB RAM, Windows_NT 10.0.26300 (x64)
- Browser: 159.0.8154.58 at C:\Program Files\Google\Chrome\Application\chrome.exe (headless, fresh context per cold run, 1440×900)
- Network profile: none: loopback, no throttling, no added latency (relative comparisons only)
- CPU throttling: none
- Fixture scenario: `busy` (12 integrations, 4,800 deliveries in 24 h)
- Build: `vite build` + `vite preview` (production, 15.8 s to build)
- Runs: 5 cold loads per route, 15 warm opens, 5 typing rounds, 30 min idle, 100 open/close cycles

## Cold first useful data (ms, no cache)

| Route | p50 | p75 | max | runs |
|---|---|---|---|---|
| dashboard | 780.7 | 818.7 | 879.8 | 5 |
| integrations | 723.1 | 723.8 | 826.3 | 5 |
| logs | 704.1 | 754.2 | 817.4 | 5 |

Target later: < 2000 ms.

## Per route load: requests, bytes, long tasks

| Route | Requests (median) | Transferred KB | API requests | API KB | Long tasks > 50 ms | Total blocking ms (p50) |
|---|---|---|---|---|---|---|
| dashboard | 60 | 1008 | 28 | 17 | 4 | 184 |
| integrations | 52 | 890.9 | 22 | 8.2 | 5 | 176 |
| logs | 69 | 1037.7 | 24 | 12.7 | 5 | 192 |

## Interaction

| Measure | p50 | p75 | max | note |
|---|---|---|---|---|
| Typing in logs search, event response (ms) | 40 | 72 | 336 | target later p75 < 100; events under 16 ms counted as 16 |
| Opening a row, event response (ms) | 48 | 64 | 104 | target later p75 < 100 |
| Warm list → detail usable (ms) | 148.6 | 167.8 | 632.1 | target later < 500 |

API requests per update: logs search **4** per search (median; the first search after load made 36), dashboard refresh **12** per refresh.

## Memory (logs page, after forced garbage collection)

| Point | JS heap MB | DOM nodes | Event listeners |
|---|---|---|---|
| After first load | 19.65 | 1831 | 1311 |
| After 100 open/close cycles | 23.24 | 6841 | 1711 |
| After 30 min idle | 23.24 | 6841 | 1711 |

Heap change over the cycles: 3.59 MB. Heap change while idle: 0 MB. API requests made by the browser while idle: **120** (/realtime/ticket ×120). The fixture has no realtime stream, so these are reconnect attempts, not data polling.

