# Codex prompt — Phase 06: actual visual audit and targeted repairs

Work in Levix after approved Phase 05. Read AGENTS.md, existing design system, Phase 00 audit, v5.1 architecture/gates. Goal is usability, not a cosmetic redesign or generic 'improved UI' claim. Native Android and web panel both in scope. Do not implement future feature UI yet.

- Inventory existing screens, navigation, states and shared components. Run actual UI on mobile/narrow and desktop, capture screenshots before. Record defects by screen, severity and expected behavior; prioritize objectively observed issues.
- Mandatory: refresh/reconnect belongs in contextual header/control group, never a whole row for one icon. Unlink/Logout must be visibly accessible (not hidden in 3-dot menu), explicitly distinct from Stop and Reconnect, with destructive confirmation intact. Use approved authoritative QR/pairing/sync/ready states from Phase 02 everywhere. Prevent duplicate actions and ambiguous labels.
- Review spacing, hierarchy, redundant cards, long strings, responsive layout, touch targets, empty/error/loading states, accessibility, localization and RTL/LTR. Keep current Levix brand, theme tokens and components; avoid unrelated redesign/dependency or new design system. Reuse shared primitives. Fix observed defects, not hypothetical screenshots.
- Test ar/en/es-419/pt-BR, dark/light, large text, keyboard/accessibility, 320/360/412px and desktop or equivalent native sizes; ensure confirmation, clipboard and pairing flows work. Record before/after images with state/device/theme/locale/SHA and redact personal info, QR and codes. If device not available, record limitation and outstanding manual checks. Automated visual tests support but do not replace actual screen review.

Deliver screen audit with severity, focused code changes, screenshot evidence per repaired screen, tests and `evidence/phase-06.md`. Report explicitly what remains. Stop for approval, no publishing.
