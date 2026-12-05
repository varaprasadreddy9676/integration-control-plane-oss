# Astryx adapters at the legacy control boundary

Scope: `frontend/src/components/common/LegacyAntdControls.ts` only. Screen call sites remain unchanged. Component prop usage was audited with the TypeScript AST across `frontend/src`.

The requested `CLAUDE.md` is not present in this checkout. Astryx CLI component props were queried with `npx @astryxdesign/cli@0.7.17 component <Name> --props` before adapter implementation. No demo or cloud calls were made.

## Divider

**Call-site audit:** 68 JSX uses in 29 source files. Props: `type` (7; vertical), `className` (49), `style` (2), `orientation` (4; left alignment), `plain` (1); children are used as labels. No other runtime props found.

**Now:** Astryx Divider for default and vertical dividers without custom class/style/alignment props. Children map to Astryx `label`.

**Ant Design fallback:** `className`, `style`, `plain`, or any explicit `orientation`. Astryx's documented Divider API has no class/style, plain treatment, or left/right/center label alignment. Its orientation maps horizontal/vertical and is not equivalent to Ant Design's label alignment.

**Tests:** `adapters/Divider.test.tsx`: 5 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 pre-existing lint warnings. Full Vitest: attempted twice with defaults, then rerun alone using two workers; all runs emitted repeated jsdom errors parsing Astryx theme CSS and did not finish within five minutes. Stopped the final run after the isolated rerun exceeded that limit; full-suite result is unverified.
