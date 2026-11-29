/** The glyph under a tap (resolved geometrically: the caret is only a seed) and the Japanese
 *  run around it, furigana excluded. Inserted English (`.tsuzuri-en`) is never read and
 *  bounds the run. */
import type { RubySpan } from './lookupTypes'
import { englishAncestor, isEnglish } from '../translation'

export interface Extracted {
  text: string
  tapOffset: number
  /** DOM location of each `text[i]`: the only safe bridge back to a Range across ruby. */
  positions: CharPosition[]
}

export interface CharPosition {
  node: Text
  offset: number
}

const MAX_BEFORE = 12
const MAX_AFTER = 16

/** Kana but ・ (ジョン・スミス), 々〆〇, CJK Ext-A + Unified + Compatibility + the astral
 *  extensions (𠮟). Keep the escapes: U+F900 looks identical to U+8C48. */
const WORD_CHAR = /^[\u3040-\u30FA\u30FC-\u30FF\u3005-\u3007\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{3FFFF}]$/u
/** Digits join a run (１２月 keeps its number) but a tap on one defines nothing. */
const RUN_CHAR = /^[\u3040-\u30FA\u30FC-\u30FF\u3005-\u3007\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{3FFFF}0-9０-９]$/u
const OPENING = '「『（〈《【〔“'

/** Elements a run never crosses (an inline gaiji `<img>` is a character it can't see). */
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'BR', 'CAPTION', 'DD', 'DETAILS',
  'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2',
  'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'HTML', 'IMG', 'LI', 'MAIN', 'NAV', 'OL', 'P',
  'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
])

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/** The UTF-16 offset where the glyph covering `data[i]` starts (back over a low surrogate). */
function glyphStart(data: string, i: number): number {
  return i > 0 && isLow(data.charCodeAt(i)) && isHigh(data.charCodeAt(i - 1)) ? i - 1 : i
}

/** The whole glyph (one code point, 1–2 UTF-16 units) covering `data[i]`. */
function glyphAt(data: string, i: number): string {
  const cp = data.codePointAt(glyphStart(data, i))
  return cp === undefined ? '' : String.fromCodePoint(cp)
}

const isBlock = (el: Element): boolean => BLOCK_TAGS.has(el.tagName.toUpperCase())

function blockOf(node: Node): Element | null {
  let el = node.parentElement
  while (el && !isBlock(el)) el = el.parentElement
  return el
}

function breakBetween(doc: Document, a: Text, b: Text): boolean {
  if (blockOf(a) !== blockOf(b)) return true
  const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  try {
    w.currentNode = a
  } catch {
    return false
  }
  for (let n = w.nextNode(); n && n !== b; n = w.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE && (isBlock(n as Element) || isEnglish(n))) return true
  }
  return false
}

function caretPosition(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const anyDoc = doc as any
  // WebKit's API first; either may throw, which must never escape the tap handler.
  try {
    if (anyDoc.caretRangeFromPoint) {
      const r: Range | null = anyDoc.caretRangeFromPoint(x, y)
      if (r) return { node: r.startContainer, offset: r.startOffset }
    }
  } catch {
    /* fall through to caretPositionFromPoint */
  }
  try {
    if (anyDoc.caretPositionFromPoint) {
      const p = anyDoc.caretPositionFromPoint(x, y)
      if (p) return { node: p.offsetNode, offset: p.offset }
    }
  } catch {
    /* no caret at point */
  }
  return null
}

const MIN_HIT_SLACK = 6
const READING_SLACK_EM = 0.15

interface GlyphSlack {
  x: number
  y: number
}

/** Tap slack: half the leading across lines (targets meet at the midpoint), a little along
 *  them. Don't let it balloon: blank taps (chrome / dismiss) must miss every glyph. */
function glyphSlack(win: Window | null, el: Element | null): GlyphSlack {
  const cs = win && el ? win.getComputedStyle(el) : null
  const vertical = cs ? !cs.writingMode.startsWith('horizontal') : false
  const fontSize = (cs && parseFloat(cs.fontSize)) || 16
  let lineHeight = cs ? parseFloat(cs.lineHeight) : NaN
  if (!isFinite(lineHeight)) lineHeight = fontSize * 1.5
  const leading = Math.max(0, lineHeight - fontSize)
  const crossSlack = leading / 2 + MIN_HIT_SLACK
  const readingSlack = MIN_HIT_SLACK + fontSize * READING_SLACK_EM
  return vertical ? { x: crossSlack, y: readingSlack } : { x: readingSlack, y: crossSlack }
}

interface GlyphHit {
  node: Text
  offset: number
  /** 0 when the point is inside the glyph's own box; otherwise how far outside (px). */
  distance: number
}

/** The largest client rect: WebKit adds a degenerate one at the previous line's end. */
function charRect(doc: Document, node: Text, offset: number): DOMRect | null {
  if (offset < 0 || offset >= node.data.length) return null
  const range = doc.createRange()
  try {
    range.setStart(node, offset)
    range.setEnd(node, offset + glyphAt(node.data, offset).length)
  } catch {
    return null
  }
  let best: DOMRect | null = null
  for (const r of range.getClientRects()) {
    if (!r.width || !r.height) continue
    if (!best || r.width * r.height > best.width * best.height) best = r
  }
  return best
}

/** `0` inside the box, the px overflow within `slack`, `null` outside the target. */
function hitDistance(r: DOMRect, x: number, y: number, slack: GlyphSlack): number | null {
  const dx = Math.max(r.left - x, x - r.right, 0)
  const dy = Math.max(r.top - y, y - r.bottom, 0)
  if (dx > slack.x || dy > slack.y) return null
  return dx + dy
}

function isInRuby(node: Node): boolean {
  let el = node.parentElement
  while (el) {
    const tag = el.tagName.toUpperCase()
    if (tag === 'RT' || tag === 'RP') return true
    el = el.parentElement
  }
  return false
}

/** Cells are UTF-16 units; both halves of an astral glyph test as the whole glyph. */
const inRun = (c: CharPosition): boolean => RUN_CHAR.test(glyphAt(c.node.data, c.offset))
const unitAt = (c: CharPosition | undefined): number => (c ? c.node.data.charCodeAt(c.offset) : 0)

function trailingRun(cells: CharPosition[], max: number): CharPosition[] {
  let i = cells.length
  while (i > 0 && cells.length - i < max && inRun(cells[i - 1])) i--
  // Never start on the low half of a pair cut off by the cap.
  if (isLow(unitAt(cells[i]))) i++
  return cells.slice(i)
}

function leadingRun(cells: CharPosition[], max: number): CharPosition[] {
  let i = 0
  const cap = Math.min(cells.length, max)
  while (i < cap && inRun(cells[i])) i++
  // Never end on the high half of a pair cut off by the cap.
  if (i > 0 && isHigh(unitAt(cells[i - 1]))) i--
  return cells.slice(0, i)
}

const blank = (n: Node): boolean => n.nodeType === Node.TEXT_NODE && !/\S/.test((n as Text).data)
/** Pretty-printed markup's indentation inside a <ruby> (<ruby>⏎ <rb>漢</rb>⏎ <rt>…) is not text. */
const rubyGap = (n: Node): boolean => /^(?:RUBY|RB|RTC)$/.test(n.parentElement?.tagName.toUpperCase() ?? '') && blank(n)

function textWalker(doc: Document, root: Node = doc.body): TreeWalker {
  return doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (isInRuby(n) || rubyGap(n) || englishAncestor(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
}

function siblingText(doc: Document, node: Text, dir: 'prev' | 'next'): Text | null {
  const w = textWalker(doc)
  try {
    w.currentNode = node
  } catch {
    return null
  }
  return (dir === 'prev' ? w.previousNode() : w.nextNode()) as Text | null
}

/** A tap on furigana resolves to the nearest base of its `<ruby>`, if the point is on the ruby
 *  (a blank tap past a short page can seed the caret in its last `<rt>`). */
function rubyBaseHit(doc: Document, node: Text, x: number, y: number): GlyphHit | null {
  let el: Element | null = node.parentElement
  while (el && el.tagName.toUpperCase() !== 'RUBY') el = el.parentElement
  if (!el) return null
  const slack = glyphSlack(doc.defaultView, el)
  const all = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let t: Text | null
  let near = false
  while (!near && (t = all.nextNode() as Text | null)) {
    for (let k = 0; k < t.data.length && !near; k += glyphAt(t.data, k).length || 1) {
      const r = charRect(doc, t, k)
      near = !!r && hitDistance(r, x, y, slack) !== null
    }
  }
  if (!near) return null
  const w = textWalker(doc, el)
  let best: GlyphHit | null = null
  while ((t = w.nextNode() as Text | null)) {
    for (let k = 0; k < t.data.length; k += glyphAt(t.data, k).length || 1) {
      const r = charRect(doc, t, k)
      if (!r) continue
      const dx = Math.max(r.left - x, x - r.right, 0)
      const dy = Math.max(r.top - y, y - r.bottom, 0)
      const d = dx + dy
      if (!best || d < best.distance) best = { node: t, offset: k, distance: d }
    }
  }
  return best
}

/** The glyph under (x, y). The caret is a *boundary* (it moves on past mid-glyph), so measure
 *  the seed, its predecessor and the adjacent node's character, and keep the box hit. */
function resolveGlyph(doc: Document, x: number, y: number): GlyphHit | null {
  const pos = caretPosition(doc, x, y)
  if (!pos) return null
  if (pos.node.nodeType !== Node.TEXT_NODE) return null
  let seed = pos.node as Text
  let offset = pos.offset
  if (englishAncestor(seed)) {
    // A boundary snapped into English beside the tapped glyph (English itself never looks
    // up): re-seed at the end of the Japanese before it — the candidates below then cover
    // its last glyph and the first glyph after the English — and let geometry decide.
    const prev = siblingText(doc, seed, 'prev')
    const next = prev ? null : siblingText(doc, seed, 'next')
    if (!prev && !next) return null
    seed = (prev ?? next)!
    offset = prev ? prev.data.length : 0
  }

  if (isInRuby(seed)) return rubyBaseHit(doc, seed, x, y)

  const slack = glyphSlack(doc.defaultView, seed.parentElement)
  const candidates: { node: Text; offset: number }[] = []
  const push = (node: Text | null, offset: number) => {
    if (node && offset >= 0 && offset < node.data.length) candidates.push({ node, offset: glyphStart(node.data, offset) })
  }
  push(seed, offset)
  push(seed, offset - 1)
  if (offset <= 0) {
    const prev = siblingText(doc, seed, 'prev')
    if (prev) push(prev, prev.data.length - 1)
  }
  if (offset >= seed.data.length) {
    const next = siblingText(doc, seed, 'next')
    if (next) push(next, 0)
  }

  let best: GlyphHit | null = null
  for (const c of candidates) {
    const r = charRect(doc, c.node, c.offset)
    if (!r) continue
    const d = hitDistance(r, x, y, slack)
    if (d === null) continue
    if (d === 0) return { ...c, distance: 0 }
    if (!best || d < best.distance) best = { ...c, distance: d }
  }
  return best
}

/** The run to look up at (x, y), or `null` for a blank / non-word tap. */
export function extractTextAt(doc: Document, x: number, y: number): Extracted | null {
  const hit = resolveGlyph(doc, x, y)
  if (!hit) return null
  let tapNode = hit.node
  let tapOffset = hit.offset
  // An opening bracket is a near miss for the word it opens (「猫」 tapped on 「 → 猫), also when
  // the word starts the next text node (「<ruby>私<rt>…</rt></ruby>」).
  if (OPENING.includes(tapNode.data.charAt(tapOffset))) {
    if (tapOffset < tapNode.data.length - 1) {
      if (WORD_CHAR.test(glyphAt(tapNode.data, tapOffset + 1))) tapOffset++
    } else {
      const next = siblingText(doc, tapNode, 'next')
      if (next && WORD_CHAR.test(glyphAt(next.data, 0)) && !breakBetween(doc, tapNode, next)) {
        tapNode = next
        tapOffset = 0
      }
    }
  }
  if (!WORD_CHAR.test(glyphAt(tapNode.data, tapOffset))) return null

  const walker = textWalker(doc)

  let afterCells: CharPosition[] = []
  for (let k = tapOffset; k < tapNode.data.length && afterCells.length < MAX_AFTER; k++)
    afterCells.push({ node: tapNode, offset: k })
  walker.currentNode = tapNode
  for (let last = tapNode; afterCells.length < MAX_AFTER; ) {
    const n = walker.nextNode() as Text | null
    if (!n || breakBetween(doc, last, n)) break
    for (let k = 0; k < n.data.length && afterCells.length < MAX_AFTER; k++) afterCells.push({ node: n, offset: k })
    last = n
  }
  afterCells = leadingRun(afterCells, MAX_AFTER)

  let beforeCells: CharPosition[] = []
  for (let k = Math.max(0, tapOffset - MAX_BEFORE); k < tapOffset; k++) beforeCells.push({ node: tapNode, offset: k })
  walker.currentNode = tapNode
  for (let next = tapNode; beforeCells.length < MAX_BEFORE; ) {
    const n = walker.previousNode() as Text | null
    if (!n || breakBetween(doc, n, next)) break
    next = n
    const need = MAX_BEFORE - beforeCells.length
    const pre: CharPosition[] = []
    for (let k = Math.max(0, n.data.length - need); k < n.data.length; k++) pre.push({ node: n, offset: k })
    beforeCells = pre.concat(beforeCells)
  }
  beforeCells = trailingRun(beforeCells, MAX_BEFORE)

  const positions = beforeCells.concat(afterCells)
  if (!positions.length) return null
  const text = positions.map((c) => c.node.data.charAt(c.offset)).join('')
  return { text, tapOffset: beforeCells.length, positions }
}

/** A Range over `text[start, end)` from `positions`, or `null` if empty / out of range. */
export function rangeForSpan(doc: Document, positions: CharPosition[], start: number, end: number): Range | null {
  if (start < 0 || end > positions.length || start >= end) return null
  const first = positions[start]
  const last = positions[end - 1]
  try {
    const range = doc.createRange()
    range.setStart(first.node, first.offset)
    // A span ending on a high surrogate (the card anchors on the tapped 𠮟) takes its pair.
    range.setEnd(last.node, last.offset + (isHigh(last.node.data.charCodeAt(last.offset)) ? 2 : 1))
    return range
  } catch {
    return null
  }
}

/** The furigana of each ruby base in `positions`: a group base like 理沙 is one span. */
export function rubyReadings(positions: CharPosition[]): RubySpan[] {
  const out: RubySpan[] = []
  for (let i = 0, end = 0; i < positions.length; i = end) {
    const node = positions[i].node
    for (end = i + 1; positions[end]?.node === node; ) end++
    // The base's <rt> is the next sibling in its <ruby> (or of its <rb>), past any <rp> and
    // whitespace.
    let s: Node | null = node.parentElement?.tagName.toUpperCase() === 'RB' ? node.parentElement : node
    while ((s = s!.nextSibling) && (s.nodeName.toUpperCase() === 'RP' || blank(s)));
    if (s?.nodeName.toUpperCase() === 'RT' && s.textContent) out.push({ start: i, end, rt: s.textContent })
  }
  return out
}
