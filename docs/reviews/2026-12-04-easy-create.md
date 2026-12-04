# Easy outbound integration creation review

## Before and after

1. **Blank expert form:** New outbound creation now opens a chooser for examples, templates, guided blank setup, and the full form. Example/template links prefill event, destination, and any existing script; event/template/example links bypass the chooser.
2. **Event selection and locked sections:** Guided setup draws event types from the catalog, this organization's existing integrations, recent event audit records, and `*` (shown as “Every event”). It accepts a new event name and adds it to the catalog after creation. Sample payloads come from catalog samples, recent events, or examples. Existing full-form edit controls remain available.
3. **Script-first mapping:** The visual mapper presents sample paths and values, output rows, the fixed helper set, “Add all fields”, “Send the event as it is”, a generated JSON preview, and a one-way switch to code. It stores the row definition beside generated JavaScript so it can reopen visually. Handwritten scripts stay in the code editor.
4. **Too much at once:** Guided setup separates event, destination/authentication, and message shape into three screens. Existing expert capabilities remain in the full form. The full form's reliability/rate-limit/URL-check consolidation and collapsed extra-action stages were not completed.
5. **Internal language:** Outbound labels and list states now say “Integration”; scope choices say “This organization” and “This organization and its branches”; multi-action choices and extra-action/lifecycle wording use plain language. API fields and values are unchanged.
6. **Examples/templates/flow builder skipped:** New users can now choose an example or template from the chooser. The existing Flow Builder was not integrated into this chooser.
7. **No early feedback:** The mapper previews the exact generated body. “Send a test” invokes the existing test endpoint with the sample payload and shows its returned response.

## Mapping serialization decision

The backend still contains the historical `SIMPLE` mode, but its request field mapping behavior was removed: nonempty `mappings` or `staticFields` deliberately fail delivery. Reusing it would break integrations. The mapper therefore generates a readable `SCRIPT` and stores the optional `mappingDefinition` with the transformation for reopening. This keeps execution on the existing script path and needs no backend runtime change. Existing script transformations are passed through without formatting so ordinary edit/save preserves their script bytes.

## Verification

- Focused UI/mapper/example tests: 4 files, 14 tests passed.
- Full frontend Vitest: 185 files passed; 736 tests passed.
- Frontend `tsc --noEmit`: passed.
- Backend Jest: 260 suites passed, 35 skipped; 2,198 tests passed, 292 skipped.
- Frontend and backend `npm run check`: completed with existing repository lint warnings (22 frontend; 225 backend); no fixes applied.

## Not completed

- No desktop/mobile screenshot set was saved. The repository's available browser review fixture contains named organization and personal examples, so it was not reused for public artifacts. A minimal anonymous browser fixture is still needed for the requested captures.
- Saved credential selection and a connection-check button are absent because this flow does not yet have a compatible saved-credential picker/probe integration.
- The test action creates and removes an inactive temporary integration because the existing test endpoint requires a persisted integration ID. It reports cleanup failure in the UI.
- New event catalog insertion is best effort after integration creation; an account without catalog-write access can still create the integration, but the catalog entry may not be persisted.
- Full-form delivery-setting consolidation, collapsed extra actions, and Flow Builder chooser integration remain follow-ups. Inbound and scheduled creation were out of scope.
- No backend files changed, so tenant isolation for a new union endpoint was not applicable; the event union is assembled from the current tenant's existing integration and audit API responses.
