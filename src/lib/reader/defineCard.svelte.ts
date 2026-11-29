/** The dictionary card's session (reader-engine.md §8, §11): one keyed lookup at a time, the
 *  match's CFI, auto-save and the unit's Translation. Create during component init (effects). */
import { untrack } from 'svelte'
import { settings } from '../../stores/settings.svelte'
import { dict } from '../../stores/dict.svelte'
import { annotations, highlightAt, savedRecord } from '../../stores/annotations.svelte'
import type { ReaderController, TapInfo } from '../../services/reader'
import { extractTextAt, rangeForSpan, rubyReadings, type CharPosition } from '../../services/jp/extract'
import { lookupOutcome, disposeLookup, type LookupOutcome, type LookupResult } from '../../services/jp/lookupClient'
import type { RubySpan } from '../../services/jp/lookupTypes'
import { autoSaveable } from '../../services/jp/vocab'
import { UNIT_HIGHLIGHT, unitStart, frameRectToTop } from '../../services/translation'
import { wordAnchor, type AnchorRect } from '../util/anchoredPosition'

export interface DefineDeps {
  controller: () => ReaderController | null
  englishFor: (node: Node | null | undefined) => Element | null // null: none, or show-all on
  addHighlight: (cfi: string, text: string, headword?: string) => void // Reader's paint + record path
}

const rectsInTop = (doc: Document, range: Range) => [...range.getClientRects()].map((r) => frameRectToTop(doc.defaultView?.frameElement, r))

export class DefineSession {
  open = $state(false)
  anchor = $state.raw<AnchorRect | null>(null)
  vertical = $state(false)
  focus = $state(false) // a one-shot request to move focus into the card (Tab)
  key = $state(0)
  text = $state('')
  tapOffset = $state(0)
  ruby = $state.raw<RubySpan[]>([])
  outcome = $state.raw<'loading' | LookupOutcome>('loading')
  cfi = $state('') // the match's (or the reopened highlight's) CFI
  word = $state('')
  headword = $state('')
  justSaved = $state(false) // this very tap saved the word: removing it is silent
  translation = $state('') // the tapped unit's English ('' = none)
  translationOpen = $state(false)
  doc: Document | null = null // a fresh tap's live DOM (not reactive; released on close)
  positions: CharPosition[] = []
  #english: Element | null = null
  #tint = $state.raw<{ doc: Document; range: Range } | null>(null) // the looked-up word (tsz-lookup)
  #expanded: WeakRef<Element> | null = null // the unit whose Translation was left open: its next card opens expanded
  #deps: DefineDeps

  constructor(deps: DefineDeps) {
    this.#deps = deps
    $effect(() => {
      // The pending lookup runs as soon as the dictionary is queryable.
      if (dict.ready) untrack(() => this.open && this.outcome === 'loading' && void this.runLookup())
    })
    // The looked-up word's neutral tint, but not over a saved word here: on yellow it reads olive.
    $effect(() => {
      const t = this.open ? this.#tint : null
      if (!t || (void annotations.items, savedRecord(this.cfi))) return
      const c = untrack(() => this.#deps.controller())
      c?.markLookup(t.doc, t.range)
      return () => c?.markLookup(t.doc, null)
    })
    // While the Translation is open, mark its unit's Japanese (CSS Custom Highlight: paint only).
    $effect(() => {
      void this.key
      const en = this.open && this.translationOpen ? this.#english : null
      const win = en?.ownerDocument.defaultView as (Window & { CSS?: any; Highlight?: any }) | null
      if (!en || !win?.CSS?.highlights || !win.Highlight) return
      const r = en.ownerDocument.createRange()
      r.setStartBefore(unitStart(en))
      r.setEndBefore(en)
      win.CSS.highlights.set(UNIT_HIGHLIGHT, new win.Highlight(r))
      return () => void win.CSS.highlights.delete(UNIT_HIGHLIGHT)
    })
  }

  get needsDownload(): boolean {
    return !dict.ready
  }
  get result(): LookupResult | null {
    return this.outcome !== 'loading' && this.outcome.kind === 'hit' ? this.outcome.result : null
  }
  /** Follows the store, so Undo and panel deletes reflect at once. */
  get record() {
    return void annotations.items, this.cfi ? savedRecord(this.cfi, this.headword || undefined) : undefined
  }
  get state() { // the e2e view (`__tsuzuri.dictState`)
    const { open, needsDownload, translation, translationOpen } = this
    return { open, result: this.result && { entries: this.result.entries }, needsDownload, translation, translationOpen }
  }

  /** A tap on Japanese text; `cfi` is an enclosing highlight, kept so a miss (萌香) stays removable. */
  define(tap: TapInfo, cfi = ''): boolean {
    const ex = tap.doc && extractTextAt(tap.doc, tap.ix, tap.iy)
    if (!tap.doc || !ex) return false
    const g = rangeForSpan(tap.doc, ex.positions, ex.tapOffset, ex.tapOffset + 1)?.getBoundingClientRect()
    const anchor = g && (g.width || g.height) ? frameRectToTop(tap.doc.defaultView?.frameElement, g) : { left: tap.px, top: tap.py, right: tap.px, bottom: tap.py }
    const { text, tapOffset, positions } = ex
    this.#show({ text, tapOffset, cfi, ruby: rubyReadings(positions), doc: tap.doc, positions }, anchor, positions[tapOffset]?.node)
    return true
  }

  /** A tap on an existing highlight (no Japanese under it): its card, without furigana. */
  showHighlight({ cfi, range }: { cfi: string; range: Range }): void {
    // The stored word: a range over ruby stringifies with furigana (決けっ心).
    const word = highlightAt(cfi)?.text || range.toString()
    const doc = range.startContainer.ownerDocument
    const anchor = (doc && wordAnchor(rectsInTop(doc, range), null, !!this.#deps.controller()?.vertical)) ?? { left: 0, top: 0, right: 0, bottom: 0 }
    this.#show({ text: word, tapOffset: 0, cfi, word }, anchor, range.startContainer)
  }

  #show(o: Partial<Pick<DefineSession, 'text' | 'tapOffset' | 'cfi' | 'word' | 'ruby' | 'doc' | 'positions'>>, anchor: AnchorRect, node?: Node) {
    const vertical = this.#deps.controller()?.vertical ?? false
    this.#tint = null
    const reset = { text: '', tapOffset: 0, ruby: [], cfi: '', word: '', headword: '', justSaved: false, doc: null, positions: [] }
    Object.assign(this, reset, o, { key: this.key + 1, open: true, anchor, vertical })
    this.#english = this.#deps.englishFor(node)
    this.translation = this.#english?.textContent?.trim() ?? ''
    // Without a dictionary the translation is all this tap can give.
    this.translationOpen = !!this.translation && (this.needsDownload || this.#english === this.#expanded?.deref())
    if (!this.translationOpen) this.#expanded = null
    void this.runLookup()
  }

  async runLookup(): Promise<void> {
    this.outcome = 'loading'
    if (!dict.ready) return
    const key = this.key
    const out = await lookupOutcome(this.text, this.tapOffset, this.ruby)
    if (!this.open || key !== this.key) return
    this.outcome = out
    if (out.kind !== 'hit' || !out.result.entries.length) return
    this.headword = out.result.entries[0].headword
    this.#markMatch(out.result)
  }

  /** The match's CFI, re-anchor to it, and auto-save it: never inside a saved record or a
   *  heading, nor what autoSaveable rejects. Synchronous, so a newer card isn't overwritten. */
  #markMatch(res: LookupResult) {
    const { doc, positions: pos } = this
    const controller = this.#deps.controller()
    if (!controller || !doc || !pos.length) return
    const start = res.matchStart
    const end = start + res.matchLength
    const range = rangeForSpan(doc, pos, start, end)
    const cfi = range && controller.cfiForSelection(doc, range)
    if (!range || !cfi) return
    // Not range.toString(): a range over ruby splices in the furigana (決けっ心).
    const ch = (i: number) => (pos[i] ? pos[i].node.data.charAt(pos[i].offset) : '')
    const word = pos.slice(start, end).map((_, i) => ch(start + i)).join('')
    this.anchor = wordAnchor(rectsInTop(doc, range), this.anchor, this.vertical) ?? this.anchor
    this.#tint = { doc, range }
    this.cfi = cfi
    this.word = word
    // Headings and contents/links are labels, not reading.
    const label = !!pos[start]?.node.parentElement?.closest('h1,h2,h3,h4,h5,h6,nav,a[href]')
    if (!settings.highlightLookups || label || savedRecord(cfi, this.headword)) return
    if (!autoSaveable(word, res.entries, ch(start - 1), ch(end))) return
    this.#deps.addHighlight(cfi, word, this.headword)
    this.justSaved = true
  }

  /** Expand / collapse the Translation (no-op without one). The page never changes. */
  toggleTranslation(): void {
    if (!this.translation) return
    this.translationOpen = !this.translationOpen
    this.#expanded = this.translationOpen && this.#english ? new WeakRef(this.#english) : null
  }

  /** The card's first placement: too little room beside the word starts it collapsed. */
  placed(room: number): void {
    if (room < 220) this.translationOpen = false
  }

  retry(): void {
    disposeLookup()
    void this.runLookup()
  }

  close(): void {
    this.#tint = null
    Object.assign(this, { open: false, anchor: null, focus: false, doc: null, positions: [] })
    this.#english = null
  }
}
