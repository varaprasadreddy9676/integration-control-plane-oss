# ClickHouse and Components review

## Built

- The VPS installer detects host RAM and enables the demo ClickHouse profile at
  3.5 GiB or more. `--clickhouse` and `--no-clickhouse` override the decision;
  `--no-backups` disables the installer-started nightly backup schedule. Plain
  `docker compose up -d` keeps ClickHouse off.
- The demo uses MongoDB as the system of record. It creates the ClickHouse
  schema, backfills, verifies counts and sample IDs, then switches reads. The
  shipper remains a bounded asynchronous copy. Health checks and log reads fall
  back to MongoDB when ClickHouse is unavailable and return to ClickHouse after
  it recovers.
- Admin → Components provides ClickHouse, backups, updates, services, restart,
  reset and runner-memory repair actions. Actions are super-admin-only,
  confirmed, rate-limited, and recorded in `admin_audit`. With the agent off,
  cards remain visible and show manual commands.
- The demo-only ops-agent runs in its own container, shares a private network
  with the backend, and publishes no host port. Its request API accepts only a
  fixed action allowlist and named services.
- The Components page screenshots are
  [desktop](2026-12-01-components-desktop.png) and
  [mobile](2026-12-01-components-mobile.png).

## Memory measurements

The ClickHouse demo container limit is 768 MiB. ClickHouse server allocations
are capped at 307 MiB (about 40% of that limit), the mark cache is 64 MiB, and
merge and background schedule pools each use one thread. With ClickHouse on,
the configured service limits sum to 3,088 MiB (about 3.02 GiB), leaving about
0.98 GiB under a 4 GiB limit before host-level overhead.

After the local ClickHouse outage/recovery scenario, `docker stats` measured:

| Service | Memory used | Configured limit |
| --- | ---: | ---: |
| Backend | 103.8 MiB | 544 MiB |
| Caddy | 27.99 MiB | 96 MiB |
| ClickHouse | 429 MiB | 768 MiB |
| Frontend | 10.78 MiB | 80 MiB |
| MongoDB | 206.6 MiB | 512 MiB |
| Ops-agent | 11.52 MiB | 64 MiB |
| Stage runner | 344.7 MiB | 1 GiB |
| **Total observed** | **1,134.39 MiB (about 1.11 GiB)** | **3,088 MiB (about 3.02 GiB)** |

The smoke ran on the local Docker host without a 4 GiB VM/container-wide memory
cap. These measurements show this exercised scenario's service use; they do
not prove the entire stack fits under 4 GiB under peak load. A constrained 4 GiB
VM load run remains outstanding.

## ClickHouse-down proof

The local compose test used project `icpch1` and HTTPS port 6944. It stopped
ClickHouse, verified `/health` returned HTTP 200 with a warning, accepted an
event submission with HTTP 202, and read the same MongoDB trace successfully.
It inserted a unique Mongo log while ClickHouse was stopped, brought ClickHouse
back, and verified exactly one logical copy in ClickHouse and a successful trace
read afterward. The test also confirmed the agent had no published port and
was attached only to its private network with the backend.

The exercise verifies event enqueue acceptance and Mongo trace availability;
it does not configure a destination and prove a complete outbound delivery
while ClickHouse is down. The HTTP endpoints exercised returned no 5xx.

## Ops-agent security model

The installer generates a random shared secret into the root-only demo `.env`
without printing it. The backend uses the agent only after super-admin
authorization, applies per-action rate limits, serializes actions, and audits
actor/action/result. The agent validates JSON and request size, compares the
secret in constant time, and has a fixed action list; no request supplies a
container name, shell command, or compose file.

The agent mounts `/var/run/docker.sock` read-write. Docker socket access is
effectively host-root access. A compromised backend can invoke any allowlisted
operation, including restart, update, backup, and demo-data reset. This is a
demo-only design, not a general production control plane. The project provides
compliance-ready controls and evidence tooling; it is not certified.

## Verification

- Backend Jest: **258 suites passed, 2,176 tests passed, 35 suites skipped, 292
  tests skipped**.
- Frontend TypeScript: `npx tsc --noEmit` passed. Touched Vitest files:
  **2 files and 16 tests passed**; after the final runner-label wording change,
  TypeScript passed again and the Components test passed again (**1 file,
  5 tests**).
- Frontend `npm run check` passed with **22 existing warnings**. Backend
  `npm run check` passed with **229 existing warnings**.
- Installer RAM/flag shell tests passed, including the 1.9, 3.4, 3.6 and 8 GiB
  cases, overrides, and `--no-backups`. `bash -n`, ShellCheck, and
  `git diff --check` passed.
- ClickHouse outage/recovery compose smoke passed, including one-copy recovery
  and private agent networking. Local demo smoke passed health, login, limits,
  SSRF rejection, public echo delivery, SSE, and Mongo backup/restore dry run.
- CI workflow YAML parsed locally. No CI workflow was run remotely.

No live demo server or cloud account was contacted. The installer RAM choice is
verified with a shell test matrix; memory measurements above are from the local
Docker smoke, not a 4 GiB constrained VM.
