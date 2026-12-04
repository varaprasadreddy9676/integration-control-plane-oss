# Guided inbound integrations and scheduled jobs

## Before and after

- Inbound creation opened the seven section expert form with no plain-language explanation or always-visible caller URL. New inbound creation now opens a three-step guide: caller address and inbound authentication, forwarding or message delivery, then visual request mapping with an optional response mapper. The expert form remains at `?fullForm=1`; existing IDs and edit routes continue to use it.
- Scheduled creation opened the seven section form with raw schedule/source/transformation concepts. New scheduled creation now guides through schedule, data source and destination, including a visible timezone and next-run examples, an API data-source try action, and the shared visual mapper. Script jobs remain available in the expert form.
- The visual mapper contract and mapper runtime were reused unchanged. No backend or runtime behavior changed.
- Expert-form copy now uses “Address”, “Forward to a service”, “Send a message”, and “How it runs”; the confusing Category hint was removed. Scheduled name and SQL examples are written as placeholders rather than values.

## Decisions

- Inbound test calls cannot use the existing persisted-runtime test endpoint before creation. The guide shows a curl command with the caller URL and auth placeholder and explains that testing requires a saved integration.
- Inbound addresses are URL-encoded as path segments. The displayed URL uses the selected auth method’s existing public/private path and the active organization ID.
- Request-policy settings default off and are included in the saved payload. The full form remains the route to advanced request-policy editing.
- Scheduled payloads use the existing scheduled-job API shape (`schedule`, `dataSource`, `transformation`, and HTTP destination fields). The guide calls the existing data-source test API.

## Verification

- Focused Vitest: 5 files, 21 tests passed.
- Frontend `npx tsc --noEmit`: passed.
- Frontend `npm run check`: passed with 21 existing warnings; changed files lint clean.
- Full frontend Vitest: 191 files passed; 761 tests passed.
- Backend Jest not run: no backend files changed.
- No live demo or cloud account was contacted.

## Not completed

- Desktop and mobile screenshots were not captured. The available review fixture contains identifying and healthcare-specific demo content, so it was excluded; this public-repo change needs an anonymous local browser fixture for compliant screenshots.
- The visual mapper happy paths and API payloads are covered, but deep-link/edit bypass, the “Open the full form” transition, read-only restrictions, all authentication modes, and a full-form-versus-guide payload equivalence matrix do not yet have dedicated tests.
- Custom cron expressions show a plain next-run note when they do not match the supported daily/weekday preview pattern. The scheduler remains authoritative for custom expression execution.
