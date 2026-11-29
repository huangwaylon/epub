# UI & design system

Svelte conventions, tokens, materials, the layer stack, components, overlay and responsive
rules. Target: iPad landscape (Home Screen PWA), then iPhone, then desktop. Engine-side
styling (the book iframe, reading margins, page turns): [reader-engine.md](reader-engine.md);
stores: [architecture.md §3](architecture.md#3-stores); viewport variables:
[storage-pwa-ios.md §6](storage-pwa-ios.md).

## 1. Svelte conventions

- **Stores** are `src/stores/*.svelte.ts` modules exporting module-level `$state` plus
  mutators. Components read `store.x` directly; never reassign the exported binding.
  Persisted state changes only through its mutators. Component-scoped state lives beside its
  component (`DefineSession` in `lib/reader/defineCard.svelte.ts`).
- **Props** via `$props()`, two-way via `$bindable()`. Events are callback props (`onclose`,
  `onchange`, …), never `createEventDispatcher`. Content is passed as snippets.
- **`$derived`** for computed values; **`$effect`** only for DOM/side effects with cleanup
  (object URLs, observers, listeners, focus).
- `Segmented` is `generics="T extends string | number"`: options type against the caller's
  union (`ThemeName`, `WritingModePref`, …).
- **Scoped styles** everywhere; `src/app.css` is the only global stylesheet. Theme overrides
  use `:global([data-theme='dark']) .x`. Style only from tokens (§2).
- `lang="ja"` on every element rendering book/Japanese text; `aria-label` on icon-only
  buttons; `font-variant-numeric: tabular-nums` on changing numbers.
- Every Svelte transition takes its duration through `dur(ms)` (`lib/util/motion.svelte.ts`):
  JS transitions don't see the reduced-motion media query.
- Destructive actions (remove book, delete highlight/bookmark) act immediately and offer
  **Undo** in a toast (`showUndo`); no confirm dialogs.
- Heavy sheet bodies load on first open: the reader's Contents, Display and Highlights are
  `{#await import(...)}` inside their `Sheet` (`{:catch}` → a Reload line); the shelf's
  Settings goes through `lazy()` (`lib/util/lazy.ts`) with a `StateMessage` retry.

## 2. Tokens (`src/app.css`)

| Group | Tokens |
| --- | --- |
| Fonts | `--font-ui` (system sans), `--font-serif` (Hiragino Mincho → Noto Serif JP → Yu Mincho → Georgia), `--font-jp-sans` (the reader's ゴシック), `--font-latin-serif` (English beside Japanese), `--font-mono`. No web fonts. |
| Type | `--fs-caption` 12 · `--fs-footnote` 13 · `--fs-body` 15 · `--fs-callout` 17 · `--fs-title` 20 · `--fs-headword` 24 · `--fs-display` clamp(30–36px); `--lh-tight` 1.3 · `--lh-normal` 1.45. Nothing below 12px. |
| Spacing | `--sp-1`…`--sp-8` = 4…32px, `--sp-10` = 40px |
| Radii | `--r-xs` 6 · `--r-sm` 10 · `--r-md` 14 · `--r-lg` 20 · `--r-xl` 28 · `--r-full` 999 |
| Touch | `--tap` / `--control-h` 44px, `--icon-sm` 18px, `--bar-h` 52px, `--toast-lift` (§7) |
| Elevation | `--shadow-1` (raised), `--shadow-2` (floating; deeper in dark), `--shadow-3` (sheets, card) |
| Glass | `--glass-mix` (72%, dark 68%), `--glass-bg`, `--glass-filter` (blur 24px saturate 1.6), `--glass-shadow` |
| z-index | `--z-*`, §4 |
| Highlight | `--highlight` `#ffd54a`, §8 |
| Motion | `--dur-instant` 90ms · `--dur-fast` 140 · `--dur-base` 220 · `--dur-slow` 320; `--ease-out`, `--ease-spring`; `--press-scale` .97. JS mirror: `DUR`. |
| Safe area | `--safe-top/-bottom/-left/-right` = `env(safe-area-inset-*, 0px)` |

**Palette**, per `:root[data-theme='light'|'sepia'|'dark']` (light is also bare `:root`):
`--paper`, `--paper-raised`, `--ink`, `--ink-soft`, `--ink-faint` (≥4.5:1 on paper),
`--line`, `--line-strong`, `--accent` (vermilion), `--accent-soft`, `--on-accent` (dark uses
near-black: white on its accent is 2.7:1), `--control-track`, `--control-active`,
`--danger`, `--scrim`, `--glass-edge`, `--swatch-ring`, the `--overlayer-highlight-*` pair
(§8), and `color-scheme`. Contrast ratios are noted inline.

## 3. Materials

| Material | Recipe | Used by |
| --- | --- | --- |
| **Glass** (`.glass`) | `--glass-bg` + `backdrop-filter: var(--glass-filter)` + `--glass-shadow` | The reader's two chrome bars **only** |
| **Opaque paper** | `--paper-raised` + a shadow: `--glass-edge` hairline + `--shadow-2` (toolbar, toast, scrubber bubble) or `--shadow-3` (card); sheets and the Display popover `--shadow-3` alone; the shelf `EN` badge the hairline alone | Everything carrying text |

Text over a blurred page is hard to read, and `backdrop-filter` re-samples every frame, so
nothing glass may be on screen during a page slide (the bars hide on every turn). The shelf's
Settings button is an opaque `.raised` disc.

## 4. Layer stack

| Token | Value | Layer |
| --- | --- | --- |
| `--z-ribbon` | 12 | Bookmark ribbon (while the bars are hidden) |
| `--z-readout` | 15 | Page % readout |
| `--z-bars` | 20 | Reader chrome bars |
| `--z-overlay` | 30 | `LoadingScreen`, the reader's open-error overlay, `App`'s reader-chunk failure |
| `--z-scrim` / `--z-sheet` | 40 / 41 | `Sheet` scrim / sheet |
| `--z-toast` | 45 | Toast: above sheets, below the card |
| `--z-popup` | 50 | Dictionary card and selection toolbar |

The card and toolbar share one slot; `dismissOverlay()` in `Reader.svelte` is their single
close path. While a sheet is open the page (`.reader` / `.shelf`) is `inert`; sheets, card
and toolbar are siblings of it so they stay usable.

## 5. Base styles & primitives (`src/app.css`)

- `box-sizing: border-box`, no tap highlight. `html, body, #app` use
  `height: var(--doc-height, 100dvh)`; fixed full-screen surfaces (`.reader`,
  `LoadingScreen`) and sheet max-heights use `var(--app-height, 100dvh)`; bottom-anchored fixed
  surfaces (`Sheet` + scrim, `Toast`) add `var(--fixed-bottom)` to their `bottom`
  ([storage-pwa-ios.md §6](storage-pwa-ios.md)). `html, body` are
  `overflow: hidden`, `overscroll-behavior: none`.
- Buttons: reset, non-selectable, no iOS long-press callout, `touch-action: manipulation`.
  The reader `.bar`s and `Sheet` headers are non-selectable too (a long-press on a title must
  not start a selection). `:focus-visible` draws a 2px accent outline. `.sr-only` hides text
  visually but keeps it for assistive tech.
- **Hover** only inside `@media (hover: hover) and (pointer: fine)` (a `:hover` sticks after
  an iOS tap): `app.css`, `ProgressScrubber`, `Shelf`.
- Reduced motion: `--press-scale` 1, every CSS animation/transition collapses; spinner,
  indeterminate bar and skeleton become static (`.spinner.delayed` still appears only after
  0.4s, without the fade).

| Class | What |
| --- | --- |
| `.btn` | 44pt capsule text button, accent text. `.btn-primary` filled accent; `.btn-tinted` `--accent-soft` fill. Press scales by `--press-scale`; `:disabled` fades. |
| `.icon-btn` | 44pt circular icon button in `--ink-soft`; `.on` = accent; composes with `.btn-primary`. |
| `.text-btn` | Inline accent action (card strip, Retry, More meanings); 44pt tall. |
| `.meter` | `<div class="meter"><div style="width:N%">`: `DictProgress`, scrubber, shelf covers. |
| `.spinner` | Size via `--spinner-size` (24px). `.delayed` fades in after 0.4s. |
| `.progress-indeterminate` | Thin indeterminate bar (`LoadingScreen`). |
| `.skeleton` | Pulsing placeholder (shelf import, card loading). |
| `.hl-swatch` / `.filled` | `--swatch-ring` square ("not saved") / `--highlight` fill ("saved"). |
| `.settings-stack` / `-section` / `-h` / `-row` / `-hint` | Layout shared by both settings sheets. |

Keyframes: `t-spin`, `t-fade-in`, `t-indeterminate`, `t-pulse`, `t-pop` (toolbar, scrubber bubble).

## 6. Components

★ = `$bindable`. The table is a map; read the component for details.

| Component | Props | Notes |
| --- | --- | --- |
| `components/Sheet` | `open`★, `title?`, `titleLang?`, `onclose?`, `children`, `variant` (`'sheet'` \| `'popover'`), `anchor?` | `role="dialog" aria-modal`; closes on scrim, grip, × (32px disc, 44pt hit) and Escape; Tab wraps inside. Focus moves in on open and returns to the trigger only if it was `:focus-visible`. Placement §7. |
| `components/Segmented` | `value`★, `options: {value, label?, icon?, count?, lang?, ariaLabel?}[]`, `onchange?`, `label?` | 44pt capsule options, `aria-pressed`; count badge hidden at 0. |
| `components/Icon` | `name`, `size` (`sm` 18 \| `md` 22 \| `lg` 48 \| px), `stroke` (2), `fill` | 24×24 stroke paths in `PATHS`; `fill` solidifies the path. |
| `components/Toast` / `ToastHost` | `message`, `actionLabel?`, `onaction?`, `ondismiss?` | Opaque pill, `role="status"`, wraps to two lines; only its buttons take input; Cmd/Ctrl+Z takes a live Undo. `ToastHost` (in `App`) shows one at a time: app toasts first, then the PWA update / offline-ready prompts. |
| `components/StateMessage` | `icon`, `title`, `body`, `primary?`, `secondary?` | Error/empty state, `role="alert"`. |
| `components/LoadingScreen` | `title?`, `onback?` | Serif title over an indeterminate bar, fading in after 0.25s; optional Library button. |
| `components/DictProgress` | `compact?` | Every dictionary phase (`dictPhase()`): Download / Try again / Retry now, `.meter`, error line. Only the phase is `aria-live`; the percent is a `role="progressbar"`. A settings row, or stacked (`compact`) in the card. |
| `library/Shelf` | — | 蔵書 header (Settings `.raised`, Import `.btn-primary`), cover grid with progress `.meter` and `NN%` / New / Finished, import skeletons. '…' (always on touch; hover/focus on fine pointers) or right-click → book sheet (Read / Remove, undoable). **Included books**: catalog entries not in the library, each one button with cover, `EN` / `EN NN%` badge and a pill (size, Update, `NN%`, or Retry + message); **Download all · size**. Empty shelf → intro card. |
| `library/BookCover` | `book`, `src?` | Cover blob via object URL (revoked on cleanup), `src` as-is (catalog thumbnail), or a hue-from-id placeholder; 2:3. |
| `library/ShelfSettings` | — | Japanese dictionary (`DictProgress`), Appearance (`THEME_OPTIONS`), About. |
| `reader/ReaderSettings` | `hasEnglish` | Display: Theme, Dictionary ("Highlight looked-up words" switch), Text (明朝/ゴシック, steppers within `LIMITS`), Writing direction, and Translation when `hasEnglish`. Controls only call `updateSettings`. |
| `reader/TocSheet` | `toc`, `currentId?` (foliate's TOC item id), `onnavigate(href)` | Flattened TOC; current chapter in accent (`aria-current="location"`), scrolled into view. |
| `reader/AnnotationsPanel` | `onnavigate(cfi)`, `onremove(a)` | Highlights / Bookmarks tabs with counts (opens on Bookmarks when there are no highlights); `highlightGroups()` by chapter, 120 rows at a time (more on scroll); word records show the serif headword. |
| `reader/SelectionToolbar` | `open`, `rect`, `vertical`, `canHighlight`, `onHighlight?`, `onCopy?` | Highlight · Copy capsule (`role="toolbar"`), placed by `placeNearWord`; below the selection first on coarse pointers (iOS's edit menu sits above). |
| `reader/ProgressScrubber` | `fraction`, `sectionLabel`, `labelAt?(frac)`, `onseek?(frac)`, `onstep?(dir, e)`, `rtl` | `role="slider"`. Drag arms past 8px touch / 4px mouse and seeks on release, holding the target until `fraction` moves (≤1.5 s, no snap-back); a tap only flashes the thumb. The bubble's chapter is `previewLabel`: the live label inside the current section, else that section's first TOC entry. Bubble, caption and `aria-valuetext` share one source. Home/End jump; Up steps a page forward, Down back (`onstep` → the reader's key turn), so the value follows the key in any direction. Left/Right bubble to the reader's goLeft/goRight, which match the mirrored rtl track (ARIA: Left/Right swap in RTL). |
| `reader/DictionaryPopup` | `session`, `onsave`, `onremove` | Floating card over a `DefineSession`, one action strip (Translation · Save/Remove). Content: [japanese.md §8](japanese.md); placement: [reader-engine.md §11](reader-engine.md). |

Utilities (`src/lib/util/`): `placeNearWord` / `roomNearWord` / `placeAnchored` / `wordAnchor`
(`anchoredPosition.ts`, §9); `inChromeToggleBand` / `isGhostClick` (`chromeBand.ts`; band =
12% of viewport height, 112–160px); `DUR` / `dur` / `sheetMotion`; `THEME_OPTIONS`; `tapVerb()`
("Tap" vs "Click"); `pitchKind` / `pitchLabel`; `lazy`.

## 7. Responsive rules

- **Wide** = `(min-width: 768px) and (min-height: 500px)`: iPad, desktop.
- **Phone** = everything else, including iPhone landscape.
- The popover side panel needs only `(min-width: 768px)`, so iPhone landscape gets it too.

| Surface | Phone portrait | Phone landscape | Wide |
| --- | --- | --- | --- |
| `Sheet` | Full-width bottom sheet with grip, ≤85% of `--app-height`; rises | Centred bottom sheet `min(560px, 100vw − 64px)` | Centred card `min(480px, 100vw − 96px)`, ≤`min(76%, 760px)`, no grip; scale + fade |
| `Sheet` popover (Display) | Half-height bottom sheet, clear scrim | 360px full-height side panel | 360px panel 10px under `anchor`, right edges aligned, re-placed on resize; fade + small drop |
| Toast | Bottom; moves to the top while a sheet is open | same | Bottom |
| Shelf | Covers `minmax(118px, 1fr)`, padding `--sp-5` | same | Max width 1120px, covers `minmax(168px, 1fr)`, padding `--sp-10` |
| Reader bars | Full-width glass capsules inset `--sp-2`, min 48px | same | `min(760px, …)` centred, min 52px |

- `--toast-lift` raises the toast above the reader's bottom bar while it shows; the toast
  hides while the scrubber is dragged. Both are global `:has()` rules on other components'
  classes (`.bar.bottom`, `.sheet`, `.scrubber.active`): renaming them breaks toast placement.
- The page % readout shows only while bars, card and toast are all hidden.
- Both reader bars must fit inside the chrome-toggle band so a blank band tap toggles them.
- Full-bleed surfaces pad with `--safe-*`. Reading margins come from `layoutFor`
  (`services/reader/layout.ts`), not component CSS ([reader-engine.md §5](reader-engine.md#5-layout)).

## 8. Themes & in-page colours

**Themes:** `auto` (default) · `light` · `sepia` · `dark` (`ThemeName` / `ResolvedTheme` in
`services/types.ts`). `applyTheme()` (settings store) resolves `auto` against
`prefers-color-scheme` (live), sets `<html data-theme>`, publishes `appearance.resolved`, and
writes `--paper` to `<meta name="theme-color">` (fallback `PAPER`). The pre-paint bootstrap in
`index.html`: [storage-pwa-ios.md §5](storage-pwa-ios.md). The reader re-injects ink, paper,
accent and font tokens into the book via `appearanceCSS()` (`services/reader/styles.ts`,
[reader-engine.md §4](reader-engine.md)).

| What | Colour |
| --- | --- |
| Saved highlight (word or passage) | Always `HIGHLIGHT_HEX` `#ffd54a` (`services/types.ts`), drawn by foliate's overlayer; no picker. Blend per palette via `--overlayer-highlight-opacity` / `-blend-mode`: light/sepia .4 `multiply`, dark .22 `normal`. |
| Looked-up word (temporary) | `--ink` at 22% (`::highlight(tsz-lookup)`, `markLookup()`); skipped over a saved word (olive on yellow). |
| Unit whose Translation is open | `--accent` at 14% (`::highlight(tz-unit)`); highlight `text-decoration` doesn't paint in Chromium's vertical columns. |
| Text selection | `--accent-soft` |

`--highlight` mirrors `HIGHLIGHT_HEX` for UI swatches; the iframe can't read app tokens, so
change both together.

## 9. Overlay rules

- **One overlay at a time.** While the card or toolbar is open, the next tap, key or wheel
  stroke only dismisses it ([reader-engine.md §8](reader-engine.md)).
- **Never cover the word or selection.** `placeNearWord`: horizontal text → above the anchor
  (`prefer: 'after'` tries below first), flipping if it doesn't fit; 縦書き → beside the
  column (right, else left), falling back to the horizontal rule when neither side fits.
  Clamped inside the safe area; a near-full-width layer centres with equal gutters. The
  viewport is `viewportSize()` (pinch-zoom aware); safe insets are cached and invalidated on
  resize/orientation change (reading them on the tap path forces a style flush).
  `roomNearWord` gives the room on a side; the card caps its height to it.
- **Place before paint:** the card re-places on anchor change and on its own resize
  (`ResizeObserver`), the toolbar when it opens or `rect` changes; both stay hidden until placed.
- **Display popover** hangs under its Aa trigger on wide layouts even where it covers a
  縦書き page's first lines; its clear scrim lets theme/size changes preview live.
- **Card vs toast:** removing a highlight other than the card's own just-saved word closes
  the card so its Undo toast is visible.

## 10. Extending

- **Sheet:** `<Sheet bind:open={x} title="…">…</Sheet>`; make the owning page `inert` while
  open and keep the sheet a sibling of it.
- **Toast:** `showToast({ message, action?: { label, run }, duration?, onexpire? })`;
  deletions use `showUndo({ noun, restore, onexpire? })` (same-noun deletes coalesce).
- **Icon:** add a 24×24 path to `PATHS` in `Icon.svelte`.
- **Theme:** add a `:root[data-theme='x']` block with every palette token, then
  `ResolvedTheme`, `THEME_OPTIONS`, `PAPER` (settings store), the `paper` map in
  `index.html`, and the theme-specific image rules in `appearanceCSS()`. Changing a light/dark
  `--paper` also means `PAPER` in `scripts/gen-icons.mjs` and regenerating the splash images.
- **Setting:** [development.md §6](development.md).

Gotchas: a transition that sets `transform` (`fly`, `sheetMotion`) overwrites a centring
`transform`: centre with `translate` (phone-landscape sheet), `margin-inline: auto` (toast),
or repeat the centring in the transition (the wide sheet's `sheetMotion`); overriding `--glass-mix`
in a component doesn't change `--glass-bg` (resolved on `:root`); revoke every
`URL.createObjectURL`; `.sheet` and `.toast` carry `will-change: transform` so WebKit doesn't
repaint their shadow blur each frame. Unverified on iOS: see
[CLAUDE.md](../CLAUDE.md#on-device-status).
