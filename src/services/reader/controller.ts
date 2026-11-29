// Side-effect import registers the <foliate-view> custom element.
import '../../vendor/foliate-js/view.js'
import { Overlayer } from '../../vendor/foliate-js/overlayer.js'
import { HIGHLIGHT_HEX, type ReaderSettings } from '../types'
import { clampOutOfEnglish, normalizeTextRange, selectionText } from '../translation'
import { EnglishState } from './english'
import { attachDocument, createWheelAccumulator, trackGestures, trackWheel, type Side, type WheelTurn } from './gestures'
import { HighlightPainter } from './highlights'
import { layoutFor, screenMin } from './layout'
import { appearanceCSS, readThemeTokens } from './styles'
import { PageTurner } from './turns'
import type { FoliateView, ReaderCallbacks } from './types'

/** Prefetch the chunks `view.open()` imports one inside another (no serial waterfall). */
export function prefetchEngine(): void {
  const swallow = () => {} // the real import retries
  void import('../../vendor/foliate-js/vendor/zip.js').catch(swallow)
  void import('../../vendor/foliate-js/epub.js').catch(swallow)
  void import('../../vendor/foliate-js/paginator.js').catch(swallow)
}

/** For DOM calls that throw on a torn-down view or a detached range. */
function attempt<T>(f: () => T): T | undefined {
  try {
    return f()
  } catch {
    return undefined
  }
}

const WORD = /\p{L}/u // kana, kanji, latin…
const NOT_READING = new Set(['rt', 'rp', 'script', 'style'])

/** Any reading text (a letter outside furigana and the book's English) under `n`. */
function hasWords(n: Node): boolean {
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 3 ? WORD.test((c as Text).data) : c.nodeType === 1 && reads(c as Element) && hasWords(c)) return true
  }
  return false
}
const reads = (el: Element) => !NOT_READING.has(el.localName) && !/(?:^|\s)tsuzuri-en(?:\s|$)/.test(el.getAttribute('class') ?? '')

/** A picture, not an inline gaiji or ornament (class "gaiji", or under ~2em = 64px both ways).
 *  Natural / attribute size: at `load` the iframe is still display:none, so there's no box. */
function isPicture(el: Element): boolean {
  if (/(?:^|\s)gaiji(?:\s|$)/.test(el.getAttribute('class') ?? '')) return false
  const img = el as HTMLImageElement
  const w = img.naturalWidth || parseFloat(el.getAttribute('width') ?? '')
  const h = img.naturalHeight || parseFloat(el.getAttribute('height') ?? '')
  return !(w < 64 && h < 64) // unknown (NaN): a picture
}

/** A cover / illustration page: a picture and no words. */
export function isImageOnly(body: Element | null): boolean {
  if (!body) return false
  const pictures = [...body.getElementsByTagName('img'), ...body.getElementsByTagName('svg')]
  return pictures.some(isPicture) && !hasWords(body)
}

/** Effective page direction: a forced writing mode decides it; on 'auto' the spine's, raised
 *  to rtl once a section turns out 縦書き (a spine without page-progression-direction), never
 *  lowered again (a mixed book must not flap). */
export function deriveBookDir(
  writingMode: ReaderSettings['writingMode'],
  spineDir: string | null | undefined,
  vertical: boolean,
  current: 'ltr' | 'rtl' = 'ltr',
): 'ltr' | 'rtl' {
  if (writingMode !== 'auto') return writingMode === 'vertical' ? 'rtl' : 'ltr'
  return spineDir === 'rtl' || current === 'rtl' || (!spineDir && vertical) ? 'rtl' : 'ltr'
}

/**
 * Owns the <foliate-view> for one open book: open, layout and appearance, and the wiring
 * between foliate's events and the helpers — gestures (`./gestures`), page turns
 * (`./turns`), highlights (`./highlights`), English (`./english`). A writing-mode change
 * builds a new controller (foliate reads the writing mode only on load).
 */
export class ReaderController {
  view: FoliateView
  #cb: ReaderCallbacks
  #settings: ReaderSettings
  lastCFI = ''
  bookDir: 'ltr' | 'rtl' = 'ltr'
  /** The spine's own page-progression-direction (foliate: null when absent), captured at
   *  open: `#setBookDir` overwrites `book.dir`, so it can't be read back afterwards. */
  #spineDir: string | null = null
  #docIndex = new WeakMap<Document, number>()
  #vertical = false
  #imageOnly = false
  #ac = new AbortController() // host gestures, foliate-view listeners
  /** Per content document: a swapped-out section's listeners must not live on `#ac`. */
  #docACs = new Map<Document, AbortController>()
  #turner: PageTurner
  #highlights: HighlightPainter
  #english: EnglishState
  #relocates = 0
  #lastRelocateKey = ''
  #lastRange: Range | undefined
  #navTarget: (() => Promise<unknown>) | null = null
  #navLoop: Promise<void> | null = null
  #wheel = createWheelAccumulator({ pageSize: () => this.view.clientHeight || innerHeight })
  #destroyed = false // re-checked after every await

  constructor(container: HTMLElement, settings: ReaderSettings, callbacks: ReaderCallbacks) {
    this.#settings = settings
    this.#cb = callbacks
    this.view = document.createElement('foliate-view') as FoliateView
    this.view.style.cssText = 'display:block;width:100%;height:100%'
    container.appendChild(this.view)
    this.#turner = new PageTurner(this.view, {
      go: (dir) => (dir === 'left' ? this.view.goLeft() : this.view.goRight()),
      atEdge: (dir) => this.#edge(dir).atEdge,
      alive: () => !this.#destroyed,
      relocates: () => this.#relocates,
      busy: () => this.#navLoop !== null,
    })
    this.#highlights = new HighlightPainter(this.view, () => this.lastCFI)
    this.#english = new EnglishState(this.view, settings.showEnglish, () => this.#cb.onEnglish?.())
  }

  /** 縦書き */
  get vertical(): boolean {
    return this.#vertical
  }

  get turning(): boolean {
    return this.#turner.turning
  }

  /** The English the card shows for `node`'s unit (`null` while show-all is on). */
  englishFor = (node: Node | null | undefined) => this.#english.englishFor(node)

  /** `fraction` (saved progress) is the fallback when `lastCFI` no longer resolves. */
  async open(file: File, lastCFI?: string, fraction?: number): Promise<void> {
    if (lastCFI) this.lastCFI = lastCFI // nearest-first hint for the first highlight sweep
    await this.view.open(file)
    if (this.#destroyed) return this.#closeBook()
    this.#spineDir = this.view.book?.dir ?? null
    this.#vertical = this.#expectVertical()
    this.#setBookDir()
    this.#english.detect()
    this.#wireView()
    this.applyAppearance(this.#settings)
    this.#attachHostGestures()
    try {
      await this.view.init({ lastLocation: lastCFI || undefined, showTextStart: true })
      // A stale CFI (an edited book) resolves to `{index: -1}`, which foliate takes as found
      // and renders nothing.
      if (!this.#destroyed && !this.view.renderer.getContents().length) {
        console.warn('Saved position not found; falling back', lastCFI)
        await (fraction !== undefined && fraction > 0 && fraction <= 1 ? this.view.goToFraction(fraction) : this.view.goToTextStart())
        if (!this.#destroyed && !this.view.renderer.getContents().length) throw new Error('No section could be displayed.')
      }
    } catch (err) {
      if (!this.#destroyed) throw err
    }
  }

  /** `deriveBookDir` from the captured `#spineDir`, written over `book.dir` (foliate's
   *  goLeft/goRight read it), so after open() `book.dir` is the effective direction, not the
   *  spine's. Called from open() and the load handler only. */
  #setBookDir(vertical = false): void {
    this.bookDir = deriveBookDir(this.#settings.writingMode, this.#spineDir, vertical, this.bookDir)
    const book = this.view.book
    if (book) book.dir = this.bookDir
  }

  /** Pre-load guess, so the first `applyLayout` isn't a wasted render; `load` corrects it.
   *  On 'auto', an rtl spine + Japanese language is almost always 縦書き. */
  #expectVertical(): boolean {
    const wm = this.#settings.writingMode
    if (wm !== 'auto') return wm === 'vertical'
    if (this.#spineDir !== 'rtl') return false
    const lang = this.view.book?.metadata?.language
    return /^ja(?:-|_|$)/i.test(String((Array.isArray(lang) ? lang[0] : lang) ?? ''))
  }

  #wireView(): void {
    const signal = this.#ac.signal
    this.view.addEventListener('relocate', (e: any) => {
      const d = e.detail
      this.#relocates++
      // A collapsed range is a transient re-anchor mid-crossing, not a page.
      if (d.range?.collapsed) return
      this.lastCFI = d.cfi
      this.#lastRange = d.range
      const atEnd = attempt(() => !!this.view.renderer?.atEnd)
      const fraction = typeof d.fraction === 'number' ? (atEnd ? 1 : d.fraction) : NaN // page start (PATCH 9)
      // foliate re-anchors 2-3 times per relayout with an identical result.
      const key = `${d.cfi}|${fraction}`
      if (key === this.#lastRelocateKey) return
      this.#lastRelocateKey = key
      this.#cb.onRelocate?.({ cfi: d.cfi, fraction, tocItem: d.tocItem })
    }, { signal })
    this.view.addEventListener('load', (e: any) => {
      const { doc, index } = e.detail
      this.#docIndex.set(doc, index)
      this.#english.onLoad(doc)
      // Before reading the writing mode and before foliate's getDirection.
      this.#applyIntendedWritingMode(doc)
      const imageOnly = isImageOnly(doc.body)
      if (imageOnly) doc.documentElement.setAttribute('data-tsz-imageonly', '')
      const el = doc.body ?? doc.documentElement
      const vertical = !!attempt(() => doc.defaultView.getComputedStyle(el).writingMode.startsWith('vertical'))
      if (vertical) this.#setBookDir(true) // the UI re-reads bookDir on the relocate that follows
      this.#applyPageProgression(doc, vertical || imageOnly)
      if (vertical !== this.#vertical || imageOnly !== this.#imageOnly) {
        this.#vertical = vertical
        this.#imageOnly = imageOnly
        this.#applyLayout(this.#settings, false)
      }
      // Out of the Tab order; keys typed in it are forwarded (onKey), so turns still work.
      const frame = doc.defaultView?.frameElement as HTMLElement | null
      if (frame) frame.tabIndex = -1
      this.#attachDocument(doc)
    }, { signal })
    this.view.addEventListener('create-overlay', (e: any) => {
      const index = e.detail?.index
      this.#highlights.drawSections(index === undefined ? this.#highlights.loadedIndices() : new Set([index]))
    }, { signal })
    this.view.addEventListener('draw-annotation', (e: any) => e.detail.draw(Overlayer.highlight, { color: HIGHLIGHT_HEX }), { signal })
    // While the card or the selection toolbar is open, a link tap only dismisses it.
    // Followed through #navigate, so it waits for a turn in flight instead of being dropped.
    this.view.addEventListener('link', (e: any) => {
      e.preventDefault()
      if (this.#cb.dismissOverlay?.()) return
      this.#cb.onLink?.()
      this.goTo(e.detail.href).catch((err) => console.warn('Could not follow link', err))
    }, { signal })
    this.view.addEventListener('external-link', (e: any) => {
      if (this.#cb.dismissOverlay?.()) return e.preventDefault()
      if (!this.#cb.onExternalLink) return
      e.preventDefault() // cancels foliate's window.open
      this.#cb.onExternalLink(e.detail.href_ ?? e.detail.href)
    }, { signal })
  }

  /** calibre marks 縦書き only by `class="vrtl"` on each root; on 'auto' only that explicit
   *  marker counts. Prepended so the book's own CSS still wins. */
  #applyIntendedWritingMode(doc: Document): void {
    if (this.#settings.writingMode !== 'auto') return
    if (!doc.documentElement?.classList.contains('vrtl')) return
    if (doc.querySelector('style[data-tsuzuri="intended-wm"]')) return
    const style = doc.createElement('style')
    style.dataset.tsuzuri = 'intended-wm'
    style.textContent = 'html{writing-mode:vertical-rl;}'
    doc.head?.insertBefore(style, doc.head.firstChild)
  }

  /** rtl spine, horizontal text: foliate orders columns by CSS direction (html + body), so
   *  flip the section rtl and pin the text back to ltr. A bare SVG page has no body or text. */
  #applyPageProgression(doc: Document, skip: boolean): void {
    if (this.bookDir !== 'rtl' || skip || !doc.body || doc.documentElement.dir === 'rtl') return
    doc.documentElement.dir = 'rtl'
    doc.body.setAttribute('dir', 'rtl')
    const style = doc.createElement('style')
    style.dataset.tsuzuri = 'ltr-text'
    style.textContent = 'p,div,h1,h2,h3,h4,h5,h6,li,blockquote,dd,dt,figcaption,td,th{direction:ltr;}'
    doc.head?.appendChild(style)
  }

  /** Re-applies the layout (font size, line height and margins feed it) and the injected
   *  stylesheet; a show-all change keeps the page. */
  applyAppearance(s: ReaderSettings): void {
    this.#settings = s
    const keep = this.#english.setShowAll(s.showEnglish)
    // Styles first: the layout write renders, and must lay out with the new stylesheet.
    this.view.renderer?.setStyles?.(appearanceCSS(s, readThemeTokens()))
    this.#applyLayout(s)
    this.#english.keepPage(keep)
  }

  /** Writes only changed attributes; the `max-inline-size` write renders, so it goes last.
   *  The geometry depends on the screen, not the viewport: no resize handling. */
  #applyLayout(s: ReaderSettings, render = true): void {
    this.#settings = s
    const r = this.view.renderer
    if (!r) return
    const L = layoutFor(s, screenMin(), { vertical: this.#vertical, imageOnly: this.#imageOnly })
    let changed = false
    const write = (name: string, value: string) => {
      if (r.getAttribute(name) === value) return
      r.setAttribute(name, value)
      changed = true
    }
    write('margin', `${L.margin}px`)
    write('gap', `${L.gap}%`)
    write('max-column-count', `${L.columns}`)
    write('max-block-size', `${L.block}px`)
    const inline = `${L.inline}px`
    if (r.getAttribute('max-inline-size') !== inline || (changed && render)) r.setAttribute('max-inline-size', inline)
  }

  /** `close()` doesn't destroy the Book, whose Loader holds a blob URL per resource. */
  #closeBook(): void {
    const book = this.view.book
    attempt(() => this.view.close())
    attempt(() => book?.destroy?.())
  }

  /** Direction-aware turns (foliate's goLeft/goRight honour `book.dir`); forward/backward
   *  are reading order (Space / Shift-Space). */
  goLeft = () => this.#turn('left')
  goRight = () => this.#turn('right')
  goForward = () => this.#turn(this.bookDir === 'rtl' ? 'left' : 'right')
  goBackward = () => this.#turn(this.bookDir === 'rtl' ? 'right' : 'left')

  #turn(dir: Side): Promise<void> {
    this.#cb.onTurn?.()
    return this.#turner.turn(dir)
  }

  /** `atEdge`: nowhere to turn `dir` to; `crosses`: the turn changes section. */
  #edge(dir: Side): { atEdge: boolean; crosses: boolean } {
    const r = this.view.renderer
    const forward = (dir === 'left') === (this.bookDir === 'rtl')
    const e = attempt(() => (forward ? [r?.atEnd, r?.page >= r?.pages - 2] : [r?.atStart, r?.page <= 1]))
    return { atEdge: !!e?.[0], crosses: !!e?.[1] }
  }

  goTo = (target: string | number) => this.#navigate(() => this.view.goTo(target))
  goToFraction = (frac: number) => this.#navigate(() => this.view.goToFraction(Math.max(0, Math.min(1, frac))))

  /** Latest target wins. A pending turn is dropped and one in flight finishes first
   *  (foliate drops a goTo while its turn holds the lock); turns meanwhile are dropped. */
  #navigate(go: () => Promise<unknown>): Promise<void> {
    this.#turner.cancel()
    this.#navTarget = go
    this.#navLoop ??= (async () => {
      try {
        await this.#turner.idle()
        while (this.#navTarget && !this.#destroyed) {
          const target = this.#navTarget
          this.#navTarget = null
          try {
            await target()
          } catch (err) {
            if (!this.#navTarget) throw err // only the last target's failure is the caller's
          }
        }
      } finally {
        this.#navLoop = null
      }
    })()
    return this.#navLoop
  }

  /** CFI for a range in a loaded content document: snapped to its text, ends inside English
   *  clamped to the Japanese (`null` if nothing remains), so it equals the untranslated book's. */
  cfiForSelection(doc: Document, range: Range): string | null {
    const index = this.#docIndex.get(doc)
    if (index === undefined) return null
    return attempt(() => {
      const n = normalizeTextRange(range)
      const r = n && clampOutOfEnglish(n)
      return r ? this.view.getCFI(index, r) : null
    }) ?? null
  }

  /** The start of the current page's text (a bookmark label). */
  currentSnippet(): string {
    const r = this.#lastRange
    return ((r && attempt(() => selectionText(r))) || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  }

  /** A temporary CSS Custom Highlight on the looked-up word, built in the iframe's realm. */
  markLookup(doc: Document, range: Range | null): void {
    const win = doc.defaultView as { Highlight?: new (...r: Range[]) => unknown; CSS?: { highlights?: Map<string, unknown> } } | null
    const reg = win?.CSS?.highlights
    const H = win?.Highlight
    if (!reg || typeof H !== 'function') return
    attempt(() => (range ? reg.set('tsz-lookup', new H(range)) : reg.delete('tsz-lookup')))
  }

  /** The saved highlight under content-doc point (x, y), via the overlayer's hit-test. */
  highlightAt(doc: Document, x: number, y: number): { cfi: string; range: Range } | null {
    const c = attempt(() => this.view.renderer?.getContents?.().find((c: any) => c.doc === doc))
    const [cfi, range] = c?.overlayer?.hitTest({ x, y }) ?? []
    return cfi ? { cfi, range } : null
  }

  addHighlight = (cfi: string) => this.#highlights.add(cfi)
  removeHighlight = (cfi: string) => this.#highlights.remove(cfi)
  /** Call before `open()`: each section then draws its share on `create-overlay`. */
  setHighlights = (cfis: Iterable<string>) => this.#highlights.set(cfis)
  clearSelection = () => void attempt(() => this.view.deselect())

  /** Idempotent, safe mid-open (an `open()` in flight closes what it made), and no
   *  callback fires afterwards. */
  destroy() {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#navTarget = null
    this.#highlights.cancel()
    this.#turner.cancel()
    for (const ac of this.#docACs.values()) ac.abort()
    this.#ac.abort()
    this.#closeBook()
    this.view.remove()
  }

  #turnTo = (t: WheelTurn) => void (t === 'forward' ? this.goForward() : t === 'backward' ? this.goBackward() : this.#turn(t))
  #surface = { turn: this.#turnTo, crosses: (side: Side) => this.#edge(side).crosses, wheel: this.#wheel }

  /** The iframe covers only the text column; margin events bubble to the host (iframe
   *  events don't, so nothing is handled twice). */
  #attachHostGestures() {
    const onTap = (e: PointerEvent) =>
      this.#cb.onTap?.({ doc: null, ix: 0, iy: 0, px: e.clientX, py: e.clientY, pointerType: e.pointerType })
    trackGestures(this.view, { ...this.#surface, onTap }, this.#ac.signal)
    trackWheel(this.view, { ...this.#surface, ...this.#cb }, this.#ac.signal)
  }

  #attachDocument(doc: Document) {
    for (const [d, ac] of this.#docACs) {
      if (d !== doc && d.defaultView) continue // keep live documents
      ac.abort()
      this.#docACs.delete(d)
    }
    const ac = new AbortController()
    this.#docACs.set(doc, ac)
    attachDocument(doc, { ...this.#surface, ...this.#cb }, ac.signal)
  }
}
