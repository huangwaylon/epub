// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest'
import { DOMParser } from '@xmldom/xmldom'
// @ts-ignore — vendored JS module, no type declarations
import * as CFI from '../vendor/foliate-js/epubcfi.js'
import {
  unitEnglish,
  unitStart,
  englishAncestor,
  clampOutOfEnglish,
  selectionText,
  selectionIsEnglish,
  packageHasEnglish,
  normalizeTextRange,
  frameRectToTop,
} from './translation'

// xmldom supplies the tree (childNodes, siblings, attributes) and xmldom has no Range, so
// it is faked; `selection end on a boundary` uses jsdom's own parser and Range. jsdom
// already defines NodeFilter, so the `??=` below is only a fallback for a non-DOM env.
beforeAll(() => {
  ;(globalThis as any).NodeFilter ??= { FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 }
})

const XHTML = 'http://www.w3.org/1999/xhtml'
const wrap = (body: string) => `<html xmlns="${XHTML}"><head><title>t</title></head><body>${body}</body></html>`
const parse = (body: string): Document => new DOMParser().parseFromString(wrap(body), 'application/xhtml+xml') as any

const EN = (n: number, text: string) => `<span class="tsuzuri-en" lang="en" data-tz="${n}">${text}</span>`
const JA =
  '<p id="a">今日は<ruby>雨<rt>あめ</rt></ruby>だ。<br/>明日も晴れ。</p>' + '<p>三つ目の段落。</p>'
const JA_EN =
  `<p id="a">今日は<ruby>雨<rt>あめ</rt></ruby>だ。${EN(0, 'Rain today.')}<br/>明日も晴れ。${EN(1, 'Sunny tomorrow too.')}</p>` +
  `<p>三つ目の段落。</p>`

/** A text node whose data starts with `prefix` (document order). */
function textStarting(doc: Document, prefix: string): Text {
  const walk = (n: Node): Text | null => {
    if (n.nodeType === 3 && (n as Text).data.startsWith(prefix)) return n as Text
    for (let c = n.firstChild; c; c = c.nextSibling) {
      const t = walk(c)
      if (t) return t
    }
    return null
  }
  const t = walk(doc.documentElement)
  if (!t) throw new Error(`no text starting ${prefix}`)
  return t
}

/** The Range surface epubcfi.js and clampOutOfEnglish touch. */
function fakeRange(sc: Node, so: number, ec: Node = sc, eo: number = so): any {
  const r: any = {
    startContainer: sc,
    startOffset: so,
    endContainer: ec,
    endOffset: eo,
    get collapsed() {
      return r.startContainer === r.endContainer && r.startOffset === r.endOffset
    },
    setStart(n: Node, o: number) {
      r.startContainer = n
      r.startOffset = o
    },
    setEnd(n: Node, o: number) {
      r.endContainer = n
      r.endOffset = o
    },
    // As in the DOM: a boundary in the parent, at the node's index (after: index + 1).
    setStartBefore: (n: Node) => r.setStart(n.parentNode, indexIn(n)),
    setStartAfter: (n: Node) => r.setStart(n.parentNode, indexIn(n) + 1),
    setEndBefore: (n: Node) => r.setEnd(n.parentNode, indexIn(n)),
    setEndAfter: (n: Node) => r.setEnd(n.parentNode, indexIn(n) + 1),
  }
  return r
}
const indexIn = (n: Node) => Array.prototype.indexOf.call(n.parentNode!.childNodes, n)

function withRanges(doc: Document): Document {
  ;(doc as any).createRange = () => fakeRange(doc.documentElement, 0)
  return doc
}

describe('unitEnglish', () => {
  const doc = parse(JA_EN)
  it('finds the English after the tapped line', () => {
    expect(unitEnglish(textStarting(doc, '今日は'))?.getAttribute('data-tz')).toBe('0')
    expect(unitEnglish(textStarting(doc, '明日'))?.getAttribute('data-tz')).toBe('1')
  })
  it('climbs out of inline elements (ruby base and reading)', () => {
    expect(unitEnglish(textStarting(doc, '雨'))?.getAttribute('data-tz')).toBe('0')
    expect(unitEnglish(textStarting(doc, 'あめ'))?.getAttribute('data-tz')).toBe('0')
  })
  it('returns the English itself for a node inside it', () => {
    expect(unitEnglish(textStarting(doc, 'Sunny'))?.getAttribute('data-tz')).toBe('1')
  })
  it('stops at the <br> ending an untranslated line', () => {
    const d = parse(`<p>一行目。<br/>二行目。${EN(1, 'Line two.')}</p>`)
    expect(unitEnglish(textStarting(d, '一行目'))).toBeNull()
    expect(unitEnglish(textStarting(d, '二行目'))?.getAttribute('data-tz')).toBe('1')
  })
  it('returns null for an untranslated block', () => {
    expect(unitEnglish(textStarting(doc, '三つ目'))).toBeNull()
  })
  it('unitStart walks back to the previous English or <br>', () => {
    const en0 = unitEnglish(textStarting(doc, '今日は'))!
    const en1 = unitEnglish(textStarting(doc, '明日'))!
    expect(unitStart(en0)).toBe(textStarting(doc, '今日は'))
    expect(unitStart(en1)).toBe(textStarting(doc, '明日'))
  })
  it('englishAncestor only matches inside a translation', () => {
    expect(englishAncestor(textStarting(doc, 'Rain'))).not.toBeNull()
    expect(englishAncestor(textStarting(doc, '今日は'))).toBeNull()
  })
})

describe('clampOutOfEnglish', () => {
  const doc = parse(JA_EN)
  it('moves an end inside English back to the end of the Japanese', () => {
    const ja = textStarting(doc, '今日は')
    const en = textStarting(doc, 'Rain')
    const r = clampOutOfEnglish(fakeRange(ja, 0, en, 4))!
    const da = textStarting(doc, 'だ。')
    expect(r.endContainer).toBe(da)
    expect(r.endOffset).toBe(2)
  })
  it('moves a start inside English forward to the next Japanese', () => {
    const en = textStarting(doc, 'Rain')
    const next = textStarting(doc, '明日')
    const r = clampOutOfEnglish(fakeRange(en, 2, next, 2))!
    expect(r.startContainer).toBe(next)
    expect(r.startOffset).toBe(0)
  })
  it('returns null for a range wholly inside English', () => {
    const en = textStarting(doc, 'Rain')
    expect(clampOutOfEnglish(fakeRange(en, 0, en, 4))).toBeNull()
  })
})

describe('CFIs ignore .tsuzuri-en (TSUZURI PATCH 5)', () => {
  const plain = withRanges(parse(JA))
  const translated = withRanges(parse(JA_EN))

  it('a position after inserted English has the untranslated CFI', () => {
    const a = CFI.fromRange(fakeRange(textStarting(plain, '明日'), 2))
    const b = CFI.fromRange(fakeRange(textStarting(translated, '明日'), 2))
    expect(b).toBe(a)
  })

  it('a range across a translated line has the untranslated CFI', () => {
    const range = (d: Document) => fakeRange(textStarting(d, '今日は'), 1, textStarting(d, '三つ目'), 2)
    expect(CFI.fromRange(range(translated))).toBe(CFI.fromRange(range(plain)))
  })

  it('an untranslated CFI resolves to the same text in the translated document', () => {
    const cfi = CFI.fromRange(fakeRange(textStarting(plain, '明日'), 2, textStarting(plain, '明日'), 4))
    const r = CFI.toRange(translated, CFI.parse(cfi))
    expect(r.startContainer).toBe(textStarting(translated, '明日'))
    expect(r.startOffset).toBe(2)
    expect(r.endOffset).toBe(4)
  })

  it('element-step indices 0 and n+2 resolve to boundaries around the element', () => {
    // <body> holds two <p>: its child indices run 0 (before) … 6 (after).
    const r = CFI.toRange(translated, CFI.parse('epubcfi(/4,/0,/6)'))
    const html = translated.documentElement
    const body = translated.getElementsByTagName('body')[0]
    expect(r.startContainer).toBe(html)
    expect(html.childNodes[r.startOffset]).toBe(body)
    expect(r.endContainer).toBe(html)
    expect(r.endOffset).toBe(r.startOffset + 1)
  })

  it('a start inside English moves forward to the text after it', () => {
    const range = CFI.fromRange(fakeRange(textStarting(translated, 'Rain'), 3, textStarting(translated, '三つ目'), 2))
    expect(range).toBe(CFI.fromRange(fakeRange(textStarting(plain, '明日'), 0, textStarting(plain, '三つ目'), 2)))
  })

  it('a start in English ending its block moves into the next block', () => {
    const range = CFI.fromRange(fakeRange(textStarting(translated, 'Sunny'), 0, textStarting(translated, '三つ目'), 2))
    expect(range).toBe(CFI.fromRange(fakeRange(textStarting(plain, '三つ目'), 0, textStarting(plain, '三つ目'), 2)))
  })

  it('a point inside English moves back to the end of the text before it', () => {
    const inEn = CFI.fromRange(fakeRange(textStarting(translated, 'Rain'), 3))
    expect(inEn).toBe(CFI.fromRange(fakeRange(textStarting(plain, 'だ。'), 2)))
  })

  it('an end inside English moves back to the end of the text before it', () => {
    const range = CFI.fromRange(fakeRange(textStarting(translated, '今日は'), 1, textStarting(translated, 'Rain'), 3))
    expect(range).toBe(CFI.fromRange(fakeRange(textStarting(plain, '今日は'), 1, textStarting(plain, 'だ。'), 2)))
  })

  it('a start with no text after it falls back to the text before', () => {
    const d = withRanges(parse(`<p>最後。${EN(0, 'The end.')}</p>`))
    const p = withRanges(parse('<p>最後。</p>'))
    const after = (doc: Document) => doc.getElementsByTagName('p')[0]
    const range = (doc: Document, en: Node, o: number) => fakeRange(en, o, after(doc), after(doc).childNodes.length)
    expect(CFI.fromRange(range(d, textStarting(d, 'The'), 2))).toBe(CFI.fromRange(fakeRange(textStarting(p, '最後'), 3, after(p), 1)))
  })

  it('a point inside English with no text before it falls forward', () => {
    const d = withRanges(parse(`<p>${EN(0, 'Title.')}</p><p>本文。</p>`))
    const p = withRanges(parse('<p></p><p>本文。</p>'))
    expect(CFI.fromRange(fakeRange(textStarting(d, 'Title'), 2))).toBe(CFI.fromRange(fakeRange(textStarting(p, '本文'), 0)))
  })

  it('a range wholly inside one English (an all-English page) is one point before it', () => {
    const en = textStarting(translated, 'Rain')
    const cfi = CFI.fromRange(fakeRange(en, 0, en, 4))
    const at = CFI.fromRange(fakeRange(textStarting(plain, 'だ。'), 2))
    const p = CFI.parse(cfi)
    expect(CFI.compare(CFI.collapse(p), at)).toBe(0)
    expect(CFI.compare(CFI.collapse(p, true), at)).toBe(0)
  })

  it('leaves documents from older builds (.tsuzuri-ja) unfiltered', () => {
    const body =
      `<p><span class="tsuzuri-ja">今日は雨だ。</span>${EN(0, 'Rain today.')}<span class="tsuzuri-ja">明日も晴れ。</span></p>`
    const d = withRanges(parse(body))
    const r = () => fakeRange(textStarting(d, '明日'), 2)
    const unfiltered = CFI.fromRange(r(), () => 1 as const) // accept everything
    expect(CFI.fromRange(r())).toBe(unfiltered)
    const back = CFI.toRange(d, CFI.parse(unfiltered))
    expect(back.startContainer).toBe(textStarting(d, '明日'))
    expect(back.startOffset).toBe(2)
  })

  it('without the filter the English would shift the CFI (the patch matters)', () => {
    const none = () => 1 as const // FILTER_ACCEPT everything
    const a = CFI.fromRange(fakeRange(textStarting(plain, '明日'), 2), none)
    const b = CFI.fromRange(fakeRange(textStarting(translated, '明日'), 2), none)
    expect(b).not.toBe(a)
  })
})

describe('selectionText', () => {
  /** A selection whose contents are all of `root`'s children. */
  const over = (root: Node, common: Node = root) =>
    ({ commonAncestorContainer: common, cloneContents: () => root.cloneNode(true) }) as any
  const body = (d: Document) => d.getElementsByTagName('body')[0]
  const PLAIN_TEXT = '今日は雨だ。\n明日も晴れ。\n三つ目の段落。'

  it('drops furigana and keeps line and block breaks', () => {
    expect(selectionText(over(body(parse(JA))))).toBe(PLAIN_TEXT)
  })

  it('gives the same text with English inserted (shown or hidden)', () => {
    expect(selectionText(over(body(parse(JA_EN))))).toBe(PLAIN_TEXT)
  })

  it('collapses source whitespace between blocks but keeps U+3000 indents', () => {
    const d = parse('<p>　一行目。</p>\n  <p>\n二行目。</p>')
    expect(selectionText(over(body(d)))).toBe('　一行目。\n二行目。')
  })

  it('joins a hard-wrapped source line inside Japanese without a space', () => {
    expect(selectionText(over(body(parse('<p>日本\n語の文。 A B</p>'))))).toBe('日本語の文。 A B')
  })

  it('keeps blank lines made of consecutive <br>s', () => {
    expect(selectionText(over(body(parse('<p>場面一。<br/><br/>場面二。</p>'))))).toBe('場面一。\n\n場面二。')
  })

  it('copies English when the selection lies inside one translation', () => {
    const en = textStarting(parse(JA_EN), 'Rain')
    expect(selectionText(over(en.parentNode!, en))).toBe('Rain today.')
  })

  describe('selection end on a boundary (real Ranges)', () => {
    const doc = new globalThis.DOMParser().parseFromString(wrap(JA_EN), 'application/xhtml+xml')
    const range = (sc: Node, so: number, ec: Node, eo: number) => {
      const r = doc.createRange()
      r.setStart(sc, so)
      r.setEnd(ec, eo)
      return r
    }
    const sunny = textStarting(doc, 'Sunny')
    const ashita = textStarting(doc, '明日')
    const nextP = doc.getElementsByTagName('p')[1]

    it('copies the English when the end lands at the start of the next block', () => {
      const r = range(sunny, 0, nextP, 0)
      expect(selectionText(r)).toBe('Sunny tomorrow too.')
      expect(selectionIsEnglish(r)).toBe(true)
    })
    it('copies the English when the start lands at the end of the Japanese before it', () => {
      const r = range(ashita, ashita.data.length, sunny, 5)
      expect(selectionText(r)).toBe('Sunny')
      expect(selectionIsEnglish(r)).toBe(true)
    })
    it('still drops English from a mixed selection', () => {
      const r = range(ashita, 0, sunny, 5)
      expect(selectionText(r)).toBe('明日も晴れ。')
      expect(selectionIsEnglish(r)).toBe(false)
    })
    it('a selection inside one translation is English', () => {
      expect(selectionIsEnglish(range(sunny, 1, sunny, 4))).toBe(true)
      expect(selectionText(range(sunny, 0, sunny, 5))).toBe('Sunny')
    })
  })
})

describe('packageHasEnglish', () => {
  const opf = (meta: string) =>
    new DOMParser().parseFromString(
      `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata>${meta}</metadata></package>`,
      'application/xml',
    ) as any
  it('reads the EPUB 3 and EPUB 2 forms', () => {
    expect(packageHasEnglish(opf('<meta property="tsuzuri:translation">en</meta>'))).toBe(true)
    expect(packageHasEnglish(opf('<meta name="tsuzuri:translation" content="en"/>'))).toBe(true)
  })
  it('is false without the meta or a package', () => {
    expect(packageHasEnglish(opf('<meta property="dcterms:modified">2026</meta>'))).toBe(false)
    expect(packageHasEnglish(undefined)).toBe(false)
  })
})

// A minimal tree and Range (the fields normalizeTextRange reads), compared by child-index path.
type FakeNode = {
  nodeType: number
  localName?: string
  data?: string
  childNodes: FakeNode[]
  parentNode: FakeNode | null
}
const el = (localName: string, ...kids: (FakeNode | string)[]): FakeNode => {
  const n: FakeNode = { nodeType: 1, localName, childNodes: [], parentNode: null }
  for (const k of kids) {
    const c = typeof k === 'string' ? { nodeType: 3, data: k, childNodes: [], parentNode: null } : k
    c.parentNode = n
    n.childNodes.push(c)
  }
  return n
}

function ancestors(n: FakeNode): FakeNode[] {
  const out: FakeNode[] = []
  for (let c: FakeNode | null = n; c; c = c.parentNode) out.unshift(c)
  return out
}

class FakeRange {
  constructor(
    public startContainer: FakeNode,
    public startOffset: number,
    public endContainer: FakeNode,
    public endOffset: number,
  ) {}
  get collapsed() {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset
  }
  get commonAncestorContainer() {
    const a = ancestors(this.startContainer)
    const b = ancestors(this.endContainer)
    let i = 0
    while (i < a.length && a[i] === b[i]) i++
    return a[i - 1]
  }
  /** Text node `n` overlaps the range (the only nodes it is asked about). */
  intersectsNode(n: FakeNode) {
    const k = (x: FakeNode, o: number) => [...ancestors(x).slice(1).map((c) => c.parentNode!.childNodes.indexOf(c)), x.nodeType === 3 ? o : o - 0.5]
    const cmp = (a: number[], b: number[]) => {
      for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
      return a.length - b.length
    }
    return cmp(k(n, n.data!.length), k(this.startContainer, this.startOffset)) > 0 && cmp(k(n, 0), k(this.endContainer, this.endOffset)) < 0
  }
  cloneRange() {
    return new FakeRange(this.startContainer, this.startOffset, this.endContainer, this.endOffset)
  }
  setStart(n: FakeNode, o: number) {
    this.startContainer = n
    this.startOffset = o
  }
  setEnd(n: FakeNode, o: number) {
    this.endContainer = n
    this.endOffset = o
  }
}
const range = (sc: FakeNode, so: number, ec: FakeNode, eo: number) =>
  new FakeRange(sc, so, ec, eo) as unknown as Range

describe('normalizeTextRange', () => {
  it('moves element boundaries onto the first and last text nodes', () => {
    // <body><p>前</p><p>本文です</p><p>後</p></body>, range = (body,1)..(body,2)
    const body = el('body', el('p', '前'), el('p', '本文です'), el('p', '後'))
    const n = normalizeTextRange(range(body, 1, body, 2))!
    const t = body.childNodes[1].childNodes[0]
    expect(n.startContainer).toBe(t)
    expect(n.startOffset).toBe(0)
    expect(n.endContainer).toBe(t)
    expect(n.endOffset).toBe(4)
  })

  it('never ends inside furigana: 決けっ心 spans 決..心', () => {
    // <p>は<ruby>決<rt>けっ</rt>心<rt>しん</rt></ruby>した</p>
    const ruby = el('ruby', '決', el('rt', 'けっ'), '心', el('rt', 'しん'))
    el('p', 'は', ruby, 'した')
    const n = normalizeTextRange(range(ruby, 0, ruby, 4))!
    expect(n.startContainer).toBe(ruby.childNodes[0])
    expect(n.endContainer).toBe(ruby.childNodes[2])
    expect(n.endOffset).toBe(1)
  })

  it('keeps partial text offsets', () => {
    const p = el('p', 'あいうえお', el('rt', 'x'), 'かきく')
    const n = normalizeTextRange(range(p.childNodes[0], 3, p.childNodes[2], 2))!
    expect([n.startOffset, n.endOffset]).toEqual([3, 2])
  })

  it('a collapsed range → null', () => {
    const p = el('p', 'あいう')
    expect(normalizeTextRange(range(p.childNodes[0], 1, p.childNodes[0], 1))).toBeNull()
  })

  it('a whitespace-only or furigana-only range → null', () => {
    const body = el('body', el('p', 'a'), '\n  ', el('p', 'b'))
    expect(normalizeTextRange(range(body, 1, body, 2))).toBeNull()
    const ruby = el('ruby', '字', el('rt', 'じ'))
    expect(normalizeTextRange(range(ruby, 1, ruby, 2))).toBeNull()
  })

  it('trims whitespace-only text nodes at the ends', () => {
    const body = el('body', '\n', el('p', '本'), '\n')
    const n = normalizeTextRange(range(body, 0, body, 3))!
    expect(n.startContainer).toBe(body.childNodes[1].childNodes[0])
    expect(n.endOffset).toBe(1)
  })
})

describe('frameRectToTop', () => {
  it('offsets by the frame rect', () => {
    const frame = { getBoundingClientRect: () => ({ left: 100, top: 20 }) } as unknown as Element
    expect(frameRectToTop(frame, { left: 5, top: 6, width: 10, height: 4 })).toEqual({
      left: 105,
      top: 26,
      right: 115,
      bottom: 30,
      width: 10,
      height: 4,
    })
    expect(frameRectToTop(null, { left: 5, top: 6, width: 1, height: 1 }).left).toBe(5)
  })
})
