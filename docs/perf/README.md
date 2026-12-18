# Performance baseline: method

Numbers in `baseline-2026-12.md` / `.json` are measured **before** the console redesign (issue #13) so later phases compare against measurements, not memory. Nothing here optimises anything.

## Rerun it identically

```powershell
cd frontend
npm ci
npm run perf:baseline
```

The command takes about 35 minutes (most of it is the 30-minute idle sample). It writes `docs/perf/baseline-2026-12.json` and `.md`. To compare a later phase without overwriting the baseline, set a name:

```powershell
$env:PERF_NAME = 'after-phase-2'; npm run perf:baseline
```

`npm run perf:baseline:quick` (bash syntax; on PowerShell set `$env:PERF_QUICK='1'`) runs a ~1-minute smoke version: 2 cold runs, 3 warm opens, 5 open/close cycles, 6 seconds idle. Its numbers are **not** a baseline.

Close other heavy programs while it runs, and compare only runs made on the same machine. Settings are environment variables listed at the top of `frontend/scripts/perf-baseline.mjs` (`PERF_SCENARIO`, `PERF_COLD_RUNS`, `PERF_IDLE_MINUTES`, `PERF_CYCLES`, `PERF_CPU_SLOWDOWN`, `CHROME_PATH`).

## What it does

1. Starts the synthetic review API (`REVIEW_SCENARIO=busy`, `REVIEW_API_ONLY=1`, see `frontend/scripts/README.md`): 12 integrations, thousands of deliveries in 24 hours. No real data.
2. Builds the console for production (`vite build` into a temporary folder) and serves it with `vite preview`. Development mode is never measured.
3. Drives headless Chrome (playwright-core, already a frontend dependency) with a fresh browser context per cold run, 1440×900, light theme, signed in once with fixture credentials.

## What each number means

| Measure | How it is taken |
|---|---|
| Cold first useful data | New context (empty cache), navigate, then time from navigation start until real data is on screen: dashboard "Deliveries" tile shows a number; integrations and delivery logs show at least 10 table rows. Taken in page with `requestAnimationFrame`, so it is not inflated by the harness. |
| Requests, transferred KB | Chrome DevTools Protocol `Network` events for the whole load plus one second of quiet. "API" counts only `/api/v1/` calls. KB is encoded (on the wire) size. |
| Long tasks > 50 ms, total blocking time | `PerformanceObserver('longtask')` during load plus one second. Blocking time sums the part of each task beyond 50 ms. |
| Input response (typing, opening a row) | Event Timing API durations (input delay + handler + next paint) for key events while typing a different term each round in delivery log search, and for pointer/click events while opening rows. The browser only reports events slower than 16 ms; the rest are counted as 16 ms, so p50/p75 are upper bounds. |
| Warm list → detail usable | With the list already loaded: click a row, time until the inspector is visible with no spinner. Opened and closed (Escape) repeatedly. |
| Requests per update | API calls caused by one search (typing a whole new term each time, so the query cache cannot answer) on delivery logs, and by one click of "Refresh dashboard data", counted until the network is quiet for 1 s. |
| Memory | `JSHeapUsedSize`, DOM nodes and event listeners from CDP `Performance.getMetrics` after two forced garbage collections: after first load, after N open/close cycles of a delivery detail, and after the idle period. Also counts API requests the browser makes while idle. |

## Limits

- Loopback network, no throttling, so server and network time are close to zero. Use it for relative comparison between phases, not as a promise of real-world speed. Set `PERF_CPU_SLOWDOWN=4` for a slower-device run.
- One machine, one Chrome version (recorded in the output). Different machines are not comparable.
- The fixture API answers instantly with static data; real backends will be slower.
- "Opening a row" opens the delivery inspector on the logs page. The separate full-page delivery route is not measured.
- The fixture's clock is its own start time; the 24-hour window can drift by a few rows between runs.

## Things the baseline already shows (not fixed here)

- One search on delivery logs sends several API requests per keystroke burst (36 for the first search after load, 4-10 after). The search box does not wait for the typist to pause.
- 100 open/close cycles of a delivery detail leave about 5,000 more DOM nodes and 400 more event listeners than before (1,831 → 6,841 nodes), and the heap grows by about 3.6 MB: something from each opened detail is kept.
- While idle the browser keeps asking the fixture for a realtime ticket (4 per minute). The fixture has no realtime stream, so this is reconnect backoff, not polling for data; a run against a real backend should show different idle traffic.
