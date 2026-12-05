# Astryx adapters at the legacy control boundary

Scope: `frontend/src/components/common/LegacyAntdControls.ts` only. Screen call sites remain unchanged. Component prop usage was audited with the TypeScript AST across `frontend/src`.

The requested `CLAUDE.md` is not present in this checkout. Astryx CLI component props were queried with `npx @astryxdesign/cli@0.7.17 component <Name> --props` before adapter implementation. No demo or cloud calls were made.

## Divider

**Call-site audit:** 68 JSX uses in 29 source files. Props: `type` (7; vertical), `className` (49), `style` (2), `orientation` (4; left alignment), `plain` (1); children are used as labels. No other runtime props found.

**Now:** Astryx Divider for default and vertical dividers without custom class/style/alignment props. Children map to Astryx `label`.

**Ant Design fallback:** `className`, `style`, `plain`, or any explicit `orientation`. Astryx's documented Divider API has no class/style, plain treatment, or left/right/center label alignment. Its orientation maps horizontal/vertical and is not equivalent to Ant Design's label alignment.

**Tests:** `adapters/Divider.test.tsx`: 5 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 pre-existing lint warnings. The initial full-suite attempts did not finish within five minutes and emitted repeated jsdom/Astryx theme parsing warnings; the later full run for Tooltip completed with 194 files and 776 tests passing, including Divider.

## Tooltip

**Call-site audit:** 101 uses in 46 source files. Props: `title` (101), `placement` (7; top/right/left/bottomLeft), `trigger` (2), and `mouseEnterDelay` (1). No visible custom render, arrow, or open-state props found.

**Now:** Astryx Tooltip for default hover/focus behavior. `title` maps to `content`, Ant Design placement maps to Astryx's four directional placements, explicit delay maps from seconds to milliseconds, and the decorative hover indication is disabled.

**Ant Design fallback:** Any explicit `trigger`, or a click handler injected by a wrapping control. Astryx supports its own hover, focus, touch, and controlled open contract rather than Ant Design trigger arrays/events. The injected click path is used by `Dropdown` to activate a Tooltip-wrapped trigger; forwarding it through the Astryx API dropped the menu activation, so that nested case delegates to Ant Design.

**Tests:** `adapters/Tooltip.test.tsx`: 5 passed. The isolated regression test `tests/dlq-workspace.test.tsx` passes after the injected-handler fallback. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 pre-existing lint warnings. Full Vitest after the fix: 194 files and 776 tests passed.
