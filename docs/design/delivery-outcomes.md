# Delivery outcomes: three layers

A delivery log used to carry one number, `responseStatus`, and the gateway filled it with
made-up HTTP codes: 202 for a held event, 204 for a skipped one, 200 or 422 for an HL7
acknowledgement, 500 for a timeout. A count built on it could not say what it counted.

Each delivery log now says three separate things. `responseStatus` is kept for a real HTTP
answer from the partner and is `null` otherwise.

| Field | Values | Meaning |
|---|---|---|
| `gatewayOutcome` | `sent`, `held`, `skipped`, `failed_before_send` | What this gateway did |
| `partnerOutcome` | `accepted`, `rejected`, `no_answer`, `unknown`, `not_applicable` | What the partner said |
| `partnerEvidence` | `{ kind: 'http', httpStatus }`, `{ kind: 'hl7_ack', ackCode, raw? }`, `{ kind: 'adapter', adapterCode }` | The proof behind `partnerOutcome` |
| `recipientOutcome` | `confirmed`, `not_confirmed`, `unavailable` | What a follow-up check found, set only when a check has finished |

## Who writes them

- HTTP delivery: a 2xx is `sent` / `accepted`; any other status is `sent` / `rejected`. A timeout or
  a connection reset after the request went out is `sent` / `unknown`; a refused connection is
  `sent` / `no_answer`. A lost answer outranks a status.
- HL7: the ACK code decides. AA and CA are `accepted`; AE, AR, CE and CR are `rejected`. No
  status is stored.
- Communication adapters: success is `accepted`, otherwise `rejected`, with the adapter's code as evidence.
- Held: `held` / `not_applicable`. No 202. Skipped: `skipped` / `not_applicable`.
- Invalid URL, signing, transformation, rate limit and open circuit: `failed_before_send` /
  `not_applicable`. No made-up 400, 429, 500 or 503.
- Follow-up checks: `recipientOutcome`, written when the check finishes.

All of it goes through `utils/delivery-outcome.js`. `normaliseLogRow` runs in the delivery
engine and again in `data/logs.js` `recordLog`, so a writer that sets nothing still gets the layers.

## Counts

`status = SUCCESS` is exactly `partnerOutcome = accepted`, so dashboard and health totals for plain
HTTP traffic do not change. Held and HL7 traffic now count by what the partner said, and the error
breakdown no longer groups held or HL7 logs under a fake HTTP code. Analytics, the timeseries and
the health list return `unit: 'partner_accepted'` so a number says what it counts.

## Backfill

```
node src/scripts/backfill-delivery-outcomes.js            # dry run
node src/scripts/backfill-delivery-outcomes.js --apply    # write, 500 logs per batch
```

It derives the layers from `status`, `responseStatus`, `httpMethod` and the stored ACK. A
made-up status moves to `legacyResponseStatus` for audit and `responseStatus` becomes `null`. Each
processed log gets `outcomeBackfilledAt`, so a rerun reads nothing and changes nothing.

## Not changed

The DLQ worker, scheduler and outbound test-send writers still pass their own `responseStatus`;
`recordLog` derives their layers, but the values they pass are theirs.
