# Dashboard trends compare equal windows

`GET /analytics/overview` now returns `comparison` next to the current window's numbers.

- **Previous window**: the same length as the current one, ending just before it starts, read with
  the same filters (direction, trigger, integration, provider). `utils/period-comparison.js`.
- **Units**: volumes (deliveries, successful, failed, skipped) change in **percent**; the success
  rate changes in **percentage points** ("+1.2 pts"), never as a percent of a percent.
- **When there is no comparison** (`available: false`):
  - `no_data`: nothing was delivered in the previous window. A zero baseline has no percentage, so
    there is no "+100%".
  - `incomplete`: the organisation's first delivery is later than the previous window's start, so that
    window covers less time than the current one.
  - A read failure counts as no comparison.
  The tiles then show no change, the label "vs previous period" is not shown, and one line says
  "No comparison: not enough history".
- A single measure whose previous value was zero (for example no failures before) has `value: null`
  and shows no change, while the other tiles keep theirs.
- **Live health** (fixed last 24 hours, whole organization) is its own card, headed "Live delivery
  health", and says the range and filters below do not change it.

The old trend, which averaged the first and second half of the current series, is removed.

Limits: the earliest-delivery check is organization-wide, not per filter, so a newly added
integration inside a long-running organization can still compare against a mostly empty window;
it then shows a large percentage rather than "no comparison".
