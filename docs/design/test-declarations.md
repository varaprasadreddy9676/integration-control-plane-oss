# Test declarations

Every test endpoint says what it really did, in a `declaration` field on its response:

```
{ kind: 'simulation' | 'live', target: <revision> | 'unsaved' | null,
  stepsRun, stubbed, omitted,
  networkEffects: 'none' | 'live_partner' | 'audit_trail',
  destinations?: { tested, total } }
```

| Endpoint | kind | target | network effects |
| --- | --- | --- | --- |
| `POST /stages/test` (one step) | simulation (live with `live`) | `unsaved` | none (live_partner when live) |
| `POST /stages/test` (delivery dry run) | simulation (live with `live`) | saved revision | none |
| `POST /outbound-integrations/:id/test`, `/test-draft` | live | saved revision, or `unsaved` for a draft | live_partner |
| `POST /outbound-integrations/:id/test-schedule` | simulation | `unsaved` when the script is from the request | none |
| `POST /integrations/:id/test` (inbound) | live | saved revision | live_partner; first destination only |
| `POST /scheduled-jobs/:id/execute` dry run | simulation | saved revision | none; a script job runs nothing |
| `POST /events/test-notification-queue` | live | none | audit_trail |

A simulation can never declare `live_partner` (`utils/test-declaration.js` throws).

## Labels

The frontend names each action from `features/testing/testLabels.ts`: "Simulate saved steps (no live request)", "Send live test to <destination name>", "Preview query and transform", "Script not executed in preview", "Insert live test events (writes to the audit trail)". A result for part of an integration says "Tested 1 of 2 destinations". A test of unsaved edits is never marked tested (`countsAsTested`).

`target` is the integration's `updatedAt`, the only revision marker the integration record carries.
