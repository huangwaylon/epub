# CLAUDE.md — Tsuzuri (綴)

A **paginated EPUB reader for Japanese books**, built as an **installable iOS PWA**
(Safari → Add to Home Screen, iOS 26+, iPhone + iPad, primarily **iPad landscape**).
Offline, paginated like Apple Books, vertical 縦書き support, **10ten-style
tap-to-define**, highlights and bookmarks. Fully client-side; deployed to GitHub Pages at
https://huangwaylon.github.io/epub/ ([docs/deployment.md](docs/deployment.md)).

> This file is the orientation map. Depth lives in [`docs/`](docs/); task procedures live
> in [`.claude/skills/`](.claude/skills/). Read the subsystem doc before changing it.

## Interaction model (the product contract)
- **Swipe or flick** (horizontal) turns the page, direction-correct in every writing mode. It
  **commits at once**; an interruptible settle-in brings it from the finger's side; a turn
  asked for mid-turn is the one pending turn (latest wins). First/last page bounces.
- **Mouse/keys:** one wheel stroke = one turn; a click defines, a **drag selects**, a margin
  click (bars hidden) turns, a double-click keeps the card. ←/→ ↑/↓ PgUp/PgDn Space turn;
  **Esc** dismisses the card/selection, else toggles the bars; Tab focuses an open card.
- **Tap on a Japanese word** defines it and tints it (neutral `tsz-lookup` CSS highlight, not
  over yellow). With **Highlight looked-up words** (Display, default on) it is also saved
  yellow as a **word record**, one per headword per book (a repeat shows **Saved · Remove**,
  or **Saved elsewhere · Remove** when the record is at another spot). Never auto-saved: headings, TOC/link text, words inside a highlight, or
  what `autoSaveable` (`jp/vocab.ts`) rejects (the card offers **Save word**). Removing this
  tap's own save is silent; other removals close the card, undoable. Works in the bar bands.
- **While a definition card or the selection toolbar is open, the first tap, turn key or
  wheel stroke only dismisses it** — even a tap on another word. Card keys: `t` toggles its
  Translation, `e` closes it and toggles show-all, Cmd/Ctrl-C copies, Cmd/Ctrl-Z undoes.
- **Blank tap** in the top/bottom edge band (12% of height, 112–160px) toggles the bars;
  elsewhere it hides them. A touch tap never turns the page, and never clicks a bar button
  that just appeared under the finger (`isGhostClick`).
- A tap on a highlighted glyph defines that word; in a passage the card offers **Remove
  highlight** (even with no match). A highlight hit off-glyph opens its card (no furigana).
- **English** (bundled books, `.tsuzuri-en` after each unit): **Show / Hide all** from the
  top-bar button, `e`, or Display → Translation (persisted `showEnglish`). With it off, a
  word's card has a **Translation** disclosure: that unit's English inside the card (horizontal
  in 縦書き too; no reflow; `t` toggles; stays open for the same unit; opens by itself without
  the dictionary) while its Japanese gets an accent wash (`tz-unit`). A tap on English is
  blank. A one-time toast offers horizontal text when show-all English runs sideways.
- Bottom progress bar is **drag-to-scrub** (previews the target chapter).
- Highlights are always yellow. **Highlights & Bookmarks** groups by chapter in reading order
  (opens on Bookmarks when there are no highlights); deleting a book/highlight/bookmark is
  undoable from a toast (or ⌘/Ctrl-Z). **Display** is a popover under Aa at ≥768px wide (a
  full-height side panel in phone landscape), a half-height sheet in phone portrait.

## Stack
Svelte 5 (runes) · TypeScript · Vite + `vite-plugin-pwa`. Rendering: **foliate-js** (vendored,
MIT). Dictionary: `@birchill/jpdict-idb` + `@birchill/normal-jp` + a **vendored GPL-3.0** 10ten
deinflector. Segmentation: **kuromoji** (`@sglkc/kuromoji`, IPADIC). Storage: **OPFS** (EPUB
bytes, IndexedDB fallback) + **IndexedDB** via `idb`. Those four are the only runtime deps.

## Architecture (downward deps)
```
UI (src/lib/**, Svelte) → stores (src/stores/*.svelte.ts) → services (src/services/**,
framework-agnostic) → vendored engines (src/vendor/foliate-js)
```
UI may call services directly; services never import stores or Svelte. One upward import: the
`nav` store owns the lazy Reader chunk (`loadReader`).
- **Entry:** `src/main.ts` mounts immediately (no IndexedDB await). An inline script in
  `index.html` sets `data-theme` from a localStorage mirror (`tsuzuri:settings`) before
  first paint; `initSettings` then hydrates from IDB (source of truth). SW update check on
  foreground (≤ hourly).
- **Routing:** `App.svelte` switches Shelf ↔ Reader via the `nav` store; the route goes to
  sessionStorage only right before a deliberate reload (SW update, "Try again").
- **Lazy loading:** the Shelf never loads foliate (`library.ts` imports `view.js` on demand).
  The Reader chunk loads via retryable `loadReader()` (warmed when idle and on cover press);
  `prefetchEngine()` fetches foliate's zip/epub/paginator chunks at mount.
- **Reader core:** one `ReaderController` (`src/services/reader/controller.ts`) owns
  `<foliate-view>`, with single-purpose helpers beside it (`gestures`, `turns`, `highlights`,
  `english`, `styles`, `layout`); `src/lib/reader/Reader.svelte` wires it to the UI and owns
  the **single tap pipeline** (open overlay → dismiss; glyph → define; `controller.highlightAt`
  → that record; else chrome). The card's state is a `DefineSession`
  (`defineCard.svelte.ts`). Full map: [architecture.md](docs/architecture.md).

## Where things are
| Area | Code | Doc |
|---|---|---|
| System map, data flows, stores | `src/stores`, `src/main.ts`, `src/App.svelte` | [architecture.md](docs/architecture.md) |
| Reader / foliate / pagination / taps / highlights | `src/services/reader/*`, `src/services/cfi.ts`, `src/lib/reader/*`, `src/lib/util/{chromeBand,anchoredPosition}.ts`, `src/vendor/foliate-js` | [reader-engine.md](docs/reader-engine.md) |
| Dictionary, deinflection, lookup, word extraction | `src/services/jp/*` | [japanese.md](docs/japanese.md) |
| Storage, data model, PWA, iOS viewport | `src/services/storage/*`, `src/services/viewport.ts`, `vite.config.ts`, `index.html` | [storage-pwa-ios.md](docs/storage-pwa-ios.md) |
| Bundled books (catalog, download, Included books UI) | `src/services/catalog.ts`, `src/stores/catalog.svelte.ts`, `public/books/`, `scripts/books/*` | [storage-pwa-ios.md §4a](docs/storage-pwa-ios.md), [translation.md](docs/translation.md) |
| Design tokens, components, responsive/iPad | `src/app.css`, `src/lib/components/*` | [ui-and-design.md](docs/ui-and-design.md) |
| Deployment / CI / base path | `.github/workflows/deploy.yml`, `vite.config.ts` | [deployment.md](docs/deployment.md) |
| Setup, scripts, verification recipes | `package.json`, `scripts/*` | [development.md](docs/development.md) |

## Run & verify
```sh
npm install
npm run dev      # Vite, exposed on the LAN; no service worker unless PWA_DEV=1
npm run check    # svelte-check + tsc (run after edits)
npm test         # vitest
npm run build    # production build → dist/ (base /epub/)
```
- **Test book:** `node scripts/make-test-epub.mjs` → `test-books/tsuki-to-neko.epub`
  (vertical JP, ruby, conjugated verbs, multi-page). Generators need `sharp`:
  `npm --prefix scripts install` once (local-only, not in CI).
- **Browser check:** the **tsuzuri-verify** skill; the one harness is `scripts/e2e/lib.mjs`
  (puppeteer-core + system Chrome, touch presets `ipad` 1210×834, `iphone` 393×852, …;
  `english.mjs`, `shelf.mjs`, `perf.mjs`). Verify the interaction model above. Console: only
  foliate's iframe `allow-scripts and allow-same-origin` warning. DEV `window.__tsuzuri`
  exposes the content doc for scripted taps ([development.md](docs/development.md)).

## Conventions
- Svelte 5 runes. Stores are `*.svelte.ts` modules exporting module-level `$state`; mutate
  via exported functions (e.g. `updateSettings`). No Svelte imports in `src/services/**`.
- Scoped component styles on the tokens in `src/app.css`; theme is CSS custom properties on
  `<html data-theme>`, re-injected into the content iframe.
- `lang="ja"` on Japanese text; `aria-label` on icon-only buttons; ≥44pt touch targets;
  pad with `env(safe-area-inset-*)`.
- Match surrounding style; run `npm run check` and `npm test` after changes.

## Critical constraints (read before editing)
- **GPL-3.0:** vendored `deinflect.ts` makes the app GPL-3.0-or-later
  (`src/services/jp/LICENSE-10ten`).
- **Lookup runs in a Web Worker** (`lookup.worker.ts` ↔ `lookupClient.ts`); only DOM work
  (`extractTextAt`/`rangeForSpan`) is on the main thread. Worker: warmed once `dict.ready`
  (the single lookup gate), re-created on resume if `pingLookup()` fails, shed after 60 s
  backgrounded, disposed on exit. A tap waits ≤1.2 s for an in-flight kuromoji build; only
  ready-derived hits are cached, never mid-download. `lookupOutcome` is hit/miss/unavailable.
- **kuromoji dict:** 11 trimmed `*.dat.gz` (~11 MB, ≈33 MB resident) staged to
  `public/kuromoji/dict/` (gitignored; `tid_pos` dropped, boundaries from the lattice, pinned
  by `segment.golden.test.ts`). `kuromojiLoader.cjs` (aliased in `vite.config.ts`) inflates
  with `DecompressionStream`. SW cache `kuromoji-ipadic-v2` has **no expiration** (a partial
  shard set builds no trie). Depth: [japanese.md](docs/japanese.md).
- **Lookup ranking** is pinned by `lookup.golden.json`: deinflections must match the entry's
  word type (10ten `entryMatchesType`); a parse overrunning the token yields (したように → する).
- **Tap accuracy is geometry, not the caret.** Caret APIs return a *boundary*; `extract.ts`
  uses them only as a seed and picks the glyph whose measured box contains the point
  (`resolveGlyph`); furigana taps go to the ruby base. Never `range.toString()` ruby (決けっ心).
- **Taps are a hot path** — never add latency or a guard that can swallow one.
  `TAP_MAX_MS` 700; non-primary pointers ignored; `shouldIgnoreUp` bails only inside the
  live selection; `touch-action: manipulation` on `.reader` and the content body (a stray
  double-tap zoom kills taps and swipes). Swipes use `screenX/Y` (the iframe moves on a turn);
  a touch swipe is decided on move at 45px — except one leaving the section, which commits on
  lift and is cancelled if the finger pulls back. A mouse never swipes. One tap pipeline: no
  foliate `show-annotation` click races the tap.
- **Vendored foliate-js:** edit only as a documented `TSUZURI PATCH (n)`, one guard per site
  (table: [reader-engine.md §1](docs/reader-engine.md)): (1) PDF branch removed (unmarked);
  (2) own touch turn disabled; (3) `#turnPage` crosses sections without the blank sentinel
  page or a wait; (4) body-less document guards; (5) `epubcfi.js` ignores `.tsuzuri-en`;
  (6) teardown/lifecycle safety; (7) image size; (8) container-query columns; (9) relocate
  fraction = page start; (10) chunked `Overlayer.redraw`; (11) text-node-rect highlights that
  skip English (plus inline gaiji images); (12) a failed section load keeps the current
  section; (13) `epub.js` puts a script-blocking, network-blocking CSP `<meta>` in every
  content doc and strips scripts/handlers from SVG spine docs, routing every
  document-capable media type (`;charset`, any XML) through that path and serving any other
  document-like blob as text/plain (book scripts would run with the app's origin and
  storage). `animated` stays **off**; turns are animated by the app. Content is in a
  **closed-shadow iframe**, reachable only via foliate's `load` event `doc` (or `__tsuzuri`).
- **Layout comes from settings, not the viewport:** `layoutFor` (`reader/layout.ts`) —
  margin from the short screen side, 2-up in landscape, 縦書き columns capped on one centred
  page, image-only pages horizontal. No resize handling (foliate's grid and ResizeObserver
  handle rotation); `applyLayout` writes only changed attributes. A writing-mode change
  rebuilds the controller in place (`bookDir` mirrored to `book.dir`). calibre's
  `class="vrtl"` is the only metadata marker that forces 縦書き (`#applyIntendedWritingMode`).
- **English:** `hasEnglish` from the `tsuzuri:translation` meta (package at open, or a loaded
  section; no spine scan). Show / hide all re-anchors on the character sampled at the centre (`keepPage`); a card
  reads its unit's English as text (no page change). Extraction and CFIs ignore English;
  selections clamp out of it; highlights skip it (patch 11). Contract: [translation.md](docs/translation.md).
- **iOS viewport:** a cold Home Screen launch reports a layout viewport short by the
  status-bar inset (852 → 793 on iPhone) until a rotation, and WebKit paints nothing below
  the document box. `viewport.ts` publishes the **screen** height when standalone and full
  screen (full width, `innerHeight` ≤80px short) as `--doc-height` (html/body/#app) and
  `--app-height` (fixed `.reader`, loading screens); there both depend only on screen + window
  size, so they can't feed back into layout (elsewhere `--app-height` is the visual viewport).
  Relies on `black-translucent` + `viewport-fit=cover`.
- **Highlight volume is a perf constraint:** `drawSections` paints 24 per task nearest-first,
  seeded before `open()`; the `annotations` store is an immutable `$state.raw` array with maps;
  all create/remove goes through `addHighlight`/`removeHighlight` in `Reader.svelte` (paint
  first, persist in background, dedupe on CFI).
- **iOS storage/import:** EPUB import is `<input type="file">` only (encrypted/DRM EPUBs rejected); OPFS with IndexedDB
  fallback; installed PWAs are exempt from 7-day eviction. Progress lives in IDB only,
  written per relocate after the first user move. A deleted book is hidden at once and
  hard-deleted when its Undo toast expires (a pending delete still counts as held). Bundled
  books download only on request: SHA-256 must equal the catalog `id` (= library id) →
  `importEpub` with catalog metadata (no foliate on the shelf); never auto-import; a newer
  build shows **Update** and carries progress/annotations over (`reconcileSupersedes`, never
  for the copy open in the Reader). The SW precaches the catalog + covers; the EPUBs bypass it.

## On-device status
Verified on real iPad (iOS 26.5): import, pagination + 縦書き + furigana, swipe turns,
edge-band chrome, tap-to-define, highlights, bookmarks, position persistence.
**Not yet verified on iOS** (Chrome-only): geometric glyph resolution, the lean kuromoji
worker (`DecompressionStream`, memory), swipe-on-move and the held section-crossing swipe,
the WAAPI settle-in, `screenX` inside the closed-shadow iframe, wheel/trackpad turns, the
cold-launch viewport fix, dark splash screens, glass/backdrop-filter cost, highlight blend
cost, the `tz-unit` wash in vertical-rl, the writing-mode rebuild in place,
settings-derived vertical layout, and Home Screen storage durability.

## Skills (`.claude/skills/`)
- **tsuzuri-reader** — reader / foliate integration (pagination, vertical text, taps,
  selection, highlights/CFI, margins).
- **tsuzuri-japanese** — dictionary / deinflection / lookup / word extraction.
- **tsuzuri-verify** — run and visually verify the app (chrome-devtools; on-device).
