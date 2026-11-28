# Development

Setup, scripts, tests, and verification in a browser and on a device. CI and GitHub Pages:
[deployment.md](deployment.md).

## 1. Setup

- Node `^20.19 || >=22.12` (Vite 8's floor; CI uses Node 24), ESM throughout. `npm install`.
- `sharp` is a local-only devDependency for the generator scripts; CI deletes it before
  installing ([deployment.md §3](deployment.md#3-sharp-is-local-only)).

## 2. Scripts (`package.json`)

| Script | Runs | Notes |
| --- | --- | --- |
| `npm run dev` | `predev` → `vite` | Base `/`, `server.host: true` (prints a LAN URL). No service worker unless `PWA_DEV=1` (on-device install/offline checks). |
| `npm run build` | `prebuild` → `vite build` | `dist/`, base `/epub/`, Workbox precache + manifest. |
| `npm run preview` | `vite preview` | Serves `dist/` under `/epub/`. |
| `npm test` | `vitest run` | Unit tests (§4). |
| `npm run check` | `svelte-check --tsconfig ./tsconfig.app.json && tsc -p tsconfig.node.json` | App + build-tooling types. Run after every change. No separate lint script. |
| `npm run books:extract -- <slug>` / `books:build` | `scripts/books/*` | Bundled books ([translation.md](translation.md)). |

`predev`/`prebuild` run `scripts/copy-kuromoji-dict.mjs`, staging the trimmed IPADIC (11
`*.dat.gz`) into `public/kuromoji/dict/` (gitignored; [japanese.md §5](japanese.md)).

Generators (dev-only, `sharp`):

- `node scripts/make-test-epub.mjs` → `test-books/tsuki-to-neko.epub`: vertical-rl, rtl-spine
  EPUB3 with ruby, conjugated verbs/adjectives (食べていました, 美しかった, 走った, 読みたい,
  行こう, 見られた), a repeated chapter so it spans several pages, and a generated cover.
- `node scripts/gen-icons.mjs` → `public/icons/` and the light/dark launch images in
  `public/splash/`, rewriting their `<link>` tags in `index.html` between the
  `splash:start`/`splash:end` markers.

## 3. Tooling notes

- **Two tsconfigs:** `tsconfig.app.json` (app; svelte-check; excludes `src/vendor/**`) and
  `tsconfig.node.json` (only `vite.config.ts`). `src/vite-env.d.ts` declares the PWA virtual
  modules and `__APP_VERSION__` (commit date + short SHA, injected by `define`).
- **kuromoji loader shim:** `kuromojiLoader.cjs` is aliased in `vite.config.ts` twice:
  `resolve.alias` (build) and an `optimizeDeps.rolldownOptions` plugin (the dev prebundle
  ignores `resolve.alias` for a dep's internals). Re-check both after bumping Vite or
  kuromoji; a miss shows as a dictionary card stuck loading.
- **Workers** are ES modules (`worker.format: 'es'`).
- `src/vendor/foliate-js/**` is edited only as documented `TSUZURI PATCH`es
  ([reader-engine.md §1](reader-engine.md)).

## 4. Tests

Vitest (`vitest.config.ts`): `environment: 'node'`, `include: ['src/**/*.test.ts']`, only the
Svelte plugin (so `*.svelte.ts` stores compile). No jsdom or browser mode: IndexedDB tests use
`fake-indexeddb`, and `extract.test.ts` uses a hand-built fake `Document` with per-character
rects. Tests sit next to their module as `*.test.ts`; the Japanese pipeline's are listed in
[japanese.md §9](japanese.md#9-tests-npm-test). Anything that needs a real browser, OPFS or
`<foliate-view>` is verified in the browser (§5).

## 5. Browser verification

Checklist: the **tsuzuri-verify** skill (`.claude/skills/tsuzuri-verify/SKILL.md`), at iPad
Pro 11" landscape 1210×834, iPhone 393×852 and desktop. The only expected console message is
foliate's iframe `allow-scripts and allow-same-origin` sandbox warning.

### DEV hook `window.__tsuzuri`

foliate renders into a closed shadow root, so `Reader.svelte` installs, in DEV builds only:

```ts
window.__tsuzuri = { doc, controller, dictState, extractTextAt, lookupAt }
```

All getters: `doc` is the most recently loaded content document, `controller` the current one
(a writing-mode change rebuilds it), `dictState` the card's `session.state`
(`{open, result: {entries} | null, needsDownload, translationOpen}`). Removed on reader
destroy; tree-shaken from production.

**Tap-accuracy sweeps:** `visibleGlyphs(page)` then `tap(page, sx, sy)` (below) dispatch
`PointerEvent`s (`isPrimary: true`) on the content document at iframe-local coordinates;
host-margin gestures go on the `<foliate-view>` element. Compare `ex.text[ex.tapOffset]` with
the glyph under the point; a probe on furigana should resolve to the ruby base, and `null` is
a dead tap. Synthetic swipes skip the browser's touch pipeline; `realTap`/`realSwipe` (CDP
touch) don't.

### Scripted checks (`scripts/e2e/`)

`lib.mjs` is the one harness (puppeteer-core, not a dependency: `npm i --no-save
puppeteer-core`; system Chrome). `serve('dev' | 'preview')` starts Vite; `launch(device, url,
{profile, from})` uses a fresh profile, or a persistent one under `/tmp/tsz-prof/<profile>`
cloned from `from` (a profile with books and the dictionary; `null` = empty; data belongs
to its origin). Devices: `ipad` 1210×834, `ipad-1194`, `ipad-portrait`, `iphone` 393×852,
`iphone-landscape`, `iphone-se`, `desktop` (mouse). Helpers: `openBookByTitle`,
`visibleGlyphs`, `tap`, `swipe` (dx > 0 = finger right, advances a vertical-rl book),
`realTap`, `realSwipe`, `location`, `logs`, `setDevice` (rotate live), `shot`. Chromium only:
flag anything WebKit may do differently.

| Script | Checks |
| --- | --- |
| `shelf.mjs` (after `npm run build`; `dev` needs `PWA_DEV=1`) | First-visit load metrics and shelf screenshots per device (`/tmp/shelf-*.png`); on iPad: download a bundled book (throttled), open, delete (available again once the Undo window ends), a failed download with the server stopped (offline message), **Download all** timing. |
| `english.mjs [ipad\|iphone\|desktop]` | Show-all and the languages button keep the page, the card's Translation (`t`, also after Tab-focus; `e` from an open card), the dictionary download from a card, both writing modes; `/tmp/en-<device>-<mode>-<step>.png`. |
| `perf.mjs [device …]` | A long chapter at 4× CPU throttle (load, turns, show-all long tasks, heap) at 1194 and 1210 by default; fails on an unhandled rejection. |

## 6. Adding a reader setting

1. Add the field and default to `ReaderSettings` / `DEFAULT_SETTINGS` in `src/services/types.ts`
   (persistence and backfill are automatic).
2. Add a control in `src/lib/reader/ReaderSettings.svelte` that calls `updateSettings({...})`
   only. `Reader.svelte`'s `$effect`s apply settings: appearance keys → `applyAppearance`,
   `marginScale` → `applyLayout`, `writingMode` → rebuild the controller, `showEnglish` →
   dismiss the card, then `applyAppearance`. Add the key to the matching effect.
3. Read it in `services/reader/` (`appearanceCSS` in `styles.ts`, or `applyLayout`).

## 7. On-device (iPhone / iPad)

- **LAN:** plain HTTP from `npm run dev` is enough for layout and gesture checks in Safari, but
  iOS registers service workers and installs PWAs only over HTTPS.
- **HTTPS:** a tunnel (`cloudflared tunnel`, `ngrok`) in front of `npm run dev`, or
  `npm run build && npm run preview` behind one (open `/epub/`), or the deployed site.
- Safari → Share → **Add to Home Screen**, launch from the icon, import an EPUB, download the
  dictionary, read. Re-check the items CLAUDE.md lists as not yet verified on iOS.
