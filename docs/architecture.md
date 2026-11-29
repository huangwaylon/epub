# Tsuzuri — System Architecture

The system map: layers, entry point, stores, data flows and a file index. Subsystem depth:
[reader-engine.md](./reader-engine.md), [japanese.md](./japanese.md),
[storage-pwa-ios.md](./storage-pwa-ios.md), [ui-and-design.md](./ui-and-design.md),
[translation.md](./translation.md), [development.md](./development.md).

## 1. Layers

Dependencies point downward; UI may call services directly as well as through stores
(`Reader` → `reader`, `extract`, `lookupClient`; `DictProgress` → `dictdb`). No store or
Svelte imports in `src/services/**`. One exception upward: the `nav` store owns the lazy
reader chunk (`lib/util/lazy`, `lib/reader/Reader.svelte`).

```
UI          src/App.svelte, src/lib/**           Svelte 5 components (+ defineCard.svelte.ts)
  │ read/mutate stores, call services
STORES      src/stores/*.svelte.ts               module-level rune singletons
  │ call services, persist
SERVICES    src/services/**                      framework-agnostic: reader, library, catalog,
  │                                              storage, viewport, jp (+ lookup worker)
VENDORED    src/vendor/foliate-js (MIT), jp/deinflect.ts (GPL-3.0-or-later)
  │
PLATFORM    OPFS (EPUB bytes; IDB fallback) · IndexedDB `tsuzuri` (idb) · jpdict-idb's own
            IndexedDB (JMdict) · Cache API / service worker (app shell, bundled books, kuromoji)
```

## 2. Entry point & routing

1. **`index.html`**: an inline script sets `<html data-theme>` + `theme-color` from the
   `tsuzuri:settings` mirror before first paint ([storage-pwa-ios.md §5](./storage-pwa-ios.md#indexhtml)).
2. **`src/main.ts`** (no top-level `await`, all fire-and-forget before `mount(App)`):
   `initSettings()` (mirror first, IndexedDB hydrates), `initViewport()`,
   `validateRestoredRoute` (a restored reader route falls back to the shelf if the book is
   gone), `requestPersistence()`, `registerSW` (fills `pwa`; update check on foreground, at
   most hourly). DEV without `PWA_DEV=1` unregisters a leftover dev SW. Housekeeping deletes
   the superseded `kuromoji-ipadic` cache and, 4 s in, re-fills the IPADIC cache if the
   dictionary is installed ([japanese.md §7](./japanese.md#7-dictionary-lifecycle-dictdbts-main-thread)).
3. **`src/App.svelte`**: `nav.route.name === 'reader'` renders the lazy `Reader` inside
   `{#key bookId}` behind a `LoadingScreen`; if the chunk fails, or is still pending after
   10 s, a `StateMessage` offers **Try again** (`rememberRouteForReload()` + full reload) and
   **Back to library**. Otherwise `Shelf`. `ToastHost` is always mounted.

**Route persistence.** `nav` keeps the route in memory; sessionStorage `tsuzuri:route` is
written only just before a deliberate reload (SW update, reader-chunk retry).

**Lazy loading.** The shelf's critical path has no foliate:
- `library.ts` imports `view.js` only in `parseMeta`, i.e. for a user-picked file (bundled
  downloads pass catalog metadata).
- `loadReader = lazy(...)` (`lib/util/lazy.ts` memoises but never caches a rejection, so
  the next call retries); warmed ~1.5 s after mount (idle callback) and on `pointerdown` on
  a cover (`warmReader`). `ShelfSettings` loads the same way.
- `Reader` calls `prefetchEngine()` at mount (foliate's `zip.js`, `epub.js`, `paginator.js`);
  its three sheet bodies (`TocSheet`, `ReaderSettings`, `AnnotationsPanel`) load on first open.

## 3. Stores

Each store exports `$state` that components read directly; mutate only through the exported
functions so persistence and side effects run together.

| Store | Holds | Key exports | Persisted in |
|---|---|---|---|
| `settings` | `settings: ReaderSettings`; `appearance.resolved` (`'auto'` resolved, live) | `initSettings`, `updateSettings` | IDB `settings` (source of truth) + localStorage mirror `tsuzuri:settings` |
| `library` | `books`, `progress` (by id), `loading`, `importing`, `error` | `refreshLibrary` (never rejects; generation-guarded; keeps unchanged books' identity so covers aren't re-decoded), `importFiles`, `trashBook`, `markOpened`, `saveProgress` / `loadProgress`, `pending` (non-reactive ids behind an Undo) | IDB `books` / `progress`; bytes in OPFS |
| `catalog` | bundled `entries`, `error`, `jobs` (by id) | `loadCatalog`, `downloadBook`, `downloadAll`, `availableEntries`, `entryStatus`, `flushPendingSupersedes` | memory (downloads land in `library`) |
| `annotations` | `items` (immutable `$state.raw` array for the open book), `bookmarks`; non-reactive maps by id, CFI and headword | `loadAnnotations`, `clearAnnotations`, `highlightAt`, `savedRecord`, `addHighlightRecord`, `removeHighlightRecord`, `restoreAnnotations`, `highlightGroups`, `setHighlightPainter`, `saveAnnotation`, `removeAnnotation` | IDB `annotations` (`byBook`) |
| `dict` | `DictStatus` (`state`, `updating`, `progress`, `warming`, `error?`) + `ready` (installed and not mid-download: the single lookup gate) | mirrored from `jp/dictdb.ts` via `onDictStatus`; `dictPhase()` | jpdict-idb's IndexedDB |
| `nav` | `route`: `{name:'shelf'}` or `{name:'reader', bookId}` | `openReader`, `openShelf`, `rememberRouteForReload`, `validateRestoredRoute`, `loadReader`, `warmReader` | sessionStorage, only across a deliberate reload |
| `pwa` | `needRefresh`, `offlineReady`, `update()` | set by `main.ts` | memory |
| `toast` | `current` (one at a time; a replaced toast's `onexpire` still runs) | `showToast`, `showUndo` (coalesces same-noun deletes into one Undo), `undoFromKeyboard` (Cmd/Ctrl+Z), `actOnToast`, `dismissToast` | memory |

`savedRecord(cfi, headword?)` is the record a tapped word is already saved in: the highlight
at that CFI, one containing it, or a word record with the same headword (one per headword
per book). A highlight with a `headword` is a saved word. Containment uses per-section spans
parsed once per CFI in `setItems` (`cfiSpan` in `services/cfi.ts`), so a tap parses only its own CFI.

The dictionary card's state is not a store: `DefineSession` (`lib/reader/defineCard.svelte.ts`)
is owned by `Reader.svelte` ([reader-engine.md §8](./reader-engine.md#8-tap-routing-keys--the-define-session-readersvelte-definecardsveltets)).

## 4. Data flows

| Flow | Path | Depth |
|---|---|---|
| Import | Shelf `<input type=file>` → `importFiles` (sequential) → `importEpub` (id = SHA-256, dedupe, bytes ‖ metadata, rollback) | [storage-pwa-ios.md §4](./storage-pwa-ios.md#4-library--srcserviceslibraryts-srcstoreslibrarysveltets) |
| Bundled books | `loadCatalog()` → **Included books** → `downloadBook` → `downloadEntry` (fetch) → `importEpub` with catalog metadata + `expectedId` (SHA-256 must equal the catalog id); an older copy is replaced by `supersedeBook` (progress and annotations move over; deferred to the next Shelf mount while that copy is open in the Reader). Online, `loadCatalog` revalidates the precached catalog in the background | [storage-pwa-ios.md §4a](./storage-pwa-ios.md#4a-bundled-books--srcservicescatalogts-srcstorescatalogsveltets) |
| Remove book | `trashBook` → hidden now behind a coalescing Undo toast → `purgeBook` when it expires | [storage-pwa-ios.md §4](./storage-pwa-ios.md#4-library--srcserviceslibraryts-srcstoreslibrarysveltets) |
| Dictionary | `DictProgress` (Settings row or card) → `downloadAndCacheDictionary` (`jp/dictdb`, never warms) → `onDictStatus` → `dict.ready` → `Reader` `$effect` warms the worker | [japanese.md §7](./japanese.md#7-dictionary-lifecycle-dictdbts-main-thread) |
| Open | `openReader(id)` + `markOpened` → `Reader` mount: `prefetchEngine`, `Promise.all([meta, file, progress, annotations])` → `start`: `new ReaderController`, `setHighlights` **before** `open(file, progress?.cfi)`, then TOC + `chapterStarts`. A `writingMode` change re-runs `start` at `lastCFI`; other settings go through `applyAppearance` (which re-applies the layout) | [reader-engine.md §11](./reader-engine.md#11-readersvelte-wiring) |
| Tap / swipe | `trackGestures` (wired by the controller) → swipe turns; tap → `Reader.onTap` (one pipeline) → `session.define` → `extractTextAt` (main) → `lookupOutcome` (worker) → card + word record if `autoSaveable` | [reader-engine.md §7–8](./reader-engine.md#7-gestures--gesturests), [japanese.md](./japanese.md) |
| Highlight / bookmark | selection → `cfiForSelection` → `addHighlight` (paint first, `addHighlightRecord` dedupes on CFI and persists in background). Removals → `onRemoveAnnotation` → coalescing Undo → `restoreAnnotations` (un-saving the open card's own save is silent). Bookmark toggles at the current CFI (`cfiWithinPage`) | [reader-engine.md §9](./reader-engine.md#9-highlights--cfi) |
| Progress | `relocate` (page-start fraction) → `saveProgress` per relocate once the user has turned → next open's CFI; shelf ring reads `progress[id].fraction` | [reader-engine.md §11](./reader-engine.md#11-readersvelte-wiring) |
| App update | SW `onNeedRefresh` → `ToastHost` **Refresh** → `pwa.update()` = `rememberRouteForReload()` + `updateSW(true)`; the reload reopens the book | [storage-pwa-ios.md §5](./storage-pwa-ios.md#registration--updates) |

## 5. File index

### Root & build
| Path | Role |
|---|---|
| `index.html` | App shell, iOS PWA meta, generated splash links, inline first-paint theme script. |
| `vite.config.ts` | Svelte + VitePWA (manifest, Workbox), `base`, kuromoji loader alias, `foliate-` chunk prefix, `__APP_VERSION__`, `__PWA_DEV__`. |
| `vitest.config.ts`, `tsconfig*.json` | Node-env tests; app / node TS projects ([development.md](./development.md)). |
| `.github/workflows/deploy.yml` | Build and deploy to Pages ([deployment.md](./deployment.md)). |
| `scripts/copy-kuromoji-dict.mjs` | `predev` / `prebuild`: stage the trimmed IPADIC into `public/kuromoji/dict/` (gitignored). |
| `scripts/gen-icons.mjs`, `scripts/make-test-epub.mjs` | Icons + splash screens (and their `<link>`s); the test EPUB. |
| `scripts/books/*`, `books/` | Bundled library sources and build → `public/books/` ([translation.md](./translation.md)). |
| `scripts/e2e/*` | puppeteer-core harness and scripted browser checks ([development.md §5](./development.md#5-browser-verification)). |

### App (`src/`)
| Path | Role |
|---|---|
| `main.ts`, `App.svelte` | Entry and two-screen router (§2). |
| `app.css` | Tokens and palettes ([ui-and-design.md](./ui-and-design.md)). |
| `stores/*.svelte.ts` | §3. |
| `lib/library/` | `Shelf`, `BookCover`, `ShelfSettings`. |
| `lib/reader/` | `Reader` (wiring, tap routing), `defineCard.svelte.ts` (`DefineSession`), `DictionaryPopup`, `SelectionToolbar`, `ProgressScrubber`, lazy sheet bodies `TocSheet`, `ReaderSettings`, `AnnotationsPanel`. |
| `lib/components/` | `Sheet`, `Segmented`, `Icon`, `Toast`, `ToastHost`, `LoadingScreen`, `StateMessage`, `DictProgress`. |
| `lib/util/` | `anchoredPosition`, `chromeBand`, `motion.svelte`, `tapVerb`, `themeOptions`, `pitch`, `lazy`. |
| `services/types.ts` | Persisted model, `DEFAULT_SETTINGS`, `HIGHLIGHT_HEX` ([storage-pwa-ios.md §1](./storage-pwa-ios.md#1-data-model--srcservicestypests)). |
| `services/library.ts`, `services/catalog.ts` | Import / list / purge / supersede; bundled catalog + download. |
| `services/reader/` | `controller` (`ReaderController`, `prefetchEngine`), `gestures`, `turns`, `highlights`, `layout`, `styles`, `english`, `types`; `index.ts` is the public surface ([reader-engine.md](./reader-engine.md)). |
| `services/chapters.ts`, `cfi.ts`, `translation.ts` | Scrubber chapter starts; CFI ordering (`nearestFirst`, `cfiWithinPage`, …); English-unit markup helpers ([translation.md](./translation.md)). |
| `services/viewport.ts`, `services/storage/*` | iOS viewport; IndexedDB, EPUB bytes, Storage API ([storage-pwa-ios.md](./storage-pwa-ios.md)). |
| `services/jp/*` | Dictionary, lookup worker, segmentation, extraction, saved-word rules ([japanese.md](./japanese.md)). |
| `vendor/foliate-js/` | `view.js` (`<foliate-view>`, `makeBook`), `paginator.js`, `epub.js`, `epubcfi.js`, `overlayer.js`, `vendor/zip.js`; EPUB only (the MOBI/FB2/CBZ loaders are deleted, patch 14), other unused modules excluded from the precache. Patches 1–15 ([reader-engine.md §1](./reader-engine.md#1-foliate-js-and-the-local-patches)). |
