# Review: one-click read-only demo (2026-12-01)

## What was built
- `POST /api/v1/auth/demo-login` (`backend/src/routes/demo-login.js`): issues a normal session for the account named by
  `DEMO_VIEWER_EMAIL`, only if it is an active `VIEWER` with an organization. Never reads an email from the request,
  rate limited per IP (bounded map), audited with method `demo`. Off unless the env var is set.
- `backend/src/scripts/seed-demo-org.js`: idempotent seed of the `Northwind Demo` organization (code `demo-sample`): five
  integrations (outbound echo / flaky / slow / always-failing, one inbound), a scheduled job, a lookup mapping, and sample
  events sent through the normal push worker. All targets are the built-in `demo.invalid` receiver. The viewer account gets
  a random password that is never shown, so it cannot be signed into or changed by password.
- Landing popup and `/login`: "Explore the demo" button when enabled. Console: read-only banner for the demo account; the
  Create menu is hidden for `VIEWER` (it only led to forbidden actions).
- Demo kit: `--demo-viewer` / `--no-demo-viewer` installer flags (on by default for the demo kit), seed on bootstrap,
  traffic refresh on every update (a failed refresh is a warning, not a failed deploy), doctor check.

## Review changes made after the delegated run
- Removed a separate cut-down dashboard that had been added for demo users; the real dashboard works for `VIEWER`
  (verified: no 4xx API responses on dashboard, integrations, logs, DLQ, scheduled jobs, lookups).
- Bounded the demo-login rate-limit map; made the update-time seed non-fatal.

## Tests
- Backend: demo-login, seed, DLQ worker, API keys, credential masking, auth routes: 6 suites, 61 tests passed.
- Frontend: demo login popup/route/banner, landing hero, login route: 12 tests passed; `tsc --noEmit` clean.
- Local stack (`icpdv1`): one click from the landing popup reaches the dashboard as the demo viewer; screenshots in
  `docs/reviews/2026-12-01-demo-viewer/`.

## Not done
- No daily refresh timer; data refreshes on each deploy.
- Average latency on the sample dashboard includes retried/failed attempts and can look high.
