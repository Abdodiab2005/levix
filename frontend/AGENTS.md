# Frontend instructions

Read the [design system contract](src/components/ui/README.md) before changing a screen or primitive. Read [panel/API notes](../docs/engineering/DASHBOARD.md) if touching server contracts or panel state.

- Use the shared UI barrel; no hand-rolled primitives or raw colors. New primitives belong in the shared library and its catalogue.
- Use logical CSS, both themes, Android WebView compatibility, accessible controls and user-text bidi handling.
- Keep all visible strings in required locale catalogs; run i18n:build, never edit generated translations. Use translated action-specific errors, not raw API errors.
- Use SaveField/useDirtyForm for settings, immediate Toggle only for switches. Follow design contract for menus, mobile dialogs, and action hierarchy.
- Plus access is server-derived through usePlusStatus/accessFromStatus; unknown never unlocks.
