# Recording Plan

This plan assumes you will record real product flows from the running app and then enhance them with Remotion overlays.

Global recording rules:

- Record each clip separately.
- Target `12-25s` per raw clip.
- Use a stable `16:9` browser window.
- Keep browser zoom fixed.
- Use clean sample data.
- Move the mouse slowly and pause before important clicks.
- Avoid long dead time, scrolling noise, and OS clutter.
- Record two takes if a flow includes typing.

## Clip 1: Dashboard Overview

- Goal: establish the product as a serious operational control plane, not just a config form.
- Record from: dashboard route
- Capture:
  1. Dashboard load
  2. KPIs
  3. inbound/outbound tabs
  4. latency/errors/scheduled sections
  5. short scroll if the layout supports it cleanly
- Ideal raw duration: `12-15s`
- Main payoff: one place to see runtime health, throughput, failures, and scheduled work
- Overlay script: [01-dashboard-overview.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/01-dashboard-overview.md)

## Clip 2: Inbound Request Policy

- Goal: show secure inbound proxying with policy controls
- Record from: inbound integration detail route
- Capture:
  1. open request policy section
  2. source IP allowlist
  3. allowed browser origins
  4. per-integration rate limit toggle and preview
  5. save-ready state
- Ideal raw duration: `15-20s`
- Main payoff: one inbound endpoint can be secured without custom middleware
- Overlay script: [02-inbound-request-policy.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/02-inbound-request-policy.md)

## Clip 3: Multi-Action Fan-Out

- Goal: show that one event can drive multiple downstream actions with conditions
- Record from: outbound integration detail route in multi-action mode
- Capture:
  1. multi-action mode selected
  2. actions list
  3. one action with condition
  4. another action without condition
  5. any visible per-action configuration
- Ideal raw duration: `15-20s`
- Main payoff: this is orchestration, not just one-request delivery
- Overlay script: [03-multi-action-fanout.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/03-multi-action-fanout.md)

## Clip 4: Delayed Delivery With Lifecycle Cancellation

- Goal: show delayed reminders and stale-delivery cancellation
- Record from: outbound lifecycle / scheduled integrations / logs views
- Capture:
  1. delayed delivery configuration
  2. lifecycle rules section
  3. scheduled row visible as `PENDING`
  4. cancellation-related view or audit outcome showing `CANCELLED`
- Ideal raw duration: `18-25s`
- Main payoff: stale scheduled deliveries are prevented automatically
- Overlay script: [04-delayed-lifecycle-cancellation.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/04-delayed-lifecycle-cancellation.md)

## Clip 5: Wait For Condition

- Goal: show hold-until-follow-up-event behavior
- Record from: outbound integration detail route and any held delivery view/logs
- Capture:
  1. `WAIT_FOR_CONDITION` selected
  2. release rules
  3. discard rules
  4. subject extraction section
  5. held/released/discarded result if visible
- Ideal raw duration: `18-25s`
- Main payoff: created does not mean ready
- Overlay script: [05-wait-for-condition.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/05-wait-for-condition.md)

## Clip 6: Scheduled Jobs With Data Preview

- Goal: show that scheduled jobs are data workflows, not just cron
- Record from: scheduled jobs route
- Capture:
  1. choose data source type
  2. SQL, MongoDB, or internal API config
  3. test data source
  4. sample preview table or JSON
  5. scheduling area
- Ideal raw duration: `18-22s`
- Main payoff: fetch, preview, transform, deliver
- Overlay script: [06-scheduled-job-data-preview.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/06-scheduled-job-data-preview.md)

## Clip 7: Routed Email With Sender Profiles

- Goal: show one generic inbound email integration routing across multiple sender identities
- Record from: inbound integration detail route plus sender profiles settings
- Capture:
  1. sender profiles settings list
  2. inbound integration with `ROUTED_EMAIL`
  3. default profile
  4. source field / fallback settings
  5. any visible sender profile selection state
- Ideal raw duration: `15-20s`
- Main payoff: one endpoint, many sender identities
- Overlay script: [07-routed-email-sender-profiles.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/07-routed-email-sender-profiles.md)

## Clip 8: Logs, DLQ, And Operational Trust

- Goal: close the series with observability and recovery
- Record from: logs, execution logs, DLQ, alert center, or trace viewer
- Capture:
  1. delivery log detail
  2. request/response visibility
  3. execution trace
  4. DLQ retry or bulk action
  5. alert center or failure grouping if cleanly visible
- Ideal raw duration: `18-25s`
- Main payoff: every outcome is visible and recoverable
- Overlay script: [10-logs-dlq-operational-trust.md](/Users/sai/Documents/GitHub/integration-control-plane/docs/video-production/scripts/10-logs-dlq-operational-trust.md)

## Best Assembly Packs

### Landing Page Hero

- Clip 1
- Clip 4
- Clip 5
- Clip 8

### Founder Walkthrough

- Clip 2
- Clip 3
- Clip 5
- Clip 6
- Clip 8
- Clip 8

### Viral / Social Series

- Clip 3
- Clip 4
- Clip 5
- Clip 7
- Clip 8
- Clip 8
