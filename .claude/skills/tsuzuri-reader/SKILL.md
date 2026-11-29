---
name: tsuzuri-reader
description: >-
  Use when working on the Tsuzuri EPUB reader / foliate-js integration — anything
  touching src/services/reader/*, src/lib/reader/*, or src/vendor/foliate-js.
  Triggers: changing pagination or the reading-area margins/measure, vertical
  (縦書き) / RTL layout, taps, swipes, or page-turn gestures, text selection, highlights or
  bookmarks (CFI), the dictionary popup positioning, or reader appearance/theme
  injection. Also for "the page doesn't fill", "text is cut off", "highlight won't
  draw", or "the page won't turn on swipe".
---

# Working on the Tsuzuri reader engine

Read [`docs/reader-engine.md`](../../../docs/reader-engine.md) first — the section for the
area you're changing. This is the procedure.

## Mental model
- `ReaderController` (`src/services/reader/controller.ts`) owns the `<foliate-view>` and
  delegates to one helper per concern: `gestures.ts` (swipe/tap/wheel, per-document input),
  `turns.ts` (commit-at-once turns), `highlights.ts` (painting), `english.ts` (translations),
  `styles.ts` (the injected CSS, pure), `layout.ts` (`layoutFor`, pure). Imports go through
  `services/reader` (`index.ts`).
- `src/lib/reader/Reader.svelte` wires it to the UI through `ReaderCallbacks` (doc §3); the
  dictionary card's state is the `DefineSession` (`defineCard.svelte.ts`), chapter lookups are
  `src/services/chapters.ts`.
- Content renders in a sandboxed iframe inside a **closed** shadow DOM; the only handle is
  the `load` event's `doc` (DEV: `window.__tsuzuri`).
- The page is styled by paginator **attributes** (`applyLayout`, doc §5) and an **injected
  stylesheet** (`appearanceCSS` via `renderer.setStyles`, doc §4).

## Rules
- **Vendor code** (`src/vendor/foliate-js/**`) is third-party. Eleven `TSUZURI PATCH`es exist
  (doc §1), one guard per site; a new one must be minimal, marked, and added to that table. Never set
  `animated` or restore foliate's touch turn — swipes and the horizontal push are ours.
- **Taps are the hot path.** Never add latency or a guard that can swallow a tap. Keep the
  `isPrimary` guards, `shouldIgnoreUp`'s inside-the-selection rule and swipe-on-move
  (doc §7). Keep the one `onTap` pipeline: open overlay → dismiss; glyph → define (even in
  the edge band); `highlightAt` → that highlight's card; blank band → toggle chrome; else hide
  chrome (a mouse margin click with the bars hidden turns) (doc §8). No foliate `show-annotation` listener.
- **Tap geometry** (`extractTextAt`/`resolveGlyph`) belongs to the tsuzuri-japanese skill;
  don't trust caret offsets and never `range.toString()` a word (ruby splices in).
- **Highlights**: every create/remove goes through `addHighlight` / `removeHighlight` in
  `Reader.svelte` (paint first, record deduped on CFI, persisted in the background).
  Seed with `setHighlights` **before** `open()`; sections draw on `create-overlay`,
  chunked and nearest-first (doc §9). Colour is `HIGHLIGHT_HEX` only; a lookup is the
  neutral `tsz-lookup` tint (`markLookup`), never yellow.
- **Layout** comes from settings and `screenMin` (`layoutFor`), never the viewport; write
  only changed attributes, `max-inline-size` last (doc §5a). A writing-mode change rebuilds
  the controller (`Reader.svelte`'s effect).
- Content-document listeners go through `attachDocument` (one AbortController per
  document); host ones use `#ac`. `destroy()` is idempotent and silences callbacks.
- **English** (`.tsuzuri-en`, [translation.md](../../../docs/translation.md)) is invisible to
  CFIs (patch 5) and to extraction. It enters the page only via show-all (`applyAppearance`,
  re-anchored by `keepPage`); the card reads one unit's English as text (doc §4a, §11).
  Detection is the package meta at open (no spine scan).
- Services stay framework-free: no Svelte imports under `src/services/reader/` (the one
  existing exception elsewhere is `jp/dictdb.ts` → `stores/dict.svelte`).

## Common tasks
| Task | Where |
| --- | --- |
| Add a reader setting | `types.ts` → `ReaderSettings.svelte` (`updateSettings`) → a `Reader.svelte` effect → `appearanceCSS` / `layoutFor` ([development.md §6](../../../docs/development.md#6-adding-a-reader-setting)) |
| Margins / measure / spread | `layoutFor` in `layout.ts` (doc §5a) |
| RTL spread order, calibre `vrtl` books | `#applyPageProgression`, `#applyIntendedWritingMode` (doc §5b–c) |
| Swipe / tap thresholds | constants + `trackGestures` in `gestures.ts` (doc §7) |
| Page-turn animation, end bounce | `PageTurner` in `turns.ts` (doc §6) |
| Highlight or bookmark behaviour | doc §9, §11; `cfi.ts` helpers are unit-tested |
| Card / toolbar placement | `placeNearWord` / `placeAnchored` in `src/lib/util/anchoredPosition.ts` (doc §11) |
| Keyboard | `onKey` in `Reader.svelte` (doc §8) |
| Dictionary card behaviour | `DefineSession` in `defineCard.svelte.ts` (doc §8, §11) |

## Verify
1. `npm run check` and `npm test`.
2. The **tsuzuri-verify** skill (`scripts/e2e/lib.mjs` or chrome-devtools; iPad 1210×834,
   iPhone 393×852, desktop).
3. Anything iOS-specific (viewport, column fill, caret seeds) is unverified until tested on
   a device; say so.
