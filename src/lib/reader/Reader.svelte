<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte'
  import { fly, fade } from 'svelte/transition'
  import { cubicOut } from 'svelte/easing'
  import { openShelf } from '../../stores/nav.svelte'
  import { settings, appearance, updateSettings } from '../../stores/settings.svelte'
  import { dict } from '../../stores/dict.svelte'
  import { library, saveProgress, loadProgress, trashBook } from '../../stores/library.svelte'
  import { toast, showToast, showUndo, undoFromKeyboard, dismissToast } from '../../stores/toast.svelte'
  import { DUR, dur } from '../util/motion.svelte'
  import { tapVerb } from '../util/tapVerb'
  import { getBookFile, friendlyOpenError } from '../../services/library'
  import { getBookMeta } from '../../services/storage/db'
  import { ReaderController, prefetchEngine } from '../../services/reader'
  import type { RelocateDetail, TapInfo, SelectionInfo, TocItem } from '../../services/reader'
  import { cfiWithinPage } from '../../services/cfi'
  import { chapterStarts, previewLabel, type ChapterStart } from '../../services/chapters'
  import { selectionIsEnglish } from '../../services/translation'
  import { extractTextAt } from '../../services/jp/extract'
  import { lookupOutcome, warmupLookup, disposeLookup, pingLookup } from '../../services/jp/lookupClient'
  import { getDb } from '../../services/jp/dictdb'
  import { annotations, loadAnnotations, clearAnnotations, saveAnnotation, removeAnnotation } from '../../stores/annotations.svelte'
  import { restoreAnnotations, setHighlightPainter, highlightAt, newId } from '../../stores/annotations.svelte'
  import { addHighlightRecord, removeHighlightRecord } from '../../stores/annotations.svelte'
  import { DefineSession } from './defineCard.svelte'
  import { inChromeToggleBand, isGhostClick } from '../util/chromeBand'
  import { viewportSize } from '../../services/viewport'
  import type { BookMeta, Annotation, ReadingProgress } from '../../services/types'
  import Icon from '../components/Icon.svelte'
  import Sheet from '../components/Sheet.svelte'
  import LoadingScreen from '../components/LoadingScreen.svelte'
  import StateMessage from '../components/StateMessage.svelte'
  import DictionaryPopup from './DictionaryPopup.svelte'
  import SelectionToolbar from './SelectionToolbar.svelte'
  import ProgressScrubber from './ProgressScrubber.svelte'

  let { bookId }: { bookId: string } = $props()

  let host: HTMLDivElement
  let controller: ReaderController | null = null
  let bookFile: File | null = null
  let meta = $state<BookMeta | null>(null)
  let destroyed = false

  let status = $state<'loading' | 'ready' | 'error'>('loading')
  let openError = $state({ title: '', body: '' })

  let chromeVisible = $state(true)
  let fraction = $state(0)
  let sectionLabel = $state('')
  let currentTocId = $state<number | undefined>(undefined)
  let toc = $state.raw<TocItem[]>([])
  let chapters: ChapterStart[] = []
  let sectionFractions: number[] = []
  let vertical = $state(false)
  let rtlBook = $state(false)
  /** The open book carries English (reported once per open). */
  let hasEnglish = $state(false)

  let tocOpen = $state(false)
  let settingsOpen = $state(false)
  let annotationsOpen = $state(false)
  const anySheetOpen = $derived(tocOpen || settingsOpen || annotationsOpen)
  let displayBtn = $state<HTMLButtonElement>()
  const loadingTitle = $derived(meta?.title ?? library.books.find((b) => b.id === bookId)?.title)

  /** The selection toolbar's selection (live DOM refs, released on close). */
  let sel = $state.raw<SelectionInfo | null>(null)

  let currentCFI = $state('')
  // Within the page's range, not an exact CFI match, so it survives a reflow.
  const isBookmarked = $derived(!!currentCFI && annotations.bookmarks.some((a) => cfiWithinPage(a.cfi, currentCFI)))

  const session = new DefineSession({
    controller: () => controller,
    addHighlight,
  })
  /** When the last card opened: a mouse double-click's second press must not dismiss it. */
  let definedAt = 0

  // Persist progress only after the user moved: startup relocations can report a bogus
  // fraction, and `relocate` carries no reason to tell them apart. Written per relocate (one
  // small put): a debounced write is lost to a reload, whose pagehide can't commit IDB.
  let userInteracted = false
  const persistProgress = (p: ReadingProgress) =>
    void saveProgress(p).catch((err) => console.warn('Could not save reading position', err))

  function onRelocate(d: RelocateDetail) {
    currentCFI = d.cfi
    currentTocId = d.tocItem?.id
    sectionLabel = d.tocItem?.label ?? ''
    vertical = controller?.vertical ?? false
    rtlBook = controller?.bookDir === 'rtl' // raised once a spine without a direction turns out 縦書き
    maybeHintSideways() // the opening page may be a horizontal cover
    if (!Number.isFinite(d.fraction)) return
    fraction = d.fraction
    if (userInteracted) persistProgress({ bookId, cfi: d.cfi, fraction: d.fraction, label: d.tocItem?.label, updatedAt: Date.now() })
  }

  function onTurn() {
    userInteracted = true
    chromeVisible = false
    dismissOverlay()
  }

  /** The single close path for the card and the selection toolbar. While either is open,
   *  the first tap, key or wheel stroke only dismisses it (returns true). */
  function dismissOverlay(): boolean {
    const open = session.open || !!sel
    if (sel) controller?.clearSelection()
    session.close()
    sel = null
    return open
  }

  // ── English ──
  /** Show-all / hide-all (top-bar button, `e`, the Display switch): the effect below applies it. */
  const toggleEnglish = () => updateSettings({ showEnglish: !settings.showEnglish })
  /** Once per install: show-all English in 縦書き runs sideways — offer 横書き. */
  function maybeHintSideways() {
    if (!hasEnglish || !settings.showEnglish || settings.sidewaysHintShown) return
    if (settings.writingMode !== 'auto' || !controller?.vertical) return
    if (hintId && toast.current?.id === hintId) return // after the first-run hint: a later page
    updateSettings({ sidewaysHintShown: true })
    const run = () => updateSettings({ writingMode: 'horizontal' }) // the writing-mode effect rebuilds
    showToast({ message: 'English runs sideways.', action: { label: 'Use horizontal', run } })
  }

  // ── Highlights: the one create/remove pair ──
  function addHighlight(cfi: string, text: string, headword?: string) {
    if (!controller) return
    if (!highlightAt(cfi)) void controller.addHighlight(cfi).catch(() => {})
    addHighlightRecord({ bookId, cfi, text, sectionLabel, headword })
  }
  function removeHighlight(cfi: string) {
    removeHighlightRecord(cfi)
    void controller?.removeHighlight(cfi).catch(() => {})
  }

  /** Every user removal: remove now, one coalescing Undo toast. */
  function onRemoveAnnotation(a: Annotation) {
    if (a.kind === 'highlight') removeHighlight(a.cfi)
    else removeAnnotation(a.id).catch((err) => console.warn('Could not delete bookmark', err))
    showUndo({ noun: a.kind, restore: () => restoreAnnotations([a]) })
  }

  function onSelection(info: SelectionInfo) {
    session.close() // not dismissOverlay: that would clear this new selection
    sel = info
    chromeVisible = false
  }
  /** The CFI clamps ends inside English (cfiForSelection), so it never spans into one. */
  function createHighlight() {
    const cfi = sel && !selectionIsEnglish(sel.range) && controller?.cfiForSelection(sel.doc, sel.range)
    if (cfi) addHighlight(cfi, sel!.text)
    dismissOverlay()
  }
  function copySelection() {
    const text = sel?.text ?? ''
    dismissOverlay()
    const say = (message: string) => () => showToast({ message })
    navigator.clipboard.writeText(text).then(say('Copied'), say('Couldn’t copy'))
  }

  function saveWord() {
    if (session.cfi) addHighlight(session.cfi, session.word, session.headword || undefined)
    session.justSaved = true
  }
  function unsaveWord() {
    const rec = session.record
    if (!rec) return
    // Undoing this card's own save is silent (Save word is its undo); any other removal
    // closes the card so its Undo toast is never hidden under it.
    if (session.justSaved && rec.cfi === session.cfi) removeHighlight(rec.cfi)
    else onRemoveAnnotation(rec), dismissOverlay()
    session.justSaved = false
  }

  function toggleBookmark() {
    const cfi = currentCFI || controller?.lastCFI
    if (!controller || !cfi) return
    const here = annotations.bookmarks.filter((a) => cfiWithinPage(a.cfi, cfi))
    if (here.length) return here.forEach(onRemoveAnnotation)
    const text = controller.currentSnippet() || `${Math.round(fraction * 100)}%`
    saveAnnotation({ id: newId(), bookId, kind: 'bookmark', cfi, text, sectionLabel, createdAt: Date.now() }).catch((err) =>
      console.warn('Could not save bookmark', err),
    )
  }

  /** A non-turn jump (TOC, highlight, internal link): lands with the bars out of the way. */
  function jumpTo(target?: string) {
    userInteracted = true
    tocOpen = annotationsOpen = false
    dismissOverlay()
    chromeVisible = false
    if (target) controller?.goTo(target).catch((err) => console.warn('Could not navigate', err))
  }
  function onExternalLink(href: string) {
    const where = (URL.canParse(href) && new URL(href).host) || href
    showToast({ message: `Link to ${where}`, action: { label: 'Open', run: () => window.open(href, '_blank', 'noopener') } })
  }

  // Ghost-click guard: the browser's click for a routed tap, or a click on a bar a band tap
  // just revealed, never reaches a button (isGhostClick).
  let tapAt = 0
  let tapX = 0
  let tapY = 0
  let chromeShownAt = 0
  function guardGhostClick(e: MouseEvent) {
    if (e.detail === 0) return // keyboard activation
    const inBar = !!(e.target as Element | null)?.closest?.('.bar')
    if (!isGhostClick({ now: Date.now(), chromeShownAt, tapAt, tapX, tapY, x: e.clientX, y: e.clientY, inBar })) return
    e.preventDefault()
    e.stopPropagation()
    // The press still focused it; Space must not then activate it.
    ;(document.activeElement as HTMLElement | null)?.blur?.()
  }

  /** Tap routing: an open overlay → dismiss; a glyph → define (also in the edge band, which
   *  overlaps each column's end glyphs); a highlight → its card; a blank edge band (English
   *  is blank) → toggle the bars; else hide them; a mouse click in the margin turns toward its half. */
  function onTap(info: TapInfo) {
    const now = Date.now()
    const mouse = info.pointerType === 'mouse'
    if (session.open && mouse && now - definedAt < 500) return
    // A mouse click is its own click: only touch/pen taps leave a ghost click to guard.
    if (!mouse) [tapAt, tapX, tapY] = [now, info.px, info.py]
    if (dismissOverlay()) return
    const { doc, px, py } = info
    const hit = doc ? controller?.highlightAt(doc, info.ix, info.iy) : null
    if (session.define(info, hit?.cfi)) definedAt = now
    else if (hit) {
      session.showHighlight(hit)
      definedAt = now
    } else if (inChromeToggleBand(py, viewportSize().h)) {
      chromeVisible = !chromeVisible
      if (chromeVisible && !mouse) chromeShownAt = now
      return
    } else if (!chromeVisible && !doc && mouse)
      void (px < innerWidth / 2 ? controller?.goLeft() : controller?.goRight())
    chromeVisible = false
  }

  /** Keys, also forwarded from content documents. With a card open: Esc closes, `t` its
   *  Translation, `e` show-all; Tab, a lone Shift/CapsLock, Cmd/Ctrl/Alt chords (Cmd-C) pass;
   *  Cmd-Z undoes; any other key only dismisses. */
  let heldDismiss = false
  // Control/Alt/Meta never get past `!plain`; Tab has its own case.
  const MODIFIERS = new Set(['Shift', 'CapsLock'])
  function onKey(e: KeyboardEvent) {
    const t = e.target as Element | null
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey
    const k = e.key.toLowerCase()
    // A held t/e toggles once, not on every auto-repeat (each one relayouts and saves).
    if (plain && session.open && (k === 't' || (k === 'e' && hasEnglish))) {
      e.preventDefault()
      if (e.repeat) return
      return k === 't' ? session.toggleTranslation() : toggleEnglish()
    }
    if (undoFromKeyboard(e)) return
    if (t?.closest?.('.popup') && e.key !== 'Escape') return // keys scroll the focused card
    if (status !== 'ready' || !controller || e.defaultPrevented) return
    if (!plain || anySheetOpen) return // a sheet owns the keyboard
    if (t?.closest?.('input, textarea, select, [contenteditable]')) return
    const turn = (go: () => Promise<void>) => turnByKey(e, go)
    switch (e.key) {
      case 'ArrowLeft':
        return turn(() => controller!.goLeft())
      case 'ArrowRight':
        return turn(() => controller!.goRight())
      case 'PageDown':
      case 'ArrowDown':
        return turn(() => controller!.goForward())
      case 'PageUp':
      case 'ArrowUp':
        return turn(() => controller!.goBackward())
      case ' ':
        if (t?.closest?.('button')) return // Space activates a focused button
        return turn(() => (e.shiftKey ? controller!.goBackward() : controller!.goForward()))
      case 'Escape':
        e.preventDefault()
        if (!dismissOverlay()) chromeVisible = !chromeVisible
        return
      case 'Tab':
        if (session.open) session.focus = true
        else if (!chromeVisible) {
          dismissOverlay() // the selection toolbar would float over the bars' sheets
          chromeVisible = true
        } else return
        return e.preventDefault()
    }
    if (MODIFIERS.has(e.key) || dismissOverlay()) return
    if (k === 'e' && hasEnglish && !e.repeat) toggleEnglish()
  }

  function turnByKey(e: KeyboardEvent, go: () => Promise<void>) {
    e.preventDefault()
    // A held key that dismissed an overlay doesn't then turn on its repeats.
    if (!e.repeat) heldDismiss = dismissOverlay()
    if (!heldDismiss && !(e.repeat && controller!.turning)) void go()
    if ((e.target as Element | null)?.closest?.('.bar')) chromeVisible = true // keyboard focus stays on the scrubber
  }
  /** The focused slider's Up/Down: forward/back in reading order, so the value moves with the key
   *  (onKey's Up/Down follow the page instead). Shares turnByKey's repeat/dismiss/chrome handling. */
  function step(dir: 1 | -1, e: KeyboardEvent) {
    if (status !== 'ready' || !controller) return
    turnByKey(e, () => (dir > 0 ? controller!.goForward() : controller!.goBackward()))
  }

  /** A tap on a bar's empty area hides the bars; a clicked button gives up focus (Space turns). */
  function dismissChromeFromBar(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest('button')
    if (!btn) chromeVisible = false
    else if (e.detail > 0) btn.blur()
  }

  let lastWidth = typeof window === 'undefined' ? 0 : window.innerWidth
  function onResize() {
    if (window.innerWidth === lastWidth) return
    lastWidth = window.innerWidth
    dismissOverlay()
  }

  function seek(frac: number) {
    userInteracted = true
    dismissOverlay()
    controller?.goToFraction(frac).catch((err) => console.warn('Could not seek', err))
  }

  // Settings reach the engine through these; the controller applies its own at construction.
  $effect(() => {
    void [appearance.resolved, settings.fontScale, settings.lineHeight, settings.fontFamily, settings.marginScale]
    untrack(() => controller?.applyAppearance(settings))
  })
  // A writing-mode change rebuilds the controller in place (the Display popover stays open).
  $effect(() => {
    void settings.writingMode
    untrack(() => bookFile && controller && start(bookFile, controller.lastCFI).catch((err) => console.warn('Could not re-open the book', err)))
  })
  // Show-all English: the card's Translation follows it, and the page is kept (applyAppearance).
  let englishSeen = false
  $effect(() => {
    void settings.showEnglish
    untrack(() => {
      if (!englishSeen) return void (englishSeen = true)
      if (!controller || opening) return
      dismissOverlay()
      controller.applyAppearance(settings)
      maybeHintSideways()
    })
  })
  $effect(() => {
    if (dict.ready) untrack(() => void warmupLookup())
  })

  let openGen = 0
  let opening = false
  async function start(file: File, cfi?: string) {
    const gen = ++openGen
    opening = true
    dismissOverlay()
    // hasEnglish is kept: a rebuild re-opens the same book (first mount starts false), and
    // resetting it would remount the Display popover's Translation section and the top bar.
    controller?.destroy()
    const c = (controller = new ReaderController(host, settings, {
      onRelocate, onTap, onTurn, onSelection, onKey, onExternalLink, dismissOverlay,
      onSelectionCleared: () => (sel = null),
      onLink: () => jumpTo(),
      onEnglish: () => (hasEnglish = true),
    }))
    const englishAtOpen = settings.showEnglish
    // Before open: each section then draws its own highlights as it loads.
    c.setHighlights(annotations.items.filter((a) => a.kind === 'highlight').map((a) => a.cfi))
    await c.open(file, cfi, fraction)
    if (gen !== openGen || destroyed) return
    opening = false
    // A Show English toggle during open was skipped by its effect; restyle only then.
    if (settings.showEnglish !== englishAtOpen) c.applyAppearance(settings)
    toc = c.view.book?.toc ?? []
    sectionFractions = c.view.getSectionFractions()
    chapters = chapterStarts(toc, sectionFractions, (h) => c.view.book.resolveHref(h))
    maybeHintSideways()
  }

  // Shed the worker's resident trie only after a long backgrounding (iOS kills memory-heavy
  // hidden tabs). Not on every hide: taps during a rebuild fall back to greedy segmentation.
  let disposeTimer: number | undefined
  function onVisibility() {
    clearTimeout(disposeTimer)
    if (document.hidden) {
      disposeTimer = window.setTimeout(() => document.hidden && disposeLookup(), 60_000)
    } else {
      // iOS may have reclaimed the worker without an onerror; re-warm a dead one.
      void pingLookup().then((alive) => {
        if (!alive && !destroyed && !document.hidden && dict.ready) void warmupLookup()
      })
    }
  }

  let hintId = 0
  // The hint has done its job once a card opens; it would otherwise sit under the card.
  $effect(() => {
    if (session.open && hintId && toast.current?.id === hintId) dismissToast()
  })
  function showFirstHint() {
    // Storage can throw (disabled, quota): a successful open must not become an error.
    try {
      if (localStorage.getItem('tsuzuri:hinted')) return
      localStorage.setItem('tsuzuri:hinted', '1')
    } catch {}
    hintId = showToast({
      message:
        tapVerb() === 'Click'
          ? 'Click a word to define · ←/→ or Space to turn · Esc for menus'
          : 'Tap a word to define · swipe to turn · tap an edge for menus',
      duration: 6000,
    })
  }

  /** DEV-only hook: the content document is in a closed shadow DOM, so the harness has no
   *  other way in. Tree-shaken from production. */
  const devHook = {
    get doc(): Document | null { return controller?.view.renderer?.getContents?.()?.[0]?.doc ?? null },
    get controller() { return controller },
    get dictState() { return session.state },
    extractTextAt,
    lookupAt: (text: string, offset: number) => lookupOutcome(text, offset).then((o) => (o.kind === 'hit' ? o.result : null)),
  }

  onMount(async () => {
    prefetchEngine()
    // Publish the installed dictionary's state now; otherwise `dict.ready` waits for Settings.
    void getDb().catch(() => {})
    setHighlightPainter(bookId, (cfi) => void controller?.addHighlight(cfi).catch(() => {}))
    try {
      const all = [getBookMeta(bookId), getBookFile(bookId), loadProgress(bookId), loadAnnotations(bookId)] as const
      const [m, file, progress] = await Promise.all(all)
      if (destroyed) return
      // Meta without bytes: the blob was evicted (e.g. WebKit's 7-day rule).
      if (!file) throw new Error('Book file not found on this device.')
      meta = m ?? null
      if (progress) {
        if (Number.isFinite(progress.fraction)) fraction = progress.fraction
        currentCFI = progress.cfi ?? ''
        if (progress.label) sectionLabel = progress.label
      }
      await start(file, progress?.cfi)
      if (destroyed) return
      bookFile = file
      status = 'ready'
      if (import.meta.env.DEV) (window as any).__tsuzuri = devHook
      showFirstHint()
    } catch (err) {
      if (destroyed) return
      console.error(err)
      openError = friendlyOpenError(err)
      status = 'error'
    }
  })

  onDestroy(() => {
    destroyed = true
    setHighlightPainter(bookId, null)
    clearTimeout(disposeTimer)
    dismissOverlay()
    controller?.destroy()
    controller = null
    disposeLookup()
    clearAnnotations()
    if (import.meta.env.DEV) delete (window as any).__tsuzuri
  })
</script>

<svelte:window onkeydown={onKey} onresize={onResize} />
<svelte:document onvisibilitychange={onVisibility} />

<!-- inert while a sheet is up: focus and taps stay in the dialog (sheets and the card are siblings). -->
<div class="reader" inert={anySheetOpen} onclickcapture={guardGhostClick}>
  <div class="view-host" bind:this={host}></div>

  {#if status === 'loading'}
    <LoadingScreen title={loadingTitle} onback={openShelf} />
  {:else if status === 'error'}
    <div class="overlay">
      <StateMessage
        icon="book"
        title={openError.title}
        body={openError.body}
        primary={{ label: 'Back to Library', run: openShelf }}
        secondary={{ label: 'Remove from Library', run: () => (trashBook(bookId), openShelf()) }}
      />
    </div>
  {/if}

  {#if status === 'ready' && isBookmarked && !chromeVisible}
    <div class="ribbon" class:rtl={rtlBook} aria-hidden="true"></div>
  {/if}

  {#if status === 'ready' && chromeVisible}
    <!-- The capsules stay inside the chrome-toggle band (inChromeToggleBand). -->
    <header
      class="bar top glass"
      class:three={hasEnglish}
      role="presentation"
      onclick={dismissChromeFromBar}
      in:fly={{ y: -16, duration: dur(DUR.base), easing: cubicOut }}
      out:fly={{ y: -12, duration: dur(DUR.fast) }}
    >
      <div class="group start">
        <button class="icon-btn" onclick={openShelf} aria-label="Library"><Icon name="chevron-left" /></button>
      </div>
      <div class="title" lang="ja">{meta?.title ?? ''}</div>
      <div class="group end">
        {#if hasEnglish}
          <button class="icon-btn" class:on={settings.showEnglish} onclick={toggleEnglish} aria-label="Show English" title="Show English (E)" aria-pressed={settings.showEnglish}>
            <Icon name="languages" />
          </button>
        {/if}
        <button class="icon-btn" onclick={() => (annotationsOpen = true)} aria-label="Highlights & Bookmarks">
          <Icon name="annotations" />
        </button>
        <button bind:this={displayBtn} class="icon-btn" onclick={() => (settingsOpen = true)} aria-label="Display settings">
          <Icon name="aa" />
        </button>
      </div>
    </header>

    <footer
      class="bar bottom glass"
      role="presentation"
      onclick={dismissChromeFromBar}
      in:fly={{ y: 16, duration: dur(DUR.base), easing: cubicOut }}
      out:fly={{ y: 12, duration: dur(DUR.fast) }}
    >
      <button class="icon-btn" onclick={() => (tocOpen = true)} aria-label="Contents"><Icon name="list" /></button>
      <div class="progress">
        <ProgressScrubber {fraction} {sectionLabel} labelAt={(f) => previewLabel(chapters, sectionFractions, f, fraction, sectionLabel)} onseek={seek} onstep={step} rtl={rtlBook} />
      </div>
      <button class="icon-btn" class:on={isBookmarked} onclick={toggleBookmark} aria-label={isBookmarked ? 'Remove bookmark' : 'Add bookmark'}>
        <Icon name="bookmark" fill={isBookmarked} />
      </button>
    </footer>
  {/if}

  <!-- Not under a card or toast, which would half-cover it. -->
  {#if status === 'ready' && !chromeVisible && !session.open && !toast.current}
    <div class="page-pct" aria-hidden="true" transition:fade={{ duration: dur(DUR.fast) }}>{Math.round(fraction * 100)}%</div>
  {/if}
</div>

{#snippet loadFailed()}
  <p class="load-failed">Couldn’t load this panel. <button class="btn" onclick={() => location.reload()}>Reload</button></p>
{/snippet}

<Sheet bind:open={tocOpen} title="Contents">
  {#await import('./TocSheet.svelte') then m}
    <m.default {toc} currentId={currentTocId} onnavigate={jumpTo} />
  {:catch}{@render loadFailed()}
  {/await}
</Sheet>

<Sheet bind:open={settingsOpen} title="Display" variant="popover" anchor={displayBtn}>
  {#await import('./ReaderSettings.svelte') then m}<m.default {hasEnglish} />{:catch}{@render loadFailed()}{/await}
</Sheet>

<Sheet bind:open={annotationsOpen} title="Highlights & Bookmarks">
  {#await import('./AnnotationsPanel.svelte') then m}<m.default onnavigate={jumpTo} onremove={onRemoveAnnotation} />{:catch}{@render loadFailed()}{/await}
</Sheet>

<DictionaryPopup {session} onsave={saveWord} onremove={unsaveWord} />

<SelectionToolbar open={!!sel} rect={sel?.rect} {vertical} canHighlight={!!sel && !selectionIsEnglish(sel.range)} onHighlight={createHighlight} onCopy={copySelection} />

<style>
  .load-failed {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    padding: var(--sp-4) 0;
    color: var(--ink-soft);
    font-size: var(--fs-callout);
  }
  .reader {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    /* Not `inset: 0`: a cold iOS standalone launch under-reports the viewport height
       (see services/viewport.ts). 100dvh is the pre-JS fallback. */
    height: var(--app-height, 100dvh);
    background: var(--paper);
    overflow: hidden;
    /* No double-tap zoom: taps and swipes bail while the viewport is scaled. */
    touch-action: manipulation;
  }
  .view-host {
    position: absolute;
    inset: 0;
    padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
    box-sizing: border-box;
  }

  /* Both capsules must fit inside the chrome-toggle band (12% of vh, 112–160px). */
  .bar {
    position: absolute;
    z-index: var(--z-bars);
    left: calc(var(--safe-left) + var(--sp-2));
    right: calc(var(--safe-right) + var(--sp-2));
    min-height: 48px;
    padding: 2px var(--sp-1);
    border-radius: var(--r-full);
    /* An iOS long-press on the title or caption must not start a native selection. */
    -webkit-user-select: none;
    user-select: none;
    -webkit-touch-callout: none;
  }
  .bar.top {
    top: calc(var(--safe-top) + var(--sp-1));
    display: grid;
    /* Symmetric side tracks keep the title optically centred however long it is. */
    grid-template-columns: minmax(92px, 1fr) minmax(0, auto) minmax(92px, 1fr);
    align-items: center;
  }
  /* Three trailing buttons (English toggle): widen both side tracks to keep the title centred. */
  .bar.top.three {
    grid-template-columns: minmax(136px, 1fr) minmax(0, auto) minmax(136px, 1fr);
  }
  .group {
    display: flex;
    align-items: center;
  }
  .group.end {
    justify-content: flex-end;
  }
  .title {
    min-width: 0;
    padding: 0 var(--sp-2);
    text-align: center;
    font-size: var(--fs-body);
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar.bottom {
    bottom: calc(var(--safe-bottom) + var(--sp-1));
    display: flex;
    align-items: center;
    gap: var(--sp-1);
  }
  .progress {
    flex: 1;
    min-width: 0;
    display: flex;
  }

  .page-pct {
    position: absolute;
    left: 50%;
    bottom: calc(var(--safe-bottom) + var(--sp-2));
    transform: translateX(-50%);
    z-index: var(--z-readout);
    pointer-events: none;
    padding: 2px var(--sp-2);
    font-size: var(--fs-caption);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.03em;
    color: var(--ink-faint);
  }

  .ribbon {
    position: absolute;
    top: 0;
    right: calc(var(--safe-right) + var(--sp-7));
    z-index: var(--z-ribbon);
    width: 14px;
    height: calc(var(--safe-top) + 30px);
    pointer-events: none;
    background: var(--accent);
    clip-path: polygon(0 0, 100% 0, 100% 100%, 50% calc(100% - 6px), 0 100%);
    transform-origin: top center;
    animation: ribbon-in var(--dur-slow) var(--ease-spring);
  }
  .ribbon.rtl {
    right: auto;
    left: calc(var(--safe-left) + var(--sp-7));
  }
  @keyframes ribbon-in {
    from {
      transform: scaleY(0);
    }
  }

  @media (min-width: 768px) and (min-height: 500px) {
    .bar {
      left: 50%;
      right: auto;
      width: min(760px, calc(100vw - 2 * var(--sp-4) - var(--safe-left) - var(--safe-right)));
      /* `translate`, not `transform`: the fly transition animates `transform`. */
      translate: -50% 0;
      min-height: 52px;
      padding: var(--sp-1);
    }
    .bar.top {
      top: calc(var(--safe-top) + var(--sp-3));
      grid-template-columns: minmax(100px, 1fr) minmax(0, auto) minmax(100px, 1fr);
    }
    .bar.top.three {
      grid-template-columns: minmax(148px, 1fr) minmax(0, auto) minmax(148px, 1fr);
    }
    .bar.bottom {
      bottom: calc(var(--safe-bottom) + var(--sp-3));
    }
    .title {
      font-size: var(--fs-callout);
    }
  }

  .overlay {
    position: absolute;
    inset: 0;
    z-index: var(--z-overlay);
    display: grid;
    place-content: center;
    background: var(--paper);
  }
</style>
