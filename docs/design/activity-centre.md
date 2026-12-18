# Background activity centre (issue #39)

One list of everything that runs after a request returns, or takes long enough to leave the screen. It answers
"what is running, what finished, how did it end", survives a reload, and never claims more than the system knows.

## What is recorded

| Kind | Starts when | Progress and outcome come from |
|---|---|---|
| `export` | a log, event audit, admin audit, alert or system-log export is queued | the export's own job record (status, processed and total records); the result link is its download path |
| `import`, `bulk` | an import or bulk write request starts | the response: items done, items failed |
| `job_run` | a manual run of a scheduled job starts | the worker's result for that run |
| `held_release` | resuming an integration creates a release job | the release job (released, failed, skipped); cancelling is supported |
| `publish` | reserved; nothing creates it yet | n/a |

Each record has an operation id, the scope as a short label (never request payloads), who asked, a state, counts,
a message, and an optional result link. Records are kept for 7 days.

## States

`requested` (waiting to start), `running`, `completed`, `partially_completed` (some items failed), `failed`,
`cancelled`, `not_started` (the request was refused before any work), `outcome_unknown`.

## Rules that keep it honest

- A browser request is never reported as a finished job. Work inside a request is `running` until the response
  is sent, then takes its real outcome from the response. A request rejected with a 4xx is `not_started`.
- A connection that closes before an answer is `outcome_unknown`. So is a running operation that stops reporting
  for 15 minutes, or whose job record has gone. It is never shown as completed or as still running.
- Exports and held-event releases are read from their own job records whenever the list is read, so the centre
  cannot disagree with them.
- A second manual run of the same job while one is going is refused with `409 JOB_RUN_IN_PROGRESS` and the id of
  the run that is going.
- A finished operation never moves back to running.
- Cancel is offered only for kinds that really stop (held-event releases). It asks first, and the result says how
  far it got: "Cancelled after 12 of 40. Work already done is not undone."
- Recording is bookkeeping. If the record cannot be written, the work still runs.

## Who sees what

- Everyone signed in sees their own operations in their organization.
- `operations:view_all` (organization administrators) sees the whole organization's.
- Other organizations' operations are never visible. API keys and portal sessions do not get the list.

## Browser behaviour

`GET /operations` is read when the panel opens, on focus, and when the realtime stream reports a change to
`operations`, an export collection or the release jobs. There is no polling. The top bar button shows how many are
running, and the panel reads the same server records after a reload.

## Not done here

- Publishing has no producer yet (the kind exists so the list can show it once publishing runs in the background).
- Exports started before this release have no record.
- Cancelling exports, imports and bulk operations is not offered: they cannot be stopped safely once started.
