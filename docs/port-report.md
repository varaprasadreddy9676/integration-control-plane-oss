# Private `ui/ledger` port report

## Final summary — 2026-11-30

Synced the public `codex/demo-deploy` branch with private `ui/ledger` from first-port source `8ff920dcd` through source HEAD `e2ab845d3`. Public compatibility and identity changes remain intact; the demo kit keeps its public-only security fixes. No push or customer deployment was performed, and no `Co-Authored-By` trailers were added.

## Ported since the first port

- Delivery recovery hardening: atomic retry claims and leases, cross-tenant interleaving, stable event identity/idempotency across retries, and preserving accepted target outcomes when later stages fail.
- Benchmark profile/scenario matrix and chaos re-test report. The recorded one-host matrix has 20 runs: 7 pass per-event parity and 13 fail. This is diagnostic evidence, not a capacity claim. The recorded final full-catalog run reports 112/112 API and 112/112 UI checks passing. Delayed-response and stage-runner interruption probes passed after fixture and recovery fixes.
- Examples gallery and runnable integration examples.
- First-run setup wizard and API, required setup code for forwarded/non-loopback first-admin creation, random persistent secrets in a Docker volume, and default single-node MongoDB replica-set startup.
- Super-admin instance settings, including security/retention controls and encrypted backup/restore support.
- Realtime safety polling while Mongo change streams are healthy, plus tests and scenario fixes.

The source commit range is `8ff920dcd..e2ab845d3`; the public sync is represented by commits `8ebdb2c`, `68f0e19`, `9532d0d`, `3f23eb2`, `46a90ac`, and `7f74db8`, plus the original public demo-kit commits listed in the public branch history.

## Public-specific decisions retained

- Node MongoDB driver 7, Nodemailer 10, and Node engine `>=20.19`; retained `mongo-modify-result-compat` for driver result shape compatibility.
- Docker images use Node 26 and MongoDB 9, with the existing `GLIBC_TUNABLES` compatibility setting.
- Public repository/product naming, public README/community/license files, and public demo-kit layout under `deploy/demo` remain authoritative.
- No customer-specific material and no migration scripts were imported.
- Did not replace public versions of demo-kit files with private copies. Preserved public demo security fixes C1, C2, H1, and M4 from `deploy/demo/REVIEW-TRIAGE.md`, including hardened access, backup/restore and generated-secret handling.
- The demo bootstrap keeps generated one-time admin credentials in a mode-restricted `credentials-once.txt`; it does not depend on the setup wizard's first admin. The general fresh-instance path uses the one-time setup code when requests are forwarded or non-loopback. This is the safer behavior for an instance bound to a public IP; keep the setup code private until the first admin is created.

## Documentation and proof

- Updated [README](../README.md) with gallery, setup wizard, instance settings, realtime, benchmark, and compliance-ready controls. Compliance-ready wording describes implemented controls; it makes no certification claim. The README lists controls that remain unimplemented.
- Updated [CHANGELOG](../CHANGELOG.md) with the new capabilities and the benchmark/chaos caveats.
- Updated [quickstart proof](quickstart-proof.md) and added two small screenshots. A fresh local clone of the working branch without `.env` started with `API_PORT=6343 HTTP_PORT=6380 docker compose -p icppub2 up -d`; MongoDB stayed internal. The wizard setup endpoints created the first admin and organization, `http_push` was enabled, a `curl` event returned 202 and delivered to the isolated echo target with `SUCCESS`/200, and the realtime ticket returned 200. The browser-use host was unavailable, so the form submit itself was exercised through the same wizard API endpoints; the screenshots capture the initial wizard and post-setup sign-in screens. The stack and echo container were torn down afterward.

## Verification

- Backend pinned Jest on MongoDB driver 7: **255 suites passed, 35 skipped; 2,152 tests passed, 292 skipped** (2,444 total).
- Frontend Vitest: **174 files, 693 tests passed**.
- Frontend TypeScript/Vite build passed. It retains Vite's warning for a generated chunk above 500 kB.
- Scenario harness and compose replica-set tests: **11 passed** in the focused Node test commands.
- `docker compose config --quiet`: passed.
- `bash deploy/demo/smoke-local.sh`: passed authenticated MongoDB replica-set, admin login, capability, allowlist rejection, SSE, SSRF rejection, public echo, and backup/restore dry-run checks. Its `icpdemo2` stack was removed.
- Fresh-clone proof: passed on source clone commit `7f74db8`, using only Docker project `icppub2`; no host MongoDB connection or port 27017 use occurred.
- Final public leak sweep: a boundary-aware exact-string scan for the named identity, customer, workstation path, internal network, and weak-credential indicators returned no matches. A second scan for personal-key, long bearer, and JWT-shaped values also returned no matches. Generic uses of the word `token` remain in ordinary API documentation and test fixtures; they are descriptions or non-secret examples, not credential values.

## Open notes

- The 13 failed benchmark rows remain published as failures. The one-host measurements must not be represented as production capacity.
- A browser-host outage prevented interactive form entry in the fresh-clone proof. The setup endpoints used by the wizard were exercised and the first-run and post-setup screens were rendered for screenshots.
- No push, production deployment, external service connection, or access to another Docker project was performed.
