# Examples gallery

The Examples page is a starting point for learning the integration gateway. Its ordered catalog is kept in `backend/src/examples/catalog/` as JSON. Each record includes a goal, audience, tags, sample event, integration settings, expected outcome, trace hints, and a `scenarioSpec` link to a runnable contract in `tools/scenarios/specs/`. Add new examples by adding a numbered JSON record and updating the catalog test's expected order.

## Adding an example

1. Copy the nearest catalog JSON file and give the new record a stable kebab-case `id` and the next `order` value.
2. Keep the sample event deterministic and free of real credentials or personal data. Use only the fixed `echo`, `flaky`, or `slow` demo target endpoints.
3. Set the integration configuration to match the behavior being shown. Use native `integration.stages` and `integration.actions` shapes where the gateway supports them. `scenarioSpec` points to a contract that the scenario runner can execute.
4. Add a catalog validation test. If the example uses stage definitions, validate them with `validateIntegrationStages` and include a dry-run using `runDryRun` with stubbed HTTP.
5. Extend the gallery page test when its interaction changes. Keep a light and dark screenshot of the gallery and detail drawer in `docs/ui/` when the layout changes.

The catalog list is tenant-agnostic and contains no installed integration data. Install creates an enabled copy in the caller's organization with a name starting `Example: `. A unique `(orgId, galleryExampleId)` index makes repeat installs return the existing copy. Install requires `integration:create`; run requires `integration:test` and looks up the copy by both its ID and the current organization. Both actions are audited and pass through the global API rate limiter.

## Demo receiver and safety

Set `DEMO_TARGET_ENABLED=true` only for a local or explicitly isolated demo deployment. It defaults to off. The receiver exposes fixed echo, flaky, and slow routes, caps request bodies at 64 KB, caps delay at one second, and keeps retry counters in a small one-minute in-memory map. It does not persist payloads.

The installed target uses the reserved `demo.invalid` hostname. The stage HTTP adapter never resolves or connects to that hostname: it recognizes only the exact enabled demo host and `/demo-target/{echo,flaky,slow}` paths and invokes the in-process receiver. Other paths do not match this handler and continue through the normal destination policy. That policy still blocks metadata addresses, localhost, and private addresses unless an organization has separately configured the existing destination allowlist.

## Keeping examples honest

`backend/test/tests/examples-catalog.test.js` enforces required catalog fields, unique IDs, order, and fixed target routes. `examples-routes.test.js` covers list access, viewer rejection, idempotency, and cross-organization isolation. `examples-pipeline-mongo.test.js` runs install and delivery against a throwaway MongoDB when `STAGE_MONGO_TEST_URI` is set. The full backend suite includes the catalog and security regressions; the frontend Vitest test covers details, install, sample run and trace linking.

The drawer's step descriptions summarize configured stages, actions, and trigger behavior. Catalog tests validate every stage definition against the stage runner registry and ensure each linked scenario contract exists. The inbound sample runs through the existing public inbound handler, checks its required fields, and forwards to the local demo receiver. Use `runDryRun` with stubbed HTTP for stage examples whose runner does not require a durable Mongo-backed state. The real-Mongo tests exercise install idempotency, outbound delivery, failed-delivery replay, and inbound forwarding with persisted traces.
