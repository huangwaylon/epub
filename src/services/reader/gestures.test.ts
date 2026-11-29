import { describe, it, expect } from 'vitest'
import { swipeDir, createWheelAccumulator, trackGestures, trackWheel, type Side } from './gestures'

describe('swipeDir', () => {
  it('a 45px touch drag swipes on move and on lift', () => {
    expect(swipeDir(-45, 3, 120, 'move', 'touch')).toBe(-1)
    expect(swipeDir(45, 3, 120, 'up', 'touch')).toBe(1)
  })
  it('a lingering press does not decide on move', () => {
    expect(swipeDir(-60, 0, 800, 'move', 'touch')).toBe(0)
    expect(swipeDir(-60, 0, 800, 'up', 'touch')).toBe(-1)
  })
  it('only touch decides on move', () => {
    expect(swipeDir(-80, 0, 100, 'move', 'pen')).toBe(0)
    expect(swipeDir(-80, 0, 100, 'move', 'mouse')).toBe(0)
  })
  it('30px in 50ms is a flick', () => {
    expect(swipeDir(-30, 2, 50, 'up', 'touch')).toBe(-1)
    expect(swipeDir(30, 0, 50, 'up', 'pen')).toBe(1)
  })
  it('30px in 400ms is nothing', () => {
    expect(swipeDir(-30, 0, 400, 'up', 'touch')).toBe(0)
  })
  it('a vertical-dominant stroke is nothing', () => {
    expect(swipeDir(-60, 55, 100, 'up', 'touch')).toBe(0)
    expect(swipeDir(-60, 55, 100, 'move', 'touch')).toBe(0)
  })
  it('a mouse never swipes on lift (drag-select)', () => {
    expect(swipeDir(-300, 0, 200, 'up', 'mouse')).toBe(0)
    expect(swipeDir(-30, 0, 30, 'up', 'mouse')).toBe(0)
  })
})

const wheel = (deltaY: number, o: Partial<{ deltaX: number; deltaMode: number; ctrlKey: boolean }> = {}) => ({
  deltaX: 0,
  deltaY,
  deltaMode: 0,
  ctrlKey: false,
  ...o,
})

function burst(acc: ReturnType<typeof createWheelAccumulator>, start: number, n = 30, step = 16, dy = 40) {
  const out = []
  for (let i = 0; i < n; i++) out.push(acc.push(wheel(dy), start + i * step))
  return out.filter(Boolean)
}

describe('createWheelAccumulator', () => {
  it('one mouse-wheel notch (deltaY 120) turns once', () => {
    const acc = createWheelAccumulator()
    expect(acc.push(wheel(120), 0)).toBe('forward')
    expect(acc.push(wheel(-120), 1000)).toBe('backward')
  })
  it('a 30-event inertia burst at 16ms turns once', () => {
    expect(burst(createWheelAccumulator(), 0)).toEqual(['forward'])
  })
  it('burst, 250ms gap, burst → two turns', () => {
    const acc = createWheelAccumulator()
    const a = burst(acc, 0)
    const b = burst(acc, 29 * 16 + 250)
    expect([...a, ...b]).toEqual(['forward', 'forward'])
  })
  it('a 1.2s inertia tail at 16ms turns once (no lock cap)', () => {
    expect(burst(createWheelAccumulator(), 0, 75).length).toBe(1)
  })
  it('hold() swallows input until 200ms of quiet', () => {
    const acc = createWheelAccumulator()
    acc.hold(0)
    expect(acc.push(wheel(120), 100)).toBeNull()
    expect(acc.push(wheel(120), 250)).toBeNull() // 150ms since the last event
    expect(acc.push(wheel(120), 450)).toBe('forward')
  })
  it('small deltas accumulate to the threshold', () => {
    const acc = createWheelAccumulator()
    expect(acc.push(wheel(20), 0)).toBeNull()
    expect(acc.push(wheel(20), 16)).toBeNull()
    expect(acc.push(wheel(20), 32)).toBe('forward')
  })
  it('a stale partial delta is forgotten after quiet', () => {
    const acc = createWheelAccumulator()
    expect(acc.push(wheel(40), 0)).toBeNull()
    expect(acc.push(wheel(40), 500)).toBeNull()
  })
  it('ctrlKey (pinch) is never a turn', () => {
    expect(createWheelAccumulator().push(wheel(500, { ctrlKey: true }), 0)).toBeNull()
  })
  it('line mode multiplies by 16, page mode by the page size', () => {
    const acc = createWheelAccumulator({ pageSize: () => 700 })
    expect(acc.push(wheel(3, { deltaMode: 1 }), 0)).toBeNull() // 48px
    expect(acc.push(wheel(1, { deltaMode: 1 }), 16)).toBe('forward') // 64px
    expect(acc.push(wheel(1, { deltaMode: 2 }), 1000)).toBe('forward') // 700px
  })
  it('horizontal strokes map to left/right like a finger', () => {
    const acc = createWheelAccumulator()
    expect(acc.push(wheel(0, { deltaX: 80 }), 0)).toBe('right')
    expect(acc.push(wheel(0, { deltaX: -80 }), 1000)).toBe('left')
  })
})

/** Fake pointer/wheel events on a plain EventTarget (Node has no PointerEvent). */
function fire(t: EventTarget, type: string, props: Record<string, unknown>) {
  const e = new Event(type, { cancelable: true })
  for (const [k, v] of Object.entries(props)) Object.defineProperty(e, k, { value: v })
  t.dispatchEvent(e)
  return e
}
const pt = (screenX: number, timeStamp: number, extra: Record<string, unknown> = {}) =>
  ({ isPrimary: true, pointerType: 'touch', button: 0, ctrlKey: false, screenX, screenY: 0, timeStamp, ...extra })

describe('trackGestures', () => {
  function setup(crosses: boolean, extra: { canSwipeEarly?: () => boolean; shouldIgnoreUp?: () => boolean } = {}) {
    const t = new EventTarget()
    const turns: Side[] = []
    const taps: unknown[] = []
    trackGestures(t, { turn: (s) => turns.push(s), crosses: () => crosses, onTap: (e) => taps.push(e), ...extra }, new AbortController().signal)
    return { t, turns, taps }
  }
  it('pointercancel commits a decided crossing swipe, and never taps', () => {
    const { t, turns, taps } = setup(true)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(440, 50))
    fire(t, 'pointercancel', pt(440, 60))
    fire(t, 'pointerup', pt(440, 70))
    expect(turns).toEqual(['right'])
    expect(taps).toEqual([])
    const b = setup(false)
    fire(b.t, 'pointerdown', pt(500, 0))
    fire(b.t, 'pointercancel', pt(500, 30))
    fire(b.t, 'pointerup', pt(500, 60))
    expect(b.turns).toEqual([])
    expect(b.taps).toEqual([])
  })
  it('canSwipeEarly=false defers the swipe to the lift', () => {
    const { t, turns } = setup(false, { canSwipeEarly: () => false })
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(440, 50))
    expect(turns).toEqual([])
    fire(t, 'pointerup', pt(430, 80))
    expect(turns).toEqual(['right'])
  })
  it('shouldIgnoreUp suppresses the tap', () => {
    const { t, taps } = setup(false, { shouldIgnoreUp: () => true })
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointerup', pt(500, 90))
    expect(taps).toEqual([])
  })
  it('a quick touch swipe turns on the move, not again on lift', () => {
    const { t, turns } = setup(false)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(440, 50))
    fire(t, 'pointerup', pt(400, 80))
    expect(turns).toEqual(['right'])
  })
  it('a crossing swipe waits for the lift', () => {
    const { t, turns } = setup(true)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(440, 50))
    expect(turns).toEqual([])
    fire(t, 'pointerup', pt(430, 80))
    expect(turns).toEqual(['right'])
  })
  it('a crossing swipe is cancelled when the finger comes back before the lift', () => {
    const { t, turns, taps } = setup(true)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(440, 50))
    fire(t, 'pointermove', pt(480, 300))
    fire(t, 'pointerup', pt(490, 900))
    expect(turns).toEqual([])
    expect(taps).toEqual([])
  })
  it('a crossing swipe is cancelled by a pull-back, even beyond the threshold', () => {
    const { t, turns } = setup(true)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointermove', pt(640, 100))
    fire(t, 'pointermove', pt(570, 300))
    fire(t, 'pointerup', pt(570, 400))
    expect(turns).toEqual([])
  })
  it('a short still press is a tap', () => {
    const { t, turns, taps } = setup(false)
    fire(t, 'pointerdown', pt(500, 0))
    fire(t, 'pointerup', pt(502, 90))
    expect(turns).toEqual([])
    expect(taps.length).toBe(1)
  })
  it('right-, middle- and Ctrl-clicks are not taps; a plain mouse click is', () => {
    const { t, taps } = setup(false)
    const mouse = (extra: Record<string, unknown>) => {
      fire(t, 'pointerdown', pt(500, 0, { pointerType: 'mouse', ...extra }))
      fire(t, 'pointerup', pt(500, 90, { pointerType: 'mouse', ...extra }))
    }
    mouse({ button: 2 })
    mouse({ button: 1 })
    mouse({ button: 0, ctrlKey: true })
    expect(taps).toEqual([])
    mouse({ button: 0 })
    expect(taps.length).toBe(1)
  })
})

describe('trackWheel', () => {
  it('a stroke that would turn while an overlay is open only dismisses it', () => {
    const t = new EventTarget()
    const turns: string[] = []
    let open = true
    const dismissOverlay = () => (open ? ((open = false), true) : false)
    trackWheel(t, { wheel: createWheelAccumulator(), turn: (x) => turns.push(x), dismissOverlay }, new AbortController().signal)
    const e = fire(t, 'wheel', { deltaX: 0, deltaY: 120, deltaMode: 0, ctrlKey: false })
    expect(e.defaultPrevented).toBe(true)
    fire(t, 'wheel', { deltaX: 0, deltaY: 120, deltaMode: 0, ctrlKey: false }) // same stroke: swallowed
    expect(turns).toEqual([])
    expect(open).toBe(false)
  })
})
