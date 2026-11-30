# Clip 6 Overlay Script: Scheduled Jobs With Data Preview

## Purpose

Position scheduled jobs as full data workflows, not simple cron triggers.

## Raw Clip Target

- Duration: `18-22s`
- Prefer showing test-data-source and preview results.

## Overlay Timeline

### `0.0s - 1.7s`

- Hook:
  `This is more than cron`

### `1.7s - 5.0s`

- Highlight data source selection
- Labels:
  `SQL`
  `MongoDB`
  `Internal API`

### `5.0s - 9.0s`

- Highlight query or config editor
- Caption:
  `Pull the right data before you schedule anything`

### `9.0s - 13.0s`

- Highlight test/preview result
- Label:
  `Preview before save`

### `13.0s - 17.5s`

- Bottom timeline text:
  `Fetch -> Transform -> Deliver`

### `17.5s - 21.0s`

- Final line:
  `Batch integration automation`

## Editor Notes

- If the preview UI is especially strong, give it more screen time than the editor.
- A subtle table highlight animation works well here.
