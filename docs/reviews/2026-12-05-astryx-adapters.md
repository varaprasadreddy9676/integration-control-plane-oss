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

## Switch

**Call-site audit:** 51 uses in 34 source files. Props: `checked` (19), `onChange` (19), `size` (13; all `small`), `aria-label` (17), `checkedChildren` (8), `unCheckedChildren` (8), `disabled` (3), `loading` (2), `defaultChecked` (1). No `className` or custom click handler use found. Two change handlers consume Ant Design's event object's `currentTarget`.

**Now:** Astryx Switch for controlled boolean state, one-argument callbacks, hidden semantic labels, disabled/loading states, and `small` sizing (`sm`). Ant Design Form.Item supplies the checked value; its generated id stays on the input, and Form.Item error status maps to Astryx error styling.

**Ant Design fallback:** Track labels (`checkedChildren`/`unCheckedChildren`), uncontrolled `defaultChecked`, custom click handlers, or two-argument change callbacks. The latter may rely on Ant Design's event/currentTarget shape, which differs from Astryx's input change event.

**Tests:** `adapters/Switch.test.tsx`: 9 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 existing warnings. Full Vitest: 195 files and 785 tests passed.

## Checkbox

**Call-site audit:** 7 standalone uses and 3 `Checkbox.Group` uses in 8 source files. Standalone props: `checked` (6), `onChange` (7), `disabled` (2), `id` (1), `aria-label` (1); children are plain labels in most calls, with rich ReactNode labels in the review confirmation flow. Group props: `options` (2), `value` (2), `onChange` (2), and `className` (1); one group composes checkbox children inside Ant Design `Row`/`Col`.

**Now:** Astryx CheckboxInput for controlled standalone checkboxes with a plain text label or `aria-label`. Its native change event is passed through in Ant Design's event-shaped callback. Form.Item's checked value, generated id, and error status are retained.

**Ant Design fallback:** Every Checkbox.Group call: the current options/children and layout patterns do not match Astryx CheckboxList's required CheckboxListItem composition. Rich ReactNode labels, uncontrolled `defaultChecked`, indeterminate state, or group-managed `value` on an individual Checkbox also delegate to Ant Design.

**Tests:** `adapters/Checkbox.test.tsx`: 9 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 existing warnings. Full Vitest: 196 files and 794 tests passed.

## Radio

**Call-site audit:** 21 `Radio.Group`, 31 `Radio.Button`, and 10 standalone `Radio` JSX tags in 13 source files. Props: `value` (57), `onChange` (16), `buttonStyle` (13; solid), `className` (12), `optionType` (4; button), `style` (1), `aria-label` (1), `disabled` (1), and `size` (3; small/middle). Group children include plain Radio options, Radio.Button groups, and custom nested layouts.

**Now:** Astryx RadioList for controlled groups whose children are simple Radio options, values can be round-tripped as strings, and no Ant Design styling/layout props are present. Values map back to the Ant Design event shape (`event.target.value`). `small` maps to `sm`; group disabled state and Form.Item validation status are carried through. When a Form.Item-generated id has no explicit group aria-label, it delegates to Ant Design to preserve the label association.

**Ant Design fallback:** All Radio.Button/buttonStyle/optionType groups, groups with custom class/style or nested child composition, uncontrolled groups, and Form.Item groups without explicit aria-label. Radio.Button styling and custom nested layouts do not match the documented Astryx RadioList API.

**Tests:** `adapters/Radio.test.tsx`: 7 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 existing warnings. Full Vitest: 197 files and 801 tests passed.

## InputNumber

**Call-site audit:** 73 uses in 22 source files. Props: `min` (66), `max` (38), `value` (21), `onChange` (21), `step` (17), `addonAfter` (15), `aria-label` (12), `className` (62), `placeholder` (36), `precision` (1), `size` (2), `controls` (1), `id` (1), and `disabled` (1).

**Now:** Ant Design InputNumber pass-through. The Astryx 0.7.17 CLI has no `InputNumber` component; the nearest documented text input is not a numeric field and cannot preserve parsing, precision, bounds, step controls, or addons.

**Ant Design fallback:** All calls remain on Ant Design until Astryx publishes a numeric control with the required number parsing and interaction contract. The adapter intentionally retains the named export and forwards all existing props unchanged.

**Tests:** `adapters/InputNumber.test.tsx`: 6 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 existing warnings. Full Vitest: 198 files and 807 tests passed.

## Input

**Call-site audit:** 222 `Input`, 37 `Input.TextArea`, 32 `Input.Password`, and 4 `Input.Search` uses across 61 source files.

- `Input`: `placeholder` (206), `value` (95), `onChange` (91), `size` (47), `aria-label` (25), `className` (19), `allowClear` (14), `disabled` (11), `prefix` (9), `maxLength` (7), `autoComplete` (4), `style` (3), `suffix` (3), `addonBefore`/`addonAfter` (2 each), `readOnly` (4), `type` (15; includes 13 numeric and 2 email), `min` (3), `max` (2), `status` (5), `autoFocus` (2), `inputMode` (2), `onKeyDown` (2), and `onBlur` (1).
- `Input.TextArea`: `rows` (26), `value` (24), `onChange` (18), `className` (14), `aria-label` (10), `style` (7), `readOnly` (6), `disabled` (6), `size` (4), `maxLength` (3), `showCount` (2), `autoSize` (11), `autoFocus` (1), `spellCheck` (1), `id` (1).
- `Input.Password`: 32 calls; `placeholder` (29), `autoComplete` (5), `value`/`onChange` (3 each), `size` (3), and one each of `prefix`, `iconRender`, and `visibilityToggle`.
- `Input.Search`: 4 calls with `placeholder`, `allowClear`, `className`, `value`, and `onChange` (4 each), `size` (2), and `onSearch` (2).

**Now:** Astryx TextInput for controlled text/email/search fields with supported props, and Astryx TextArea for controlled multiline fields. allowClear, focus, read-only, size, textarea maxlength/count, and Form.Item error status are mapped. All four named static exports remain available.

**Ant Design fallback:** Input number type and min/max, `maxLength` on TextInput (not a documented Astryx prop), `className`/`style` because existing styles target the native control, `prefix`/`suffix`/addons, uncontrolled or default-valued inputs, TextArea `autoSize`, clearable TextArea, Search `onSearch`/button/loading, and every Password call. The Astryx 0.7.17 TextInput has no password reveal toggle, so Password retains Ant Design's visibility behavior.

**Tests:** `adapters/Input.test.tsx`: 17 passed. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 existing warnings. Full Vitest: 199 files and 824 tests passed. The first full run caught three regressions in two existing tests: duplicate field labels and loss of native textarea class/style; the adapter now falls back for those semantics, and all affected tests pass.

## Select

**Call-site audit:** 146 `Select` and 46 `Select.Option` tags in 55 source files. `Select` props: `options` (113), `value` (92), `onChange` (96), `placeholder` (83), `aria-label` (69), `className` (66), `allowClear` (56), `size` (49), `showSearch` (24), `optionFilterProp` (13), `style` (11), `disabled` (9), `mode` (15), `loading` (4), `notFoundContent` (4), `maxTagCount` (4), `maxCount` (3), `tokenSeparators` (6), `filterOption` (4), `optionLabelProp` (1), `open`/`onOpenChange` (1 each), `id` (4), and `suffixIcon` (1). Most inline options use `{value,label}` string pairs; dynamic option sources are also common. Some values are booleans or numbers. Two callbacks consume both value and option.

**Now:** Astryx Selector for simple single-value lists with primitive values and string labels. String/number/boolean option values are normalized for Astryx and mapped back on change. `className`/`style` map to container styling; allowClear, search, loading, not-found text, size, disabled state, and Form.Item validation status are mapped. The `Select.Option` and `Select.OptGroup` static members stay available through Ant Design.

**Ant Design fallback:** Every `Select.Option` child group, multiple/tags modes, token separators, maxTagCount/maxCount, custom filter/option label properties, suffix icons, custom ReactNode option labels, ReactNode placeholders, two-argument change callbacks, and controlled popup state. A Form.Item-generated id without an explicit `aria-label` delegates to Ant Design so its label remains associated with a labelable control.

**Tests:** `adapters/Select.test.tsx`: 18 passed. Regression set for Select-using screens: 7 files and 71 tests passed. Existing tests updated to query comboboxes/options by accessible role instead of Ant Design's `.ant-select-*` selectors or `title` attributes: `dlq-direction-filter.test.tsx`, `dlq-workspace.test.tsx`, `logs-route-queued-filter.test.tsx`, and `step-sign-in.test.tsx`. `stages-ui.test.tsx` and `templates-route-metadata.test.tsx` now tolerate the Astryx field-label text alongside the selected value. `npx tsc --noEmit`: passed. `npm run check`: exit 0 with 21 pre-existing warnings. Full Vitest: 200 files and 842 tests passed.
