import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest'

// Minimal fake SVG DOM: enough for Overlayer (createElementNS, append, removeChild).
class FakeEl {
  parentNode: FakeEl | null = null
  children: FakeEl[] = []
  style: Record<string, string> = {}
  append(c: FakeEl) {
    c.parentNode?.removeChild(c)
    c.parentNode = this
    this.children.push(c)
  }
  removeChild(c: FakeEl) {
    const i = this.children.indexOf(c)
    if (i < 0) throw new Error('not a child')
    this.children.splice(i, 1)
    c.parentNode = null
  }
  getRootNode() {
    return this
  }
}

type Ctor = new () => {
  element: FakeEl
  add(key: string, range: unknown, draw: () => FakeEl): void
  remove(key: string): void
  redraw(): void
  dispose(): void
  hitTest(p: { x: number; y: number }): unknown[]
}
let Overlayer: Ctor

beforeAll(async () => {
  vi.stubGlobal('document', { createElementNS: () => new FakeEl() })
  Overlayer = (await import('../vendor/foliate-js/overlayer.js')).Overlayer as unknown as Ctor
})
afterEach(() => vi.useRealTimers())

const rect = { left: 0, top: 0, right: 10, bottom: 10 }
const range = { getClientRects: () => [rect] }
const draw = () => new FakeEl()

function seeded(n: number) {
  const o = new Overlayer()
  for (let i = 0; i < n; i++) o.add(`k${i}`, range, draw)
  return o
}

describe('Overlayer chunked redraw (TSUZURI PATCH 10)', () => {
  it('redraws the first chunk synchronously and the rest after the sweep', async () => {
    vi.useFakeTimers()
    const o = seeded(100)
    o.redraw()
    expect(o.element.children.length).toBe(24)
    await vi.runAllTimersAsync()
    expect(o.element.children.length).toBe(100)
  })

  it('a newer redraw cancels the old sweep', async () => {
    vi.useFakeTimers()
    const o = new Overlayer()
    let draws = 0
    const counting = () => (draws++, new FakeEl())
    for (let i = 0; i < 100; i++) o.add(`k${i}`, range, counting)
    o.redraw()
    o.redraw()
    await vi.runAllTimersAsync()
    // 100 adds + 24 (first sweep's sync chunk, then abandoned) + 100 (second sweep)
    expect(draws).toBe(100 + 24 + 100)
    expect(o.element.children.length).toBe(100)
  })

  it('remove() during a sweep does not throw', async () => {
    vi.useFakeTimers()
    const o = seeded(60)
    o.redraw()
    expect(() => o.remove('k50')).not.toThrow() // not yet redrawn (element null)
    expect(() => o.remove('k0')).not.toThrow() // redrawn
    await vi.runAllTimersAsync()
    expect(o.element.children.length).toBe(58)
  })

  it('hitTest ignores entries that have not been redrawn', async () => {
    vi.useFakeTimers()
    const o = new Overlayer()
    o.add('only', range, draw)
    for (let i = 0; i < 30; i++) o.add(`pad${i}`, { getClientRects: () => [] }, draw)
    o.add('late', range, draw)
    o.redraw()
    expect(o.hitTest({ x: 5, y: 5 })[0]).toBe('only')
    await vi.runAllTimersAsync()
    expect(o.hitTest({ x: 5, y: 5 })[0]).toBe('late')
  })

  it('dispose() abandons the sweep', async () => {
    vi.useFakeTimers()
    const o = seeded(100)
    o.redraw()
    o.dispose()
    await vi.runAllTimersAsync()
    expect(o.element.children.length).toBe(24)
  })
})

// Nodes for TSUZURI PATCH 11, in document (walker) order. `en` ones sit inside a
// `.tsuzuri-en` translation. Text rects carry the offsets the patch clipped them to.
type N = {
  nodeType: number
  rect: typeof rect
  len?: number
  localName?: string
  display?: string
  parentElement: { closest: (sel: string) => object | null }
}
const parent = (en: boolean) => ({ closest: (sel: string) => (en && sel === '.tsuzuri-en' ? {} : null) })
const text = (en = false, r = rect): N => ({ nodeType: 3, rect: r, len: 5, parentElement: parent(en) })
const img = (r = rect, { en = false, display = 'inline', localName = 'img' } = {}): N => ({
  nodeType: 1,
  rect: r,
  localName,
  display,
  parentElement: parent(en),
})

/** A range over nodes[start..end] (indices), clipped to `so`/`eo` in the end text nodes.
 *  comparePoint/intersectsNode are derived from node positions like the real DOM's;
 *  `early: false` disables the walker's early exit (comparePoint never says "after"). */
function rangeOver(nodes: N[], start: number, end: number, { so = 1, eo = 3, early = true, seed = true } = {}) {
  let cur: { n: N; from: number; to: number } | null = null
  const at = (n: unknown) => nodes.indexOf(n as N)
  const doc = {
    defaultView: {
      getComputedStyle: (n: N) => ({ display: n.display, lineHeight: '20px', fontSize: '16px' }),
    },
    createTreeWalker: () => {
      let i = -1
      return {
        set currentNode(n: N) {
          i = at(n)
        },
        nextNode: () => nodes[++i] ?? null,
      }
    },
    createRange: () => ({
      selectNodeContents: (n: N) => (cur = { n, from: 0, to: n.len ?? 0 }),
      setStart: (n: N, o: number) => (cur!.from = o),
      setEnd: (n: N, o: number) => (cur!.to = o),
      getClientRects: () => [{ ...cur!.n.rect, from: cur!.from, to: cur!.to }],
    }),
  }
  for (const n of nodes)
    Object.assign(n, {
      getClientRects: () => [n.rect],
      getBoundingClientRect: () => ({ width: n.rect.right - n.rect.left, height: n.rect.bottom - n.rect.top }),
    })
  const root = { nodeType: 1, ownerDocument: doc }
  return {
    commonAncestorContainer: root,
    // seed: false → an element start container, so the walk begins at the root
    startContainer: seed ? nodes[start] : root,
    startOffset: so,
    endContainer: nodes[end],
    endOffset: eo,
    comparePoint: (n: N) => (at(n) < start ? -1 : early && at(n) > end ? 1 : 0),
    intersectsNode: (n: N) => at(n) >= start && at(n) <= end,
  }
}

function rectsOf(range: unknown) {
  let got: Record<string, unknown>[] = []
  const o = new Overlayer()
  o.add('k', range, ((rects: Record<string, unknown>[]) => ((got = [...rects]), new FakeEl())) as never)
  return { o, got }
}

describe('Overlayer text-node rects (TSUZURI PATCH 11)', () => {
  const far = { left: 50, top: 50, right: 60, bottom: 60 }
  const out = { left: 90, top: 90, right: 99, bottom: 99 }

  it('clips the first and last text nodes to the range offsets', () => {
    const { got } = rectsOf(rangeOver([text(), text(), text()], 0, 2, { so: 1, eo: 3 }))
    expect(got.map((r) => [r.from, r.to])).toEqual([
      [1, 5],
      [0, 5],
      [0, 3],
    ])
  })

  it('paints nothing outside the range, with or without the early exit', () => {
    const nodes = () => [text(false, out), text(), text(), text(false, out), text(false, out)]
    for (const early of [true, false])
      for (const seed of [true, false]) {
        const { got } = rectsOf(rangeOver(nodes(), 1, 2, { early, seed }))
        expect(got.map((r) => r.left)).toEqual([0, 0])
      }
  })

  it('paints no rect over a .tsuzuri-en across a translated unit', () => {
    const { o, got } = rectsOf(rangeOver([text(), text(true, far), text()], 0, 2))
    expect(got).toHaveLength(2)
    expect(o.hitTest({ x: 55, y: 55 })).toEqual([])
    expect((o.hitTest({ x: 5, y: 5 }) as unknown[])[0]).toBe('k')
  })

  it('a range within one English text node has no rects and no hit', () => {
    const o = new Overlayer()
    const node = text(true)
    o.add('en', { commonAncestorContainer: node, getClientRects: () => [rect] }, draw)
    expect(o.hitTest({ x: 5, y: 5 })).toEqual([])
  })

  it('keeps an inline gaiji image, drops block, large and English images', () => {
    const gaiji = { left: 20, top: 0, right: 36, bottom: 16 }
    const big = { left: 0, top: 0, right: 400, bottom: 600 }
    const nodes = [
      text(),
      img(gaiji),
      img(gaiji, { localName: 'svg' }),
      img(gaiji, { display: 'block' }),
      img(big),
      img(gaiji, { en: true }),
      { ...img(big), localName: 'p' },
      text(),
    ]
    const { got } = rectsOf(rangeOver(nodes, 0, 7))
    expect(got.map((r) => r.left)).toEqual([0, 20, 20, 0])
  })
})
