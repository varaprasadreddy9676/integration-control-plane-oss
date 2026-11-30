# Public demo independent review triage

Independent review: `agy-demo-review-report.md` dated 2026-11-30. Findings below were checked against this checkout and fixed where the observed behavior affected the public demo. Commit IDs are added after the logical changes are committed.

| Finding | Verdict | Evidence and disposition | Commit |
| --- | --- | --- | --- |
| C1 | REAL | `backend/src/routes/scheduled-jobs.js` accepted `NODE_PROCESS`; dependency validation inherited `process.env`; `backend/src/processor/scheduled-job-worker.js` and `backend/src/services/node-script-runner.js` allowed unrestricted forks. Default is now disabled, with explicit `ALLOW_NODE_PROCESS_JOBS=true` opt-in; install/validate children get a minimal environment; heap is capped. Guarded by scheduled-job and runner tests. | `856e48e` |
| C2 | REAL | `backend/src/middleware/rate-limit.js` used the leftmost XFF value. It now calls `resolveClientIp`; demo Compose sets `TRUST_PROXY=2` for Caddy plus nginx. Regression test asserts a spoofed left entry does not become the key. | `856e48e` |
| H1 | REAL | Raw MLLP, SMTP, SQL/Mongo, Script Job MySQL helper and event-source paths did not share HTTP destination checks; Mongo aggregation could fall back to the gateway database. Demo mode now rejects non-HTTP driver/TCP use, and Mongo data sources require an explicit URI (no internal DB fallback). See the private-port path list below. | `856e48e`, `cd77654` |
| H2 | REAL | `deploy/demo/reset-demo.sh` iterated every collection. It now deletes only records in the explicit tenant collection allowlist, preserving unscoped seeds and global configuration. Static safeguard test checks the allowlist. | `cd77654` |
| H3 | REAL | Demo Compose had Mongo at 256 MiB, shared backend image shipped Chromium, stage runner inherited a 4 GiB heap, and Vite reserved 4 GiB while builds could run concurrently. Demo defaults now target ~1.5 GiB total service limits for a 2 GB VM; Mongo uses its supported 256 MiB cache minimum, stage heap is 192 MiB, Vite heap is 1.5 GiB with 2 GiB swap for serial builds, dashboard capture is disabled, and `backend/Dockerfile.demo` omits Chromium. `deploy/demo/DEPLOY.md` gives 12 GB override values. | `cd77654` |
| H4 | REAL | nginx overwrote the HTTPS forwarded scheme with its internal HTTP scheme and the SSE location replaced inherited `add_header` values. It now forwards Caddy's scheme and repeats the security headers on SSE. Safeguard test covers both. | `cd77654` |
| H5 | REAL | Backups wrote directly to final archives, and restore dropped collections with workers running. Backups now use a locked temporary archive, verify gzip, then rename atomically. Restore validates before stopping backend, shares the lock, and restarts backend on exit. | `cd77654` |
| H6 | REAL | The first-boot example omitted `DEMO_DOMAIN`, although bootstrap used it for TLS and CORS. The export is in the example. | `cd77654` |
| H7 | PARTLY | The repository cannot prove which iptables rules a live provider image installs. The guide now gives conditional line-numbered 80/443 remediation for a blocking `icmp-host-prohibited` rule and tells operators to preserve unrelated rules. The review's asserted OCI default remains unverified on an actual OCI host. | `cd77654` |
| M1 | REAL | Mongo client credentials were placed in process arguments. Healthcheck and reset now authenticate through process environment; dump/restore and smoke use short-lived mode-600 Mongo tool config files, not credential-bearing argv. | `cd77654` |
| M2 | REAL | Healthcheck used `curl --insecure`, retained password-file assumptions, and hardcoded org 100. It now verifies TLS normally (self-signed bypass only for localhost), treats authenticated login/SSE as optional after password rotation, and derives org ID from the JWT. | `cd77654` |
| M3 | REAL | Existing-checkout fetch/update assumed branch refs and updated backend with stage runner in one operation. Fetch/checkout supports branches and tags; update starts stage runner and waits for its socket before backend. Builds run serially. | `cd77654` |
| M4 | REAL | HTTP policy omitted Docker service names, several transition/local-use IP ranges, and API/signature credentials on cross-origin redirects. These are now rejected or stripped; destination-policy tests cover the new names and ranges. Private-port paths below. | `856e48e` |
| M5 | REAL | Bootstrap accepted malformed DNS labels, did not repair failed/partial swap files, and omitted the ClickHouse interpolation value. Validation, swap retry/repair, and `CLICKHOUSE_PASSWORD=unused` are now present. | `cd77654` |
| M6 | REAL | Guide statements about password rotation, tags, private-network controls, and 2 GB build memory did not match implementation. Related fixes are above and the guide now states the supported behavior and constraints. | `cd77654` |
| M7 | REAL | Seeded UI defaults and fixtures contained a personal/company address. Defaults now use disabled `alerts@example.com`; fixtures use `ops@example.com`. | `7c6fca0` |
| M8 | REAL | Hospital names/domains and customer-named legacy scripts appeared in tests/compliance docs. Replaced with Northstar/example.com and neutral legacy script names; test fixtures were updated. | `7c6fca0` |
| M9 | REAL | `frontend/verify-ui.js` embedded a real API key. It now requires `VITE_API_KEY` from the environment and exits with an actionable message when absent. | `7c6fca0` |
| L1 | REAL | Bootstrap generated an unscoped API key and duplicated the initial admin password. API key is scoped to org 100; password is stored only in `credentials-once.txt` (old duplicate is removed). | `cd77654` |
| L2 | REAL | Deployment heading and review fixture output paths exposed the internal product label. They now use Integration Gateway naming. | `7c6fca0` |
| L3 | REAL | IVF seed identifiers and a frontend test exposed an internal company label. Replaced with `icp.ivf.*`, `Sample Admin`, and `demo tenant`. | `7c6fca0` |
| L4 | REAL | Public docs included developer-workstation absolute paths. Converted them to repo-relative links or removed the local prefix; final sweep found no remaining matches. | `7c6fca0` |

## Private repository port list

These findings also affect the private source and should be ported there. Paths are relative to the private repository root:

- **C1:** `backend/src/config.js`; `backend/src/routes/scheduled-jobs.js`; `backend/src/processor/scheduled-job-worker.js`; `backend/src/services/node-script-runner.js`.
- **C2:** `backend/src/middleware/rate-limit.js`; `backend/src/utils/client-ip.js` (existing shared utility used by the fix).
- **H1:** `backend/src/services/data-source-executor.js`; `backend/src/services/hl7/mllp-client.js`; `backend/src/services/communication/adapters/email-smtp.js`; `backend/src/services/event-source-tester.js`; `backend/src/processor/delivery-worker-manager.js`; `backend/src/services/script-job-runner.js`.
- **M4:** `backend/src/stages/http/destination-policy.js`; `backend/src/stages/http/client.js`.

## Verification

Verification: pinned backend command `cd backend/test && npx --no-install jest` passed (247 suites, 2,107 tests; 32 suites and 280 tests are intentionally skipped). Frontend `npm test -- --silent --reporter=dot` passed (170 files, 688 tests). ShellCheck passed for `deploy/demo/*.sh` and `deploy/demo/mongo-init/*.sh`. `deploy/demo/smoke-local.sh` passed health, login, caps, private allowlist rejection, SSE, SSRF rejection, public echo, and Mongo backup/restore dry run using only project `icpdemo2` on ports 6180/6143; it exited successfully after teardown. Final grep sweep across the public tree found no matches for any of the reported personal/company strings, embedded key pattern, workstation path, or internal organization identifiers. No production service or unrelated Compose project was targeted.
