# Easy install review — 2026-12-01

## The eight deployment failures

| # | Root cause and fix | Regression guard |
|---|---|---|
| 1 | With `umask 077`, Mongo's bind-mounted initialization directory was unreadable to the non-root Mongo process, so the app user was never created. `container-readable.sh` sets read/traverse modes for the bind-mounted Caddyfile, Mongo initialization files, generated secret files, and runtime directories before startup. | `demo-smoke` runs under `umask 077`, checks Mongo app-user authentication, and shell tests check the mode helper. |
| 2 | `docker compose exec` skips the entrypoint that imports generated secrets. Backend config now loads `/run/icp-secrets/secrets.env` before other config; it fills only unset/empty values. Direct-Mongo scripts import config first. | `generated-secrets-loader` tests absent files, unset/empty variables, existing values, quotes, and blank lines; demo smoke exercises the exec path. |
| 3 | A 48 MiB stage-runner limit passed on Apple Silicon but failed the Linux x86_64 memory isolation probe. All compose defaults are 128 MiB, and the probe message names `STAGE_MEMORY_MB` as the value to raise. | `stage-runner-memory-message` covers the diagnostic; `demo-smoke` runs the probe on Linux CI. |
| 4 | The health request assumed every admin token had an organization, and `healthcheck.sh` had mode 100644. The query now falls back to organization 100; shell scripts are tracked executable. | Demo smoke verifies the no-organization admin token and runs the healthcheck. `script-hygiene` checks executable git modes and shell syntax. |
| 5 | Bootstrap attempted admin creation as soon as `compose up` returned, before backend health. It now waits up to seven minutes with progress, then stops and prints the failing service's last 40 lines plus a likely cause and remedy. | `demo-smoke` waits for backend health before its admin creation; CI checks the real demo startup path. |
| 6 | `raw.githubusercontent.com` can serve a cached script after a fix is pushed. The installer supports a selected ref, prints the checked-out commit, and the VPS guide documents using a tag or commit in the raw URL and `--ref`. | Installer argument tests cover ref handling; manual pinning is documented. No cache-busting behavior is claimed. |
| 7 | A required custom-domain DNS step blocked the install. The default now derives an `sslip.io` name from public IPv4; custom domains show the exact A record and wait up to 15 minutes, with `--no-dns-wait` available. | The shell suite stubs resolver responses and checks wait behavior. Actual public DNS and ACME issuance were not exercised here. |
| 8 | There was no CI coverage of the VPS startup and local no-`.env` quickstart, so issues 1–5 could escape. Four separate CI jobs now cover demo startup, local quickstart, script hygiene, and installer fixtures. | Workflow definitions run those guards on `ubuntu-latest`; they were not run remotely because this branch was not pushed. |

## Verification results

- Linux Node 24 container, five targeted backend suites: **5 passed, 48 tests passed, 5 platform-gated skips**. The container had no published ports and no host MongoDB connection.
- Focused backend Jest on the Mac host: **3 suites and 9 tests passed**.
- Full backend Jest on the Mac host: **255 suites passed, 2 failed, 35 skipped; 2,154 tests passed, 3 failed, 292 skipped**. The failures were in stage-runtime tests on the Mac host; the targeted Linux Node 24 run above passed the stage-runtime pool/isolation suites.
- Frontend TypeScript: `npx tsc --noEmit` passed. Biome lint passed for backend (**348 files**) and frontend (**598 files**). Touched quickstart component Vitest: **1 test passed**.
- Full frontend Vitest: **167 files passed, 7 failed; 679 tests passed, 14 failed**. Failures included jsdom CSS parsing and unrelated suite timeouts. The pre-existing `frontend/node_modules` link resolves dependencies from a sibling checkout; it was not changed.
- Local quickstart smoke, project `icpeasy2`, ports **6725/6726**, no `.env`: passed, delivered an event with `SUCCESS`, and checked `/health`.
- Local demo smoke, project `icpeasy1`, ports **6723/6724**, under `umask 077`: TLS, login, SSE, Mongo app authentication, stage isolation and doctor checks passed.
- Shell tests, `bash -n`, ShellCheck error level, Caddy config validation, and `git diff --check`: passed.

## Not verified or not done

- No actual VPS installation or provider account was used. The requested RackNerd test-on wording is retained from the brief; this work session did not independently verify that claim.
- Public DNS resolution, public ACME certificate issuance, the 15-minute live DNS wait, unattended upgrades, firewall changes, and nightly backup timer were not exercised end to end.
- GitHub Actions jobs were added but not run on GitHub. The complete Mac-host backend and frontend suites have the failures listed above; they are not reported as green.
- No push was made. Commits are local to `codex/easy-install`.
