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

// Text nodes for TSUZURI PATCH 11: `en` ones sit inside a `.tsuzuri-en` translation.
const text = (en: boolean, r = rect) => ({
  nodeType: 3,
  rects: [r],
  parentElement: { closest: (sel: string) => (en && sel === '.tsuzuri-en' ? {} : null) },
})
type T = ReturnType<typeof text>
function multiNodeRange(nodes: T[]) {
  let cur: T | null = null
  const root = {
    nodeType: 1,
    ownerDocument: {
      createTreeWalker: () => {
        let i = -1
        return {
          set currentNode(n: T) {
            i = nodes.indexOf(n)
          },
          nextNode: () => nodes[++i] ?? null,
        }
      },
      createRange: () => ({
        selectNodeContents: (n: T) => (cur = n),
        setStart() {},
        setEnd() {},
        getClientRects: () => cur!.rects,
      }),
    },
  }
  return {
    commonAncestorContainer: root,
    startContainer: nodes[0],
    endContainer: nodes[nodes.length - 1],
    comparePoint: () => 0,
    intersectsNode: () => true,
  }
}

describe('Overlayer skips English (TSUZURI PATCH 11)', () => {
  const far = { left: 50, top: 50, right: 60, bottom: 60 }
  it('paints no rect over a .tsuzuri-en across a translated unit', () => {
    const o = new Overlayer()
    let got: unknown[] = []
    o.add('k', multiNodeRange([text(false), text(true, far), text(false)]), ((rects: unknown[]) => {
      got = rects
      return new FakeEl()
    }) as never)
    expect(got).toEqual([rect, rect])
    expect(o.hitTest({ x: 55, y: 55 })).toEqual([])
    expect((o.hitTest({ x: 5, y: 5 }) as unknown[])[0]).toBe('k')
  })

  it('a range within one English text node has no rects and no hit', () => {
    const o = new Overlayer()
    const node = text(true)
    o.add('en', { commonAncestorContainer: node, getClientRects: () => [rect] }, draw)
    expect(o.hitTest({ x: 5, y: 5 })).toEqual([])
  })
})
