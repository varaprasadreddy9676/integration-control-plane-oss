# First-run setup review — 2026-11-30

## Built

- Zero-file local Compose initialization: a one-shot initializer writes generated runtime credentials to a persistent named volume without printing them. Mongo authentication and the ClickHouse password are initialized from that persisted secret set. Existing `.env` deployment paths remain available, and `scripts/init-env.sh` is retained.
- First-run status and setup endpoints create the first super administrator and first organization, guard concurrent creation, enforce password strength, rate limit requests, hash and compare the setup code in constant time, audit setup, and close setup once the first administrator exists. Forwarded address headers do not turn a remote request into an exempt loopback request.
- Public `/setup` wizard creates the administrator and organization, supports HTTP push or a blank start, and feature-detects `/api/v1/examples` before offering the Examples link. HTTP push setup displays a scoped URL and copyable API key/curl example. The dashboard checklist can be dismissed; System check is linked from setup and the header.
- Existing console functions were reused for API key management, users and roles, credentials, event source settings, and System check. SMTP credentials are configurable in the existing communication integration editor, which includes a Send Test Email action; this change does not add a separate instance-wide mail settings page.
- README quickstart, first-run guide, UI proof, and this review were added or updated.

## Verification

- `cd backend/test && npx --no-install jest`: passed, 253 suites and 2,198 tests; 35 suites and 313 tests skipped by the existing suite configuration.
- Isolated real MongoDB 4.4 test (`STAGE_MONGO_TEST_URI` on a throwaway container/port): passed the parallel first-admin race and closed-setup checks. The container was stopped afterward.
- `cd backend/test && npx --no-install jest tests/routes-setup.test.js --runInBand`: passed, 4 tests including forwarded-header spoofing.
- `cd frontend && npx --no-install vitest run`: passed, 168 files and 683 tests.
- `cd frontend && npx tsc --noEmit`: passed.
- Live proof used fresh `icpfirstrun` Compose volumes and no root `.env`: wizard opened, first administrator and organization were created, HTTP push was enabled, curl returned `202`, and the event appeared in Event Audit. The row was `SKIPPED` with `NO_WEBHOOK`, not delivered, because no outbound destination was configured. See [quickstart-ui-proof.md](../quickstart-ui-proof.md) and its screenshots.
- The throwaway Compose project and its volumes were removed after proof. No `isolated-scenario-project`, host MongoDB `27017`, or production environment was used.

## Remaining terminal-only or out-of-scope work

- For a setup opened from a remote machine, an operator must retrieve the one-time setup code from `docker compose logs backend`; localhost requests without forwarding headers are exempt. The README documents the code location and the guide documents the loopback rule.
- Backing up or restoring the generated secret volume is an operator task; the guide documents its importance and location. Runtime secret rotation and upgrades remain operator tasks.
- TLS certificates and public-domain routing remain deployment tasks.
- A first-run event is accepted and visible without an outbound integration, but it will be marked skipped. To see delivery, configure an outbound integration and destination in the console. The requested live proof did not claim delivery.
- Alert email configuration and the Send Test Email action are available in the existing communication integration editor; no separate instance-wide SMTP settings page was added.

## Risks and limits

- The generated secrets volume is required to retain authentication material across restarts. Losing it can make persisted encrypted credentials unreadable; back it up securely with the deployment data.
- Compose secrets are intended for the local first-run path. Production and office deployments must continue using their established deployment configuration and secret storage.
- The sample event proof verifies intake and console audit visibility only; it does not verify a third-party endpoint or outbound delivery.
