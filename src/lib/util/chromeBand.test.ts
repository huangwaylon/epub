import { describe, it, expect } from 'vitest'
import { inChromeToggleBand, isGhostClick } from './chromeBand'

// The chrome-toggle band is 12% of viewport height, clamped to 112–160px, mirrored
// at the top and bottom edges. These cases pin the clamp boundaries and the
// edge-vs-centre routing that decides whether a tap reveals/hides the nav bars.
describe('inChromeToggleBand', () => {
  it('treats taps within the band at the top edge as a chrome toggle', () => {
    const vh = 834 // iPad landscape; band = clamp(112, 100.08, 160) = 112
    expect(inChromeToggleBand(0, vh)).toBe(true)
    expect(inChromeToggleBand(112, vh)).toBe(true)
    expect(inChromeToggleBand(113, vh)).toBe(false)
  })

  it('treats taps within the band at the bottom edge as a chrome toggle', () => {
    const vh = 834
    expect(inChromeToggleBand(vh, vh)).toBe(true)
    expect(inChromeToggleBand(vh - 90, vh)).toBe(true)
  })

  it('treats a central-reading-area tap as not a toggle', () => {
    expect(inChromeToggleBand(417, 834)).toBe(false)
  })

  it('clamps the band to a 160px maximum on a very tall viewport', () => {
    const vh = 2000 // 12% = 240, clamped to 160
    expect(inChromeToggleBand(160, vh)).toBe(true)
    expect(inChromeToggleBand(161, vh)).toBe(false)
    expect(inChromeToggleBand(vh - 161, vh)).toBe(false)
  })

  it('clamps the band to a 112px minimum on a short viewport', () => {
    const vh = 500 // 12% = 60, clamped up to 112
    expect(inChromeToggleBand(112, vh)).toBe(true)
    expect(inChromeToggleBand(113, vh)).toBe(false)
  })
})

describe('isGhostClick', () => {
  const tap = { now: 10_000, chromeShownAt: 0, tapAt: 10_000, tapX: 42, tapY: 38, x: 42, y: 38, inBar: false }

  it('swallows the click synthesised from the routed tap (0ms / 0px)', () => {
    expect(isGhostClick(tap)).toBe(true)
  })

  it('lets a click through once the tap window has passed', () => {
    expect(isGhostClick({ ...tap, now: tap.tapAt + 450 })).toBe(false)
  })

  it('lets a click through away from the tap point', () => {
    expect(isGhostClick({ ...tap, x: tap.tapX + 40 })).toBe(false)
  })

  it('swallows a bar click 300ms after the bars appeared, wherever it lands', () => {
    expect(isGhostClick({ ...tap, chromeShownAt: 10_000, now: 10_300, tapAt: 0, x: 600, inBar: true })).toBe(true)
  })

  it('lets a deliberate bar press through after the reveal window', () => {
    expect(isGhostClick({ ...tap, chromeShownAt: 10_000, now: 10_600, tapAt: 0, inBar: true })).toBe(false)
  })
})
