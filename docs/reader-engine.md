# Reader Engine

The bridge between vendored **foliate-js** and the reading experience: page turns, taps,
selection, highlights, 縦書き layout, English. Read before touching `src/vendor/foliate-js/`,
`src/services/reader/` or `src/lib/reader/`. References are by symbol, not line number.

| File | Role |
| --- | --- |
| `services/reader/controller.ts` | `ReaderController`: wraps `<foliate-view>`; open, layout, appearance, event wiring, `highlightAt` (§2–5) |
| `services/reader/gestures.ts` | `swipeDir` (pure), `trackGestures` (swipe / tap), `createWheelAccumulator` + `trackWheel`, `attachDocument` (per-document gestures, keys, selection) (§7, §10) |
| `services/reader/turns.ts` | `PageTurner`: commit-at-once turns, WAAPI push, end bounce, 1-pending queue (§6) |
| `services/reader/highlights.ts` | `HighlightPainter` (render set, chunked sweeps) (§9) |
| `services/reader/layout.ts` | `layoutFor(settings, screenMin, {vertical, imageOnly})` (pure) (§5a) |
| `services/reader/english.ts` | `EnglishState`: detection, show-all, `keepPage` (§4a) |
| `services/reader/styles.ts` | `appearanceCSS(settings, tokens)` (pure), `readThemeTokens`, `reducedMotion` (§4) |
| `services/reader/index.ts`, `types.ts` | Public API (`services/reader`) and shared types |
| `lib/reader/Reader.svelte` | Reader screen; wires the controller to the UI (§8, §11) |
| `lib/reader/defineCard.svelte.ts` | `DefineSession`: the dictionary card's state (§8, §11) |
| `services/chapters.ts`, `services/cfi.ts` | Pure TOC helpers (`chapterStarts`, `chapterAt`, `previewLabel`); CFI helpers (`nearestFirst`, `cfiWithinPage`, `byReadingOrder`) |
| `services/translation.ts` | `.tsuzuri-en` and selection helpers (`unitEnglish`, `clampOutOfEnglish`, `normalizeTextRange`, `selectionText`, `frameRectToTop`, `packageHasEnglish`, …) (§4a, §10) |
| `lib/util/chromeBand.ts`, `lib/util/anchoredPosition.ts` | Edge-band test (§8); card / toolbar placement (§11) |
| `vendor/foliate-js/` | `view.js` (`<foliate-view>`, `makeBook`), `paginator.js`, `epub.js` (loader, content sandbox), `overlayer.js` (SVG highlights), `epubcfi.js` |

---

## 1. foliate-js and the local patches

foliate-js (MIT) is pure ESM, paginates reflowable EPUB with CSS multi-column, handles
vertical writing and RTL, and works in DOM `Range`s + CFIs. Upstream is unstable, so a pinned
copy is vendored. Treat it as third-party: app behaviour belongs in `ReaderController` /
`Reader.svelte`. A patch must be minimal, commented `// TSUZURI PATCH (n): …`, and listed here.

| # | File | Patch |
| --- | --- | --- |
| 1 | `view.js` | PDF.js and the PDF branch of `makeBook` removed. Not marked in the source. |
| 2 | `paginator.js` `#onTouchMove` / `#onTouchEnd` | foliate's touch turn disabled: `preventDefault()` kept (blocks native scroll and Safari's edge back-swipe), `scrollBy`, the velocity snap and the position/velocity tracking behind it dropped (`#touchState` keeps only `pinched`). Our swipe (§7, `reader/gestures.ts`) is the only turn input. |
| 3 | `paginator.js` `#turnPage`, `#scrollNext`/`#scrollPrev` | Resolves as soon as the turn lands (no `wait(100)`; `reader/turns.ts` serialises turns; assumes `animated` off), and a crossing (`page <= 0` / `page >= pages - 1`) loads the next section without scrolling onto the blank sentinel page. `ReaderController#edge` mirrors these thresholds (§2). |
| 4 | `paginator.js` `View#load`, `View#render`, `Paginator#render`, `#afterScroll`, `#display`, `#turnPage`, the colour-scheme listener | A body-less document never throws or wedges turns. `View#load` reads direction, background, the content range and the resize target from `contentRoot(doc)` (`body ?? documentElement`) and rejects instead of hanging if its load handler throws; `#turnPage` releases `#locked` in a `finally`. Render, relocate, scroll and background updates bail while the iframe has no `body` (a resize mid-swap threw `createTreeWalker(null)`), so a body-less page is blank but the reader turns past it. Lock release and `contentRoot` pinned by `paginator.test.ts`. |
| 5 | `epubcfi.js` `fromRange` / `toRange` | Default filter rejects `.tsuzuri-en`, so CFIs equal the untranslated book's; boundaries inside English move out of it (`.tsuzuri-ja` books stay unfiltered). A range wholly inside one English element (a page of only English, a collapsed point) is one point at the end of the text before it, so resume lands at worst a page early and never skips the English. Tested in `translation.test.ts`. |
| 6 | `paginator.js` | Lifecycle: `#destroyed` flag first in `destroy()`, observers disconnected, late `fonts.ready` / observer / load callbacks bail (a section loaded for a torn-down reader is unloaded), the overlayer is disposed. `#display` no longer re-assigns `#view` (`#createView` did). A site needing (4) and (6) has one guard tagged `(4)(6)`. |
| 7 | `paginator.js` `setImageSize` | Horizontal image `max-height` is the inset layout height (no second margin subtraction). Image-only pages zero their wrappers' margins (`styles.ts`) so the image can't overflow onto a blank page. |
| 8 | `paginator.js` container query | Portrait or under 820 px wide gets one column; vertical text never stacks two tiers (`.vertical` sets spread 1; upstream's portrait `.vertical` override is dropped). |
| 9 | `view.js` `#onRelocate` | `fraction` is the page **start** (progress, shelf ring); the paginator's `size` is ignored. |
| 10 | `overlayer.js` `redraw` | Chunked, 24 per task (a sync redraw of ~1,000 highlights blocked a turn); elements may be null mid-sweep. |
| 11 | `overlayer.js` | Highlights draw from text-node rects only, skipping `.tsuzuri-en` (no box over English, no margin slabs); the only element rects kept are inline-sized `img`/`svg` (gaiji: not `display:block`, at most 2 line-heights); `hitTest` uses the same rects. |
| 12 | `paginator.js` `#display` | A rejected section load (resolved as `{}`) keeps the current section instead of setting `#index` to `undefined`. |
| 13 | `epub.js` `Loader#loadItem` / `#loadReplaced` (`routeType`, `inertType`, `isCssStylesheetPI`, `dropStylesheetPIs`, `sandboxContent`) | Book scripts can't run: content docs are same-origin blobs (full access to the app's storage) and the iframe keeps `allow-scripts`. Every document served is (X)HTML with a CSP `<meta>` first in its XHTML `<head>` (one gap: blobs are cached per href, so an SVG that is both a spine item and an `<img>` is reused in whichever form loaded first: the spine page gets the resource-sanitised, unwrapped SVG, or the `<img>` gets the XHTML wrapper and shows broken; see below): no script/object/frame, only `blob:`/`data:` subresources (nothing is fetched from the network; inline styles allowed for our injected CSS). Navigation isn't covered by the CSP: links go through `#handleLinks`, a `<form>` can't submit (the sandbox lacks `allow-forms`) and `<meta http-equiv=refresh>` is removed. `<script>` elements are removed everywhere (one before `<head>` would precede the meta). Every `xml-stylesheet` instruction whose single `type` isn't `text/css` (XSLT under any type, or none; a typeless CSS PI loses only its styling) is removed before its href is loaded, and again in `sandboxContent`. A **spine** SVG is wrapped in a CSP'd XHTML page (`<html><head><meta/></head><body><svg/></body></html>`; a meta CSP inside SVG is ignored, and the page gets a body); an XHTML / `*xml` document whose root isn't XHTML `<html>` (SVG, MathML, a foreign namespace, where a meta would be no CSP) is served as `text/plain`. An SVG loaded as a resource (`<img>`, CSS image: image mode, no script) loses `on*` attributes, any value containing `javascript:` once whitespace/control characters are removed, absolute `//` `href`/`src`, and `iframe`/`object`/`embed`. Routing is by the bare lower-cased type (`routeType`): a `;charset` parameter or any other `*/xml` / `*+xml` (e.g. `application/xml`) still takes the sanitised path, parsed as XHTML; any blob that skips it (a circular reference, an empty type) and could render as a document gets `text/plain` (`inertType`). Pinned by `epub.test.ts` (routing, inert types, the stylesheet predicate, CSP placement, script/refresh removal, foreign roots, the SVG wrap and resource stripping, and an XSLT href never loaded through `EPUB` section loading). |
| 14 | `view.js` `makeBook` | EPUB only: a zip or an unpacked directory goes to `epub.js`; anything else (MOBI/AZW3 even when named `.epub`, FB2, …) throws `UnsupportedTypeError('Not an EPUB')`, so no other format's loader can bypass patch 13. The CBZ/FB2/MOBI branches and `mobi.js`, `fb2.js`, `comic-book.js`, `vendor/fflate.js` are deleted. Pinned by `view.test.ts`. |
| 15 | `view.js` `#createOverlayer` | No click → `hitTest` → `show-annotation` per tap (nothing listens; the app hit-tests itself in `highlightAt`). |

---

## 2. The foliate surface used

`ReaderController` declares it as the `FoliateView` interface.

| `<foliate-view>` member | Behaviour |
| --- | --- |
| `open(book)` | `makeBook`, pick renderer, wire renderer events. No paint. |
| `init({lastLocation, showTextStart})` | Go to `lastLocation`, else the bodymatter landmark (or first linear section). First paint. A CFI into a missing section resolves to `{index: -1}` and paints nothing, so `ReaderController.open` then falls back to the saved fraction (else the text start) and throws if still empty. |
| `goTo(target)` / `goToFraction(frac)` | CFI / href / index, or a whole-book fraction. Not animated. |
| `goLeft()` / `goRight()` | Honour `book.dir` (`goLeft` = `next()` in rtl). Raw `prev`/`next` are never called. |
| `getSectionFractions()`, `getCFI(index, range)`, `resolveCFI(cfi)` | Section start fractions; build a CFI; resolve to `{index, anchor}` synchronously. |
| `addAnnotation({value}, remove?)` / `deleteAnnotation` | Emit `draw-annotation` if the CFI's section is loaded; no-op otherwise. |
| `deselect()` / `close()` | Clear selections; destroy the renderer (not the Book). |

The paginator (`view.renderer`) is used only via `setStyles(css)`, layout attributes (§5a;
never `flow`), `atStart`/`atEnd`, `scrollToAnchor` and `getContents()` →
`[{index, doc, overlayer}]`. Search, TTS, media overlays, `select`, `showAnnotation` are unused.
`ReaderController#edge` reads `page`/`pages` to predict an edge or a section crossing
(`page <= 1` / `page >= pages - 2`); it must stay in step with patch 3's crossing thresholds.

### Events (`#wireView`, once in `open()`)

Listeners sit on the host element on `#ac` (aborted by `destroy()`).

| Event | Handler |
| --- | --- |
| `relocate` | A collapsed range (a re-anchor mid-crossing) is dropped; `atEnd` → fraction 1; an identical cfi+fraction (2–3 per relayout) is deduped; then `onRelocate({cfi, fraction, tocItem})`. No `reason`: intent comes from the gesture side (`onTurn`, jumps). |
| `load` `{doc, index}` | Record `doc → index`; `EnglishState.onLoad`; `#applyIntendedWritingMode` (§5c); mark image-only pages (`isImageOnly`: a picture — not a gaiji or an image under 64 px — and no letters outside furigana/English; `data-tsz-imageonly`, horizontal); on `'auto'`, a 縦書き section raises `bookDir` to rtl (`deriveBookDir`; never lowered); `#applyPageProgression` (§5b); re-run `#applyLayout` if the axis changed; iframe `tabIndex = -1` (keys are forwarded); `#attachDocument`. |
| `create-overlay` `{index}` | `HighlightPainter.drawSections` (§9). The opening section paints this way too. |
| `draw-annotation` | `Overlayer.highlight` in `HIGHLIGHT_HEX` (English excluded by patch 11). The only place a highlight is painted. |
| `link` / `external-link` | `onLink` (an internal jump: bars and overlays close); `onExternalLink(href)` (foliate's `window.open` cancelled; a toast offers **Open**). |

---

## 3. `ReaderController`

`new ReaderController(container, settings, callbacks)` appends a full-size `<foliate-view>`;
nothing renders until `open()`. Public: `view`, `lastCFI`, `bookDir`, `vertical`, `turning`. The module also exports `prefetchEngine()` (imports foliate's zip/epub/paginator chunks in parallel at Reader mount).

| Method | Behaviour |
| --- | --- |
| `applyAppearance(s)` | `EnglishState.setShowAll` → `renderer.setStyles(appearanceCSS(…))` → the private `#applyLayout` (`layoutFor` attributes, changed ones only; renders once, with the new stylesheet; §5a) → `keepPage` (§4, §4a). |
| `goLeft()` / `goRight()` / `goForward()` / `goBackward()` | `onTurn`, then `PageTurner.turn` (§6); forward/backward map reading order onto left/right. |
| `goTo(target)` / `goToFraction(f)` | Latest target wins (a pending turn is dropped); not animated. |
| `highlightAt(doc, x, y)` | The saved highlight under an iframe-local point (`overlayer.hitTest`) → `{cfi, range}` or `null`. |
| `markLookup(doc, range \| null)` | The looked-up word's tint: CSS Custom Highlight `tsz-lookup` in the iframe's realm (per document; no-op where unsupported). |
| `englishFor(node)` | The unit's English for the card, only while show-all is off. |
| `cfiForSelection(doc, range)` | `normalizeTextRange` → `clampOutOfEnglish` → `getCFI`; `null` if unknown or empty. |
| `currentSnippet()` | The page's opening text (bookmark label). |
| `clearSelection()` | `view.deselect()` (the selection toolbar's close). |
| `addHighlight` / `removeHighlight` / `setHighlights` | Render state only (§9). Seed with `setHighlights` before `open()`. |
| `destroy()` | Idempotent and safe mid-open: aborts all listeners, cancels the sweep and turns, `view.close()` + `book.destroy()`; no callback fires afterwards. |

`ReaderCallbacks`: `onRelocate`, `onTap(TapInfo)`, `onTurn`, `onSelection`,
`onSelectionCleared`, `onKey`, `onEnglish`, `onLink`, `onExternalLink`, `dismissOverlay` (true
if an overlay was open: the wheel stroke only dismisses). `TapInfo = {doc | null, ix, iy, px,
py, pointerType}`: iframe-local coords for the caret APIs, top-window coords for the card and
band; `doc` is `null` for a margin tap. A tap on `a[href]` isn't reported (foliate's link).

**`open()`:** `view.open` → `#expectVertical()`, `#setBookDir()` (a forced writing mode
decides it, else the spine, raised to rtl when a section loads 縦書き — a spine without
`page-progression-direction`; mirrored to `book.dir`, which foliate's `goLeft`/`goRight` read),
`EnglishState.detect()` → `#wireView()` → appearance + layout (before `init`, so the first
paint is right) → host gestures → `view.init`. An `open()` resolving after `destroy()` closes
the Book it made. A writing-mode change is a **rebuild**: `Reader.svelte` destroys the
controller and opens a new one at `lastCFI` (§11); foliate fixes axis and direction per
section at load.

---

## 4. Appearance — `appearanceCSS(settings, tokens)`

Pure and unit-tested. `readThemeTokens()` does one `getComputedStyle(document.documentElement)`
read (palette, fonts, `data-theme`; tokens in [ui-and-design.md](ui-and-design.md)).

- `html`: `background: --paper !important` (a transparent iframe root composites over a white
  canvas, light in dark mode); `color-scheme` from the resolved `data-theme` (the setting may
  be `'auto'`); `font-size: fontScale%`; an explicit `'vertical'`/`'horizontal'` adds
  `html, body { writing-mode: … !important }` (body too: a book may set its own there).
- `body`: `-webkit-touch-callout: none` (our toolbar replaces it) and `touch-action:
  manipulation` (also on `.reader`). iOS ignores `user-scalable`, and both our detector and
  foliate bail while `visualViewport.scale > 1.01`, so a stray double-tap zoom kills every tap
  and swipe. Pinch-zoom stays.
- `rt` unselectable; `::selection` uses `--accent-soft`; `::highlight(tsz-lookup)` is a neutral
  `--ink` 22% wash (never yellow, so a lookup never reads as saved); `::highlight(tz-unit)` a 14%
  accent wash (§4a). `setStyles` swaps the `<style>` text, so it reflows in place.
- `.tsuzuri-en` is `display: none` unless `showEnglish`. Shown, it is a block set apart by
  face (`--font-latin-serif`, or `--font-ui` for ゴシック), 0.85em, `--ink` mixed 70% with
  `--paper` and logical margins. No border: `border-inline-start` draws a stray dash atop
  each column in 縦書き, where the English runs sideways.

### 4a. English translations

Bundled books carry English after each unit ([translation.md](translation.md)).

- **Detection** (`onEnglish`, once per book): the package's `tsuzuri:translation` meta
  (`packageHasEnglish` on `book.resources.opf`) at open; fallback for books built without it,
  a loaded section's `meta[name="tsuzuri-translated"]`. No spine scan.
- **Show all** (`settings.showEnglish`, CSS only) is the only way English enters the page.
  `applyAppearance` calls `EnglishState.setShowAll(on)`, which on a change samples the
  character at the view centre; after the swap `keepPage` scrolls to it
  (`renderer.scrollToAnchor`), moved to the Japanese before it if it is now-hidden English.
  foliate's own anchor can be stale or start in hidden English.
- **The card's Translation** is the unit's `.tsuzuri-en` `textContent`, readable while
  `display: none`, so the page never reflows and the English is horizontal in 縦書き (§11).
  Only offered while show-all is off.
- **Unit lookup** (`unitEnglish(node)`): climb to the leaf block's child holding the node,
  scan next siblings to a `.tsuzuri-en` (the unit's English) or `<br>` (none). A node inside
  English returns that English.
- **Extraction** never reads English ([japanese.md](japanese.md) §3). **CFIs** ignore it
  (patch 5); `cfiForSelection` also clamps ends inside English to the Japanese
  (`clampOutOfEnglish`), so a highlight never spans into it.
- **Highlights across units** draw only text-node rects outside `.tsuzuri-en` (patch 11), and
  `hitTest` uses the same rects, so a tap on English is blank.
- **The card's unit mark:** while the Translation is open the unit's Japanese gets the CSS
  Custom Highlight `tz-unit` (a wash: a highlight underline doesn't paint in Chromium's
  vertical multi-column content).

---

## 5. Layout

### 5a. `layoutFor` (`layout.ts`, pure)

Layout comes from settings and the **short screen side** (`screenMin`, rotation-stable), not
the viewport, so there is no resize handling: foliate's grid, container query and
ResizeObserver handle rotation.

```ts
margin = round(clamp(44, 0.06 * screenMin, 72) * marginScale)   // px
gap    = clamp(3, 6 * marginScale, 12)                          // %
horizontal: inline 40em, 2-up columns (the container query drops to 1 in portrait / narrow)
vertical:   inline 64em (column height cap), block VERTICAL_MAX_LINES (36) lines, 1 column,
            one centred page (no vertical spread, by design)
image-only: horizontal, uncapped (the image gets the page)
```

`#applyLayout` writes only changed attributes, `max-inline-size` last (its
`attributeChangedCallback` renders); `margin` must be `px`, `gap` `%`.

`#expectVertical()` pre-sets the axis before `init`: an explicit `writingMode` wins; on
`'auto'`, an rtl spine plus a `ja*` language guesses vertical; `load` corrects it from
`getComputedStyle(body ?? html).writingMode`.

### 5b. RTL page order with horizontal text — `#applyPageProgression`

foliate takes column order from the content's CSS direction, not `book.dir` (which only feeds
`goLeft`/`goRight`), so an rtl spine with 横書き content would spread left-to-right. In `load`
(before foliate's `getDirection`), set `dir="rtl"` on both `html` and `body` (html alone
doesn't flip the columns) and inject `<style data-tsuzuri="ltr-text">` pinning block text to
`direction: ltr`. Only when `bookDir === 'rtl'`, the section is horizontal and
`writingMode !== 'vertical'`.

### 5c. 縦書き declared only in metadata — `#applyIntendedWritingMode`

calibre-converted novels carry `primary-writing-mode` meta and `class="vrtl"` on `<html>` but
no `writing-mode` CSS, and foliate reads only `rendition:*` metadata. On `'auto'`, a `vrtl`
root gets a prepended `<style data-tsuzuri="intended-wm">html{writing-mode:vertical-rl}` (the
book's CSS and our `!important` override still win). Only that marker counts: guessing from
`lang` or an rtl spine would flip horizontal RTL-bound books (§5b). Idempotent.

### 5d. Paginator internals

- Content is in an iframe with `sandbox="allow-same-origin allow-scripts"` (both needed for
  events in WebKit) inside a **closed** shadow root; the console's sandbox-escape warning is
  expected. Book scripts never run: patch 13's CSP (no CSP on `index.html`: GitHub Pages sends
  no headers, and a meta CSP there risks the SW/worker). The only handle to a content document is the `load` event's `doc` (DEV:
  `window.__tsuzuri`, [development.md](development.md)).
- The container query (`orientation: portrait` or `max-width: 819px`, patch 8) drops
  horizontal text to one column; `.vertical` pins `--_max-column-count-spread: 1` (one tier).

---

## 6. Page turns — `PageTurner` (`turns.ts`)

foliate's `animated` turn slides vertically for 縦書き, so `animated` stays off. A turn
**commits at once** (the instant `goLeft`/`goRight`), then a WAAPI push plays on the
`<foliate-view>` (`TURN_SHIFT_PX` 28, `TURN_MS` 180; reduced motion: a short fade); the next
turn cancels it, so nothing awaits the animation and no inline transform remains. While a turn
runs, a request becomes the **one pending turn** (latest wins). At the first/last page: an end
bounce (`BOUNCE_MS` 260). A turn foliate dropped (no relocate) isn't animated.

---

## 7. Gestures — `gestures.ts`

`trackGestures(target, {turn, crosses, onTap, shouldIgnoreUp?, canSwipeEarly?}, signal)` is
attached to each content document (`attachDocument`, with its own `AbortController`: an abort
signal keeps its target alive) and to the host (margins; iframe events don't bubble out, so
nothing is handled twice).

| Constant | Value |
| --- | --- |
| `TAP_MOVE_TOLERANCE` / `TAP_MAX_MS` · `SWIPE_MIN_DISTANCE` / `SWIPE_DECIDE_MS` | 16 px / 700 ms · 45 px / 500 ms |
| `FLICK_MIN_DISTANCE` / `FLICK_MIN_VELOCITY` / `AXIS_RATIO` | 24 px / 0.4 px/ms / 1.2 |

- Distances use **`screenX/Y`** (the iframe moves under the finger on a turn). `swipeDir`
  is pure and tested.
- **Touch:** decided on move at 45 px within 500 ms (a slower press may be an iOS long-press
  selection, so it waits for the lift, where a flick also counts). A turn that **leaves the
  section** commits on the lift instead (swapping the iframe under a live touch kills
  Chromium's touch stream) and is cancelled if the finger pulls back by 45 px.
- **Mouse:** never swipes (a drag selects); a content `mousedown` with `detail > 1` is
  cancelled, so a double-click doesn't select a word.
- Non-primary pointers are ignored (`multi` blocks the early swipe); `pointercancel` ends the
  gesture (committing a decided section-crossing swipe). `shouldIgnoreUp` is true only for a press inside the live selection.
- **Wheel** (`createWheelAccumulator`, `trackWheel`): one turn per stroke (threshold 50 px;
  then input is swallowed until 200 ms of quiet, an inertia tail); vertical = reading order,
  horizontal like a finger. A stroke that would turn while an overlay is open only dismisses
  it (`dismissOverlay`). Ctrl-wheel (pinch) is left alone.

---

## 8. Tap routing, keys & the define session (`Reader.svelte`, `defineCard.svelte.ts`)

**One tap pipeline** (`onTap`), in order:

1. **An overlay is open → dismiss** (`dismissOverlay()`: card and selection toolbar), wherever
   the tap lands — except a mouse press within 500 ms of a define (a double-click's second
   press keeps the card).
2. **Glyph → define.** `session.define(tap, hit?.cfi)`: `extractTextAt` returns `null` unless
   the point resolves to a word character ([japanese.md](japanese.md) §3); `hit` =
   `controller.highlightAt` (an enclosing highlight stays removable on a miss). Wins inside
   the edge band, which overlaps each column's end glyphs. English is never a glyph.
3. **A highlight with no glyph under it** → `session.showHighlight({cfi, range})` (stored
   word, no furigana).
4. **Blank tap in the edge band → toggle the bars** (`inChromeToggleBand`, 12% of height,
   112–160 px). **Elsewhere → hide them**; a mouse click in a margin with the bars hidden turns
   toward that half.

`isGhostClick` (`onclickcapture` on `.reader`) swallows the browser's click for a routed tap
(within 400 ms / 30 px) and a click on a bar that appeared under the finger within 450 ms. A tap on a bar's empty area
hides the bars.

**Keys** (`onKey`, window + forwarded from content documents). With a card open: Esc closes;
`t` toggles its Translation; `e` closes it and toggles show-all (both handled before the
focus-in-card early return); Tab moves focus into the card; keys inside it scroll it; modifier
chords (Cmd/Ctrl-C) and bare modifiers pass; Cmd/Ctrl-Z undoes; any other key only dismisses. Otherwise ←/→ turn that way, ↑/↓/PgUp/PgDn/Space turn in
reading order (a held key that dismissed doesn't repeat-turn), `e` toggles show-all, Esc
toggles the bars, Tab shows them. Ignored with a modifier, while a sheet is open, in a field.

**`DefineSession`** (one keyed lookup at a time; `state` is the e2e view):
`define`/`showHighlight` → `#show` (anchor, vertical, the unit's English) → `runLookup`:
nothing while `!dict.ready` (`needsDownload`; an `$effect` re-runs it once ready) →
`lookupOutcome(text, offset, ruby)`; a stale key is dropped. On a hit, `#markMatch`
(synchronous): `rangeForSpan` → CFI → re-anchor to the word (`wordAnchor`: its box in the
tapped column) → the lookup tint (an effect calling `markLookup`; skipped over a saved word,
where it reads olive on yellow) → auto-save (§9). Translation: collapsed unless the previous card left the same
unit open (a `WeakRef`) or there is no dictionary; `placed(room)` collapses it when the side
room is under 220 px; `toggleTranslation`. `record` follows the store; `justSaved` makes
removing this card's own save silent.

## 9. Highlights & CFI

Progress, highlights and bookmarks all anchor by CFI (stable across reflow). Render state is
`HighlightPainter`'s `Set<cfi>` + a lazy `resolveCFI` index cache. Records are the
`annotations` store's `items`, an immutable `$state.raw` array replaced on every change, with
`byId` / `highlightsByCFI` / `wordsByHeadword` maps rebuilt alongside.

**One create/remove pair** in `Reader.svelte`: `addHighlight(cfi, text, headword?)` paints
(unless already highlighted), then `addHighlightRecord` (deduped on CFI, in memory now,
IndexedDB in the background); `removeHighlight(cfi)` removes every record at the CFI and
unpaints. Every user removal (except a card silently undoing its own save, §8) goes through `onRemoveAnnotation`: removed now, one coalescing
**Undo** toast (`showUndo` → `restoreAnnotations`, which repaints via `setHighlightPainter`).

**Word records** (a highlight with `headword`): `#markMatch` saves the match when
**Highlight looked-up words** is on, unless it is in a heading/TOC/link, already saved
(`savedRecord`: a record at or enclosing the CFI, or the same headword elsewhere), or `autoSaveable` rejects it ([japanese.md §8a](japanese.md)). The card's
strip offers **Save word** / **Saved · Remove** (**Saved elsewhere · Remove** when the
headword's record is at another spot) / **Remove highlight**. Spelled from
`positions`, never `range.toString()`.

**Drawing.** `setHighlights` is called before `open()`, so the opening section draws its own
share during `init` (no whole-book sweep); it only seeds the set (after open, `addHighlight` /
`removeHighlight` change it). Each later section draws on `create-overlay`. `drawSections(indices)` orders more than 24 highlights
`nearestFirst(cfis, lastCFI)` (sorted into document order, then alternating outward from it) so the
visible page paints first, then draws 24 per task so a swipe never waits; foliate's own
redraw is chunked too (patch 10). A generation counter abandons an older sweep.

---

## 10. Selection

A 250 ms-debounced `selectionchange` per content document reports a non-empty `Range` as
`onSelection({doc, range, text, rect})`, else `onSelectionCleared`. `SelectionToolbar`
(`placeNearWord`, gap 12; below the selection on touch, beside it in 縦書き) offers
**Highlight** (`cfiForSelection` → `addHighlight`; hidden when `selectionIsEnglish`) and
**Copy**. `selectionText` drops furigana and English (shown or hidden), breaks lines at each
`<br>` and block boundary, and collapses ASCII whitespace (dropped between CJK characters, so a
hard-wrapped source line adds no space). A selection of only English (inside one span, or
covering English and nothing else with an end just outside it) copies that English, and
`selectionIsEnglish` is true for it (decided by content, not the common ancestor).

---

## 11. `Reader.svelte` wiring

**Mount.** `prefetchEngine()`, `getDb()` (publishes `dict.ready`), `setHighlightPainter` →
`Promise.all([getBookMeta, getBookFile, loadProgress, loadAnnotations])` (no bytes → the
`StateMessage` error with **Back to Library** / **Remove from Library**, `friendlyOpenError`)
→ `start(file, cfi)`: `new ReaderController`, `setHighlights`, `open`, TOC, `chapterStarts`.
`destroyed` and a generation int are re-checked after every await. A first-run hint toast
(Tap/Click copy) shows once and closes when a card opens.

**Settings effects** (controls only call `updateSettings`): appearance keys and
`marginScale` → `applyAppearance`, which re-applies the layout (no separate margin effect); `writingMode` → `start()` again at
`lastCFI` (the Display popover stays open, focus doesn't move, chapters rebuilt);
`showEnglish` (skipping its mount run, not during a rebuild) → `dismissOverlay()`,
`applyAppearance` (keeps the page), `maybeHintSideways`. The once-per-install sideways toast
(`sidewaysHintShown`; on relocate, open and the show-all effect) offers **Use horizontal** =
`updateSettings({writingMode: 'horizontal'})`, the same path as Display.

**English controls** (only when `hasEnglish`): the top-bar languages button (`aria-pressed`,
accent tint; `.bar.top.three` widens the side tracks), `e`, Display → Translation.

**Progress.** `onRelocate` updates fraction (finite only), CFI, TOC id and
`sectionLabel = tocItem?.label ?? ''`, and once `userInteracted` (turns, jumps, seeks) writes
progress per relocate (a debounced write is lost to a reload).

**Bookmarks.** `isBookmarked` = some bookmark with `cfiWithinPage(bookmark, currentCFI)`;
`toggleBookmark` removes every bookmark on the page (undoable), else saves one labelled with
`currentSnippet()`. The ribbon sits on the fore-edge corner (`controller.bookDir`).

**Card placement** (`DictionaryPopup`, `placeNearWord` / `roomNearWord`, gap 16, margin 12):
horizontal text below the word, above when below has under 220 px and above has more (`chooseSide`, the Translation-collapse threshold, applied only until the side locks); 縦書き beside the column (right, the text already
read, then left; neither fits, e.g. phone portrait: above/below, as `placeNearWord` picks). The side locks with the first
result and the height is capped (floored) to that
side's room, so a growing card scrolls inside and never covers the word or jumps.

Lookup worker: [japanese.md](japanese.md) §6. Sheet bodies load on first open (Reload on chunk
failure). Destroy: `controller.destroy()`, `disposeLookup()`, `clearAnnotations()`. `.reader`
is fixed at `var(--app-height, 100dvh)` (not `inset: 0`; [storage-pwa-ios.md §6](storage-pwa-ios.md#6-ios-viewport--srcservicesviewportts)),
`touch-action: manipulation`; the bar capsules must fit inside the chrome-toggle band.

---

## 12. How to extend

- **Reader setting:** [development.md §6](development.md#6-adding-a-reader-setting).
- **Gesture:** extend `trackGestures` (keep `isPrimary` guards, screen coordinates, cancel
  handling, the swipe-vs-tap split); listeners on the document's signal or `#ac` (§7).
- **Reading measure:** `layoutFor` (§5a); keep units and the `max-inline-size`-last order.
- **Annotation style:** the `draw-annotation` handler (`Overlayer.underline`/`squiggly`
  exist), extend `Annotation` + store.

## 13. Gotchas

- Swipe and animation are both ours: setting `animated` gives a vertical slide (and patch 3
  assumes it off); un-patching foliate's touch turn gives double turns.
- Highlight taps go through the one pipeline (`highlightAt`); foliate no longer emits
  `show-annotation` on a tap (patch 15), so don't listen for it.
- Widening the glyph hit slack (`glyphSlack`, [japanese.md](japanese.md) §3) shrinks the blank
  space the band toggle needs; narrowing it makes text under the band un-lookupable.
