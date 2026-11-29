import { describe, it, expect, vi, afterEach } from 'vitest'
import { layoutFor, screenMin, VERTICAL_MAX_LINES } from './layout'

const VIEWPORTS: [number, number][] = [
  [1194, 834],
  [834, 1194],
  [393, 852],
  [1440, 900],
  [2560, 1440],
]
const FONT = [0.8, 1, 1.4]
const MARGIN = [0.5, 1, 1.5]

const cases = VIEWPORTS.flatMap(([w, h]) =>
  FONT.flatMap((fontScale) => MARGIN.map((marginScale) => ({ w, h, fontScale, marginScale, lineHeight: 1.9 }))),
)

describe('screenMin', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is the short screen side in either orientation', () => {
    expect(screenMin({ width: 834, height: 1194 } as Screen)).toBe(834)
    expect(screenMin({ width: 1194, height: 834 } as Screen)).toBe(834)
  })

  it('falls back to the window when the screen has no size', () => {
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 900)
    expect(screenMin({ width: 0, height: 0 } as Screen)).toBe(900)
    expect(screenMin(undefined)).toBe(900)
  })
})

describe('layoutFor — viewport × fontScale × marginScale matrix', () => {
  it.each(cases)('$w×$h font $fontScale margin $marginScale', ({ w, h, ...s }) => {
    const short = Math.min(w, h)
    const em = 16 * s.fontScale
    const line = em * s.lineHeight
    for (const vertical of [false, true]) {
      const L = layoutFor(s, short, { vertical })
      // Margin: 44–72px base, scaled; gap 3–12%.
      expect(L.margin).toBeGreaterThanOrEqual(Math.round(44 * s.marginScale))
      expect(L.margin).toBeLessThanOrEqual(Math.round(72 * s.marginScale))
      expect(L.gap).toBeGreaterThanOrEqual(3)
      expect(L.gap).toBeLessThanOrEqual(12)
      if (vertical) {
        expect(L.columns).toBe(1)
        // The page (min(block, available width)) never holds more than 36 lines.
        const pageWidth = Math.min(L.block, w)
        expect(Math.floor(pageWidth / line)).toBeLessThanOrEqual(VERTICAL_MAX_LINES)
        expect(L.inline).toBe(Math.round(64 * em))
      } else {
        expect(L.columns).toBe(2)
        expect(L.inline).toBe(Math.round(40 * em))
        expect(L.block).toBeGreaterThan(h) // never caps the page height
      }
    }
  })

  it('margin follows the short screen side, clamped', () => {
    const s = { fontScale: 1, lineHeight: 1.9, marginScale: 1 }
    expect(layoutFor(s, 393, { vertical: false }).margin).toBe(44)
    expect(layoutFor(s, 834, { vertical: false }).margin).toBe(50)
    expect(layoutFor(s, 1440, { vertical: false }).margin).toBe(72)
  })

  it('an image-only page is a single column', () => {
    const s = { fontScale: 1, lineHeight: 1.9, marginScale: 1 }
    expect(layoutFor(s, 834, { vertical: false, imageOnly: true }).columns).toBe(1)
    expect(layoutFor(s, 834, { vertical: false, imageOnly: true }).inline).toBeGreaterThan(2000) // no 40em cap
    const v = layoutFor(s, 834, { vertical: true, imageOnly: true })
    expect(v.columns).toBe(1)
    expect(v.inline).toBeGreaterThan(2000) // image-only wins over vertical
  })
})
