# Pause holds events

Four separate actions, each its own endpoint under `/outbound-integrations/:id`:

| Action | Endpoint | What it does |
| --- | --- | --- |
| Hold new sends | `POST /hold` | New events are stored (`integration_held_events`), not sent and not dropped. The log row is outcome `held`, with no HTTP status. |
| Send held now | `POST /resume` | A background release at a controlled rate (1-100 a second, default 5), oldest first, each event once. When it finishes the integration stops holding. Progress at `GET /resume/:jobId`; stop it with `POST /resume/:jobId/cancel`. |
| Cancel held | `GET /held` then `POST /held/cancel` | The preview says how many and which event types. The cancel must send that count (`expectedCount`); if the held events changed it refuses (`HELD_CHANGED`). Discarded events are kept as `CANCELLED` with who and when, for 90 days. |
| Disable | `POST /disable` (and `/enable`) | Stops the integration. New events are dropped, not held. Already held events stay stored. |

`hold`, `resume`, `disable` and `enable` take `expectedUpdatedAt`. If the integration changed since the person loaded it, they answer 409 `STALE_VERSION` and change nothing. None sends the whole record. The version is checked just before the write, not inside it, so two changes in the same instant can still both apply.

## Limits

- Cap: `HOLD_MAX_EVENTS` per integration (default 10,000, the size one release job can carry). At the cap, new events are not stored; the log row says so (`failed_before_send`) and nothing already held is dropped. `nearCap` is true from 80%.
- Time to live: `HOLD_TTL_HOURS` (default 168). An event older than that is marked `EXPIRED` the next time the hold is read, counted, released or added to; it is not sent.

"Nothing is lost" is only true for held events within the cap and the time to live. The console says what is kept and for how long (`keepsLine`).
