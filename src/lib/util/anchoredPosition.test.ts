import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

// anchoredPosition.ts registers resize/orientationchange listeners at module load and
// reads window.innerWidth/innerHeight + getComputedStyle(--safe-*) at call time. We
// hand-mock those globals (node env, no jsdom) and dynamically import after stubbing.

const insets: Record<string, string> = {}
const listeners: Record<string, Array<(e: any) => void>> = {}
const win = {
  innerWidth: 1194,
  innerHeight: 834,
  addEventListener: (type: string, cb: (e: any) => void) => {
    ;(listeners[type] ??= []).push(cb)
  },
  dispatchEvent: (e: { type: string }) => {
    for (const cb of listeners[e.type] ?? []) cb(e)
  },
}

let placeAnchored: typeof import('./anchoredPosition').placeAnchored
let placeNearWord: typeof import('./anchoredPosition').placeNearWord
let roomNearWord: typeof import('./anchoredPosition').roomNearWord
let wordAnchor: typeof import('./anchoredPosition').wordAnchor
let chooseSide: typeof import('./anchoredPosition').chooseSide

beforeAll(async () => {
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { documentElement: {} })
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (name: string) => insets[name] ?? '',
  }))
  ;({ placeAnchored, placeNearWord, roomNearWord, wordAnchor, chooseSide } = await import('./anchoredPosition'))
})

beforeEach(() => {
  for (const k of Object.keys(insets)) delete insets[k]
  win.innerWidth = 1194
  win.innerHeight = 834
  // Drop the module's inset cache so each test reads fresh --safe-* values.
  win.dispatchEvent({ type: 'resize' })
})

describe('placeAnchored', () => {
  it('places centred above the anchor when there is room', () => {
    const { left, top } = placeAnchored(600, 400, 420, 300, 160, { gap: 16 })
    expect(left).toBe(450) // 600 - 300/2
    expect(top).toBe(224) // 400 - 160 - 16
  })

  it('flips below when there is not room above for the full height', () => {
    const { top } = placeAnchored(600, 100, 120, 300, 160, { gap: 16 })
    // room above = 100 - 10(margin) - 16(gap) = 74 < 160 -> flip below anchorBottom+gap
    expect(top).toBe(136) // 120 + 16
  })

  it('clamps to the left margin when the anchor is near the left edge', () => {
    const { left } = placeAnchored(20, 400, 420, 300, 160)
    expect(left).toBe(10) // base margin, insets 0
  })

  it('clamps to the right margin when the anchor is near the right edge', () => {
    const { left } = placeAnchored(1190, 400, 420, 300, 160)
    expect(left).toBe(884) // vw - w - mRight = 1194 - 300 - 10
  })

  it('clamps the top to the bottom safe margin when forced below near the bottom edge', () => {
    // Little room above (flips below), but anchorBottom is near the bottom, so the
    // below position would overflow -> clamp to vh - h - mBottom.
    const { top } = placeAnchored(600, 100, 800, 300, 160)
    expect(top).toBe(664) // 834 - 160 - 10
  })

  it('honours left/right safe-area insets in the horizontal clamp', () => {
    insets['--safe-left'] = '44'
    win.dispatchEvent({ type: 'resize' }) // invalidate cached insets
    const { left } = placeAnchored(20, 400, 420, 300, 160)
    expect(left).toBe(54) // base 10 + inset 44
  })

  it('respects a custom margin', () => {
    const { left } = placeAnchored(0, 400, 420, 300, 160, { margin: 30 })
    expect(left).toBe(30)
  })
})

describe('placeNearWord', () => {
  const word = { left: 600, top: 300, right: 624, bottom: 372 } // a 3-glyph vertical word

  it('horizontal: above the word rect, centred on it', () => {
    const p = placeNearWord(word, 300, 160, false, { gap: 16 })
    expect(p.top).toBe(300 - 160 - 16)
    expect(p.left).toBe(612 - 150)
  })

  it('horizontal: flips below the word rect when there is no room above', () => {
    const p = placeNearWord({ left: 600, top: 60, right: 680, bottom: 90 }, 300, 160, false, { gap: 16 })
    expect(p.top).toBe(90 + 16)
  })

  it('vertical: to the right of the column (text already read) when it fits, centred on the word', () => {
    const p = placeNearWord(word, 300, 160, true, { gap: 16 })
    expect(p.left).toBe(624 + 16)
    expect(p.top).toBe(336 - 80)
  })

  it("vertical: to the left when the right side has no room, or prefer 'before' keeps it there", () => {
    const near = { left: 1000, top: 300, right: 1024, bottom: 372 }
    expect(placeNearWord(near, 300, 160, true, { gap: 16 }).left).toBe(1000 - 16 - 300)
    expect(placeNearWord(word, 300, 160, true, { gap: 16, prefer: 'before' }).left).toBe(600 - 16 - 300)
  })

  it('vertical: never covers the column when either side fits; clamps top/bottom', () => {
    const low = { left: 600, top: 790, right: 624, bottom: 830 }
    const p = placeNearWord(low, 300, 160, true, { gap: 16 })
    expect(p.left).toBeGreaterThanOrEqual(624)
    expect(p.top).toBe(834 - 160 - 10)
  })

  it('vertical: on a screen too narrow for either side, goes below/above the word instead of over it', () => {
    win.innerWidth = 393
    win.innerHeight = 852
    const w = { left: 118, top: 86, right: 138, bottom: 110 }
    const p = placeNearWord(w, 340, 180, true, { gap: 16 })
    expect(p.top).toBe(110 + 16) // no room above → below the glyph
  })

  it("prefer 'after' keeps a card that opened below / right on that side as it grows", () => {
    expect(placeNearWord(word, 300, 160, false, { gap: 16, prefer: 'after' }).top).toBe(372 + 16)
    expect(placeNearWord(word, 300, 160, true, { gap: 16, prefer: 'after' }).left).toBe(624 + 16)
    // …unless that side no longer fits.
    const right = { left: 1100, top: 300, right: 1124, bottom: 372 }
    expect(placeNearWord(right, 300, 160, true, { gap: 16, prefer: 'after' }).left).toBe(1100 - 16 - 300)
  })
})

describe('roomNearWord', () => {
  it('horizontal: the room on the chosen side, else the larger', () => {
    const w = { left: 600, top: 300, right: 680, bottom: 330 }
    expect(roomNearWord(w, 340, false, { gap: 16, margin: 12, prefer: 'before' })).toBe(300 - 12 - 16)
    expect(roomNearWord(w, 340, false, { gap: 16, margin: 12, prefer: 'after' })).toBe(834 - 12 - 330 - 16)
    expect(roomNearWord(w, 340, false, { gap: 16, margin: 12 })).toBe(834 - 12 - 330 - 16)
  })

  it('vertical beside a column: the full height; on a phone, above/below', () => {
    const col = { left: 600, top: 300, right: 624, bottom: 372 }
    expect(roomNearWord(col, 340, true, { gap: 16, margin: 12 })).toBe(834 - 24)
    win.innerWidth = 393
    win.innerHeight = 852
    const narrow = { left: 180, top: 300, right: 204, bottom: 372 }
    expect(roomNearWord(narrow, 369, true, { gap: 16, margin: 12, prefer: 'before' })).toBe(300 - 12 - 16)
  })
})

describe('roomNearWord ↔ placeNearWord', () => {
  it('assumes side placement exactly when placeNearWord places beside the column', () => {
    const geometries: [number, number, number][] = [
      [1194, 834, 340],
      [834, 1194, 340],
      [393, 852, 369],
      [852, 393, 340],
    ]
    for (const [vw, vh, w] of geometries) {
      win.innerWidth = vw
      win.innerHeight = vh
      for (let x = 0; x < vw; x += 37) {
        const col = { left: x, top: 200, right: x + 24, bottom: 260 }
        for (const prefer of [undefined, 'before', 'after'] as const) {
          const opts = { gap: 16, margin: 12, prefer }
          const h = 100
          const p = placeNearWord(col, w, h, true, opts)
          const beside = p.left + w <= col.left || p.left >= col.right
          expect(roomNearWord(col, w, true, opts) === vh - 24, `${vw}x${vh} x=${x} ${prefer}`).toBe(beside)
        }
      }
    }
  })
})

describe('placement defaults', () => {
  const word = { left: 600, top: 300, right: 624, bottom: 372 }

  it("with no preference: above in horizontal text, right of a column; a 'before' lock falls back to the side that fits", () => {
    expect(placeNearWord(word, 300, 160, false, { gap: 16 }).top).toBe(300 - 160 - 16)
    expect(placeNearWord(word, 300, 160, true, { gap: 16 }).left).toBe(624 + 16)
    const nearLeft = { left: 100, top: 300, right: 124, bottom: 372 } // no room on the left
    expect(placeNearWord(nearLeft, 300, 160, true, { gap: 16, prefer: 'before' }).left).toBe(124 + 16)
  })

  it('vertical: a multi-column selection gets a toolbar beside it, horizontally disjoint', () => {
    const sel = { left: 420, top: 120, right: 760, bottom: 700 } // 8 columns of 縦書き
    const p = placeNearWord(sel, 220, 52, true, { gap: 12, prefer: 'after' })
    expect(p.left + 220 <= sel.left || p.left >= sel.right).toBe(true)
  })

  it('a near-full-width card on a phone keeps equal gutters', () => {
    win.innerWidth = 393
    win.innerHeight = 852
    for (const cx of [20, 200, 380]) {
      const p = placeNearWord({ left: cx, top: 400, right: cx + 20, bottom: 420 }, 369, 160, false, { margin: 12 })
      expect(p.left).toBe(12)
    }
  })
})

describe('wordAnchor', () => {
  const colA = { left: 600, top: 700, right: 624, bottom: 800 } // the word's first column
  const colB = { left: 560, top: 60, right: 584, bottom: 100 } // …continued in the next one

  it("keeps only the tapped glyph's column (縦書き) or line", () => {
    expect(wordAnchor([colA, colB], { left: 600, top: 760, right: 624, bottom: 784 }, true)).toEqual(colA)
    expect(wordAnchor([colA, colB], { left: 560, top: 70, right: 584, bottom: 94 }, true)).toEqual(colB)
    const l1 = { left: 900, top: 100, right: 1000, bottom: 130 }
    const l2 = { left: 100, top: 140, right: 140, bottom: 170 }
    expect(wordAnchor([l1, l2], { left: 110, top: 142, right: 130, bottom: 168 }, false)).toEqual(l2)
  })

  it('unions the parts, or falls back to the glyph', () => {
    const a = { left: 100, top: 100, right: 120, bottom: 130 }
    const b = { left: 120, top: 98, right: 160, bottom: 128 }
    expect(wordAnchor([a, b], null, false)).toEqual({ left: 100, top: 98, right: 160, bottom: 130 })
    const g = { left: 0, top: 0, right: 10, bottom: 10 }
    expect(wordAnchor([], g, true)).toBe(g)
    expect(wordAnchor([], null, true)).toBeNull()
  })
})

describe('chooseSide', () => {
  it('a cramped preferred side gives way to a roomier one', () => {
    expect(chooseSide('after', 155, 600)).toBe('before') // a word near the bottom opens above
    expect(chooseSide('before', 100, 400)).toBe('after')
  })
  it('enough room keeps the preferred side', () => {
    expect(chooseSide('after', 300, 600)).toBe('after')
  })
  it('both cramped: the larger side', () => {
    expect(chooseSide('after', 150, 180)).toBe('before')
    expect(chooseSide('after', 180, 150)).toBe('after')
  })
})
