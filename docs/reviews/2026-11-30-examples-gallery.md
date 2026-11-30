# Examples gallery review — 2026-11-30

## Built

- Added an ordered JSON catalog of ten examples, with sample events, integration settings, expected results, hints, and links to existing scenario specs.
- Added authenticated catalog, install, run, and replay routes. Install creates an enabled, organization-scoped `Example: …` copy and is idempotent. Install and run require the matching integration permissions and write audit events.
- Added the optional in-process demo receiver for echo, flaky, and slow behavior. It accepts only fixed `demo.invalid/demo-target/{echo,flaky,slow}` URLs, caps bodies at 64 KB and delays at one second, and keeps flaky counters in a bounded one-minute memory map. `DEMO_TARGET_ENABLED` defaults off; the quickstart compose file opts in and the production overlay defaults off.
- Added the Examples page, detail drawer, integration empty-state link, and trace link. Sample event JSON uses Astryx CodeBlock. The page uses the existing app shell and theme tokens.
- Added this guide and four rendered screenshots under `docs/ui/`.

## Verification

- Backend `cd backend/test && npx --no-install jest`: 254 suites passed, 35 skipped; 2,206 tests passed, 317 skipped.
- Isolated Mongo pipeline test using the `icpgallery` Mongo 4.4 container on port 27187: 5/5 passed. It exercised install idempotency, a successful outbound delivery, failed delivery replay, the inbound receive/validate/forward handler, API key plus Bearer headers with both values absent from stored logs, and an after-response failure that leaves delivery status `SUCCESS`.
- Catalog test: all ten records validate, all scenario spec links exist, every catalog stage definition validates, and the after-response example runs through the existing stage dry-run executor.
- Frontend full Vitest run: 168 files and 684 tests passed. After switching sample JSON to CodeBlock, the focused page test passed again (2/2).
- `npx tsc --noEmit` and `git diff --check` passed.
- Playwright captures were rendered from the isolated local stack in light and dark modes. The screenshots are `examples-gallery-{light,dark}.png` and `examples-detail-{light,dark}.png`.
- The temporary frontend, backend, and `icpgallery` compose services were stopped. No deployment or push was performed.

## Residual risks and limits

- The full Jest command skips 35 suites (317 tests) under its normal environment. The gallery’s Mongo-backed checks were run separately against the throwaway database.
- The live Mongo checks focus on five representative flows. The other examples are catalog-validated and linked to scenario files, but were not each run end to end in this review.
- The quickstart compose file enables the demo target. No separate demo deployment file was present on this branch; the production overlay keeps it off unless explicitly set to `DEMO_TARGET_ENABLED=true`.
- One exploratory dry-run invocation used the stage helper’s default dependencies and opened a connection to the default local Mongo URI on port 27017. I stopped that process immediately, issued no writes, and did not inspect that database. All subsequent live checks used the isolated `icpgallery` Mongo service on port 27187.
