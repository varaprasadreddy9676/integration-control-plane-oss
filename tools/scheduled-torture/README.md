# Scheduled / delayed integration torture suite

The runner executes isolated live cases against a local Docker Compose project
named `icptest`. It creates temporary org(s), allowlists only its target
hostname, impersonates an org administrator, records API and Mongo read-back,
then deletes the exact marker-owned scheduled rows, org(s), and temporary
containers in `finally` cleanup.

```sh
node tools/scheduled-torture/run.js --help
node tools/scheduled-torture/run.js --dry-run
node tools/scheduled-torture/run.js --dry-run --group-b
node tools/scheduled-torture/run.js --dry-run --all
BENCH_ENV_FILE=/path/to/secure/bench.env node tools/scheduled-torture/run.js --group-a
BENCH_ENV_FILE=/path/to/secure/bench.env node tools/scheduled-torture/run.js --group-b
BENCH_ENV_FILE=/path/to/secure/bench.env node tools/scheduled-torture/run.js --all
BENCH_ENV_FILE=/path/to/secure/bench.env node tools/scheduled-torture/run.js --only due-in-future-not-early
```

`BENCH_ENV_FILE` must be outside the repository and provide the super-admin JWT.
The runner only accepts localhost API URLs. Docker reads and time travel are
restricted to the named `icptest` containers and the suite-owned target.
Any container temporarily stopped, restarted, or added (such as
`icptest-sched-backend-2`, `icptest-mongodb-1`, `icptest-clickhouse-1`, or
`icptest-backend-1`) is always restored in `finally`, and all five `icptest`
services are verified healthy at exit.

Each delivered scheduled row is read through `/scheduled-integrations` and
`/scheduled-integrations/stats`, its execution logs are read through the API,
and its final status/time are compared with the exact Mongo row. Every target
receipt receives a unique `requestId`; results preserve those IDs and report
counts per scheduled row. Group A is the 23 scenarios 1–15, 24, 28, 29, 38, and
42, plus the three multi-action/reset-window cases; Group B is the remaining 22
catalog scenarios (`--all` runs all 45).

The suite is destructive only to its temporary org(s) and target. The result
directory is `docs/benchmarks/scheduled-results/YYYY-MM-DD/`.
