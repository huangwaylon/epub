# UI & design system

Svelte conventions, design tokens, shared primitives, components and responsive rules.
Target: iPad landscape (Home Screen PWA), iPhone second. Engine-side styling (the EPUB iframe,
reading margins): [reader-engine.md §4–5](reader-engine.md).

## 1. Svelte conventions

- **Stores** are `src/stores/*.svelte.ts` modules exporting a module-level `$state` object plus
  mutator functions (table: [architecture.md §3](architecture.md#3-stores)). Components read
  `store.x` directly. Never reassign the exported binding; mutate in place, and change
  persisted stores only through their mutators.
- **Props** via `$props()`; two-way props via `$bindable()`. Events are callback props
  (`onclose`, `onchange`, …), never `createEventDispatcher`. Content is passed as snippets
  (`children: Snippet`, `{@render children()}`).
- **`$derived`** for computed values, **`$effect`** only for DOM/side effects with cleanup
  (object URLs, listeners, focus).
- **Generics:** `Segmented` is `generics="T extends string | number"`, so options are typed against
  the caller's union (`ThemeName`, `WritingModePref`, …).
- **Scoped styles** in every component; `src/app.css` is the only global stylesheet. Theme
  overrides use `:global([data-theme='dark']) .x`. Style only from tokens (§2).
- `lang="ja"` on every element that renders book/Japanese text; `aria-label` on icon-only
  buttons; `tabular-nums` on changing numbers.
- Every Svelte `transition:`/`in:`/`out:` takes its duration through `dur(ms)` from
  `lib/util/motion.svelte.ts` (JS transitions don't see the reduced-motion media query).
- Destructive actions (remove book, delete highlight/bookmark) act immediately and offer
  **Undo** in a toast; no confirm dialogs.

## 2. Tokens (`src/app.css`)

Base tokens on `:root`:

| Group | Tokens |
| --- | --- |
| Fonts | `--font-ui` (system sans), `--font-serif` (Hiragino Mincho → Noto Serif JP → Yu Mincho → Georgia), `--font-jp-sans` (ゴシック), `--font-latin-serif` (English in the book), `--font-mono`. The reader reads the font tokens into the iframe CSS. No web fonts. |
| Type | `--fs-caption` 12 · `--fs-footnote` 13 · `--fs-body` 15 · `--fs-callout` 17 · `--fs-title` 20 · `--fs-headword` 24 · `--fs-display` clamp(30–36px). Nothing below 12px. |
| Spacing | `--sp-1`…`--sp-8` = 4…32px (4pt steps), `--sp-10` = 40px |
| Radii | `--r-xs` 6 · `--r-sm` 10 · `--r-md` 14 · `--r-lg` 20 · `--r-xl` 28 · `--r-full` 999 |
| Touch | `--tap` 44px, `--control-h` 44px, `--icon-sm` 18px |
| Elevation | `--shadow-1` (raised), `--shadow-2` (floating; deeper in dark), `--shadow-3` (sheets, popup) |
| Glass | `--glass-mix` (72%, dark 68%), `--glass-bg`, `--glass-filter` (blur 24px saturate 1.6), `--glass-shadow` (= `--glass-edge` + `--shadow-2`) |
| Layout | `--bar-h` 52px (reader bars ≥768px), `--toast-lift` (toast bottom offset; raised while the reader's bottom bar shows), `--lh-tight` 1.3 · `--lh-normal` 1.45 |
| Highlight | `--highlight` (= `HIGHLIGHT_HEX`, swatches); per theme `--overlayer-highlight-opacity`/`-blend-mode` (light/sepia .4 multiply, dark .22 normal; read by foliate's overlayer) and `--unit-mark` (the card's translated-unit underline, ≥3:1 on paper and on the yellow) |
| Motion | `--dur-instant` 90ms · `--dur-fast` 140 · `--dur-base` 220 · `--dur-slow` 320; `--ease-out`, `--ease-spring`; `--press-scale` .97. Zeroed (press-scale 1) under `prefers-reduced-motion`. JS mirror: `DUR`. |
| Safe area | `--safe-top/-bottom/-left/-right` = `env(safe-area-inset-*, 0px)` (needs `viewport-fit=cover`) |

Palette tokens, per `:root[data-theme='light'|'sepia'|'dark']` (light is also the bare `:root`
default): `--paper`, `--paper-raised`, `--ink`, `--ink-soft`, `--ink-faint` (≥4.5:1 on paper),
`--line`, `--line-strong`, `--accent` (vermilion), `--accent-soft`, `--on-accent` (dark theme uses
near-black: white on its accent is 2.7:1), `--control-track`, `--control-active`, `--danger`,
`--scrim`, `--glass-edge`, plus `color-scheme`.

**Highlights are one colour:** `HIGHLIGHT_HEX` (`services/types.ts`) everywhere; no colour picker.
The card's open Translation marks its unit with a `--unit-mark` underline (`::highlight(tz-unit)`,
no wash), so it never reads as `::selection` (`--accent-soft`) or a saved highlight.

**Materials** — two, never mixed: **glass** (`.glass`: `--glass-bg` + backdrop blur +
`--glass-shadow`) on the reader's two chrome bars **only** (they hide on every turn;
`backdrop-filter` re-samples each frame); **opaque paper** (`--paper-raised` + `--glass-edge`
hairline + `--shadow-2`/`--shadow-3`) on everything carrying text: card, selection toolbar,
toast, sheets, Display popover, scrubber bubble, the shelf `EN` badge.

**Layer stack** (`--z-*`): ribbon 12 < readout (`.page-pct`) 15 < bars 20 < overlay
(`LoadingScreen`, open-error) 30 < scrim 40 < sheet 41 < toast 45 < popup 50 (card and
selection toolbar: one overlay slot, never together; `dismissOverlay()` closes both). The
"Use horizontal" and catalog toasts may sit under an open card (it closes on any tap). While a
sheet is open the page behind it is `inert`; sheets, card and toolbar are its siblings.

**Theme resolution:** `applyTheme()` (internal to the settings store, run by `initSettings`/`updateSettings`) resolves `'auto'` against
`prefers-color-scheme` (live), sets `<html data-theme>`, publishes `appearance.resolved`, and
writes `--paper` into `<meta name="theme-color">`. An inline script in `index.html` sets
`data-theme` from the `tsuzuri:settings` localStorage mirror before first paint. The reader
re-injects the same vars into the book iframe (`appearanceCSS()` in `services/reader/styles.ts`).

## 3. Base styles & primitives (`src/app.css`)

Base: `box-sizing: border-box`, no tap highlight; `html, body, #app` are
`height: var(--doc-height, 100dvh)` (`--doc-height` is published by `services/viewport.ts` for the
iOS cold-launch under-report; the fixed `.reader` overlay and `LoadingScreen` use `--app-height`),
`overflow: hidden`, `overscroll-behavior: none`. Buttons are reset, non-selectable (no iOS
long-press callout) and `touch-action: manipulation`. `:focus-visible` draws an accent outline.
Under reduced motion all CSS animation/transition durations collapse and loaders become static.

| Class | What |
| --- | --- |
| `.btn` | 44pt capsule text button, accent text. `.btn-primary` = filled accent; `.btn-tinted` = `--accent-soft` fill. Press scales by `--press-scale`; `:disabled` fades. |
| `.icon-btn` | 44pt circular icon button, `--ink-soft`; `.on` = accent; composes with `.btn-primary` and `.glass`. |
| `.glass` | The glass material (reader bars only; above). |
| `.text-btn`, `.meter`, `.hl-swatch` | Inline accent text button; progress track + fill (`DictProgress`, scrubber, shelf); the yellow save glyph (`.filled` when saved). |
| `.spinner` | The spinner; size via `--spinner-size` (24px). `.delayed` fades in after 0.4s. |
| `.progress-indeterminate` | Thin indeterminate bar (`LoadingScreen`, popup "Preparing"). |
| `.skeleton` | Pulsing placeholder block. |
| `.settings-stack` / `-section` / `-h` / `-row` / `-hint` | Shared section layout of both settings sheets. |

Global keyframes: `t-spin`, `t-fade-in`, `t-indeterminate`, `t-pulse`, `t-pop` (small rise + scale-in,
used by `SelectionToolbar` and the scrubber bubble).

## 4. Components

★ = `$bindable`.

| Component | Props | Notes |
| --- | --- | --- |
| `components/Sheet` | `open`★ (false), `title?`, `titleLang?`, `onclose?`, `children`, `variant` ('sheet' \| 'popover'), `anchor?` | `sheet`: bottom sheet on phones, centred card ≥768px (phone landscape: a reading-width bottom sheet), dimming scrim. `popover`: clear scrim; ≥768px a 360px opaque panel under `anchor`, half-height sheet on phones. Closes on scrim, grip, × and Escape. `role="dialog" aria-modal`, Tab trapped; focus moves in and returns to a ring-focused trigger. Motion: `sheetMotion`. |
| `components/Segmented` | `value`★, `options: {value, label?, icon?, count?, lang?, ariaLabel?}[]`, `onchange?`, `label?` | Capsule segmented control, 44pt options, `aria-pressed`, optional count badge. |
| `components/Icon` | `name`, `size` ('sm' 18 \| 'md' 22 \| 'lg' 48 \| px), `stroke` (2), `fill` (false) | 24×24 stroke paths (`Icon.svelte` `PATHS`, incl. `annotations download languages aa`). `fill` solidifies the same path. `aria-hidden`. |
| `components/Toast` | `message`, `actionLabel?`, `onaction?`, `ondismiss?` | Opaque pill, `role="status"`, centred, wraps to 2 lines (the action never wraps); `--toast-lift` clears the reader's bottom bar; fades while scrubbing; top-under-sheet on phones. |
| `components/ToastHost` | — | Mounted by `App`. One toast at a time; `showUndo` coalesces; ⌘/Ctrl-Z runs a toast labelled **Undo**. App toasts win over the PWA prompts. |
| `components/StateMessage`, `components/DictProgress` | icon/title/body/actions; `compact?`, `ondownload?` | Error/empty states (reader open error, shelf); every dictionary download phase (shelf Settings and the card). |
| `components/LoadingScreen` | `title?`, `onback?` | Serif title over an indeterminate bar, fading in after 0.25s; used by `App` (reader chunk loading) and `Reader` (book opening). |
| `library/Shelf` | — | Header (Settings + Import `icon-btn`s), cover grid with progress rings and `NN%`/New/Finished, skeleton cards while importing. A `…` button (always on touch), long-press or right-click → book sheet (Read / Remove with Undo). **Included books** below: bundled entries not in the library, each card one button with the catalog cover, an `EN`/`EN NN%` badge (translation coverage) and a pill: size, **Update** (an older build is in the library), spinner + `NN%`, or **Retry** + message; **Download all · size** in the header. Empty library + bundled books → a compact intro card (covers stay above the fold on a landscape phone). Settings sheet lazy-loads `ShelfSettings`. |
| `library/BookCover` | `book` (`id`, `title`, `author`, `cover?`), `src?` | Cover blob via object URL (revoked on cleanup), or `src` as-is (catalog thumbnail), or a hue-from-id placeholder; 2:3. |
| `library/ShelfSettings` | — | `DictProgress`, theme picker (`THEME_OPTIONS`), About (storage, version, credits). |
| `reader/ReaderSettings` | `hasEnglish` (false) | Display: Theme, Dictionary ("Highlight looked-up words"), Text, Writing direction, then Translation (with `hasEnglish`). Controls call `updateSettings` only; `Reader.svelte`'s effects apply them. |
| `reader/TocSheet` | `toc`, `currentId?`, `currentLabel?`, `onnavigate(href)` | Flattened TOC; current chapter in accent, scrolled into view. |
| `reader/AnnotationsPanel` | `onnavigate(cfi)`, `onremove(a)` | Highlights & Bookmarks tabs with counts; `highlightGroups()` by chapter in reading order; word records as serif headwords. |
| `reader/SelectionToolbar` | `open` (false), `rect`, `vertical`, `canHighlight`, `onHighlight?`, `onCopy?` | Opaque capsule above a selection, beside a 縦書き one, below on touch (iOS's edit menu sits above). |
| `reader/ProgressScrubber` | `fraction` (0), `sectionLabel` (''), `labelAt?(frac)`, `onseek?(frac)`, `rtl` | Bottom-bar progress. Drag arms past 8px touch / 4px mouse and seeks on release; bubble shows the target chapter + %; a tap only flashes the thumb. `role="slider"`, arrow/Home/End keys. |
| `reader/DictionaryPopup` | `session`, `onsave`, `onremove`, `ondownload` | Floating card (`--z-popup`) over a `DefineSession`; one 44pt action strip ([japanese.md §8](japanese.md#8-card-dictionarypopupsvelte)). |

Utilities (`lib/util/`): `placeAnchored` / `placeNearWord` / `wordAnchor` (`anchoredPosition.ts`;
never cover the word, clamp inside the cached safe insets), `inChromeToggleBand` / `isGhostClick`
(`chromeBand.ts`; band 12% of height, 112–160px), `tapVerb` (Tap/Click copy), `THEME_OPTIONS`,
`pitchKind`, `lazy`, `DUR` / `dur` / `sheetMotion` (`motion.svelte.ts`).

## 5. Responsive rules

One breakpoint, `@media (min-width: 768px)`, CSS only (`sheetMotion` checks the same query).

| Surface | < 768px | ≥ 768px |
| --- | --- | --- |
| `Sheet` (`sheet`) | full-width bottom sheet with grip, rises from bottom | centred card `min(480px, 100vw − 96px)`, max-height `min(82dvh, 760px)`, no grip, scale + fade |
| `Sheet` (`popover`, Display) | half-height sheet, clear scrim | 360px opaque popover under the Aa button (phone landscape: full-height side panel) |
| Shelf | covers `minmax(118px, 1fr)`, edge padding `--sp-5` | content max-width 1120px, covers `minmax(168px, 1fr)`, edge padding `--sp-10` |
| Reader bars | floating glass capsules, 48px | `--bar-h`; both capsules `min(760px, …)` wide, centred (needs ≥500px height) |

The reader bars must sit inside the chrome-toggle band so a blank tap there toggles them. Safe
areas: every full-bleed surface pads with `--safe-*`. Reading-area margins are computed in
`services/reader/styles.ts`, not in component CSS.

## 6. Extending

- **Sheet:** `<Sheet bind:open={x} title="…">…</Sheet>`.
- **Toast:** `showToast({ message, action?: { label, run }, onexpire? })`; undoable deletes use
  `showUndo({ noun, restore })` (remove now, restore on Undo).
- **Icon:** add a 24×24 path to `PATHS` in `Icon.svelte`.
- **Theme:** add a `:root[data-theme='x']` block with every palette token; add it to the theme
  options in `ShelfSettings`/`ReaderSettings`, `PAPER` in the settings store, the inline script in
  `index.html`, and `ThemeName` in `services/types.ts`.
- **Setting:** see [development.md](development.md) §6.

Gotchas: centre elements that use Svelte `fly` with the `translate` property, not `transform`;
overriding `--glass-mix` in a component does not change `--glass-bg` (resolved on `:root`); revoke
every `URL.createObjectURL`; nothing glass may carry text.
