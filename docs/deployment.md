# Deployment & CI — GitHub Pages

Tsuzuri is a static, backend-free PWA served by GitHub Pages at
**https://huangwaylon.github.io/epub/**. A push to `main` (or a manual `workflow_dispatch`)
type-checks, tests, builds and deploys it through `.github/workflows/deploy.yml`; a failing
check or test stops the deploy.

Pushes that touch only `docs/**`, `**/*.md`, `.claude/**` or `books/**` don't deploy (each
deploy changes the precache, so every user would see the update toast). `books/` is the
bundled books' *source*; what ships is the generated `public/books/`, so commit that with any
`books/` change (`npm run books:build`). Use `workflow_dispatch` to redeploy by hand.

## 1. Workflow (`deploy.yml`)

Permissions `contents: read`, `pages: write`, `id-token: write`. Concurrency group `pages`
with `cancel-in-progress: false`.

**`build`** (ubuntu-latest):
Actions are pinned by commit SHA (the tag in a trailing comment).
1. `actions/checkout@v4`, `actions/setup-node@v4` (Node 24 / npm 11, `cache: npm`).
2. `npm ci`: exactly the versions in `package-lock.json`, the ones tested locally.
3. `npm run check`, then `npm test` (the segmentation golden test builds its own dictionary; no
   staging needed).
4. `npm run build`; `prebuild` runs `scripts/copy-kuromoji-dict.mjs` to stage the IPADIC shards
   into `public/kuromoji/dict/`.
5. `actions/configure-pages@v5` with `enablement: true` (sets the Pages source to GitHub
   Actions if needed).
6. `actions/upload-pages-artifact@v3` (`path: dist`).

**`deploy`**: `needs: build`; `actions/deploy-pages@v4` in the `github-pages` environment.

The Settings → About version (`__APP_VERSION__`, commit date · short SHA) is read from git at
build time in `vite.config.ts`; it falls back to `'dev'` without git.

## 2. The `/epub/` base path

```ts
const base = command === 'build' || isPreview ? '/epub/' : '/'   // vite.config.ts
```

(`vite preview` runs as command `serve`, hence `isPreview`.)

`manifest.start_url`, `manifest.scope` and Workbox `navigateFallback`
(`${base}index.html`) derive from `base`. Vite rewrites the root-relative hrefs in
`index.html` (`/favicon.svg`, the touch icon, the launch-screen links). Manifest icons are
relative (`icons/…`). In app code, never hard-code a root-relative URL: it escapes `/epub/`
in production. Use imported assets or `import.meta.env.BASE_URL` (as `jp/ipadic.ts` does for
the dict and `catalog.ts`'s `bookUrl` for bundled books).

## 3. `sharp` is local-only

`sharp` is used only by `scripts/gen-icons.mjs`, `scripts/make-test-epub.mjs` and
`scripts/books/build.mjs`, never by `vite build`. Installing it in CI crashed npm ("Exit
handler never called!") on its native `@img/*` packages, so it lives in its own
`scripts/package.json` (+ lock), outside the root lockfile: `npm --prefix scripts install`
locally; Node resolves `sharp` from `scripts/node_modules` for every script under `scripts/`.
(Not `optionalDependencies`/`--omit=optional`: that would also drop rolldown's native
bindings.) As a result:
- Regenerate icons, launch screens, the bundled books and the test EPUB locally and commit the
  outputs (`public/icons/`, `public/splash/`, `public/books/`, `test-books/`, the splash block
  in `index.html`).
- Keep both lockfiles' `resolved` URLs on `registry.npmjs.org`: npm swaps only that host for
  the configured registry, so a lock written through a private mirror fails `npm ci` in CI.
  After an install through a mirror, rewrite its hosts back to `registry.npmjs.org`.

## 4. What ships (`dist/`)

- App shell (JS/CSS/HTML), `manifest.webmanifest`, `sw.js` + Workbox runtime,
  `favicon.svg`, `icons/`, `splash/` (80 PNGs, ~500 KB).
- `books/`: `catalog.json` + 6 cover `.webp`s (precached, ~170 KB) and the bundled `.epub`s
  (~4.2 MB; **not** precached, and no SW route matches them, so a download goes straight to
  the network and the bytes land in OPFS).
- `kuromoji/dict/*.dat.gz` (11 files, ~11.9 MB). **Not** precached; runtime-cached in
  `kuromoji-ipadic-v2` on first use.
- The precache is about 37 entries / ~640 KiB (`vite build` prints the exact figure). Precache
  and runtime-cache rules: [storage-pwa-ios.md §5](./storage-pwa-ios.md#5-pwa--viteconfigts-indexhtml-srcmaints).

Not shipped: `test-books/`, JMdict (downloaded on demand into IndexedDB), and user books
(OPFS).

## 5. Local build & preview

`npm run build && npm run preview`, then open the printed `/epub/` URL. Installing on iOS
needs HTTPS: put a tunnel in front of `preview` (or of `PWA_DEV=1 npm run dev`), or use the
deployed site ([development.md](./development.md), "On-device"). A static Pages host has no
same-origin backend, so a future network feature would need a separate origin with CORS.
