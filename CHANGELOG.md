# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Backups to Amazon S3 and S3-compatible storage** (Cloudflare R2, Wasabi, MinIO, DigitalOcean Spaces): set up on the Backups screen, tested before saving, with the secret key stored encrypted. See [Backups](docs/guides/BACKUPS.md).
- **Backups to Azure Blob Storage**: choose it on the Backups screen and enter the storage account, container and access key. See [Backups](docs/guides/BACKUPS.md).
- People can change their own password from the user menu. One password rule now applies wherever a password is set.
- **Backup failure alerts**: a failed scheduled backup, or a copy whose restore check does not match, raises an alert (Alert Center and alert channels), and an all-clear follows when backups work again. The Backups screen says which organization receives them (Instance settings can change it).
- **Health check in the console** (Settings, Health check): runs the post-restart check (workers, sources, credentials, unfinished events, a test delivery to the gateway's own destination) in about 20 seconds, shows each line in plain words, and keeps the results so they are still there after the restart.
- **Pause and resume sending from the console** (Settings, Sending): saved in the database, applies when the gateway restarts, and starts that restart itself where the host updater is installed. `SENDING_PAUSED` remains the starting default.
- **Restart the gateway from the console** (Settings, Updates): the host updater restarts the configured services and waits until they are healthy.
- **Updates from the console.** Settings, Updates shows the running and the latest version and installs a new one, going back by itself if the new version is not healthy. A small host updater does the work (`deploy/updater`); the app never controls Docker. See [Updates](docs/guides/UPDATES.md).
- Scheduled backups (API now; the Settings, Backups screen follows): nightly copy of settings and state, a small daily slice of the big log collections, and a monthly baseline, each restored into a scratch database to prove it works. Destinations are pluggable (a folder today). `npm run backup:restore` restores them. See [Backups](docs/guides/BACKUPS.md).
- `SENDING_PAUSED=true`: an instance that receives and sends nothing, for moving a live install.
- Duplicate protection owned by the gateway, response rules (`SUCCESS`/`RETRY`/`PERMANENT` by status and body), and permanent failures parked in the DLQ for a person.
- MySQL sources: optional `concurrency`, `sourceReadLagMs`, recorded cut-overs (`POST /event-sources/:orgId/cutover`), and alerts when a source stalls, falls behind or runs at an unexpected concurrency.
- Alert for events received but never finished; post-restart check (`node src/scripts/post-restart-gate.js`).
- `node src/scripts/rewrite-script-job-env.js` rewrites addresses in script job environments after a move; `TZ` is passed through to the backend container; the console's MCP download works in Docker. See [Moving to a new server](docs/guides/MOVING-TO-A-NEW-SERVER.md).
- Examples gallery with runnable integration patterns and detail guides.
- First-run setup wizard for the initial administrator, organization, and event source; default Compose now creates persistent zero-file secrets and initializes MongoDB as a single-node replica set.
- Super-admin instance settings for security, retention, and encrypted instance backup/restore.
- Realtime console invalidation with a five-minute safety poll while change streams are healthy.
- Benchmark profile/scenario matrix and chaos reports. The recorded one-host benchmark set has 20 runs, 7 parity passes and 13 failures; it is diagnostic evidence, not a capacity guarantee. The final full-catalog scenario suite reports 112/112 API and 112/112 UI checks passing; focused delayed-response and stage-runner interruption probes passed after recovery fixes.

### Changed
- **Simpler console.** The Backups screen shows first whether backups work and folds rare options away; the menu is grouped as Settings, People and access, and System, and hides pages a role cannot use; updates, restart and backups each have one home; a failed load is no longer shown as "empty" or "all clear".
- Actions that send real messages (test event, bulk retry, inbound test) ask first and report the partner's real answer. Retrying a failed delayed delivery gets the same "may already have been received" check as every other resend.
- Integrations created from a template or the full inbound form start turned off. Exported integrations now include their scripts and timing, never credentials; a password typed inside a script would be in the file.
- Custom role permissions were never enforced, so the Roles page is now read-only and says so. The unused Versions page is gone; its links open the integration's History.
- Emailing dashboard figures needs the `analytics:export` permission, and a PDF can no longer be attached (it never arrived).
- Delivery recovery now uses atomic retry claims, preserves event identity and accepted outcomes, and interleaves retry claims across tenants.
- Searching and filtering lookup tables now covers every mapping, a page at a time, instead of only the first 1,000. `GET /api/v1/lookups` finds `search` anywhere in a code, name or type (it matched whole words before), accepts `hierarchy`, and returns a `summary`.
- Demo bootstrap retains its generated one-time administrator while using the new shared secrets volume and authenticated replica-set startup.


### Fixed
- An email or SMS request no longer stays "Queued" in the delivery logs after its message was sent or failed. Older rows are corrected when the gateway starts; nothing is sent again.
- The Pause sending screen now shows the real state to administrators; the detailed health answer left it out.
- Examples can be added in the sample organization; its own integrations broke a uniqueness rule and every attempt failed.
- Clicking a column heading while a table is still loading no longer crashes the page.
- Lookup statistics show real figures; the page and the server used different formats, so it always showed zeros.
- The health check no longer reports HTTP push event sources as failed.
- Branding accepts only a logo address a browser can load, and a logo that fails to load falls back to the built-in mark.
- A page your role cannot open says so instead of showing failed requests.
- Custom templates can be edited and deleted; loading settings from another server no longer fails after overwriting; Admin users can be created; limits set on inbound integrations now apply; lookup import and bulk delete work; jobs that do not send over HTTP can be created.
- Docker Compose starts from a Windows checkout (shell scripts keep LF line endings).
- Events imported on the Event audit page are recorded as "not sent" instead of claiming they were delivered.

### Removed
- **Field mappings** (the `SIMPLE` transformation mode, with `mappings` and `staticFields`) are gone from the console,
  the API and the MCP tools: a transformation is a script. An integration with no script sends the payload as it is.
  A stored configuration that still has mappings fails its deliveries with "field mappings were removed", so it is
  never sent unmapped without a word; rewrite it as a script. The `mapping` pipeline step (migrated response
  mappings, which only observed the answer) is removed with it.

### Changed
- Pipeline stages are called **steps** throughout the console, and a step's sign-in is three plain choices.
- The integration's configuration holds settings only: run counts, the 7-day results table and Executions moved out;
  a delivery's flow is the **Diagram** tab of the delivery in Delivery Logs.
- "Write with AI" is removed; AI agents use the MCP tools and the authoring guide.

---

### Fixed
- **Rejected requests show as failed.** When an integration's reply script calls `skip(reason)` on a 2xx answer, the delivery is now FAILED with that reason and parked for review. Before, it was only logged as a warning and the delivery showed as successful. It is never resent automatically, even with `shouldRetry: true`.
- Script jobs no longer fail after a move or a rebuilt container because their npm packages are missing: a run installs missing packages first, active jobs are checked at startup, and the packages live on a persistent volume.
- Settings, Appearance and Backups open without choosing an organization first.

## [2.1.0] - 2026-02-24

### Added
- Inbound integration detail page enhancements with improved UX
- Admin panel storage statistics (`StorageStatsRoute.tsx`)
- MySQL pool settings configuration UI (`MysqlPoolSettingsRoute.tsx`) — runtime-configurable pool limits without restart
- Server offline detection in frontend — surfaces unavailability to users clearly
- Event source status indicators and configuration improvements
- Open source–ready testing framework:
  - CI/CD pipeline: Docker image builds now gated on test suite passing
  - Backend coverage thresholds (50% global, 60% patch) via Jest
  - `.codecov.yml` with project and patch coverage targets
  - GitHub community files: `CODE_OF_CONDUCT.md`, PR template, bug/feature issue templates, `CODEOWNERS`
  - Husky + lint-staged pre-commit hooks (Biome auto-format on staged files)
  - Frontend Vitest setup with React Testing Library and smoke tests

### Changed
- Breadcrumb navigation improvements across inbound integration pages
- Event source handling more robust with better error boundaries

---

## [2.0.0] - 2026-02

### Added
- **Embeddable webhook portal** — Super Admin can generate magic links for iframe embedding in partner portals
- **Visual flow builder** — drag-and-drop workflow creation with ReactFlow
- **Integration versioning** — semantic version history with full diff view for all config changes
- **Bulk operations** — import/export via XLSX, bulk enable/disable integrations, bulk DLQ retry
- **HMAC signing** — webhook authenticity via rotating signing secrets per outbound integration
- **Daily reports** — configurable scheduled email summaries with analytics
- **AI assistant** — chat interface with 4 provider support (OpenAI, Claude, GLM, Kimi) per org
- **AI-powered field mapping, error analysis, test payload generation, transformation suggestions**
- **Alert center** — categorized system alerts with statistics and trend views
- **Analytics routes** — time-series performance metrics, event analytics, latency breakdowns
- **Audit trail** — comprehensive logging for all configuration and admin operations
- **Field schemas** — event field definitions for schema validation
- **Import/export** — full data import/export with validation and progress tracking
- **Templates** — reusable integration templates with one-click deploy
- **Lookup tables** — import/export via XLSX, reverse lookup, usage statistics
- Shadcn/RadixUI component library integrated alongside Ant Design
- TailwindCSS utility styling system
- Framer Motion and GSAP animations
- Dark mode with complete design system tokens
- Multi-architecture Docker builds (amd64 + arm64) published to GHCR

### Changed
- Data layer decomposed: `data/index.js` split from 5,189-line monolith into 18 domain-specific modules — all callers unchanged via thin re-export aggregator
- Workers moved to `backend/src/processor/` (from monolithic `worker.js`) — modular delivery engine, scheduler, DLQ worker, scheduled job worker
- Event source adapters moved to `backend/src/adapters/` (MySQL, Kafka, HTTP Push)
- Frontend org-centric naming migration (removed legacy entityRid/entityParentRid)
- Backend now runs at 8GB memory in production with GC optimizations (`start:production` script)
- Route count expanded from ~20 to 30 route files

### Security
- **CRITICAL**: Replaced vulnerable vm2 package with custom `secure-vm.js` wrapper (CVE-2023-37466)
- Script-created timers now cancelled on `SecureVM.finish()` — no leakage between executions
- SSRF protection: private network blocking on all webhook target URLs
- Rate limiting at three levels: per-integration, per-org, global

---

## [1.0.0] - 2026-Q1

### Added
- Initial production release
- Outbound webhook delivery engine (event-driven, with retries and exponential backoff)
- Inbound API proxy with request/response transformation
- Scheduled integrations (DELAYED, RECURRING cron-based)
- Scheduled batch jobs with SQL, MongoDB, and HTTP data sources
- Dead Letter Queue with auto-retry and bulk manual retry
- Multi-tenancy with full org isolation (orgId scoping at every layer)
- RBAC: 7 built-in roles, 80+ granular permissions (`src/rbac/`)
- JWT + API Key dual authentication
- Per-integration and per-org rate limiting (sliding window)
- Biome linting for both backend and frontend (replaces ESLint/Prettier)
- Docker + Docker Compose deployment support (docker-compose.yml, docker-compose.dev.yml)
- MongoDB as primary required store; MySQL and Kafka as optional event sources
- React 18 + TypeScript frontend with Ant Design 5
- TanStack Query 5 for server state management
- Monaco Editor for SQL, JS, and MongoDB query editing in browser
- Delivery logs, execution logs, system logs, and DLQ management UI
- Dashboard with KPI cards and analytics charts (Recharts)
- User activity tracking and memory monitoring
