# Development

Setup, scripts, tests, and verification in a browser and on a device. CI and GitHub Pages:
[deployment.md](deployment.md).

## 1. Setup

- Node `^22.12 || >=24` (`engines` in `package.json`: puppeteer-core needs ≥22.12 and
  vite-plugin-svelte 7 excludes Node 23; CI uses Node 24), ESM throughout. `npm install`.
- `sharp` (the generator scripts' only extra dependency) lives in `scripts/package.json`, outside
  the root lockfile: `npm --prefix scripts install` before running a generator. CI never
  installs it ([deployment.md §3](deployment.md#3-sharp-is-local-only)).
- `scripts/e2e/` drives a local Google Chrome through `puppeteer-core` (path overridable with
  `CHROME=`).

## 2. Scripts (`package.json`)

| Script | Runs | Notes |
| --- | --- | --- |
| `npm run dev` | `predev` → `vite` | Base `/`, `server.host: true` (prints a LAN URL). No service worker unless `PWA_DEV=1` (on-device install/offline checks); without it `src/main.ts` unregisters any leftover dev SW. |
| `npm run build` | `prebuild` → `vite build` | `dist/`, base `/epub/`, Workbox precache + manifest. |
| `npm run preview` | `vite preview` | Serves `dist/` under `/epub/` (open `/epub/`). |
| `npm test` | `vitest run` | Unit tests (§4). |
| `npm run check` | `svelte-check --tsconfig ./tsconfig.app.json && tsc -p tsconfig.node.json` | App + build-tooling types. Run after every change. No lint script. |
| `npm run books:extract -- <slug>` / `books:build` | `scripts/books/*` | Bundled books ([translation.md](translation.md)). |

`predev`/`prebuild` run `scripts/copy-kuromoji-dict.mjs`, staging the trimmed IPADIC (11
`*.dat.gz`) into `public/kuromoji/dict/` (gitignored; skipped while its `.staged.json` stamp is
current; [japanese.md §5](japanese.md#5-segmentation--kuromoji-memory)).

Generators (dev-only, `sharp` from `scripts/node_modules`; `npm --prefix scripts install` once):

- `node scripts/make-test-epub.mjs` → `test-books/tsuki-to-neko.epub` 「月と猫」: vertical-rl,
  rtl-spine EPUB3 with ruby, conjugations (登った, 食べてみたい, 美しかった, 歩いて, 行こう,
  決心した), a long first chapter so it paginates, and a generated cover.
- `node scripts/gen-icons.mjs` → `public/icons/` and the light/dark iPad + iPhone launch images
  in `public/splash/`, rewriting their `<link>` tags in `index.html` between the
  `splash:start`/`splash:end` markers.

## 3. Tooling notes

- **Two tsconfigs:** `tsconfig.app.json` (app; svelte-check; excludes `src/vendor/**`) and
  `tsconfig.node.json` (`vite.config.ts`, `vitest.config.ts`). `src/vite-env.d.ts` declares the PWA virtual
  modules, `__APP_VERSION__` (commit date + short SHA) and `__PWA_DEV__`, injected by `define`.
- **kuromoji loader shim:** `src/services/jp/kuromojiLoader.cjs` is aliased in `vite.config.ts`
  twice: `resolve.alias` (build) and an `optimizeDeps.rolldownOptions` plugin (the dev prebundle
  ignores `resolve.alias` for a dep's internals). Re-check both after bumping Vite or kuromoji;
  a miss shows as a dictionary card stuck loading.
- **Workers** are ES modules (`worker.format: 'es'`).
- `src/services/jp/deinflect.ts` uses plain `enum` (not `const enum`) so it survives per-file
  transpilation.
- `src/vendor/foliate-js/**` is edited only as documented `TSUZURI PATCH`es
  ([reader-engine.md §1](reader-engine.md#1-foliate-js-and-the-local-patches)).

## 4. Tests

Vitest (`vitest.config.ts`): `environment: 'node'`, `include: ['src/**/*.test.ts']`, only the
Svelte plugin (so `*.svelte.ts` stores compile). No jsdom or browser mode: IndexedDB tests use
`fake-indexeddb`; DOM-facing tests (`extract`, `overlayerPatch`) build minimal fakes. Tests sit
next to their module as `*.test.ts`; the Japanese pipeline's are listed in
[japanese.md §9](japanese.md#9-tests-npm-test). Anything that needs a real browser, OPFS or
`<foliate-view>` is verified in the browser (§5).

## 5. Browser verification

Run `npm run dev` (restart after editing `vite.config.ts`). Test at iPad Pro 11" landscape
1210×834 first, then iPhone 393×852 (portrait and landscape) and desktop (mouse, no touch).
Everything here is Chromium: flag anything WebKit may do differently and check it on a device
(§7). Procedure: the **tsuzuri-verify** skill.

### DEV hook `window.__tsuzuri`

foliate renders into a closed shadow root, so `Reader.svelte` installs, in DEV builds only, once
the reader is ready (removed on destroy; tree-shaken from production):

```ts
window.__tsuzuri = { doc, controller, dictState, extractTextAt, lookupAt }
```

`doc` (getter) is the current page's content document, `controller` (getter) the current
`ReaderController` (a writing-mode change rebuilds it), `dictState` the card's `session.state`
(`{open, result: {entries} | null, needsDownload, translation, translationOpen}`),
`extractTextAt(doc, x, y)` the DOM extractor at iframe-local coordinates, and
`lookupAt(text, offset)` the worker lookup (result or `null`).

**Synthetic gestures:** dispatch `PointerEvent`s (`isPrimary: true`) on the content document at
iframe-local coordinates (screen minus `doc.defaultView.frameElement.getBoundingClientRect()`);
host-margin gestures go on the `<foliate-view>` element. Swipes are measured in
`screenX`/`screenY` (`src/services/reader/gestures.ts`), so a synthetic swipe must set them or
it lands as a tap. **Tap-accuracy sweeps:** compare `ex.text[ex.tapOffset]` with the glyph under
the point; a furigana probe resolves to the ruby base, `null` is a dead tap.

### Scripted checks (`scripts/e2e/`)

`lib.mjs` is the harness. `serve('dev' | 'preview', port)` starts the repo's Vite (`VITE_LOG=1` echoes its output);
`launch(device, url, {profile, from})` uses a fresh profile, or a persistent one at
`/tmp/tsz-prof/<profile>` cloned on first use from `/tmp/tsz-prof/<from>` (default `template`;
`null` = empty; data belongs to the origin it was made on). Devices: `ipad` 1210×834,
`ipad-1194`, `ipad-portrait`, `iphone` 393×852, `iphone-landscape`, `iphone-se`, `desktop`.
Helpers: `openBookByTitle`, `bundledCardByTitle` (an Included-books card), `waitDoc`, `visibleGlyphs`, `tap`, `swipe` (sets `screenX`; dx > 0
advances vertical-rl), `realTap`/`realSwipe` (CDP touch), `location`, `logs`, `setDevice`, `shot`.

| Script | Checks |
| --- | --- |
| `shelf.mjs` (after `npm run build`; serves `dist/`) | First-visit load metrics and shelf screenshots per device (`/tmp/shelf-*.png`; the shelf must not load foliate); on iPad: download a bundled book (throttled), open, delete (available again once the Undo window ends), a failed download with the server stopped, **Download all** timing. A step that throws is a FAIL and skips the rest. |
| `english.mjs [ipad\|iphone\|desktop]` | Show-all and the languages button keep the page, the card's Translation (`t`, also after Tab-focus; `e` from an open card), the sideways hint, the dictionary download from a card, both writing modes; `/tmp/en-<device>-<mode>-<step>.png`. |
| `perf.mjs [device …]` | A long chapter at 4× CPU throttle (load, turns, show-all long tasks, heap) at `ipad-1194` and `ipad` by default; fails on an unhandled rejection. |

### Checklist

The expected behaviour is CLAUDE.md's *Interaction model*; walk it on each size:

- 縦書き columns fill the page box (no bottom dead band); furigana beside kanji.
- Swipe both ways, also across a chapter boundary (pulling back before lift cancels); rapid
  swipes queue one pending turn; first/last page bounces.
- Tap a glyph → card and tint; conjugations deinflect (美しかった → 美しい); the first/last
  glyph of a column (under the bar band) defines too. Footer: **Saved · Remove**, **Saved
  elsewhere · Remove**, **Remove highlight** or **Save word**. Tap a saved word: no spliced-in
  furigana (決けっ心 means ruby leaked in).
- With the card or selection toolbar open, the first tap, turn key or wheel stroke only
  dismisses.
- Band tap toggles the bars and doesn't press the button appearing under the finger; other
  blank taps hide them; a touch tap never turns.
- Drag-select → Highlight / Copy; scrubber drag (a plain tap must not seek); bookmark listed in
  **Highlights & Bookmarks** by chapter; deletes undo from the toast.
- English (a downloaded bundled book): show/hide all keeps the page; the card's **Translation**.
- Sizes: iPad sheets are centred cards and Display a popover under Aa; iPhone portrait uses
  bottom sheets (Display half-height); iPhone landscape keeps bottom sheets with Display as a
  side panel. Desktop: the *Mouse/keys* line. Layout rules: [ui-and-design.md](ui-and-design.md).
- Console: only foliate's iframe `allow-scripts and allow-same-origin` sandbox warning.

## 6. Adding a reader setting

1. Add the field and default to `ReaderSettings` / `DEFAULT_SETTINGS` in `src/services/types.ts`
   (persistence and backfill are automatic; the store drops keys `DEFAULT_SETTINGS` lacks).
2. Add a control in `src/lib/reader/ReaderSettings.svelte` that calls `updateSettings({...})`
   only. `Reader.svelte`'s `$effect`s apply settings: appearance keys + `marginScale` →
   `applyAppearance` (which re-applies the layout), `writingMode` → rebuild the controller,
   `showEnglish` → dismiss the card, then `applyAppearance`. Add the key to the matching effect.
3. Read it in `src/services/reader/` (`appearanceCSS` in `styles.ts`, or `layoutFor` in
   `layout.ts`, both applied by `applyAppearance`).

## 7. On-device (iPhone / iPad)

- **LAN:** plain HTTP from `npm run dev` is enough for layout and gesture checks in Safari, but
  iOS registers service workers, installs PWAs and exposes the Cache API only over HTTPS.
- **HTTPS:** a tunnel (`cloudflared tunnel`, `ngrok`) in front of `PWA_DEV=1 npm run dev`, or
  `npm run build && npm run preview` behind one (open `/epub/`), or the deployed site.
- Safari → Share → **Add to Home Screen**, launch from the icon, import an EPUB, download the
  dictionary, run the checklist, then the items CLAUDE.md lists as not yet verified on iOS.
  Timing: Safari Web Inspector (Mac) → Timelines.
