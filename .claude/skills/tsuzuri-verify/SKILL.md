---
name: tsuzuri-verify
description: >-
  Use to run and visually verify the Tsuzuri reader app, especially at iPad
  landscape. Triggers: "run the app", "test/verify this change", "screenshot the
  reader", "does the reader still work", confirming a fix in the real app, or
  preparing to test on a real iPhone/iPad. Covers generating the test EPUB,
  driving the app with the chrome-devtools MCP or scripts/e2e, and the on-device
  (HTTPS + Add to Home Screen) path.
---

# Verifying Tsuzuri

Depth: [`docs/development.md`](../../../docs/development.md) §4–7 (tests, DEV hook, e2e
harness, checklist, on-device).

1. **Gates:** `npm run check` and `npm test` clean; `npm run build` for build/PWA changes.
2. **Serve:** `npm run dev` (restart after editing `vite.config.ts`). Test book:
   `test-books/tsuki-to-neko.epub` (regenerate with `node scripts/make-test-epub.mjs`;
   `npm --prefix scripts install` once for `sharp`). For
   English, download a bundled book from the shelf's **Included books**.
3. **Drive the app** — pick one:
   - **chrome-devtools MCP** (interactive; load the tools via ToolSearch): `new_page` →
     `resize_page` **1210×834** (then 393×852 and desktop) → dev URL → `upload_file` on
     **Import book** → open the book → download the dictionary (shelf Settings or the card's
     **Download dictionary**). Snapshots expose iframe text nodes with uids; `take_screenshot` as you go.
   - **`scripts/e2e/lib.mjs`** (scripted, several viewports): `serve`, `launch(device, url)`,
     `openBookByTitle(page, '月と猫')`, then `visibleGlyphs` / `tap` / `swipe` / `realSwipe` /
     `shot` / `logs`. Ready-made checks: `shelf.mjs`, `english.mjs`, `perf.mjs`.
4. **Check** the checklist in development.md §5 (contract: CLAUDE.md's *Interaction model*) at
   iPad landscape first, then iPhone portrait/landscape and desktop for UI changes.
5. **Console:** only foliate's iframe `allow-scripts and allow-same-origin` sandbox warning.
6. **Clean up:** kill the dev server; close browsers.

**Inside the book:** content is in a closed shadow root. In DEV, `window.__tsuzuri` exposes
`doc`, `controller`, `dictState`, `extractTextAt`, `lookupAt`. Dispatch `PointerEvent`s
(`isPrimary: true`) on `__tsuzuri.doc` at iframe-local coordinates. Swipes are measured in
`screenX`/`screenY`: a synthetic swipe without them lands as a tap (lib's `swipe` sets them;
`realSwipe` uses CDP touch).

## On a real iPhone/iPad

development.md §7: HTTPS (tunnel `PWA_DEV=1 npm run dev`, or `npm run build && npm run
preview` behind a tunnel at `/epub/`, or the deployed site), Add to Home Screen, run the
checklist, then the items CLAUDE.md lists as not yet verified on iOS.
