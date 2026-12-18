# Destination ids (issue #15)

Every destination of an integration (each element of `integration.actions`) has a permanent `id`: `act_` plus 12 url-safe characters. An integration that sends once (top-level `targetUrl`, no actions) has one implicit id, stored as `primaryActionId`. Inbound integrations have neither.

## Rules

| Save | What happens to ids |
|---|---|
| Create, duplicate, template install, import as new | Every destination gets a fresh id. Ids that arrive in the payload are ignored, so a copy never shares ids with its original. |
| Update (editor, flow builder, bulk edit) | A destination keeps its id if the id is one of this integration's own. A destination with no id, an unknown id, or an id that repeats gets a new one. Reordering, renaming and editing never change an id. A deleted destination's id is not reused. |
| Revision save and restore | Snapshots are copies of the configuration, so they carry the ids as they were. |

The code is in `backend/src/utils/action-ids.js`; the save paths call it from `backend/src/data/integrations.js`.

## Where `actionId` is written

Next to `actionIndex` (which stays for display and for old readers):

- delivery logs (`execution_logs`) and the log API responses
- dead letters (`failed_deliveries`), top level and in `metadata`
- verification records (stage runs): `actionId` and `actionIndex`
- scheduled executions: the logs written for each scheduled send, and `getSuccessfulScheduledExecutions` returns `actionIds` beside `actionIndexes`

Records written before the migration have no `actionId`. Nothing reads it yet: how retries resolve a destination is the next issue (#16).

## Migration

```powershell
node backend/src/scripts/assign-action-ids.js            # dry run, prints what would change
node backend/src/scripts/assign-action-ids.js --apply    # writes
```

It fills in missing ids in `integration_configs` and in every `integration_revisions` snapshot, never changes an id that exists, and logs a summary. A second run changes nothing. In a revision, a destination gets the id of the current destination with the same name; a destination that no longer exists gets an id of its own. Run it before deploying code that reads `actionId`.

## Known limits

- Destinations with no id on an integration saved before the migration get ids on the first save after this change, or when the migration runs, whichever is first.
- A client that sends actions without their ids (an older script or API caller) gets new ids on every save. The console editor and the flow builder send them back.
- Old logs, dead letters and verification records are not back-filled with `actionId`; only configuration and revisions are.
