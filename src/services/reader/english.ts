/**
 * English translation state for the open book (docs/translation.md): detection, show-all,
 * the page kept across its reflow, and the unit English the card shows (`englishFor`).
 * The stylesheet itself is `appearanceCSS`.
 */
import { EN_META_SELECTOR, englishAncestor, packageHasEnglish, textBeside, unitEnglish, type TextPoint } from '../translation'
import type { FoliateView } from './types'

export class EnglishState {
  #view: FoliateView
  #onEnglish: () => void
  /** The book carries English: the package meta, or a loaded section's meta. */
  #has = false
  /** `settings.showEnglish` as last applied. */
  #showAll: boolean

  constructor(view: FoliateView, showAll: boolean, onEnglish: () => void) {
    this.#view = view
    this.#showAll = showAll
    this.#onEnglish = onEnglish
  }

  get has(): boolean {
    return this.#has
  }

  /** The English the card shows for `node`'s unit: only while show-all is off. */
  englishFor(node: Node | null | undefined): Element | null {
    return this.#has && !this.#showAll ? unitEnglish(node) : null
  }

  #mark(): void {
    if (this.#has) return
    this.#has = true
    this.#onEnglish()
  }

  /** At open: package metadata, so `has` is known even on an untranslated cover. */
  detect(): void {
    if (packageHasEnglish(this.#view.book?.resources?.opf)) this.#mark()
  }

  /** A section loaded: its meta also counts (books built without the package meta). */
  onLoad(doc: Document): void {
    if (doc.querySelector(EN_META_SELECTOR)) this.#mark()
  }

  /** Before a stylesheet swap: if show-all changes, the page-centre character to keep
   *  (else `null`), for `keepPage` after. */
  setShowAll(on: boolean): TextPoint | null {
    if (on === this.#showAll) return null
    this.#showAll = on
    return this.#pageCentre()
  }

  /** Keep the page across show / hide all: foliate's own anchor can be stale, start in now
   *  hidden English or have its first rect on the previous page. So anchor on the sampled
   *  page-centre character, moved to the Japanese before it if it is English now hidden. */
  keepPage(at: TextPoint | null): void {
    if (!at) return
    try {
      let { node, offset } = at
      const en = englishAncestor(node)
      if (en && en.ownerDocument.defaultView?.getComputedStyle(en).display === 'none') {
        const t = textBeside(en, 'prev')
        if (!t?.data.length) return
        node = t
        offset = t.data.length - 1
      }
      const r = node.ownerDocument.createRange()
      r.setStart(node, offset)
      r.setEnd(node, offset + 1)
      this.#view.renderer?.scrollToAnchor?.(r)
    } catch {
      /* detached */
    }
  }

  /** The character under the centre of the view, if it is text. */
  #pageCentre(): TextPoint | null {
    const doc: Document | undefined = this.#view.renderer?.getContents?.()[0]?.doc
    const fr = (doc?.defaultView?.frameElement as HTMLElement | null | undefined)?.getBoundingClientRect()
    if (!doc || !fr) return null
    const host = this.#view.getBoundingClientRect()
    const x = host.left + host.width / 2 - fr.left
    const y = host.top + host.height / 2 - fr.top
    const any = doc as any
    let node: Node | null = null
    let offset = 0
    try {
      const r: Range | null = any.caretRangeFromPoint?.(x, y) ?? null
      if (r) ({ startContainer: node, startOffset: offset } = r)
      else {
        const p = any.caretPositionFromPoint?.(x, y)
        node = p?.offsetNode ?? null
        offset = p?.offset ?? 0
      }
    } catch {
      return null
    }
    if (node?.nodeType !== 3 || !(node as Text).data.length) return null
    return { node: node as Text, offset: Math.min(offset, (node as Text).data.length - 1) }
  }
}
