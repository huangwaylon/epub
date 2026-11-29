# Storage, Data Model, PWA & iOS Constraints

How Tsuzuri persists data, ships as an installable PWA, and works around iOS. Deployment and
the `/epub/` base: [deployment.md](./deployment.md). JMdict and the IPADIC cache:
[japanese.md](./japanese.md) ("Dictionary lifecycle").

| Data | Where | Code |
|---|---|---|
| Books, progress, annotations, settings | IndexedDB `tsuzuri` (via `idb`) | `src/services/storage/db.ts` |
| EPUB bytes (imported and bundled) | OPFS `books/<id>.epub`, IndexedDB `bookBlobs` fallback | `src/services/storage/blobs.ts` |
| JMdict | jpdict-idb's own IndexedDB | `src/services/jp/dictdb.ts` |
| kuromoji IPADIC shards | Cache API `kuromoji-ipadic-v2` (service worker) | `vite.config.ts`, `src/services/jp/ipadic.ts` |

Web Storage holds hints only, never a source of truth: localStorage `tsuzuri:settings`
(settings mirror for the first-paint theme), localStorage `tsuzuri:hinted` (first-open gesture
hint, `Reader.svelte`), sessionStorage `tsuzuri:route` (route across one deliberate reload, §5).

## 1. Data model — `src/services/types.ts`

| Type (store) | Fields |
|---|---|
| `BookMeta` (`books`) | `id` (SHA-256 hex of the bytes; OPFS file stem and dedupe key), `title` (falls back to the file name), `author` (multiple joined with `、`), `language`, `dir: 'ltr' \| 'rtl'` (page progression), `cover?: Blob` (320px-wide WebP thumbnail, §4), `slug?` (bundled books: the catalog slug, stable across rebuilds), `fileName`, `fileSize`, `addedAt`, `lastOpenedAt` (shelf sort, descending; bumped on import and by `touchBook`/`markOpened` on a cover tap) |
| `ReadingProgress` (`progress`) | `bookId`, `cfi`, `fraction` (0..1 at the page **start**, TSUZURI PATCH 9; shelf ring), `label?` (TOC section), `updatedAt`. One put per `relocate` once the user has moved (a debounced write is lost to a reload) |
| `Annotation` (`annotations`) | `id` (`crypto.randomUUID()`), `bookId`, `kind: 'highlight' \| 'bookmark'`, `cfi`, `text` (≤240 chars for highlights), `headword?`, `sectionLabel?`, `createdAt` |
| `ReaderSettings` (`settings`, key `'reader'`) | `DEFAULT_SETTINGS` below |

A highlight **with** a `headword` (dictionary form, e.g. 食べる for 食べた) is a saved *word*
from a dictionary card; **without** one it is a *passage* (drag-selected text). See
[japanese.md](./japanese.md) ("Saved words"). `HIGHLIGHT_HEX = '#ffd54a'` is the only
highlight colour; annotations have no colour field.

| `DEFAULT_SETTINGS` | Default | |
|---|---|---|
| `theme` | `'auto'` | follows `prefers-color-scheme` (light ↔ dark); or `light`/`sepia`/`dark` |
| `fontScale` | `1` | 1 = 100% |
| `lineHeight` | `1.9` | |
| `marginScale` | `1` | multiplies the base page margin |
| `fontFamily` | `'serif'` | or `'sans'` |
| `writingMode` | `'auto'` | override of the EPUB's mode |
| `highlightLookups` | `true` | tap-to-define auto-saves the word; off, the card offers **Save word** |
| `showEnglish` | `true` | show every unit's English in translated books ([translation.md](./translation.md)) |
| `sidewaysHintShown` | `false` | the one-time "English runs sideways" hint was shown |

**Settings store** (`src/stores/settings.svelte.ts`): `initSettings()` seeds from the
localStorage mirror and applies the theme synchronously, then hydrates from IndexedDB; keys
changed before hydration win. `known()` keeps only keys in `DEFAULT_SETTINGS` and missing ones
are backfilled, so a new field needs no migration; a renamed key goes in `RENAMED`
(`showTranslations` → `showEnglish`). Mutate only via `updateSettings`.

## 2. IndexedDB — `src/services/storage/db.ts`

`openDB('tsuzuri', 1)`. `upgrade` creates everything in an `if (oldVersion < 1)` step; a new
version adds its own `if (oldVersion < N)` step and extends the `TsuzuriDB` schema interface.

| Store | Key | Index | Value |
|---|---|---|---|
| `books` | `id` | — | `BookMeta` |
| `progress` | `bookId` | — | `ReadingProgress` |
| `annotations` | `id` | `byBook` → `bookId` | `Annotation` |
| `settings` | out-of-line, always `'reader'` | — | `ReaderSettings` |
| `bookBlobs` | `id` | — | `{ id, blob }` (OPFS fallback) |

**Connection lifecycle.** `db()` memoises the open promise and drops it on `terminated` (iOS
WebKit severs connections after long backgrounding), on `blocking` (it also closes, so a newer
build's upgrade can proceed), and on a failed open. The next call reopens.

`purgeBookRows(id)` deletes the book's annotations, progress and (last) its `books` row in one
transaction; the caller deletes the bytes first. `moveBookData(from, to)` re-homes progress and
annotations to a new id (bundled-book update, §4a).

## 3. EPUB bytes — `src/services/storage/blobs.ts`

- `opfsSupported()` requires `navigator.storage.getDirectory` and
  `FileSystemFileHandle.prototype.createWritable` (main-thread writes). `getBooksDir()` returns
  `null` when unsupported or refused (private-mode `SecurityError`).
- `putBook` writes to OPFS. On a failed write it aborts the writable (it locks the entry),
  removes the partial file and falls back to `bookBlobs`, except on `QuotaExceededError`, which
  is rethrown (IndexedDB shares the origin quota).
- `getBookFile(id)` reads OPFS; a missing or empty file falls through to `bookBlobs`. The result
  is wrapped as `File('<id>.epub', 'application/epub+zip')` for foliate's type sniffing; `null`
  means the bytes are gone. `hasBook(id)` = `getBookFile(id) !== null`.
- `deleteBook(id)` removes the OPFS file (`NotFoundError` is fine, anything else throws so a
  purge fails visibly) and then the `bookBlobs` row.

## 4. Library — `src/services/library.ts`, `src/stores/library.svelte.ts`

`importEpub(file, { expectedId?, meta? })` → `{ book, existed, restored }` (`restored`: an existing row whose missing bytes were put back):
1. `id = sha256Hex(await file.arrayBuffer())`, the buffer unbound so peak heap stays near 1×
   the file (large EPUBs can OOM an iPad tab). A hash other than `expectedId` throws
   `ChecksumError` before anything is stored.
2. A pending delete of `id` is cancelled (an in-flight purge is awaited). **Dedupe:** an
   existing row gets its bytes restored if `!hasBook(id)` and `lastOpenedAt` bumped; this is
   how a book with evicted bytes is repaired.
3. `Promise.allSettled([putBook(id, file), meta ?? parseMeta(file)])`, settled so a rollback
   never races the write. With `meta` foliate isn't loaded. `parseMeta` imports foliate's
   `makeBook` dynamically and throws `ImportError('not-epub')` for an unreadable file or
   `ImportError('empty')` with no linear spine item, or `ImportError('drm')` when
   `META-INF/encryption.xml` encrypts a content document (font obfuscation still imports); bad metadata falls back to the file-name
   title and no cover. `flattenLangMap` prefers `ja`, then `ja_JP`, then the first value. The
   cover is downscaled to a 320px-wide WebP via `OffscreenCanvas`, keeping the original if
   that fails or is larger.
4. `putBookMeta`. If step 3 or 4 throws, `deleteBook(id)` rolls back the bytes.

`importFiles` imports sequentially and reports the whole selection in **one toast** (a
standalone iOS PWA has no visible console): unopenable files, skipped non-EPUBs (three names,
then "+N more"), or "Already in your library". `friendlyOpenError` maps import/open errors to
`{ title, body }` for the reader's error screen. `refreshLibrary()` never rejects: unreadable
storage (Private Browsing, Lockdown Mode) sets `library.error` and the shelf offers **Try
again**. It keeps unchanged `BookMeta` objects so covers aren't re-decoded.

**Deleting.** `trashBook(id)` hides the book (`pendingDelete`) behind an Undo toast; Undo or a
re-import keeps it, expiry runs `purgeBook` (bytes first, rows last). A reload or kill inside
the window keeps the book: there is deliberately no `pagehide` flush, since an unload could cut
the purge between bytes and rows. Highlights and bookmarks are deleted at once
(`onRemoveAnnotation` in `Reader.svelte`); Undo calls `restoreAnnotations`, which skips
records already present (by id, or CFI for highlights) and repaints the open book's. The toast
store (`src/stores/toast.svelte.ts`) shows one toast, 5 s for Undo; same-noun deletes coalesce
("2 highlights deleted"), and a replaced toast's `onexpire` still runs, so a deferred book
delete is committed, never lost. A plain (action-less) toast never cuts a live Undo short: it
waits in a one-slot queue (latest wins) and shows when the Undo settles; another Undo or an
action toast still replaces (and commits) it.

## 4a. Bundled books — `src/services/catalog.ts`, `src/stores/catalog.svelte.ts`

`public/books/` (built by `npm run books:build`, [translation.md](./translation.md)) holds
`<slug>.epub`, a 320px `<slug>.webp` cover and `catalog.json`:
`[{slug, id, title, author, language, dir, file, size, cover, translation?: {lang, coverage}}]`.
`id` is the EPUB's SHA-256, i.e. its library id. Malformed entries are dropped.

- **Status:** an entry in the library (or pending delete) is downloaded and not offered; for
  the rest, `entryStatus` is the store's job (`downloading` 0–1, or `error`); else `update` if
  the library holds an older build of the same slug (`bookSlug`: `BookMeta.slug`, else a
  `<slug>.epub` file name); else `available`. Downloading a pending-delete book (Download all,
  a stale tap) is a no-op: the delete stands. Nothing is auto-imported.
- **Download** (`downloadEntry`): fetch with `cache: 'no-cache'` (Pages serves `max-age=600`,
  and a cached older build fails the checksum), stream progress against Content-Length (ignored
  when content-encoded; falls back to `size`), fetch the cover best-effort (precached), then
  `importEpub(file, { expectedId: id, meta })`.
- **Stale app catalog:** on a `ChecksumError` only, the store refetches `catalog.json`
  bypassing the precache and HTTP cache (`fetchCatalog({ fresh: true })`) and retries once
  against the live entry for that slug.
- **Update:** an older build of the same slug is replaced via `supersedeBook` (`moveBookData`
  + immediate purge), carrying progress and annotations over (the rebuild keeps the Japanese
  DOM and CFIs skip the English, TSUZURI PATCH 5). `reconcileSupersedes()` does this for every
  downloaded entry, after each download and on Shelf mount (once the library and catalog have
  loaded), skipping the copy open in the Reader. It is derived from storage, so a skipped,
  failed or interrupted supersede is simply redone next time; calls are queued.
- **Errors** (`downloadErrorMessage`): `NetworkError` or offline → "You're offline…",
  `ChecksumError` → "corrupted", `QuotaExceededError` → "Not enough storage", else a generic
  retry; shown on the card and in a toast. **Download all** runs sequentially (one EPUB in
  memory, last entry first so the newest-first shelf ends in catalog order) with one summary
  toast.
- The first download calls `requestPersistence()` (also called at startup).

## 5. PWA — `vite.config.ts`, `index.html`, `src/main.ts`

### VitePWA / Workbox
| Option | Value |
|---|---|
| `registerType` | `'prompt'`: an update waits for the user (no `skipWaiting` mid-read) |
| `includeManifestIcons` | `false` (the OS fetches manifest icons at install) |
| `manifest` | "Tsuzuri — Japanese Reader" / "Tsuzuri", `standalone`, `orientation: 'any'`, colours `#f6f3ec`, `start_url`/`scope` = `base`; `icon-192`, `icon-512`, `maskable-512` |
| `clientsClaim` | `true`, so the first-visit page is controlled and the IPADIC fetched in that session is runtime-cached |
| `globPatterns` | `**/*.{js,css,html}`, `favicon.svg`, `icons/apple-touch-icon-180.png`, `books/catalog.json`, `books/*.webp` (the shelf lists bundled books offline; EPUBs and splash screens are not precached) |
| `globIgnores` | `**/kuromoji/**`, `assets/foliate-{tts,search}-*.js` (unreachable: no read-aloud or search UI; prefix set by `chunkFileNames`) |
| `navigateFallback` | `` `${base}index.html` `` |
| `cleanupOutdatedCaches` | `true` (precaches only) |
| `runtimeCaching` | `/\/kuromoji\/dict\/.*\.dat\.gz$/` → `CacheFirst`, `kuromoji-ipadic-v2` (= `IPADIC_CACHE`), `statuses: [200]` (same-origin, never opaque), **no `expiration`** (a partial shard set builds no trie). Bundled EPUBs match no route, so they bypass the SW: never cached (the bytes go to OPFS; a Cache API copy would double storage) |
| `devOptions` | enabled only with `PWA_DEV=1` (`type: 'module'`) |

`define` exposes `__APP_VERSION__` ([deployment.md](./deployment.md#1-workflow-deployyml)) and
`__PWA_DEV__`. Plain `npm run dev` has no service worker, and `main.ts` unregisters any left by
an earlier `PWA_DEV=1` session so stale HTML never shadows edits. `main.ts` also deletes the
superseded `kuromoji-ipadic` runtime cache and, 4 s after launch when online with the
dictionary installed, calls `cacheIpadic()` to re-fill missing shards.

### Registration & updates
`onNeedRefresh` sets `pwa.needRefresh` and `pwa.update = () => (rememberRouteForReload(),
updateSW(true))`; `onOfflineReady` sets `pwa.offlineReady`. `onRegisteredSW` calls
`registration.update()` on `visibilitychange → visible` while online, at most hourly: an
installed PWA is resumed far more often than navigated. `ToastHost` shows "A new version is
ready." + **Refresh**, or "Ready to read offline." (4 s); app toasts take precedence.

**Route across a reload** (`src/stores/nav.svelte.ts`): `rememberRouteForReload()` writes
`tsuzuri:route` only right before a deliberate reload (SW update, the reader-chunk **Try
again** in `App.svelte`); `takeSavedRoute()` consumes it once. Saving on every navigation would
make WebKit's reload after a memory kill reopen the crashing book. `validateRestoredRoute`
falls back to the shelf if the book no longer exists.

### `index.html`
- `viewport`: `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no,
  viewport-fit=cover`; chrome pads with `env(safe-area-inset-*)`.
- `apple-mobile-web-app-capable`, `mobile-web-app-capable`,
  `apple-mobile-web-app-status-bar-style: black-translucent` (content runs under the status
  bar; §6 depends on it), `apple-mobile-web-app-title`, `apple-touch-icon` (180px).
- **Launch screens:** 80 `apple-touch-startup-image` links (9 iPad sizes @2× and 11 iPhone
  sizes @2×/@3×, iPhone 11 / SE 2 and later, × 2 orientations × light/dark) between
  `splash:start` / `splash:end`, generated with the PNGs in `public/splash/` by
  `scripts/gen-icons.mjs`. Edit its `DEVICES` / `PAPER` lists, not the HTML. iOS uses an image
  only on an exact media match.
- **One `theme-color` meta** (no `media` variants), set with `data-theme` from
  `tsuzuri:settings` by the inline script before first paint and kept at the live `--paper` by
  `applyTheme()`. Keep the script's key and colours in sync with `settings.svelte.ts` /
  `app.css`.

`node scripts/gen-icons.mjs` (sharp, local only: [deployment.md §3](./deployment.md#3-sharp-is-local-only))
also writes `public/icons/`: `icon-192`, `icon-512`, `apple-touch-icon-180`, and
`maskable-512` (artwork within the 80% safe zone).

## 6. iOS viewport — `src/services/viewport.ts`

**Problem.** On a cold Home Screen launch, iPhone lays out as if the window were shorter by the
status-bar inset (852 → 793 px on a 393×852 phone). `100dvh`, `innerHeight` and
`visualViewport.height` all report the short value until a rotation, and WebKit paints nothing
below the document's box, so even a screen-tall fixed overlay is clipped.

**Fix.** `fullScreenHeight(width)` returns the screen height when standalone
(`navigator.standalone` or `display-mode: standalone`), the window width equals a screen
side ±2px (excludes Split View, Slide Over, Stage Manager) and `innerHeight` is at most 80px
short of that height (covers the 59px cold-launch shortfall; excludes an iPadOS resizable
window that is full width but shorter, which would otherwise get a document taller than the
window). `innerHeight`, not the visual viewport, so the keyboard doesn't drop it. iOS doesn't swap
`screen.width/height` on rotation, so orientation comes from the width. Relies on
`black-translucent` + `viewport-fit=cover`. `initViewport()` publishes on `<html>`:

- `--doc-height` → `html`, `body`, `#app` (fallback `100dvh`); removed when not full-screen
  standalone.
- `--app-height` → `viewportSize().h` (visual viewport, lifted to the screen height) → the
  fixed `.reader`, `LoadingScreen`, the reader-chunk error screen and `Sheet` max-heights.
- `--fixed-bottom` (`app.css`) = `min(0px, 100dvh - var(--app-height))`: the bottom offset of
  bottom-anchored fixed surfaces (`Sheet` and its scrim, `Toast`). `bottom: 0` anchors to the
  short layout viewport, ~59px above the screen bottom on a cold launch; the offset pushes them
  down to it. 0 everywhere else, and never positive (no lift over the keyboard or from the
  2px rounding gate). Chrome-verified only as a no-op; on-device: cold-launch a phone, open a
  sheet and an Undo toast — both sit at the screen bottom.

In the full-screen standalone case both depend only on screen size and the window's size
(never our layout), so they can't feed back into it; otherwise `--doc-height` is unset and
`--app-height` is `visualViewport.height`. They are
re-published on `visualViewport`/window `resize` and `orientationchange`; writes are
rAF-coalesced, `--app-height` is gated at 2px, and both are re-asserted at `load` and 300 ms
later. A `scroll` listener pins the overflow-hidden root at 0 (focus and anchors can still
scroll it). `viewportSize()` falls back to the layout viewport while pinch-zoomed; the
chrome-toggle band (`Reader.svelte`), the card height cap (`DictionaryPopup.svelte`) and
`anchoredPosition.ts` use it. Paginator geometry doesn't: `layout.ts` derives it from the
screen ([reader-engine.md](./reader-engine.md#5-layout)).
A bare `100dvh` on a screen-tall element reintroduces the bug.

## 7. iOS constraints

| Capability | iOS | Handling |
|---|---|---|
| OPFS with `createWritable` | available | Primary byte store; IndexedDB fallback (§3). |
| 7-day script-storage eviction | installed PWAs exempt | `requestPersistence()` as a backstop. If a Safari-tab origin is evicted, a `books` row can outlive its bytes; opening shows "This book's file is missing", and re-importing (or re-downloading) restores them. |
| `showOpenFilePicker` | unavailable | Hidden `<input type="file" accept=".epub,application/epub+zip" multiple>` in `Shelf.svelte`; bundled books download in-app. |
| Web Share Target / file handlers | unavailable | None in the manifest. |
| Storage quota | `estimate()` is coarse | `storageStatus()` + `formatBytes` (`persist.ts`) → "Storage: X used of Y · persistent" in ShelfSettings → About. |

## 8. Gotchas

- The `settings` store has no keyPath; always pass the key `'reader'`.
- Delete a book only through `trashBook`/`purgeBook`: bytes first, rows last.
- Dedupe is by content: identical bytes under another file name collapse to one entry.
- Keep both OPFS safety nets (`putBook`'s fallback and `getBookFile`'s fall-through).
- The kuromoji runtime cache must never get an `expiration`. When the dict contents change,
  rename it (and `IPADIC_CACHE`) and delete the old name in `main.ts`.
- Never hard-code a root-relative URL in app code
  ([deployment.md §2](./deployment.md#2-the-epub-base-path)).
