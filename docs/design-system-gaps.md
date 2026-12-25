# Design system: shared controls

Ant Design was removed from the console in December 2026 (issue #40). `frontend/src/tests/antd.guard.test.ts` fails if it, or any `.ant-*` style, comes back.

## Where controls live

- **Astryx first.** Use `@astryxdesign/core` directly in new screens.
- **`frontend/src/components/common/controls`** holds the app's own versions of the controls older screens use (`Select`, `Table`, `Modal`, `Collapse` and others). They keep the props those screens pass, are built on Astryx where it covers the behaviour, and use plain accessible HTML with our tokens otherwise. Their class names start with `ui-`.
- **`frontend/src/components/common/form`** holds the form state and validation.
- **`ModernTable`** is the table for screens that need column resizing, saved widths, filters or selection.

## Rules

- Add a prop to a control only when a screen needs it, with a test.
- Style with tokens. Light, dark and phone widths must all work.
- Dates are read strictly only where `dayjs/plugin/customParseFormat` is loaded: load it in any file that parses a typed date.

## Size of the built console

| | Before | After |
|---|---|---|
| JavaScript | 6,549 kB (2,085 kB compressed) | 5,484 kB (1,750 kB compressed) |
| Styles | 651 kB (126 kB compressed) | 675 kB (131 kB compressed) |
| Files the first page asks for, compressed | 719 kB | 656 kB |

Measured on production builds of the commit before the removal and the removal itself. Timings: [ant-design-removal-2026-12.md](perf/ant-design-removal-2026-12.md).
