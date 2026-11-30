# Clip 4 Overlay Script: Delayed Delivery With Lifecycle Cancellation

## Purpose

Show that scheduled deliveries can be invalidated before they become embarrassing mistakes.

## Raw Clip Target

- Duration: `18-25s`
- Include delayed config, lifecycle config, and visible pending/cancelled state.

## Overlay Timeline

### `0.0s - 1.8s`

- Hook:
  `Scheduled does not mean safe`

### `1.8s - 5.5s`

- Highlight delayed scheduling area
- Label:
  `Create a future delivery`

### `5.5s - 9.0s`

- Highlight lifecycle rules
- Label:
  `Cancel when follow-up events invalidate it`

### `9.0s - 13.0s`

- Highlight `PENDING` scheduled row
- Label:
  `Pending reminder`

### `13.0s - 17.5s`

- Animate status change overlay:
  `PENDING -> CANCELLED`
- Caption:
  `Stale delivery stopped before send`

### `17.5s - 22.0s`

- End text:
  `Workflow-aware scheduling`

## Editor Notes

- The status transition is the emotional payoff. Make it visually satisfying.
- If the raw UI does not show the transition cleanly, freeze-frame the row and animate the chip in post.
