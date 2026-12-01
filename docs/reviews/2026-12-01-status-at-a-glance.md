# Status at a glance review

## What changed

- Added a compact Services summary at the top of the Dashboard and System Status page, including database, ClickHouse, script runner, workers, queue, and realtime states with plain text labels.
- Added a header status dot with a state tooltip and a link to System Status. The existing five-minute realtime safety refresh invalidates the health query as well.
- Kept public `GET /health` compatible. Added an authenticated coarse summary at `/api/v1/health` and a `system:health` protected detail response at `/api/v1/health/details`; non-admin users only receive the coarse summary.
- Kept the new health reads available when Mongo-backed rate-limit storage is down, while retaining authentication and the `system:health` detail permission. Bounded the health response so a stalled probe reports a critical MongoDB row instead of hanging.
- Added explicit loading and unavailable states, one-line guidance on the detailed page, and a narrow mobile layout for the Services rows.

## Visual review

Captured on the isolated local stack (`icpstatus1`) using the throwaway admin account. The MongoDB outage screenshots were taken with the dashboard already loaded, then the database was restored.

All services working:

- [Desktop](status-at-a-glance/dashboard-desktop-all-ok.png)
- [Mobile](status-at-a-glance/dashboard-mobile-all-ok.png)

MongoDB stopped:

- [Desktop](status-at-a-glance/dashboard-desktop-mongo-down.png)
- [Mobile](status-at-a-glance/dashboard-mobile-mongo-down.png)

## Verification

- Frontend Vitest: 176 files passed, 704 tests passed.
- Backend Jest health and rate-limit routes: 2 suites passed, 12 tests passed.
- `npx tsc --noEmit`: passed.
- `npx biome lint ./src --diagnostic-level=error`: passed (603 files).
- Production frontend build in the isolated Docker stack: passed.
- Live local browser check: all-ok and MongoDB-down dashboard states captured at desktop and mobile sizes; MongoDB was restored afterward.

## Not done

- ClickHouse was disabled in this local stack, so its disabled state was browser-verified; the ClickHouse-down mapping is covered by the frontend fixtures, but no live ClickHouse outage was run.
- No live server was used. No integration, delivery, authentication, or data behavior was changed.
