# Private `ui/ledger` port report

Ported source `/Users/sai/Documents/GitHub/integration-control-plane`, branch `ui/ledger`, HEAD `8ff920dcd`, into public branch `codex/port-ledger` based on public `main`. All changes are local; nothing was pushed. No `Co-Authored-By` trailers were added.

## Ported

- Backend and frontend product source, including the ledger and realtime console changes.
- MCP server, scenario/benchmark/scheduled-torture tooling, relevant tests, Nginx and Docker/Compose assets.
- General product, operations, compliance, review, and benchmark documentation. The root README was updated for the added features; the public README/CONTRIBUTING/SECURITY/LICENSE identity was retained.
- Generic stored-secret redaction safety tool.
- The committed benchmark `RESULTS.md` from `icp-bench2` (source commit `06379d2db`). It reports no published runs. The uncommitted `runs/` directory was skipped.

Public-specific compatibility was preserved: MongoDB Node driver 7.x, Nodemailer 10, Node `>=20.19`, `mongo-modify-result-compat.js`, Node 26 and MongoDB 9 container images, and the MongoDB glibc tunable. Compose now initializes MongoDB as a single-member replica set so the documented quickstart can use change streams for live console updates. The quickstart script now also generates the optional ClickHouse password required by Compose interpolation when that profile is disabled.

## Excluded and scrubbed

- Customer or organization-specific scripts and documentation, including all named customer cases and organization-specific operational details.
- Deployment memory, organization setup data, company-specific startup/setup assets, production endpoints, hostnames, IP addresses, tokens, API keys, Telegram credentials, and all real credentials.
- One-off migrations and fix scripts. The generic secret-redaction safety tool was retained.
- Private README, CONTRIBUTING, SECURITY, and LICENSE replacements; the public versions remain authoritative.
- `icp-bench2/docs/benchmarks/runs/` because it was not committed in its source repository.

The credential/customer-name sweep returned no exact word/host/credential-pattern hits for the requested terms, using boundary-aware matching for names and standalone numeric identifiers. Compliance copy describes “compliance-ready” controls and makes no certification claim. It explicitly lists SSO/MFA, retention/erasure, backups/restore, internal TLS, and tamper-evident audit as not done.

Benchmark tooling defaults were changed to the isolated `icp-qa` project and ports 4788/4745/4723; the prior unrelated project and its host ports are not used by the ported tools. Generated historical benchmark records were retained as source evidence, not executed.

## Verification

- Backend Jest on the public MongoDB driver 7: **261 passed, 16 suites skipped**; **2,200 passed, 167 skipped** (2,367 total tests). Real-Mongo test runs used throwaway local MongoDB instances on unique ports 4746/4747; host port 27017 was not used.
- Tool Node tests: **39 passed, 0 failed**.
- Fresh-clone Docker quickstart: **passed** on commit `a684a71`; see [quickstart-proof.md](quickstart-proof.md). Backend and frontend were healthy, sign-in and organization creation worked, an outbound event reached a local echo service and returned HTTP 200, and the open console log table refreshed after an SSE invalidation. The stack was torn down after proof.
- Frontend build completed. It reported the existing large-chunk warning (>500 kB); this did not prevent the image or console from building.
- `docker compose -p icppub down -v` removed the proof services, network and volumes. The proof echo container was also stopped and removed.

## Commits

- `caa03e7` feat: port ledger workflows and realtime console
- `6746b96` chore: isolate benchmark tooling from unrelated stacks
- `19fd7fb` docs: port workflow, compliance, and operations guidance
- `b022f9e` fix: generate optional ClickHouse secret for quickstart
- `a684a71` fix: enable realtime streams in quickstart stack

## Open issues

- Sixteen Jest suites (167 tests) remained skipped by their existing environment gates; the passing totals above do not include them.
- Frontend bundle splitting remains a follow-up because the quickstart build reported a chunk over 500 kB.
- This port was not pushed, deployed, or exercised against production services.

Existing unrelated worktree edits in `frontend/scripts/capture-review.mjs`, `frontend/scripts/review-fixture-server.mjs`, and `frontend/verify-ui.js`, plus the local `frontend/node_modules` link, were left out of the port commits.
