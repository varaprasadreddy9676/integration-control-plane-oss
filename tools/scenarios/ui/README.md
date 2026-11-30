# Scenario UI checks

`node tools/scenarios/run.js --ui` runs the scenario suite, checks each result in the console at `http://localhost:4745`, and writes screenshots and UI results under the dated scenario-results directory.

To recheck a still-existing throwaway organization from an earlier run:

```sh
SCENARIO_UI_ORG_TOKEN='<temporary org token>' SCENARIO_UI_ORG_ID='<org id>' \
  node tools/scenarios/ui/check.js --results docs/benchmarks/scenario-results/<date>
```

The token is accepted only as a process environment value. It is never written to `results.json`, screenshots, or the report. For the initial `--ui` pass, the scenario runner supplies its in-memory impersonation token. The runner currently removes its temporary organization during cleanup, so an old results directory cannot be rechecked after that organization has been deleted.

The browser uses `playwright-core` from `frontend/node_modules` and discovers Chromium from `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, `~/Library/Caches/ms-playwright`, or the standard macOS Chrome path. Every scenario gets an explicit UI result; scenarios that do not produce a delivery id are marked `FAIL` with a reason and receive a general logs-page screenshot when Chromium is available.
