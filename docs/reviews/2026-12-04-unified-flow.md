# Unified outbound flow review

## Before and after

- Before: destination configuration lived in Basic Info for one delivery or in a separate several-destinations section; delivery steps lived in Extra actions.
- After (implemented portion): the full form no longer shows the one-place/several-places selector. The destination editor and the List/Diagram step view share a section named “What happens”. A new single destination shows URL, method, sign-in, message editor, and an Add another destination control. Existing destinations are shown as numbered destination cards, and read-only views list their names, URLs, and methods.
- Adding a destination moves the integration's URL, method, auth settings, transformation and mapping definition, send bindings, and steps onto the first entry in `actions[]`. Keeping one destination asks for confirmation, restores those fields to the integration, and drops later entries. No backend or API shape changes were made.
- HTTP steps before a send present request fields as “Get a value”. Fields whose names or labels indicate status interpretation are placed under a collapsed status section. Earlier HTTP outputs are summarized under the step and remain available to the existing `{ }` picker for subsequent steps.

## Verification

- Focused conversion, form sections, read-only summaries, and stage UI: 4 files, 42 tests passed.
- Full frontend Vitest: 189 files, 752 tests passed.
- Frontend `npx tsc --noEmit`: passed.
- Frontend `npm run check`: completed with repository warnings (21 warnings; no lint errors reported).

## Not completed

- The tab is only partially unified. Authentication, Reliability, timing, response transformation, and follow-up remain separate sections. Multi-destination configuration and the steps are grouped in the same section but are not nested together card by card.
- Existing script transformations do not open in the visual mapper in every destination card. New visual mapping is still available for the integration-level message only.
- The walkthrough scenario and exact saved-payload assertions for both shapes are not covered yet. The current conversion test checks the moved delivery fields and stage values, not the final mocked API request.
- The HTTP step editor uses schema field-name/label matching for the collapsed status area. A dedicated server schema fixture test covers the grouping and output picker, but the full expanded/collapsed editor interaction is not yet tested.
- No desktop/mobile screenshots were saved. No live service or account was contacted.
- `CLAUDE.md` was not present in this checkout or its searched parent directory.
