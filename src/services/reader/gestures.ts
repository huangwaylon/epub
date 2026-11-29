/**
 * Pointer and wheel input on the reading surface: pure gesture arithmetic (unit-tested),
 * the swipe / tap state machine on the `<foliate-view>` host (margins) and, via
 * `attachDocument`, on each content document with key forwarding and selection reporting.
 * Taps are the hot path: never add latency or a guard that can swallow one.
 */
import { frameRectToTop, selectionText } from '../translation'
import type { ReaderCallbacks } from './types'

/** Generous: an aimed press at a 16px glyph is slow; a long-press becomes a selection. */
export const TAP_MAX_MS = 700
const TAP_MOVE_TOLERANCE = 16
const SWIPE_MIN_DISTANCE = 45
/** A lingering press may be an iOS long-press selection: it waits for the lift. */
const SWIPE_DECIDE_MS = 500
const FLICK_MIN_DISTANCE = 24
const FLICK_MIN_VELOCITY = 0.4
const AXIS_RATIO = 1.2

/** Finger direction of a page-turn swipe (-1 left, 1 right) from screen-space deltas.
 *  Only touch decides on move; a mouse never swipes (a drag selects text). */
export function swipeDir(dx: number, dy: number, dtMs: number, phase: 'move' | 'up', pointerType: string): -1 | 0 | 1 {
  const ax = Math.abs(dx)
  if (!(ax > AXIS_RATIO * Math.abs(dy))) return 0
  const dir = dx < 0 ? -1 : 1
  if (phase === 'move') {
    return pointerType === 'touch' && ax >= SWIPE_MIN_DISTANCE && dtMs <= SWIPE_DECIDE_MS ? dir : 0
  }
  if (pointerType === 'mouse') return 0
  if (ax >= SWIPE_MIN_DISTANCE) return dir
  if (ax >= FLICK_MIN_DISTANCE && ax / Math.max(dtMs, 1) >= FLICK_MIN_VELOCITY) return dir
  return 0
}

export type Side = 'left' | 'right'
export type WheelTurn = 'forward' | 'backward' | Side
export type WheelLike = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey'>

/** Wheel/trackpad → one turn per stroke: after a turn (or `hold`), input is swallowed
 *  until `quietMs` of silence (an inertia tail). Horizontal maps like a finger. */
export function createWheelAccumulator({ threshold = 50, quietMs = 200, pageSize = (): number => 800 } = {}) {
  let x = 0
  let y = 0
  let last = -Infinity
  let locked = false
  return {
    push(e: WheelLike, now: number): WheelTurn | null {
      if (e.ctrlKey) return null
      const quiet = now - last >= quietMs
      last = now
      if (locked && !quiet) return null
      locked = false
      if (quiet) x = y = 0
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageSize() : 1
      x += e.deltaX * k
      y += e.deltaY * k
      let turn: WheelTurn | null = null
      if (Math.abs(y) >= threshold && Math.abs(y) >= Math.abs(x)) turn = y > 0 ? 'forward' : 'backward'
      else if (Math.abs(x) >= threshold && Math.abs(x) > Math.abs(y)) turn = x > 0 ? 'right' : 'left'
      if (turn) {
        x = y = 0
        locked = true
      }
      return turn
    },
    hold(now: number): void {
      x = y = 0
      last = now
      locked = true
    },
  }
}
export type WheelAccumulator = ReturnType<typeof createWheelAccumulator>

const zoomed = () => (globalThis.visualViewport?.scale ?? 1) > 1.01

/** Pointer → swipe/tap for a content document or the host. Screen space: the iframe
 *  moves on a turn. A quick touch swipe turns on the move; its lift is ignored. */
export function trackGestures(
  target: EventTarget,
  cb: {
    turn: (side: Side) => void
    crosses: (side: Side) => boolean
    onTap: (e: PointerEvent) => void
    shouldIgnoreUp?: (e: PointerEvent) => boolean
    canSwipeEarly?: () => boolean
  },
  signal: AbortSignal,
): void {
  let downX = 0
  let downY = 0
  let downT = 0
  let moved = false
  let active = false
  let multi = false
  let decided: -1 | 0 | 1 = 0
  let far = 0 // furthest travel along `decided`

  const swipe = (dir: -1 | 1) => cb.turn(dir < 0 ? 'right' : 'left')
  const on = (type: string, fn: (e: PointerEvent) => void) =>
    target.addEventListener(type, (e) => fn(e as PointerEvent), { passive: true, signal })

  on('pointerdown', (e) => {
    if (!e.isPrimary) return void (multi = true)
    // Only a plain primary press taps or swipes (not a right-, middle- or Ctrl-click).
    active = e.button === 0 && !(e.pointerType === 'mouse' && e.ctrlKey)
    multi = moved = false
    downX = e.screenX
    downY = e.screenY
    downT = e.timeStamp
    decided = 0
  })
  on('pointermove', (e) => {
    if (!e.isPrimary || !active) return
    const dx = e.screenX - downX
    const dy = e.screenY - downY
    if (!moved && Math.hypot(dx, dy) > TAP_MOVE_TOLERANCE) moved = true
    if (decided) {
      // Pulled back by a swipe's length: cancelled (no turn on the lift either).
      far = Math.max(far, dx * decided)
      if (far - dx * decided >= SWIPE_MIN_DISTANCE) active = false
      if (!active || dx * decided < SWIPE_MIN_DISTANCE) decided = 0
    }
    if (!active || multi || !moved || decided) return
    const dir = swipeDir(dx, dy, e.timeStamp - downT, 'move', e.pointerType)
    if (dir && !zoomed() && (cb.canSwipeEarly?.() ?? true)) {
      // A crossing replaces the iframe; under a live touch that sticks Chromium's touch
      // stream, so it commits on the lift (cancelled if the finger comes back first).
      if (cb.crosses(dir < 0 ? 'right' : 'left')) {
        decided = dir
        far = dx * dir
        return
      }
      active = false // consumed: the lift does nothing
      swipe(dir)
    }
  })
  on('pointercancel', (e) => {
    if (!e.isPrimary) return
    if (active && decided) swipe(decided)
    active = false
    moved = true
  })
  on('pointerup', (e) => {
    if (!e.isPrimary || !active) return
    active = false
    if (decided) return swipe(decided)
    if (moved && e.pointerType === 'mouse') return
    if (cb.shouldIgnoreUp?.(e) || zoomed()) return
    const dt = e.timeStamp - downT
    const dir = swipeDir(e.screenX - downX, e.screenY - downY, dt, 'up', e.pointerType)
    if (dir) swipe(dir)
    else if (!moved && dt <= TAP_MAX_MS) cb.onTap(e)
  })
}

/** Cancelling also blocks the desktop history swipe. A stroke that would turn while an
 *  overlay is open only dismisses it. */
export function trackWheel(
  target: EventTarget,
  cb: { wheel: WheelAccumulator; turn: (t: WheelTurn) => void; dismissOverlay?: () => boolean },
  signal: AbortSignal,
): void {
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || zoomed()) return
    e.preventDefault()
    const now = performance.now()
    const turn = cb.wheel.push(e, now)
    if (!turn) return
    if (cb.dismissOverlay?.()) cb.wheel.hold(now)
    else cb.turn(turn)
  }
  target.addEventListener('wheel', (e) => onWheel(e as WheelEvent), { passive: false, signal })
}

/** A content document's input: the turn / wheel plumbing plus the reader's callbacks. */
export type DocumentInputCallbacks = Pick<ReaderCallbacks, 'onTap' | 'onKey' | 'onSelection' | 'onSelectionCleared' | 'dismissOverlay'> & {
  turn: (t: WheelTurn) => void
  crosses: (side: Side) => boolean
  wheel: WheelAccumulator
}

/** Gestures, wheel, key forwarding and selection reporting for a loaded content document,
 *  on its own `signal` (an abort signal pins its target: not a book-long one). */
export function attachDocument(doc: Document, cb: DocumentInputCallbacks, signal: AbortSignal): void {
  const toTop = (r: { left: number; top: number; width: number; height: number }) =>
    frameRectToTop(doc.defaultView?.frameElement, r)
  trackGestures(doc, {
    ...cb,
    // Ignore only a press inside the live selection. WebKit collapses a selection after
    // our pointerup, so bailing on any selection would swallow the tap that dismisses it.
    shouldIgnoreUp: (e) => {
      const sel = doc.getSelection()
      if (!sel || sel.type !== 'Range' || !sel.toString().length) return false
      for (let i = 0; i < sel.rangeCount; i++)
        for (const r of sel.getRangeAt(i).getClientRects())
          if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return true
      sel.removeAllRanges()
      return false
    },
    // The finger may be dragging a selection handle.
    canSwipeEarly: () => doc.getSelection()?.type !== 'Range',
    onTap: (e) => {
      if ((e.target as Element | null)?.closest?.('a[href]')) return // foliate handles links
      const { left: px, top: py } = toTop({ left: e.clientX, top: e.clientY, width: 0, height: 0 })
      cb.onTap?.({ doc, ix: e.clientX, iy: e.clientY, px, py, pointerType: e.pointerType })
    },
  }, signal)
  trackWheel(doc, cb, signal)
  // Iframe key events never reach the top window.
  doc.addEventListener('keydown', (e) => cb.onKey?.(e), { signal })
  // A mouse double-click must not select a word (the card stays open).
  doc.addEventListener('mousedown', (e) => e.detail > 1 && e.preventDefault(), { signal })
  let selTimer: number | undefined
  signal.addEventListener('abort', () => clearTimeout(selTimer))
  doc.addEventListener('selectionchange', () => {
    clearTimeout(selTimer)
    selTimer = window.setTimeout(() => {
      const sel = doc.getSelection()
      const range = sel?.type === 'Range' ? sel.getRangeAt(0) : null
      const text = range ? selectionText(range) : ''
      if (range && text.trim()) cb.onSelection?.({ doc, range, text, rect: toTop(range.getBoundingClientRect()) })
      else cb.onSelectionCleared?.()
    }, 250)
  }, { signal })
}
