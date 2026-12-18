# Filters, counts and exports agree

## One filter contract (`backend/src/utils/log-filter-contract.js`)

Delivery logs, their counts and their exports read filters the same way: scope, time bounds with
their timezone offset, provider, a **set** of statuses, direction, grouping and search.

- Statuses are a set: `PENDING,RETRYING`, or the console's alias `PENDING_OR_RETRYING` for the
  same pair. `FAILED` also matches `ABANDONED`, as the counts do. The query is built once, in
  `buildLogsQuery`, and applied **before** pagination.
- Grouping is `message | destination | attempt`. The old `log` means `destination`.
- Every list and count response carries `appliedFilters`, `unit`, `asOf`, and `total` or
  `totalUnknown: true`. A total that could not be counted is never reported as 0.

## Units

| Unit | Meaning | Label |
|---|---|---|
| message | one source event, however many destinations | Messages |
| destination | one delivery to one destination (one log row) | Destination deliveries |
| attempt | one send; a retry is another | Attempts |

One event sent to two destinations, one of them retried, is 1 message, 2 destination deliveries and
3 attempts. `/logs/stats/summary` and the dashboard overview both return `counts` with all three,
computed by the same aggregation (`unitCountStages`). The headline `total` says its unit.

## Exports

- The UI always uses background export jobs, so the count it shows is the job's `processedRecords`,
  the rows the server wrote. Until the server supplies one, the message is "Downloaded" with no number.
- The streamed (non-async) logs export sends the count as an `X-Export-Count` trailer; browsers do not
  expose trailers, so the UI does not rely on it.
- Logs export uses the list's predicate (the status set above). The Lookups export now sends the
  type, status, hierarchy (`parent` or `entity`) and search that the table uses, and with no status
  chosen it exports every mapping (it used to export active ones only).

## Known limits

- The lookups table still filters in the browser; it loads every mapping. Search is a case-insensitive
  substring on the ids, labels and type in both places.
- Grouping `attempt` is accepted by the contract and the counts; the list endpoint serves it as
  destination deliveries and says so in `unit`.
