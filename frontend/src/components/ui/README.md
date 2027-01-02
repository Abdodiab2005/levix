# Control-panel design system

Every screen in `frontend/src` is built from this folder. Import from the barrel:

```tsx
import { Button, IconButton, Card, PageHeader } from "../components/ui";
```

Colours come only from the tokens in `frontend/src/index.css` (`bg`, `panel`, `line`, `text-main`, `muted`, `faint`, `brand-*`, `ok`, `warn`, `danger`, `info`). Layout uses logical properties (`ms` / `me` / `ps` / `pe` / `start` / `end`) so Arabic RTL works. Touch targets are at least 48px below `md` (768px) and at least 40px from `md`. New visible strings, including tooltips, go in `i18n/en/dashboard.json` and the same key in every required locale (`ar`, `pt-BR`, `es-419`), then `npm run i18n:build`. `frontend/src/i18n/translations.ts` is generated.

The four status tokens (`ok`, `warn`, `danger`, `info`) are theme-aware and meet WCAG AA contrast (at least 4.5:1) as text against both `panel` and `panel-raised` surfaces in light and dark themes.

`text-white` is the foreground on `primary` and `danger-fill` fills (`danger-fill` keeps white text at 4.5:1 or more in both themes), and the switch thumb is `bg-white`, because those sit on saturated brand / danger tokens in both themes. Do not add any other raw colour.

## Design contract

The control panel adheres to a unified, tokenized design contract. Screens do not invent their own layout metrics, colors, typography, or interaction patterns.

### Typography scale and heading hierarchy

- **Page title**: [PageHeader](#card--panel--cardheader--pageheader--section) is the screen's only `h1`, flat (no card), `text-xl font-extrabold sm:text-2xl md:text-3xl`, with its icon box hidden below `md` so long titles do not wrap on phones. The top bar has no title. Home's greeting is its `h1`.
- **Section title**: [Section](#card--panel--cardheader--pageheader--section) and [CardHeader](#card--panel--cardheader--pageheader--section) use `text-lg font-bold md:text-xl`. Titles wrap.
- **Dialog title**: `text-xl font-bold`.
- **Row title**: [ListRow](#listrow) uses `text-sm font-bold`.
- **Body and secondary text**: `text-sm`. Explanations, hints and row meta add `text-muted`. Body weight is 500.
- **Captions**: `text-xs text-muted` for tile labels and counters. Eyebrows use `text-[11px] font-bold uppercase tracking-wider text-faint` inside `components/ui`.
- **Arabic**: `index.css` sets Tajawal, a 108% root from `md` up (100% on phones so labels fit), 1.65 line height and no letter spacing on headings and buttons. Screens do not override it.
- **Monospace tokens**: commands, prefixes, JIDs, phone numbers and cron strings use [CodeText](#codetext) (`<bdi dir="ltr">`).
- **User text**: clamp with [UserText](#usertext), which puts the full text in `title`.

### Colour tokens and semantic colours

All colours come from `frontend/src/index.css`. Light and dark values live there.

| Role | Token | Use |
|---|---|---|
| Base | `bg`, `panel`, `panel-solid` | Page, card, dialog, menu |
| Rail | `rail` | Navigation region |
| Soft | `bg-soft`, `panel-raised` | Preview, supporting group, empty state |
| Hover | `panel-hover` | Hover on rows and buttons |
| Selected | `selected` | Active navigation and tabs, with weight and ARIA state |
| Separator | `line`, `line-soft` | Row and card borders |
| Control stroke | `stroke` | Input boundary (3:1 or more) |
| Scrim | `scrim` | Backdrop of a dialog or sheet |
| Ink | `text-main`, `muted`, `faint` | Heading, explanation, eyebrow |
| Link and focus | `brand-cyan` | Link, accent icon, focus ring. The name is older than the value, which is blue. |
| Action fill | `brand-blue`, `brand-blue-deep` | Primary button fill and hover, with white text. Use `text-brand-cyan` for blue text. |
| Assistant accent | `brand-purple` | Assistant and Plus icons |
| Brand mark gradient | `--brand-mark-start`, `--brand-mark-mid`, `--brand-mark-end` | Fixed blue-to-cyan stops for `LevixMark` SVG gradients |
| Status | `ok`, `warn`, `danger`, `info` | Text with a symbol |
| Destructive fill | `danger-fill` | White-on-red, same dark red in both themes |

`tests/ui-contrast.test.mjs` checks text tokens on every surface (4.5:1), `stroke` on `panel` (3:1) and white on the fills. `text-white` and `bg-white` are for `components/ui` only.

### Radii, elevation, and card surfaces

- **Flat surfaces**: no gradient, glow or shadow on normal content. [Card](#card--panel--cardheader--pageheader--section) is `rounded-2xl border border-line bg-panel` with `p-4 md:p-6`.
- **Sections vs cards**: a page section is a heading and its content directly on the page, separated by space or one divider (`Section` with `divided`). Use `Card` only for a self-contained object: an account, an item in a grid, a media frame, a flush table or a list. No card around one control; no card inside a card.
- **Rows**: [ListRow](#listrow) `default` is a flat row with a separator, at least 68px high. `raised` is a `rounded-xl bg-panel-raised` group.
- **Tiles**: [StatTile](#stattile) is `rounded-2xl` with a border.
- **Inputs and buttons**: `rounded-xl` (12px).
- **Menus and popovers**: `rounded-2xl shadow-lg`.
- **Dialogs and sheets**: `rounded-dialog` (22px).
- **Badges, pills, chips, avatars**: `rounded-full`.
- `rounded-3xl` and `rounded-[...]` are not used.

### Spacing, page padding, grid, and breakpoints

- **Rhythm**: 4px. Items sit 8, 12 or 16px apart (`gap-2`, `gap-3`, `gap-4`). Sections sit 24, 32 or 48px apart.
- **Width**: Layouts work at 320 px width without horizontal scrolling, clipped badges or overflowing tables, including large text. The custom scrollbar applies only on hover/fine-pointer devices; phones keep native overlay scrollbars so no bar takes width.
- **Page padding**: the shell owns it. A view does not add its own.
- **Grid layouts**: 1 column on mobile (`grid-cols-1`), 2 from `sm:` or `xl:`. Stat grids use `StatTile` directly on the page (`Section`, never nested inside a `Card`); on Home, live metrics sit in a 2-column row above compact 3-column count tiles, each tappable to its screen. The phone bottom bar uses `grid-cols-4` with equal columns.
- **Breakpoints**: `sm` (640px), `md` (768px), `lg` (1024px), `xl` (1280px).

### Button hierarchy

- **Primary**: Exactly one primary button (`<Button variant="primary">`) per screen region for the principal call-to-action ("Start session", "Save changes", "Create pack").
- **Secondary**: `<Button variant="secondary">` for named alternative actions ("Restart", "Export").
- **Ghost**: `<Button variant="ghost">` for low-emphasis, tertiary text actions ("Discard", "Cancel").
- **IconButton (R1)**: Simple, self-explanatory actions (share, download, copy, edit, delete, refresh, close, open-externally, export) MUST use `<IconButton>` with a required localized `label` for tooltips and accessibility. Never use full icon-and-text buttons for routine utility actions.
- **Danger**: `<Button variant="danger">` is reserved strictly for destructive confirmation actions inside confirmation dialogs. Never place a full-width danger button in normal page flow.
- **OverflowMenu (R2, R5)**: Non-essential, secondary, rarely used, and rare destructive actions belong in an [OverflowMenu](#menu--menuitem--overflowmenu). An overflow menu must contain at least two items (a single secondary action remains an `IconButton`). It sits beside the primary action at the end of the row, never alone on its own row.
- **Current destination**: a `Button` with `aria-current` renders tinted (`selected`) and heavier, whatever its variant.

### Inputs, selects, toggles, checkboxes, labels, SaveField vs useDirtyForm (R6)

- Always wrap inputs with [Field](#field-input-textarea-select-checkbox-radiogroup-toggle) to connect `label`, `description`, and `error` via accessible IDs.
- **Explicit save requirement**: Settings that the operator types or picks MUST use explicit save mechanisms. Never save on blur or on keystroke.
- **Per-field save**: For single, independent settings (timezone, standalone API key, storage limit, panel language), use [SaveField](#savefield--usesavedvalue--formactions--usedirtyform) paired with `useSavedValue`. It renders an inline save `IconButton` enabled only when dirty, displays a spinner while saving, Enter saves, and Escape reverts.
- **Form-level save**: For interdependent grouped settings (delay minimum and maximum, provider endpoint + key + model, proxy host/port/auth), wrap fields in a `<form>` and use `useDirtyForm` with [FormActions](#savefield--usesavedvalue--formactions--usedirtyform) (Save `type="submit"` and Discard).
- **Toggles**: [Toggle](#field-input-textarea-select-checkbox-radiogroup-toggle) switches apply immediately on toggle (a switch represents live circuit state).

### Dialogs, bottom sheets, overflow menus, confirmation for destructive actions

- **Modals**: Use [Dialog](#dialog--confirmdialog). It is a bottom sheet below `md` and centered, up to 510px, from `md`. Long editor forms use `variant="mobileFullscreen"`, full height below 640px with sticky footers clearing `env(safe-area-inset-bottom)`.
- **Bottom sheets**: [Popover](#popover) and [FilterButton](#filterbutton) become bottom sheets below `md`.
- **Destructive confirmation**: Any destructive or irreversible operation (deleting records, unlinking accounts, purging logs) requires a [ConfirmDialog](#dialog--confirmdialog) with `variant="danger"`.

### Loading, empty, error, success, disabled states

- **Loading**: Use [LoadingState](#emptystate--spinner--skeleton--loadingstate) for entire view loading, [Spinner](#emptystate--spinner--skeleton--loadingstate) for inline actions, and [Skeleton](#emptystate--spinner--skeleton--loadingstate) for card/list content placeholders.
- **Empty**: Use [EmptyState](#emptystate--spinner--skeleton--loadingstate) with `kind="empty"` for zero records, or `kind="no-results"` for filtered search results. Render empty states outside horizontally scrollable table containers.
- **Error**: Use [EmptyState](#emptystate--spinner--skeleton--loadingstate) (`kind="error"`), [Callout](#callout) (`tone="danger"` or `"warn"`), or `toast(userErrorMessage(t, err, fallbackKey), "error")`. Never show raw error objects or `.message` strings.
- **Success**: Use `toast(t("savedSuccessfully"), "success")`, [SaveField](#savefield--usesavedvalue--formactions--usedirtyform) `justSaved` checkmarks, or [Callout](#callout) (`tone="ok"`).
- **Disabled**: Apply the native `disabled` attribute, which dims opacity to 50% and shows the not-allowed cursor. Explain an unavailable action next to it.

### RTL/LTR and bidi

- **Logical properties only**: Always write `ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`. NEVER use physical layout classes (`ml-`, `mr-`, `pl-`, `pr-`, `left-`, `right-`, `text-left`, `text-right`, `rounded-l-`, `rounded-r-`, `border-l-`, `border-r-`).
- **Technical tokens**: Pass technical strings (commands, prefixes, phone numbers, JIDs, cron expressions, placeholders) through [CodeText](#codetext) (`<bdi dir="ltr">`) so tokens retain left-to-right order inside Arabic RTL layouts.
- **User-entered text**: Wrap arbitrary user input (pack names, keywords, chat titles) in [UserText](#usertext) with `dir="auto"`.

### Navigation, tabs, toolbars, page headers

- **Page header**: [PageHeader](#card--panel--cardheader--pageheader--section) standardizes titles, descriptions, status icons, and top-level action toolbars. `CardHeader` stays a single horizontal row with wrap below `md`; actions sit alongside the title when they fit.
- **Phone top bar and bottom bar**: On phones the top bar stays in fixed LTR geometry (brand left, four borderless icon tools right: page help, help menu, language, theme) while text inside reads in its language; no hamburger. The bottom bar has four equal columns (Home, Workspace, Automations, More); "More" opens the navigation drawer with every screen. From `md`, the desktop sidebar and framed header icons apply unchanged.
- **Tabs & segments**: Use [Tabs](#tabs--segmentedcontrol) for one horizontally scrollable pill row with visible labels at every width (no wrapping, no icon-only compact mode). Use [SegmentedControl](#tabs--segmentedcontrol) for compact, enclosed view switches with roving keyboard navigation (`equalWidth` gives equal-width columns; `disabled` locks selection).
- **Toolbars & search lists**: [SearchList](#searchlist) wraps [Toolbar](#toolbar) (search [Input](#field-input-textarea-select-checkbox-radiogroup-toggle), [FilterButton](#filterbutton), [SortMenu](#sortmenu), [OverflowMenu](#menu--menuitem--overflowmenu)) above a min-height/fixed-height results region so typing, loading, and empty states never resize or move the search row, container, or thumbnails. Below `md` the toolbar stays on one row and its search input shrinks (`min-w-0`) so filter and sort buttons stay visible.

### Accessibility

- **Accessible names**: Every interactive button, input, toggle, and dialog must have an accessible name via localized `label`, `aria-label`, or associated `<FieldLabel>`.
- **Focus visible**: `index.css` draws one 3px `brand-cyan` outline with a 2px offset. Screens do not use `outline-none` or `focus:ring-*`.
- **Touch targets**: at least 48px below `md`, at least 40px from `md`. Primitives set this. Screens do not shrink them with `h-*`, `size-*` or `min-h-*`.
- **Motion**: color and position transitions of 150ms. `prefers-reduced-motion` stops overlay, pulse, `LevixMark`, and `LevixVisual` SVG animations so every animated asset settles on its static final frame.
- **Decorative images**: decorative illustrations (`LevixVisual`, `LevixHomeScene`) always render with empty `alt=""`; nearby text carries the meaning. `LevixMark` is `aria-hidden` when adjacent text names the state and accepts a translated `label` only when standalone.
- **Keyboard navigation**: Escape closes dialogs, menus, and popovers; arrow keys navigate roving menus and tab segments; focus is automatically trapped within active dialogs.

### Content density rules

1. **Short actionable labels**: Use concise verbs and direct phrases instead of lengthy prose.
2. **No repeated information across cards**: Do not echo page headers or replicate data between sibling cards.
3. **Progressive disclosure**: Keep advanced and rarely adjusted settings tucked inside disclosures or overflow menus.
4. **Never show JIDs, internal keys, database fields, raw error objects, decision traces to ordinary users**: Format identifiers as contact names or phone numbers, and translate errors.
5. **Never show raw placeholders like {quotedText} or {count} as finished text outside an editor**: Interpolate values or display formatted previews.
6. **Concise status labels**: Use short translated status pills (`ok`, `warn`, `danger`, `info`) rather than descriptive sentences.
7. **No card per setting**: Group related configuration options into cohesive sections and cards.
8. **Grouping over whitespace**: Separate logically grouped controls with borders, dividers, or subtle surface tiers rather than excessive blank margins.
9. **No oversized buttons for secondary actions**: Keep secondary and utility actions as compact icon buttons or standard buttons.
10. **Keep security, billing and destructive explanations**: Never omit essential warnings, data loss explanations, or security prerequisites to save space.

### PR checklist

Every UI PR must fulfill this checklist before merge:
- [ ] Before/after screenshots at 360 px and 1280 px viewports, and no horizontal scroll at 320 px.
- [ ] Visual verification in both light and dark themes.
- [ ] Visual verification in both English (LTR) and Arabic (RTL) locales.
- [ ] Automated static guards pass: `tests/ui-design-contract.test.mjs`, `tests/ui-contrast.test.mjs`, `tests/ui-no-raw-keys.test.mjs`.
- [ ] No untranslated strings, English fallbacks (`|| "..."`), or raw identifiers. All new visible strings defined in `i18n/*/dashboard.json`.

### Clicking and hover

Clickable things show the pointer (set once in `index.css`). Hover tints the whole
surface that reacts, never a box inside a card. A row with details opens on click
(`utils/rowClick.ts`) and keeps its details button for the keyboard.

## DRY and enforcement

A pattern used twice MUST move into `components/ui` (a component) or `frontend/src/utils` (a pure helper). Screens compose, they do not restyle.

`tests/ui-design-contract.test.mjs` scans `frontend/src` and fails on:

| Rule | What it rejects |
|---|---|
| `raw-color` | Hex, `rgb()`/`hsl()`/`oklch()`, palette classes, `black`/`white` utilities |
| `physical-layout` | Left/right classes and inline left/right styles |
| `native-element` | `button`, `input`, `select`, `textarea`, `dialog`, `details`, `summary` outside `components/ui` |
| `hand-rolled-role` | Widget `role=` on a raw element outside `components/ui` |
| `focus-override` | `outline-none`, `focus:ring-*`, `focus-visible:outline-*` outside `components/ui` |
| `control-size` | `h-*`, `size-*`, `min-h-*` under 48px on a shared control |
| `off-scale` | `text-[..px]`, `rounded-[..]`, `rounded-3xl` outside `components/ui` |
| `decoration` | Shadows and gradients outside `components/ui` |
| `fill-as-text` | `text-brand-blue` |
| `deep-import` | Imports of one `components/ui` file in place of the barrel |
| `nested-card` | `Card`, `Panel`, or card-variant `Disclosure` nested inside another `Card`, `Panel`, or card-variant `Disclosure` |
| `repeated-classes` | The same class string of 8 or more classes written twice |
| `english-fallback`, `raw-identifier`, `error-message`, `icon-button-label` | Untranslated fallbacks, JIDs, raw errors, unnamed icon buttons |

`tests/fixtures/ui-design-allowlist.json` records older violations with exact counts. It may only shrink: fix the code, then lower the count or delete the entry. Do not add an entry for new code.

## Composition

One base per concept. Variants are a hand-written map (`buttonVariants`, badge `TONE`) passed through `cn()` from `frontend/src/utils/cn.ts`. A specialised control is built by rendering the base, not by copying its class string.

```tsx
import { IconButton, type IconButtonProps } from "./button";

export function RefreshButton(props: Omit<IconButtonProps, "label"> & { label?: string }) {
  return <IconButton variant="ghost" label={props.label ?? "Refresh"} {...props} />;
}
```

To add a component: create it here, export it from `index.ts`, add a section to this file, then use it. Do not fork a one-off in a view.

Screens never copy a class string. Props extend the native element (`ComponentPropsWithoutRef`) and forward `ref` and `className`. `className` is for layout (width, `self-center`), not a new look.

## Action rules

- **R1.** Simple actions are `IconButton` (the `label` prop is the tooltip and the accessible name): share, download, copy, edit, delete, refresh, close, open-externally, export. Text, with an optional icon, is for the screen's primary action and for actions whose icon alone is ambiguous ("Start session", "Save", "Create pack").
- **R2.** Non-essential, secondary, rarely used, and rare destructive actions go in `OverflowMenu`. Only essential actions stay visible.
- **R3.** Filters are one `FilterButton`. It opens a popover on desktop and a bottom sheet below `md`. No rows of filter chips or selects.
- **R4.** Sorting is one `SortMenu`. No row of sort options and no visible sort `<select>`.

## Catalogue

### Button

`variant`: `primary` | `secondary` | `ghost` | `danger`. `size`: `sm` | `md` | `lg`. `loading` replaces the icon with a spinner and disables the control. `icon` is an optional leading glyph.

Use `primary` for the screen's main action, `secondary` for a named alternate, `ghost` for a quiet text action, `danger` for a destructive confirm.

```tsx
<Button variant="primary" icon={<Play size={16} />} onClick={start}>
  {t("start")}
</Button>
```

### IconButton

`LinkButton` is the same button surface for navigation. It renders an anchor, so a link never nests a button.

Icon only. `label` is required. Same variants and sizes. `pressed` sets `aria-pressed` for toggle-style tools (auto-scroll, active filter).

```tsx
<IconButton label={t("share")} icon={<Share2 size={18} />} onClick={share} />
```

### Card / Panel / CardHeader / PageHeader / Section

`Card` and `Panel` are the bordered surface (`padded` defaults to true; set `padded={false}` for a flush table or list). Use `Card` only for a self-contained object (account, grid item, media frame, flush table or list) — never around a single control or inside another `Card`. `CardHeader` takes `title`, `description`, `actions`, and an `icon`. `PageHeader` is that header at page size (`level="page"` enlarges the icon box and glyph), without a card. `Section` is a page section directly on the page (`title`, `description`, `actions`, `icon`, `divided` for a top divider, plus `<section>` attributes such as `data-tour`).

```tsx
<PageHeader icon={<Terminal size={20} />} title={t("logs")} description={t("logsSubtitle")} actions={<IconButton label={t("refresh")} icon={<RefreshCw />} />} />
```

### Badge / StatusPill

`tone`: `ok` | `warn` | `danger` | `info` | `neutral`. `StatusPill` adds an optional `dot` and `pulse`.

```tsx
<StatusPill tone={online ? "ok" : "warn"} dot pulse>{online ? t("online") : t("offline")}</StatusPill>
```

### Field, Input, Textarea, Select, Checkbox, RadioGroup, Toggle

`Field` wraps a control with `label`, `description`, and `error`. `Input`, `Textarea`, and `Select` are the native controls with the shared field style; `Select` hides the browser arrow (`appearance-none`), truncates long option text, and draws a logical-end chevron that follows RTL and disabled state. `Checkbox` and `RadioGroup` are labelled choices. `Toggle` is the switch (`checked`, `onChange(checked)`, optional `label` and `description`). When `htmlFor` is set, the error or description `<p>` uses id `${htmlFor}-message`; the control should set `aria-describedby` to that id (join with a space if it already has one). With no `htmlFor`, the `<p>` has no id.

`Toggle` keeps a 48px hit target below `md` (44px from `md`) around its 44×26px visible track (20px thumb, equal 3px insets). Its button ref, `id`, `disabled`, `role="switch"`, and `aria-checked` work as native controls do.

For technical tokens (keys, URLs, emails, model IDs, JIDs, command names), pass `technical` to `Input`. It sets `dir="ltr"` and start alignment inside an RTL form. An explicit `dir` overrides it.

`PasswordInput` extends native input props except `type` and `technical`, forwards the input ref, and owns an independent reveal state. It starts hidden and uses translated show/hide labels with `aria-pressed`. It defaults to `dir="ltr"`, `spellCheck={false}`, `autoCapitalize="off"`, and `autoCorrect="off"`; pass those props to override. Put it directly inside `Field` or `SaveField` and keep the saved secret out of `value`.

Per-row settings stay as `Select` (with `SaveField`) or `Toggle`. A list filter does not — that is `FilterButton`.

```tsx
<Field label={t("packName")} htmlFor="pack-name" error={nameError}>
  <Input
    id="pack-name"
    aria-describedby={nameError ? "pack-name-message" : undefined}
    value={name}
    onChange={(event) => setName(event.target.value)}
  />
</Field>
```

### RangeInput / ColorInput / FileInput

`RangeInput` is a labelled slider (`value`, `valueText`, `onValueChange(number)`). `ColorInput` is a swatch that shows `fallback` while `value` is not `#rrggbb`. `FileInput` is a hidden picker: `onFiles(files)` receives the selection and the input resets.

```tsx
<RangeInput label={t("zoom")} valueText={zoom.toFixed(2)} min={1} max={4} step={0.01} value={zoom} onValueChange={setZoom} />
<ColorInput aria-label={t("customColor")} value={background} fallback={DEFAULT_COLOR} onValueChange={setBackground} />
<FileInput ref={picker} accept=".levixbak" aria-label={t("backupChooseFile")} onFiles={([file]) => upload(file)} />
```

### SaveField / useSavedValue / FormActions / useDirtyForm

Settings that the operator types or picks do not save on blur or on every change. A `Toggle` still applies immediately — that is what a switch means.

**Per-field** — one independent value (timezone, a standalone API key, a storage number, panel language, bot reply language, a group media restriction, a command permission). `useSavedValue` holds the draft. `SaveField` renders the input plus an inline Save `IconButton` at its end: enabled only while the draft differs from the saved value, spinner while saving, a brief success check, Enter saves (on an `<input>`), Escape reverts, error under the field.

```tsx
const timezone = useSavedValue(savedTimezone);
<SaveField
  label={t("botTimezone")}
  dirty={timezone.dirty}
  saving={timezone.status === "saving"}
  justSaved={timezone.status === "saved"}
  error={timezone.error}
  onSave={() => timezone.save(persistTimezone)}
  onRevert={timezone.revert}
  saveLabel={t("save")}
  savedLabel={t("saved")}
>
  <Input value={timezone.value} onChange={(event) => timezone.setValue(event.target.value)} />
</SaveField>
```

**One form** — values that only make sense together (min+max delay, the selected AI provider's API key + base URL + model, the WhatsApp proxy protocol/host/port/username/password). `useDirtyForm` holds the group. `FormActions` is one primary Save and a Discard, both disabled until something changed, with an "unsaved changes" hint. Wrap the fields in a `<form>`; Save is `type="submit"`.

```tsx
const delay = useDirtyForm({ min: savedMin, max: savedMax });
<form
  onSubmit={(event) => {
    event.preventDefault();
    delay.save(persistDelay);
  }}
>
  <Input value={delay.draft.min} onChange={(event) => delay.setField("min", Number(event.target.value))} />
  <Input value={delay.draft.max} onChange={(event) => delay.setField("max", Number(event.target.value))} />
  <FormActions
    dirty={delay.dirty}
    saving={delay.status === "saving"}
    justSaved={delay.status === "saved"}
    error={delay.error}
    onDiscard={delay.revert}
    saveLabel={t("save")}
    discardLabel={t("discard")}
    unsavedLabel={t("unsavedChanges")}
    savedLabel={t("saved")}
  />
</form>
```

Dialogs that already end in a submit button stay as they are.

### Dialog / ConfirmDialog

`Dialog` keeps the old modal contract: `isOpen`, `onClose`, `title`, `children`, `footer`, `maxWidth`. Escape and the backdrop close it. Focus is trapped and returned to the trigger. The body scrolls and the footer stays on screen. The footer's bottom padding (the body's, when there is no footer) is `max(1rem, env(safe-area-inset-bottom))`. `ConfirmDialog` composes `Dialog` with cancel and confirm buttons (`variant` `danger` or `primary`, `loading`).

`Dialog` has a `variant` map: `default` is a bottom sheet below `md` and centered from `md`; `mobileFullscreen` fills the viewport below 640px and keeps the centered desktop layout and `maxWidth`. Both share the same focus trap, scrolling body and sticky footer. The full-screen header clears `env(safe-area-inset-top)`; the footer clears `env(safe-area-inset-bottom)`. Import `Dialog` and `DialogVariant` from the barrel. Long editor forms use `<Dialog variant="mobileFullscreen" footer={actions}>…</Dialog>`.

```tsx
<ConfirmDialog
  isOpen={open}
  onClose={close}
  onConfirm={remove}
  title={t("deletePackTitle")}
  confirmLabel={t("delete")}
  cancelLabel={t("cancel")}
/>
```

### Scrim

The backdrop of `Dialog`, the `Popover` sheet and the phone drawer. `label` is its accessible name, `onClick` closes the layer, and `className` sets `fixed` or `absolute` and the stacking order.

```tsx
<Scrim className="fixed z-40" label={t("closeNavigation")} onClick={close} />
```

### DialogActions

The cancel and confirm pair for a `Dialog` footer when `ConfirmDialog` does not fit: a form to submit (`form`), a confirm that can be `disabled`, or a long editor. `ConfirmDialog` uses it.

```tsx
<Dialog isOpen={open} onClose={close} title={t("mergeTitle")} footer={<DialogActions cancelLabel={t("cancel")} onCancel={close} confirmLabel={t("confirmMerge")} onConfirm={merge} disabled={!target} loading={busy} />}>
```

### Popover

Anchored to `trigger`. Click-outside and Escape close it. It flips to stay on screen and treats `align` `start` / `end` as logical (RTL-aware). Below `md` it renders as a bottom sheet, with bottom padding `max(1rem, env(safe-area-inset-bottom))` so the last control clears the home indicator. `haspopup` is `"menu"` or `"dialog"`.

Build menus and filters on this. Do not position a dropdown by hand.

### Tour / Spotlight

The guided tour. `Tour` renders a fixed overlay (via portal): the page dimmed to
token colours with a rounded cut-out around the current target, a soft
brand-token glow ring pulsing around it (disabled under
`prefers-reduced-motion`), and the explanation card anchored beside the target.
Under 640px the card docks to the bottom like a sheet.

Steps point at real elements by their `data-tour` attribute values. The target
is scrolled into view when a step starts; if it never appears within ~1.5 s
(feature hidden, empty state) the step is skipped silently — the host receives
`onAdvance` for that. `index`, `onAdvance`, `onBack` and `onClose` are owned by
the host so it can switch hash routes between steps; the card, keyboard
support (Escape closes, arrow keys advance in reading direction, initial focus
on Next), focus trap and repositioning live here.

```tsx
<Tour
  open
  index={2}
  steps={[{ target: "connection-start", title, body }, ...]}
  labels={{ back, next, done, skip, stepOf: "Step 3 of 10" }}
  onAdvance={next}
  onBack={back}
  onClose={finish}
/>
```

### Menu / MenuItem / OverflowMenu

`Menu` is a popover with `role="menu"`. `MenuItem` is `role="menuitem"` (`danger` uses the danger tone, `checked` draws a check, arrow keys move, Enter and Space activate). `OverflowMenu` is the 3-dots `MoreVertical` button on `IconButton`.

```tsx
<OverflowMenu label={t("more")}>
  <MenuItem icon={<Pencil size={16} />} onSelect={rename}>{t("rename")}</MenuItem>
  <MenuSeparator />
  <MenuItem danger icon={<Trash2 size={16} />} onSelect={remove}>{t("delete")}</MenuItem>
</OverflowMenu>
```

A `type="submit"` item stays mounted so a real form post (sign out) still fires.

### FilterButton

The filter icon. `activeCount` shows a badge. `onReset` renders inside the panel. Children are the choices (`Select`, `RadioGroup`, `Checkbox`).

```tsx
<FilterButton label={t("filter")} resetLabel={t("reset")} activeCount={count} onReset={reset}>
  <Select aria-label={t("filterBy")} value={filter} onChange={...}>...</Select>
</FilterButton>
```

### SortMenu

One `ArrowUpDown` button. `options` is `{ value, label }[]`. The current value gets a check.

```tsx
<SortMenu label={t("sort")} value={sort} onChange={setSort} options={sortOptions} />
```

### Tabs / SegmentedControl

Both take `value`, `onChange`, `options` (`{ value, label, icon? }`), and `aria-label`. `SegmentedControl` is one enclosed, horizontally scrolling single row (source switch, short modes); pass `equalWidth` to split options into equal columns and `disabled` to disable switching. Both controls support Arrow Left/Right (following RTL), Home/End and roving keyboard focus. `Tabs` is one horizontally scrolling pill row; every tab keeps a visible label on phones, with no wrapping or icon-only mode.

### Chip / ChipInput

`Chip` is a token. Pass `onRemove` and `removeLabel` to make it removable (an `IconButton`). `dir` defaults to `auto` for text the operator typed.

`ChipInput` is that chip plus a draft field. Enter, comma, or an Arabic comma commits the draft. Backspace on an empty draft removes the last chip. Pasting `a, b, c` splits on commas. `max` and `maxLength` reject the extra token through `onReject` (`"max"`, `"long"`, `"empty"`, `"duplicate"`). `prepare` maps a raw token to the stored string (keyword normalization). `countLabel` is the counter, already translated. `removeLabel` names each remove button.

```tsx
<ChipInput
  value={keywords}
  onChange={setKeywords}
  max={50}
  removeLabel={(word) => fill(t("removeKeyword"), { word })}
  countLabel={fill(t("keywordCount"), { n: keywords.length, max: 50 })}
  aria-label={t("keywordsLabel")}
/>
```

### CodeText

A technical token: a command, a prefix, a timezone id, a cron expression, a phone number, or a `{placeholder}`. It renders `<bdi dir="ltr">` in a monospace face so the token keeps its written order inside Arabic RTL. The text is exactly `children` — nothing is reversed or inserted. Set `copy` to add a copy `IconButton` (`copyLabel` is its accessible name). The button calls `navigator.clipboard.writeText` and shows the translated failure when the browser refuses. It does not throw.

```tsx
<CodeText>{`!help`}</CodeText>
<CodeText copy copyLabel={t("copyCommand")}>{`${prefix}${command.name}`}</CodeText>
```

### UserText

A name or a message the operator typed (a sticker pack, a sticker, a keyword, a chat subject). It sets `dir="auto"` with the `text-match-parent` utility so Arabic, English, and mixed strings keep their own bidi order while aligning with the panel direction, and it wraps with `break-words` instead of cutting words off. Set `lines` (`1`–`3`) for dense cards and chips: the element clamps and, when the child is a string, gets the full text as its `title`. Use it for every user-entered string, or `dir="auto"` when the element already is a primitive (an `<option>`). Commands, prefixes, and other tokens use `CodeText`, not `UserText`.

```tsx
<UserText className="font-bold">{pack.name}</UserText>
<UserText as="p" lines={2}>{sticker.name}</UserText>
```

### RelativeTime

A `<time>` whose text comes from `Intl.RelativeTimeFormat` in the active language. `value` is unix milliseconds, an ISO string, or a `Date`. The tooltip is the absolute time. Mounted instances share one 30s ticker.

```tsx
<RelativeTime value={rule.lastDeletedAt} className="text-xs text-muted" />
```

### EmptyState / Spinner / Skeleton / LoadingState

`EmptyState` accepts `visual` (`LevixVisualName`), `markState` (`LevixMarkState`), `icon`, `title`, `description` (and `text` for a single muted line), plus an `action`. Use the `visual` prop on `EmptyState` for screens with a matching illustration (`schedule`, `reactions`, `autodelete`, `allclear`, `connect`, `merge`, `stickers`) instead of per-screen image markup. When `visual` is omitted, `EmptyState` renders `LevixMark` (`error` for `kind="error"`, `success` for `kind="success"`, `markState` if given, or `idle` when no custom `icon` is passed).

`Spinner` is the inline indicator (`label` makes it a status); `size="lg"` (or `size-6` and larger) renders `LevixMark` in its `loading` state, while default `sm` stays a compact ring for buttons and dense rows. `LoadingState` renders a centred `LevixMark` (`loading`, 56px) with optional `text` and `className`. `LoadingOverlay` is a full-screen portal (`z-[60]`) above the header, sidebar and bottom navigation for long jobs: it scrolls to the top on open, traps focus (`paused` while a stacked `ConfirmDialog` sits above it with `overlayClassName="z-[65]"`), renders `LevixMark` (`loading`, 72px), stage, and progress bar, and respects reduced motion. Pair it with `useLeaveGuard`. `Skeleton` is the pulse block.

Set `kind="empty"` for no records, `kind="no-results"` for an empty search/filter, `kind="error"` for a failed load, or `kind="success"` for a completed state. Each of the first three has a translated default title; `title` overrides it. Pass at most one `action` (Create, Clear filters, or Retry). Render the empty state outside any min-width table wrapper so it fits mobile screens.

### LevixMark / LevixVisual / LevixHomeScene

Re-exported from the `components/ui` barrel (`LevixMark`, `LevixVisual`, `LevixHomeScene`). Brand gradient stops come from `--brand-mark-start`, `--brand-mark-mid`, and `--brand-mark-end` in `frontend/src/index.css`; success and error states read `--ok` and `--danger`.

| `LevixMark` state | Where to use | Loops |
|---|---|---|
| `still` | Static mark with no motion | No |
| `intro` | App entry / first-run welcome | No |
| `idle` | Sidebar/header mark, default empty states | Twice, then stops |
| `typing` | AI reply generation | Yes |
| `loading` | `LoadingState`, large `Spinner`, session connect waits | Yes |
| `success` | Completed operation, success toast, `EmptyState kind="success"` | No |
| `error` | Failed load/action, `EmptyState kind="error"`, `ErrorBoundary`, error toast | No |
| `notify` | Info toast, new event notification | No |
| `offline` | Disconnected or offline session state | Yes |

- **Reduced motion**: `@media (prefers-reduced-motion: reduce)` disables animations in both `levix-mark.css` and every SVG in `components/levix/assets/`, showing the resting final frame.
- **Decorative images**: `LevixVisual` and `LevixHomeScene` always render `<img alt="" />` and follow `data-theme` (`light` vs `dark`). Never add redundant non-empty `alt` text to decorative illustrations; keep meaning in visible text.
- **Home greeting**: place `<LevixHomeScene hour={hour} />` inside the Home greeting `Card` with `relative overflow-hidden`. Day (`home-day`) runs 05:00–16:59; evening (`home-evening`) runs 17:00–04:59; RTL mirrors horizontally.
- **Standalone `LevixMark`**: pass a translated `label` only when no adjacent text names the mark (for example, the sidebar brand badge). Omit `label` inside `LoadingState`, `EmptyState`, toasts, and `ErrorBoundary` so it stays `aria-hidden`.

### CardGridSkeleton / StatusText

`CardGridSkeleton` is the loading state of a card list (`leading` adds the avatar block, `count` defaults to 4). `StatusText` is one line of error or status text (`tone`: `danger` | `warn` | `ok` | `info` | `muted`); `danger` is an alert, the others are a status. Use `Callout` for a boxed notice.

```tsx
{loading && <CardGridSkeleton leading />}
{error && <StatusText>{error}</StatusText>}
```

### checkerboard

Class strings for the transparency backdrop: `tile` (16px), `preview` (20px), `canvas` (16 squares across).

```tsx
<img src={src} alt="" className={cn("size-full object-contain", checkerboard.tile)} />
```

### Pagination / usePagination

`<Pagination page={page} pageCount={pageCount} total={total} onPageChange={setPage} label={optionalAccessibleLabel} />` shows a count even for one page, and hides the controls when there is only one page. Its arrows follow RTL. Server-paged screens can use it directly.

`usePagination<T>(items: T[], pageSize = 20, resetKey?: unknown)` returns `{ page, pageCount, pageItems, setPage, total }`. Filter and sort first, then pass the resulting array. Change `resetKey` when search, filters, or sort change; the hook resets to page 1 and clamps when the list shrinks.

### InfoTip

`<InfoTip label={t("indicatorLabel")} content={t("indicatorExplanation")}><Icon size={16} /></InfoTip>` accepts any icon child. The icon button has the accessible `label`; the explanation has `role="tooltip"` and is connected with `aria-describedby` while open. Hover or focus opens it. Tap toggles it; Escape and an outside tap close it. The tooltip stays inside the viewport.

### Toolbar

One row below `md` (`flex-nowrap`, search `min-w-0`), wrapping from `md`. Put the search `Input` first (`className="min-w-48 flex-1"`), then `FilterButton`, `SortMenu`, and `OverflowMenu`.

### SearchList

The shared frame for every list or picker with search. Renders `Toolbar` (search `Input` plus optional `controls`) above the results container, never inside it, with an optional fixed-height `meta` row and `banner` above the results and `footer` below. `surface`: `plain` (transparent `min-h-72` container for card or tile grids), `card` (`Card padded={false}` with `min-h-72` for flush lists and tables), or `scroll` (fixed `h-64` scrollable container for dialogs and inline pickers). Empty and loading states fill the reserved area so typing never shifts or resizes the search row, container, or thumbnails.

```tsx
<SearchList
  query={query}
  onQueryChange={setQuery}
  searchPlaceholder={t("searchGroups")}
  surface="plain"
  controls={<><SortMenu ... /><FilterButton ... /></>}
>
  {results}
</SearchList>
```

### CrownIcon / PlusBadge / PlusFeatureRow

`CrownIcon` is the Levix Plus crown as an inline SVG in `currentColor`. It is `aria-hidden`, so always put text beside it. `PlusBadge` is a pill with that text (`tone`: `active` | `muted`, `crown` adds the icon).

`PlusFeatureRow` announces one Plus feature in the screen it belongs to. Props: `title`, `benefit` (one line), and `tab` (the Plus page tab, such as `autoReply`). It reads the server's answer through `usePlusStatus` and maps it with `accessFromStatus`:

- `active`: an "Open" link to `#plus/<tab>`.
- `locked`: a lock mark, the benefit line and a "Learn more" link to `#plus`. No dialog, no popup.
- `unknown`: says the status is being checked; the action is disabled and explains why.
- `unavailable` (not offered on this platform): renders nothing.

Add at most one per screen, never in place of a free control, and never decide access in the view.

```tsx
<PlusFeatureRow tab="autoReply" title={t("plusRowAutoReplyTitle")} benefit={t("plusRowAutoReplyBenefit")} />
```

### StatusDot / Avatar / Disclosure

`StatusDot` takes a `tone` and accessible `label`; it displays only a dot, and the label is its
tooltip and screen reader text. `pulse` animates it for a transitional state.
`Avatar` takes an optional `src` and a `name`, loads its picture lazily and falls back to the
name initial on missing/failed images. Give it a new key when its source changes.
An absent `src` renders only the fallback and makes no image request.
`Disclosure` takes `summary`, optional `defaultOpen` (defaults to `false`; pass a `key` when a context change should reset open state), optional `variant` (`"card"` default, or `"flat"` when placed inside a `Card` so cards never nest), optional `className`, and `children`, composing Card (or a top-divided container when `flat`) and Button into an
animated expandable region. Closed content is inert and hidden from assistive
technology; reduced-motion preferences disable the transition. Put only
noninteractive content in its summary.

### StatTile

A compact metric tile designed for a 2-column mobile grid (`grid-cols-2`). Displays a `label`, prominent `value`, optional `icon`, and optional `hint` or `trend`. May be rendered as an interactive tile with `onClick` or `href`. `variant`: `default` | `raised`.

```tsx
<StatTile
  label={t("commandCount")}
  value={stats?.commandCount ?? 0}
  icon={<Terminal size={16} />}
  hint={t("activeCommands")}
/>
```

### ListRow

A compact list row for dense collections (Needs Attention items, Auto Reply chat targets, message templates). Accepts leading icons or avatars, a `title`, an optional `titleLines` (`1` | `2` | `3` | `"none"`, default `2`; pass `"none"` to expand the full title), an optional `meta` line, and an optional `trailing` slot for action buttons or badges. Supports `as="li"` or `as="div"`, and optional `onClick` / `href` for interactive rows. With `onClick`, `selected` makes it a choice (tint, check mark, `aria-pressed`) and `disabled` blocks it: `<ListRow variant="ghost" title={name} selected={id === value} onClick={() => pick(id)} />`. `variant`: `default` | `raised` | `card` | `ghost` (`card` is a bordered surface whose whole card tints on hover when clickable).

```tsx
<ListRow
  leading={<Avatar name={chat.name} src={chat.photoUrl} size="sm" />}
  title={chat.name}
  meta={chat.lastMessageTime}
  trailing={<IconButton label={t("edit")} icon={<Pencil size={16} />} onClick={editChat} />}
/>
```

### Callout

An inline notice box with semantic tone styling (`ok` | `warn` | `danger` | `info`), an icon (defaults to semantic Lucide icons), a `title`, short descriptive body `children`, and an optional `action` slot.

```tsx
<Callout tone="warn" title={t("backupWarningTitle")} action={<Button variant="secondary" size="sm">{t("learnMore")}</Button>}>
  {t("backupWarningBody")}
</Callout>
```

## Android native UI

Native Android views (`android/app/src/main/res/` and Kotlin UI classes) mirror the same **C · Today** tokens and rules without adding third-party UI libraries (`minSdk` 29).

- **One source of truth**: light and night colors live only in `res/values/colors.xml` and `res/values-night/colors.xml` (mirrored 1:1 from `frontend/src/index.css`). Type scale, spacing (`4dp` rhythm), and radii (`6dp` checks, `12dp` controls, `16dp` cards, `22dp` dialogs/sheets, `24dp` hero, `999dp` pills) live in `res/values/dimens.xml` and `res/values-ar/dimens.xml`. Component styles, dialogs, bottom sheets, and menus live in `res/values/styles.xml`, `res/values-ar/styles.xml`, and `res/values*/themes.xml`.
- **No inline hex or repeated blocks**: layouts, themes, styles, drawables, color selectors, and Kotlin UI code never hardcode hex colors or `Color.parseColor()`. Screens compose `Widget.Levix.*` styles.
- **Surfaces and overlays**: `Theme.Levix.Base` maps Material 3 color roles, `materialAlertDialogTheme`, `bottomSheetDialogTheme`, and `popupMenuStyle` to C · Today surfaces (`levix_panel`, `levix_panel_raised`, `levix_selected`, `levix_border`, `levix_stroke`). `Theme.Levix.Launch` provides the branded launch window on API 29–30 and the platform Splash Screen (`values-v31/themes.xml`) on API 31+. Notifications use `levix_blue` (ongoing host) and `levix_warn` (offline/terms alerts).
- **Accessibility, RTL, and reflow**: minimum `48dp` touch targets, logical `Start`/`End` layout attributes only, TalkBack headings and `Button` roles on clickable cards/rows, `0` letter spacing in Arabic (`values-ar/styles.xml`), no forced all-caps in localized labels, and vertical stacking/wrapping so `320dp` widths and `200%` font scale never clip.
- **Motion**: only cheap `AnimatedVectorDrawable`s (`avd_levix_splash`, `avd_levix_idle`, `avd_levix_loading`) and existing platform APIs. Every runtime animation checks `ValueAnimator.areAnimatorsEnabled()` and stops when hidden or destroyed.
- **Automated guard**: `tests/android-design-contract.test.mjs` enforces XML validity, zero raw hex outside `colors.xml`, token parity with `index.css`, WCAG AA contrast, logical RTL attributes, resource/ID existence, AVD target matching, and reduced-motion checks.
