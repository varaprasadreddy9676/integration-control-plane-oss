# Clip 5 Overlay Script: Wait For Condition

## Purpose

Show gated outbound delivery using a business milestone rather than a timer.

## Raw Clip Target

- Duration: `18-25s`
- Include wait-for-condition config and any held/released/discarded result visible in the product.

## Overlay Timeline

### `0.0s - 1.6s`

- Hook:
  `Created does not mean ready`

### `1.6s - 5.0s`

- Highlight delivery mode
- Label:
  `WAIT_FOR_CONDITION`

### `5.0s - 8.5s`

- Highlight release rules
- Label:
  `Release only on the right follow-up event`

### `8.5s - 11.5s`

- Highlight discard rules
- Label:
  `Discard on rejection or failure path`

### `11.5s - 15.5s`

- Highlight held state
- Big chip overlay:
  `HELD`

### `15.5s - 20.0s`

- Release animation overlay:
  `HELD -> RELEASED`
- Secondary caption:
  `Matched on business identity`

### `20.0s - 23.5s`

- Final line:
  `Hold. Match. Release.`

## Editor Notes

- Use calm, deliberate motion here. This concept works best when it feels controlled.
- If you have both release and discard examples, keep release as the main path and use discard as a quick secondary flash.
