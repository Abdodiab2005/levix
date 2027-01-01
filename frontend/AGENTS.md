# Frontend instructions

Read the [design system contract](src/components/ui/README.md) before changing a screen or primitive. Read [panel/API notes](../docs/engineering/DASHBOARD.md) if touching server contracts or panel state.

## MUST rules (`node tests/run.mjs ui-design-contract` fails otherwise)

- DRY: a pattern used twice MUST move into `components/ui` or a pure helper in `utils`. Screens compose, they do not restyle.
- MUST build controls from the `components/ui` barrel. No raw `button`/`input`/`select`/`textarea`/`dialog`/`details`, no hand-rolled widget roles, no deep imports. New primitives go in the library and its README.
- MUST use color tokens. No hex, `rgb()`, palette, `black` or `white` classes. Blue text is `text-brand-cyan`; `brand-blue` is a fill.
- MUST use logical CSS (`ms`, `pe`, `start`, `end`).
- MUST keep the shared focus ring and 48px touch targets below `md`.
- MUST keep surfaces flat: no shadows, gradients, arbitrary radii or pixel text sizes.
- Page sections sit directly on the page with `Section` (spaced or `divided`), not wrapped in `Card`. `Card` is only for a self-contained object (account, grid item, media frame, flush table or list). No card around one control; no `Card`, `Panel`, or card-variant `Disclosure` inside another (use `Disclosure variant="flat"` inside a `Card`).
- The allowlist may only shrink. MUST NOT add entries for new code.

## Also required

- Both themes, RTL, 320px width, large text, Android WebView, accessible names and user-text bidi.
- All visible strings in the four locale catalogs; run `i18n:build`, never edit generated translations. Translated action-specific errors, no raw API errors.
- SaveField/useDirtyForm for settings, immediate Toggle only for switches.
- Plus access is server-derived through usePlusStatus/accessFromStatus; unknown never unlocks.
