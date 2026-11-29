import { describe, it, expect, beforeAll } from 'vitest'
import { extractTextAt, rangeForSpan, rubyReadings, type CharPosition } from './extract'

/*
 * extract.ts is the only part of the JP pipeline that touches the DOM, so we run it
 * against a hand-built fake Document (vitest is configured for the `node` env; jsdom
 * is not installed). We mock ONLY the surface the code actually reads:
 *
 *   Globals:   Node.TEXT_NODE / ELEMENT_NODE, NodeFilter.{SHOW_TEXT,SHOW_ELEMENT,FILTER_*}
 *   Document:  body, caretRangeFromPoint, createRange, createTreeWalker, defaultView
 *   Range:     setStart/setEnd, getClientRects  (rects are injected per-character)
 *   Window:    getComputedStyle -> { writingMode, fontSize, lineHeight }
 *   Text:      nodeType, data, parentElement
 *   Element:   tagName, parentElement
 *
 * The fake tree is a flat in-order list of Text nodes (plus, optionally, void elements
 * such as <br> that sit between them); the TreeWalker walks that list honouring
 * `whatToShow` and the ruby (rt/rp) reject filter, which is all extractTextAt needs.
 */

// --- DOM constants the source references as globals (absent in node env) ---------
beforeAll(() => {
  ;(globalThis as any).Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
  ;(globalThis as any).NodeFilter = {
    SHOW_ELEMENT: 0x1,
    SHOW_TEXT: 0x4,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
  }
})

// --- Minimal fake DOM ------------------------------------------------------------

interface FakeElement {
  nodeType?: number
  tagName: string
  parentElement: FakeElement | null
}

interface FakeText {
  nodeType: number
  data: string
  /** Per-character client rects, keyed by offset. Drives the glyph hit-testing. */
  rects: Record<number, { left: number; right: number; top: number; bottom: number; width: number; height: number }>
  parentElement: FakeElement
}

function el(tagName: string, parent: FakeElement | null = null): FakeElement {
  return { tagName, parentElement: parent }
}

/** Build a Text node whose every offset gets a 16x16 box laid out left-to-right. */
function textNode(data: string, parent: FakeElement, originX = 0, glyph = 16): FakeText {
  const rects: FakeText['rects'] = {}
  for (let i = 0; i < data.length; i++) {
    const left = originX + i * glyph
    rects[i] = { left, right: left + glyph, top: 0, bottom: glyph, width: glyph, height: glyph }
  }
  return { nodeType: 3, data, rects, parentElement: parent }
}

/** Build a Text node laid out top-to-bottom in one column at `originX` (縦書き). */
function columnNode(data: string, parent: FakeElement, originX = 0, originY = 0, glyph = 16): FakeText {
  const rects: FakeText['rects'] = {}
  for (let i = 0; i < data.length; i++) {
    const top = originY + i * glyph
    rects[i] = { left: originX, right: originX + glyph, top, bottom: top + glyph, width: glyph, height: glyph }
  }
  return { nodeType: 3, data, rects, parentElement: parent }
}

interface FakeStyle {
  writingMode: string
  fontSize: string
  lineHeight: string
}

/**
 * Assemble a fake Document over an ordered list of Text nodes.
 * @param caretFor  maps (x,y) -> the node+offset caretRangeFromPoint should snap to.
 * @param style     computed style returned for every element.
 */
function makeDoc(
  nodes: (FakeText | FakeElement)[],
  caretFor: (x: number, y: number) => { node: FakeText; offset: number } | null,
  style: FakeStyle = { writingMode: 'horizontal-tb', fontSize: '16px', lineHeight: '16px' },
): any {
  const body = el('BODY')

  const createRange = () => {
    let startNode: FakeText | null = null
    let startOff = 0
    let endOff = 0
    return {
      setStart(n: FakeText, o: number) {
        startNode = n
        startOff = o
      },
      setEnd(_n: FakeText, o: number) {
        endOff = o
      },
      getClientRects() {
        if (!startNode) return []
        const out = []
        for (let i = startOff; i < endOff; i++) if (startNode.rects[i]) out.push(startNode.rects[i])
        return out
      },
    }
  }

  // TreeWalker over the flat `nodes` list, honouring whatToShow + the reject filter.
  const createTreeWalker = (_root: any, what: number, filter: any) => {
    const accept = (n: any) => {
      const shown = n.nodeType === 3 ? what & NodeFilter.SHOW_TEXT : what & NodeFilter.SHOW_ELEMENT
      if (!shown) return NodeFilter.FILTER_SKIP
      return filter ? filter.acceptNode(n) : NodeFilter.FILTER_ACCEPT
    }
    const walker: any = {
      currentNode: null as any,
      nextNode() {
        let i = walker.currentNode ? nodes.indexOf(walker.currentNode) : -1
        for (i = i + 1; i < nodes.length; i++) {
          if (accept(nodes[i]) === NodeFilter.FILTER_ACCEPT) {
            walker.currentNode = nodes[i]
            return nodes[i]
          }
        }
        return null
      },
      previousNode() {
        let i = walker.currentNode ? nodes.indexOf(walker.currentNode) : nodes.length
        for (i = i - 1; i >= 0; i--) {
          if (accept(nodes[i]) === NodeFilter.FILTER_ACCEPT) {
            walker.currentNode = nodes[i]
            return nodes[i]
          }
        }
        return null
      },
    }
    return walker
  }

  return {
    body,
    caretRangeFromPoint(x: number, y: number) {
      const hit = caretFor(x, y)
      if (!hit) return null
      return { startContainer: hit.node, startOffset: hit.offset }
    },
    createRange,
    createTreeWalker,
    defaultView: {
      getComputedStyle: (_el: FakeElement) => style,
    },
  }
}

/** Tap the centre of the glyph at `node`'s offset `o` (its rect midpoint). */
function center(node: FakeText, o: number): [number, number] {
  const r = node.rects[o]
  return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]
}

// =================================================================================
describe('extractTextAt', () => {
  it('gathers the contiguous run across multiple text nodes and reports tapOffset', () => {
    // Two nodes that together read 猫がすき; tap the が (node b, offset 0).
    const p = el('P')
    const a = textNode('猫', p, 0)
    const b = textNode('がすき', p, 16)
    const nodes = [a, b]
    const [x, y] = center(b, 0)
    const doc = makeDoc(nodes, (px, py) => (px === x && py === y ? { node: b, offset: 0 } : null))

    const res = extractTextAt(doc, x, y)
    expect(res).not.toBeNull()
    // Backward run picks up 猫 from the preceding node; forward run is がすき.
    expect(res!.text).toBe('猫がすき')
    expect(res!.tapOffset).toBe(1) // one char (猫) before the tap
    expect(res!.positions.length).toBe(4)
    // positions[0] lives in node a, the rest in node b.
    expect(res!.positions[0].node).toBe(a)
    expect(res!.positions[1].node).toBe(b)
  })

  it('skips furigana (rt/rp) nodes when building the run', () => {
    // 漢<rt>かん</rt>字 — the reading "かん" sits in an <rt> and must be excluded.
    const p = el('P')
    const ruby = el('RUBY', p)
    const rt = el('RT', ruby)
    const base1 = textNode('漢', ruby, 0)
    const reading = textNode('かん', rt, 16) // inside <rt>, rejected
    const base2 = textNode('字', ruby, 48)
    const nodes = [base1, reading, base2]
    const [x, y] = center(base1, 0)
    const doc = makeDoc(nodes, () => ({ node: base1, offset: 0 }))

    const res = extractTextAt(doc, x, y)
    expect(res).not.toBeNull()
    expect(res!.text).toBe('漢字') // reading skipped
    expect(res!.positions.some((c) => (c.node as any) === reading)).toBe(false)
  })

  it('returns null when the tap point is on blank space (no glyph hit)', () => {
    const p = el('P')
    const a = textNode('猫', p, 0) // glyph box [0,16]
    const doc = makeDoc([a], () => ({ node: a, offset: 0 }))
    // Tap far to the right of the glyph, past horizontal reading slack
    // (MIN_HIT_SLACK 6 + 16*0.15 = 8.4). x=100 is well beyond right+slack.
    const res = extractTextAt(doc, 100, 8)
    expect(res).toBeNull()
  })

  it('resolves the tapped glyph when the caret snapped past it (mid-glyph rule)', () => {
    // The caret APIs return the nearest *boundary*: a tap past a glyph's mid-advance
    // reports the NEXT character. Tapping the right 85% of 猫 in 猫がすき must still
    // resolve 猫, not が.
    const p = el('P')
    const a = textNode('猫がすき', p, 0)
    const x = a.rects[0].left + 16 * 0.85 // still inside 猫's own box
    const y = 8
    const doc = makeDoc([a], () => ({ node: a, offset: 1 })) // caret snapped to が
    const res = extractTextAt(doc, x, y)
    expect(res).not.toBeNull()
    expect(res!.text[res!.tapOffset]).toBe('猫')
    expect(res!.tapOffset).toBe(0)
  })

  it('resolves the last glyph when the caret snapped to the end of the node', () => {
    // Tapping the far half of a node's last character snaps the caret to offset ==
    // data.length. That used to return null — a tap that did nothing at all, which with
    // mono-ruby (one Text node per kanji) was every second tap on a furigana'd word.
    const p = el('P')
    const a = textNode('猫', p, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 1 }))
    const res = extractTextAt(doc, 14, 8) // right side of the only glyph
    expect(res).not.toBeNull()
    expect(res!.text).toBe('猫')
    expect(res!.tapOffset).toBe(0)
  })

  it('crosses into the previous text node when the caret snapped to offset 0', () => {
    // Mono-ruby splits a compound into one Text node per kanji. A tap on the far half of
    // 決 can snap the caret to offset 0 of the *next* node (心) — resolve 決 anyway.
    const p = el('P')
    const ruby1 = el('RUBY', p)
    const ruby2 = el('RUBY', p)
    const k1 = textNode('決', ruby1, 0)
    const k2 = textNode('心', ruby2, 16)
    const doc = makeDoc([k1, k2], () => ({ node: k2, offset: 0 }))
    const res = extractTextAt(doc, 14, 8) // inside 決's box
    expect(res).not.toBeNull()
    expect(res!.text).toBe('決心')
    expect(res!.tapOffset).toBe(0) // 決 is the tapped char
  })

  it('redirects a tap that landed on furigana to the base text it annotates', () => {
    // 縦書き puts the <rt> column beside the base, so a tap aimed at the base easily lands
    // in the reading. Looking up the reading is wrong; resolve the base character.
    const p = el('P')
    const ruby = el('RUBY', p)
    const rt = el('RT', ruby)
    const base = columnNode('決心', ruby, 0, 0) // base column at x [0,16]
    const reading = columnNode('けっしん', rt, 16, 0) // reading column at x [16,32]
    const style: FakeStyle = { writingMode: 'vertical-rl', fontSize: '16px', lineHeight: '30px' }
    const doc = makeDoc([base, reading], () => ({ node: reading, offset: 0 }), style)
    const res = extractTextAt(doc, 20, 8) // in the reading column, level with 決
    expect(res).not.toBeNull()
    expect(res!.text).toBe('決心')
    expect(res!.text[res!.tapOffset]).toBe('決')
  })

  it('ignores a blank tap whose caret seed snapped into a distant <rt>', () => {
    // Chromium seeds a tap on a short page's empty paper in the last <rt> (眠る's ねむ).
    const p = el('P')
    const ruby = el('RUBY', p)
    const rt = el('RT', ruby)
    const base = columnNode('眠', ruby, 0, 0)
    const reading = columnNode('ねむ', rt, 16, 0)
    const style: FakeStyle = { writingMode: 'vertical-rl', fontSize: '16px', lineHeight: '30px' }
    const doc = makeDoc([base, reading], () => ({ node: reading, offset: 2 }), style)
    expect(extractTextAt(doc, -200, 300)).toBeNull()
  })

  it('returns null when caretRangeFromPoint finds nothing', () => {
    const p = el('P')
    const a = textNode('猫', p, 0)
    const doc = makeDoc([a], () => null)
    expect(extractTextAt(doc, 5, 5)).toBeNull()
  })

  it('returns null when the tapped char is not a word char (latin/punct)', () => {
    const p = el('P')
    const a = textNode('A', p, 0) // latin glyph
    const [x, y] = center(a, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 0 }))
    const res = extractTextAt(doc, x, y)
    expect(res).toBeNull()
  })

  it('stops the run at non-word chars (latin/punct/space boundaries)', () => {
    // すA猫 — tapping 猫 should not pull in the latin A before it.
    const p = el('P')
    const a = textNode('すA猫', p, 0)
    const [x, y] = center(a, 2) // tap 猫
    const doc = makeDoc([a], () => ({ node: a, offset: 2 }))
    const res = extractTextAt(doc, x, y)
    expect(res).not.toBeNull()
    expect(res!.text).toBe('猫') // A is a boundary; す is on the far side of it
    expect(res!.tapOffset).toBe(0)
  })

  it('slides a tap on an opening bracket onto the glyph after it', () => {
    const p = el('P')
    const a = textNode('「猫だ」', p, 0)
    const [x, y] = center(a, 0) // tap 「
    const doc = makeDoc([a], () => ({ node: a, offset: 0 }))
    const res = extractTextAt(doc, x, y)
    expect(res!.text).toBe('猫だ')
    expect(res!.tapOffset).toBe(0)
    expect(res!.positions[0].offset).toBe(1)
  })

  it('slides a tap on an opening bracket into a word that starts the next text node', () => {
    // 「<ruby>私<rt>わたし</rt></ruby>」 tapped on 「 → 私.
    const p = el('P')
    const ruby = el('RUBY', p)
    const open = textNode('「', p, 0)
    const base = textNode('私', ruby, 16)
    const reading = textNode('わたし', el('RT', ruby), 16)
    const close = textNode('」', p, 32)
    const doc = makeDoc([open, base, reading, close], () => ({ node: open, offset: 0 }))
    const res = extractTextAt(doc, ...center(open, 0))
    expect(res!.text).toBe('私')
    expect(res!.tapOffset).toBe(0)
    expect(res!.positions[0].node).toBe(base)
  })

  it('does not slide an opening bracket across a paragraph break', () => {
    const open = textNode('「', el('P'), 0)
    const word = textNode('猫', el('P'), 16)
    expect(extractTextAt(makeDoc([open, word], () => ({ node: open, offset: 0 })), ...center(open, 0))).toBeNull()
  })

  it('still ignores a closing bracket and a lone opening one', () => {
    const p = el('P')
    const a = textNode('猫」「', p, 0)
    expect(extractTextAt(makeDoc([a], () => ({ node: a, offset: 1 })), ...center(a, 1))).toBeNull()
    expect(extractTextAt(makeDoc([a], () => ({ node: a, offset: 2 })), ...center(a, 2))).toBeNull()
  })

  it('treats ー (long vowel) and 々 (iteration mark) as word chars', () => {
    const p = el('P')
    const a = textNode('人々', p, 0)
    const [x, y] = center(a, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 0 }))
    const res = extractTextAt(doc, x, y)
    expect(res!.text).toBe('人々')
  })

  it('does not run across a paragraph boundary (adjacent 縦書き columns)', () => {
    // <p>猫が</p><p>好き</p> — tapping 好 must not pull in the previous paragraph, and
    // tapping が must not pull in the next one.
    const body = el('BODY')
    const p1 = el('P', body)
    const p2 = el('P', body)
    const a = textNode('猫が', p1, 0)
    const b = textNode('好き', p2, 100)
    const doc = makeDoc([a, b], (x) => (x >= 100 ? { node: b, offset: 0 } : { node: a, offset: 1 }))
    const fwd = extractTextAt(doc, ...center(b, 0))
    expect(fwd!.text).toBe('好き')
    expect(fwd!.tapOffset).toBe(0)
    const back = extractTextAt(doc, ...center(a, 1))
    expect(back!.text).toBe('猫が')
  })

  it('does not run across a <br>', () => {
    const p = el('P')
    const a = textNode('猫が', p, 0)
    const br: FakeElement = { nodeType: 1, tagName: 'br', parentElement: p } // XHTML: lowercase
    const b = textNode('好き', p, 100)
    const doc = makeDoc([a, br, b], (x) => (x >= 100 ? { node: b, offset: 0 } : { node: a, offset: 1 }))
    expect(extractTextAt(doc, ...center(b, 0))!.text).toBe('好き')
    expect(extractTextAt(doc, ...center(a, 1))!.text).toBe('猫が')
  })

  it('never reads into inserted English (.tsuzuri-en) and never looks it up', () => {
    // 猫が<span class="tsuzuri-en">好き</span>: word chars inside the English (a stand-in
    // for any text there) must neither join the run nor resolve a tap.
    const p = el('P')
    const a = textNode('猫が', p, 0)
    const en: any = { nodeType: 1, tagName: 'span', parentElement: p, getAttribute: () => 'tsuzuri-en' }
    const b: any = textNode('好き', en, 64)
    b.parentNode = en
    const doc = makeDoc([a, en, b], (x) => (x >= 64 ? { node: b, offset: 0 } : { node: a, offset: 1 }))
    expect(extractTextAt(doc, ...center(a, 1))!.text).toBe('猫が')
    expect(extractTextAt(doc, ...center(b, 0))).toBeNull()
  })

  it('re-seeds from the Japanese when the caret snapped into English beside the tapped glyph', () => {
    // 猫が<en>Cat</en>犬: a tap on the far half of が can report the caret at the English's
    // start; geometry still picks が. The glyph after the English is a candidate too.
    const p = el('P')
    const a = textNode('猫が', p, 0)
    const en: any = { nodeType: 1, tagName: 'span', parentElement: p, getAttribute: () => 'tsuzuri-en' }
    const b: any = textNode('Cat', en, 32)
    b.parentNode = en
    const c = textNode('犬', p, 100)
    const doc = makeDoc([a, en, b, c], () => ({ node: b, offset: 0 }))
    const hit = extractTextAt(doc, 30, 8)!
    expect(hit.text[hit.tapOffset]).toBe('が')
    expect(extractTextAt(doc, 102, 8)!.text).toBe('犬')
    expect(extractTextAt(doc, 70, 8)).toBeNull() // on the English itself
  })

  it('still joins inline elements (ruby, span) within one paragraph', () => {
    const p = el('P')
    const span = el('SPAN', p)
    const a = textNode('猫が', p, 0)
    const b = textNode('好き', span, 32)
    const doc = makeDoc([a, b], () => ({ node: b, offset: 0 }))
    expect(extractTextAt(doc, ...center(b, 0))!.text).toBe('猫が好き')
  })

  it('treats ・ (katakana middle dot) as a boundary', () => {
    const p = el('P')
    const a = textNode('ジョン・スミス', p, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 5 }))
    const res = extractTextAt(doc, ...center(a, 5)) // tap ミ
    expect(res!.text).toBe('スミス')
    expect(res!.tapOffset).toBe(1)
  })

  it('keeps the number before a counter (DOM characters; lookupOutcome widens digits)', () => {
    const p = el('P')
    const a = textNode('は12月に', p, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 3 }))
    const res = extractTextAt(doc, ...center(a, 3))! // tap 月
    expect(res.text).toBe('は12月に')
    expect(res.tapOffset).toBe(3)
    expect(res.positions.map((c) => c.node.data.charAt(c.offset)).join('')).toBe('は12月に')
    // A digit joins a run but is never itself a tap target.
    expect(extractTextAt(makeDoc([a], () => ({ node: a, offset: 1 })), ...center(a, 1))).toBeNull()
    const b = textNode('３人', p, 0)
    expect(extractTextAt(makeDoc([b], () => ({ node: b, offset: 1 })), ...center(b, 1))!.text).toBe('３人')
  })

  it('joins a tate-chu-yoko number span to its counter', () => {
    const p = el('P')
    const tcy = el('SPAN', p)
    const a = textNode('25', tcy, 0)
    const b = textNode('歳だ', p, 32)
    const doc = makeDoc([a, b], () => ({ node: b, offset: 0 }))
    const res = extractTextAt(doc, ...center(b, 0))!
    expect(res.text).toBe('25歳だ')
    expect(res.tapOffset).toBe(2)
  })

  it('treats an astral kanji (𠮟) as one word glyph', () => {
    const p = el('P')
    const a = textNode('𠮟られた', p, 0) // 𠮟 is two UTF-16 units (offsets 0–1)
    const tap = (offset: number, at: [number, number]) =>
      extractTextAt(makeDoc([a], () => ({ node: a, offset })), ...at)
    // On 𠮟 itself, also when the caret boundary snapped past it (offset 2).
    for (const seed of [0, 2]) {
      const res = tap(seed, center(a, 0))!
      expect(res.text).toBe('𠮟られた')
      expect(res.tapOffset).toBe(0)
    }
    // ら keeps 𠮟 in the run (not the passive られる on its own).
    const res = tap(2, center(a, 2))!
    expect(res.text).toBe('𠮟られた')
    expect(res.tapOffset).toBe(2)
    expect(res.positions.map((c) => c.offset)).toEqual([0, 1, 2, 3, 4])
  })

  it('never splits an astral pair at the run cap', () => {
    const p = el('P')
    const a = textNode('𠮟'.repeat(7) + 'あ', p, 0) // 14 units before あ; MAX_BEFORE is 12
    const res = extractTextAt(makeDoc([a], () => ({ node: a, offset: 14 })), ...center(a, 14))!
    expect(res.text).toBe('𠮟'.repeat(6) + 'あ')
    expect(res.tapOffset).toBe(12)
  })

  it('treats 〇 (ideographic zero) and 〆 as word chars', () => {
    const p = el('P')
    const a = textNode('二〇二四年の〆切', p, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 1 }))
    expect(extractTextAt(doc, ...center(a, 1))!.text).toBe('二〇二四年の〆切')
  })

  it('truncates the forward run at MAX_AFTER characters', () => {
    // 20 kana, tap the first; forward run capped at MAX_AFTER (16).
    const p = el('P')
    const data = 'あ'.repeat(20)
    const a = textNode(data, p, 0)
    const [x, y] = center(a, 0)
    const doc = makeDoc([a], () => ({ node: a, offset: 0 }))
    const res = extractTextAt(doc, x, y)
    expect(res!.text.length).toBe(16) // MAX_AFTER
    expect(res!.tapOffset).toBe(0)
  })

  it('truncates the backward run at MAX_BEFORE characters', () => {
    // 30 kana, tap the last; backward run capped at MAX_BEFORE (12), plus the tapped char.
    const p = el('P')
    const data = 'あ'.repeat(30)
    const a = textNode(data, p, 0)
    const tapOff = 29
    const [x, y] = center(a, tapOff)
    const doc = makeDoc([a], () => ({ node: a, offset: tapOff }))
    const res = extractTextAt(doc, x, y)
    // 12 before + the tapped char (and nothing after the last char)
    expect(res!.tapOffset).toBe(12) // MAX_BEFORE
    expect(res!.text.length).toBe(13)
  })

  it('uses a wider cross-axis slack in vertical writing mode', () => {
    // In vertical-rl the cross axis is x. A tap offset horizontally from the glyph by
    // ~half the leading should still hit vertically-set text but miss horizontal text.
    const verticalStyle: FakeStyle = { writingMode: 'vertical-rl', fontSize: '16px', lineHeight: '40px' }
    // leading = 40-16 = 24; crossSlack = 12 + MIN_HIT_SLACK(6) = 18 on the x axis.
    const p = el('P')
    const a = textNode('猫', p, 0) // box x:[0,16] y:[0,16]
    const tapX = 30 // 14px past right edge (16): inside 18px cross slack, outside reading slack
    const tapY = 8
    const docV = makeDoc([a], () => ({ node: a, offset: 0 }), verticalStyle)
    expect(extractTextAt(docV, tapX, tapY)).not.toBeNull()

    // Same tap against horizontal text (x slack is only the reading slack ~8.4px) misses.
    const horizStyle: FakeStyle = { writingMode: 'horizontal-tb', fontSize: '16px', lineHeight: '40px' }
    const a2 = textNode('猫', el('P'), 0)
    const docH = makeDoc([a2], () => ({ node: a2, offset: 0 }), horizStyle)
    expect(extractTextAt(docH, tapX, tapY)).toBeNull()
  })
})

describe('rangeForSpan', () => {
  function positions(): { doc: any; positions: CharPosition[]; node: FakeText } {
    const node = textNode('猫がすき', el('P'), 0)
    const doc = makeDoc([node], () => null)
    const positions: CharPosition[] = []
    for (let i = 0; i < node.data.length; i++) positions.push({ node: node as any, offset: i })
    return { doc, positions, node }
  }

  it('builds a Range spanning [start, end)', () => {
    const { doc, positions: pos, node } = positions()
    let recordedStart: any
    let recordedEnd: any
    // Wrap createRange to capture the offsets the range was given.
    const realCreate = doc.createRange
    doc.createRange = () => {
      const r = realCreate()
      const origSetStart = r.setStart
      const origSetEnd = r.setEnd
      r.setStart = (n: any, o: number) => {
        recordedStart = { n, o }
        origSetStart(n, o)
      }
      r.setEnd = (n: any, o: number) => {
        recordedEnd = { n, o }
        origSetEnd(n, o)
      }
      return r
    }
    const range = rangeForSpan(doc, pos, 1, 3)
    expect(range).not.toBeNull()
    expect(recordedStart).toEqual({ n: node, o: 1 }) // first.offset
    expect(recordedEnd).toEqual({ n: node, o: 3 }) // last.offset + 1 (index 2 + 1)
  })

  it('a span ending on a high surrogate takes its low half (𠮟)', () => {
    const node = textNode('𠮟る', el('P'), 0)
    const doc = makeDoc([node], () => null)
    const pos: CharPosition[] = [0, 1, 2].map((offset) => ({ node: node as any, offset }))
    let end: number | undefined
    const realCreate = doc.createRange
    doc.createRange = () => {
      const r = realCreate()
      const orig = r.setEnd
      r.setEnd = (n: any, o: number) => {
        end = o
        orig(n, o)
      }
      return r
    }
    rangeForSpan(doc, pos, 0, 1)
    expect(end).toBe(2)
    rangeForSpan(doc, pos, 2, 3)
    expect(end).toBe(3)
  })

  it('returns null for an empty span (start >= end)', () => {
    const { doc, positions: pos } = positions()
    expect(rangeForSpan(doc, pos, 2, 2)).toBeNull()
  })

  it('returns null when out of range (negative start or end past length)', () => {
    const { doc, positions: pos } = positions()
    expect(rangeForSpan(doc, pos, -1, 2)).toBeNull()
    expect(rangeForSpan(doc, pos, 0, pos.length + 1)).toBeNull()
  })

  it('returns null when setEnd on last.offset+1 throws (try/catch path)', () => {
    const { doc, positions: pos } = positions()
    // Make setEnd throw, as a real Range does when the offset exceeds node length.
    doc.createRange = () => ({
      setStart() {},
      setEnd() {
        throw new RangeError('IndexSizeError')
      },
      getClientRects: () => [],
    })
    expect(rangeForSpan(doc, pos, 0, pos.length)).toBeNull()
  })
})

describe('rubyReadings', () => {
  /** Siblings linked in order, each with a nodeName (and textContent for rt/rp). */
  function siblings(parentTag: string, ...kids: [string, string][]): any[] {
    const parent = { tagName: parentTag }
    const nodes: any[] = kids.map(([nodeName, textContent]) => ({ nodeName, textContent, parentElement: parent }))
    nodes.forEach((n, i) => (n.nextSibling = nodes[i + 1] ?? null))
    return nodes
  }
  const chars = (node: any, n: number): CharPosition[] => Array.from({ length: n }, (_, offset) => ({ node, offset }))

  it('pairs each base with its <rt>, skipping <rp>; a group base is one span', () => {
    const [sora, , rt1] = siblings('RUBY', ['#text', '空'], ['RP', '('], ['RT', 'そら'], ['RP', ')'])
    const [risa, rt2] = siblings('RUBY', ['#text', '理沙'], ['RT', 'りさ'])
    const [plain] = siblings('P', ['#text', 'は'])
    const pos = [...chars(plain, 1), ...chars(sora, 1), ...chars(risa, 2)]
    expect(rubyReadings(pos)).toEqual([
      { start: 1, end: 2, rt: rt1.textContent },
      { start: 2, end: 4, rt: rt2.textContent },
    ])
  })

  it('reads pretty-printed ruby: indentation neither ends the run nor hides the <rt>', () => {
    // 彼は<ruby>⏎ <rb>漢</rb>⏎ <rt>かん</rt>⏎</ruby><ruby>⏎ <rb>字</rb>⏎ <rt>じ</rt>⏎</ruby>
    const p = el('P')
    const lead = textNode('彼は', p, 0)
    const nodes: any[] = [lead]
    for (const [i, [base, reading]] of [['漢', 'かん'], ['字', 'じ']].entries()) {
      const ruby = el('RUBY', p)
      const rb: any = { ...el('RB', ruby), nodeName: 'RB' }
      const rt: any = { ...el('RT', ruby), nodeName: 'RT', textContent: reading }
      const gap = (): any => ({ ...textNode('\n ', ruby, 999), nodeName: '#text' })
      const [g1, g2, g3] = [gap(), gap(), gap()]
      const b = textNode(base, rb, 32 + i * 16)
      ;[g1.nextSibling, rb.nextSibling, g2.nextSibling, rt.nextSibling] = [rb, g2, rt, g3]
      nodes.push(g1, b, g2, textNode(reading, rt, 999), g3)
    }
    const [x, y] = center(lead, 0)
    const res = extractTextAt(makeDoc(nodes, () => ({ node: lead, offset: 0 })), x, y)!
    expect(res.text).toBe('彼は漢字')
    expect(rubyReadings(res.positions).map((r) => r.rt)).toEqual(['かん', 'じ'])
  })

  it('tolerates <rb>', () => {
    const [rb, rt] = siblings('RUBY', ['RB', ''], ['RT', 'つき'])
    const base = { nodeName: '#text', parentElement: { tagName: 'rb' }, nextSibling: null }
    base.parentElement = rb
    rb.tagName = 'rb'
    expect(rubyReadings(chars(base, 1))).toEqual([{ start: 0, end: 1, rt: rt.textContent }])
  })
})
