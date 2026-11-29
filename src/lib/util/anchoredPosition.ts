import { viewportSize } from '../../services/viewport'

/** Cached `--safe-*` insets: reading them forces a style flush on the tap path. */
let insetCache: { top: number; bottom: number; left: number; right: number } | null = null
function readInsets() {
  const cs = getComputedStyle(document.documentElement)
  const inset = (name: string) => parseFloat(cs.getPropertyValue(name)) || 0
  return { top: inset('--safe-top'), bottom: inset('--safe-bottom'), left: inset('--safe-left'), right: inset('--safe-right') }
}
const invalidateInsets = () => (insetCache = null)
window.addEventListener('resize', invalidateInsets)
window.addEventListener('orientationchange', invalidateInsets)
function safeInsets() {
  if (!insetCache) insetCache = readInsets()
  return insetCache
}

/** Placement options. `prefer: 'after'` tries below (beside-column: right) first — a card
 *  that grows while open keeps the side it opened on instead of jumping across the word. */
export interface PlaceOpts {
  gap?: number
  margin?: number
  prefer?: 'before' | 'after'
}

/** Centre on `centerX`, prefer above the anchor, flip below when it doesn't fit, clamp. */
export function placeAnchored(
  centerX: number,
  anchorTop: number,
  anchorBottom: number,
  w: number,
  h: number,
  opts: PlaceOpts = {},
): { left: number; top: number } {
  const gap = opts.gap ?? 12
  const base = opts.margin ?? 10
  const ins = safeInsets()
  const mTop = base + ins.top
  const mBottom = base + ins.bottom
  const mLeft = base + ins.left
  const mRight = base + ins.right
  const { w: vw, h: vh } = viewportSize()

  let left = centerX - w / 2
  left = Math.max(mLeft, Math.min(vw - w - mRight, left))
  if (vw - w < 2 * base + 80) left = (vw - w) / 2 // a near-full-width card: equal gutters

  const fitsAbove = anchorTop - mTop - gap >= h
  const fitsBelow = vh - mBottom - anchorBottom - gap >= h
  const below = opts.prefer === 'after' ? fitsBelow || !fitsAbove : !fitsAbove
  let top = below ? anchorBottom + gap : anchorTop - h - gap
  top = Math.max(mTop, Math.min(vh - h - mBottom, top))

  return { left, top }
}

/** A rectangle in top-window coordinates (a tapped glyph, a matched word). */
export interface AnchorRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** The word's box in the tapped glyph's line (縦書き: column): a word broken across lines
 *  must not have its card placed over the tapped half. */
export function wordAnchor(parts: AnchorRect[], g: AnchorRect | null, vertical: boolean): AnchorRect | null {
  if (g) parts = parts.filter((r) => (vertical ? r.left < g.right && r.right > g.left : r.top < g.bottom && r.bottom > g.top))
  if (!parts.length) return g
  const m = (k: keyof AnchorRect, f: (...n: number[]) => number) => f(...parts.map((r) => r[k]))
  return { left: m('left', Math.min), top: m('top', Math.min), right: m('right', Math.max), bottom: m('bottom', Math.max) }
}

/** Place a card next to the tapped word, never over it: above/below the word in horizontal
 *  text; beside the column in 縦書き (right — already read — else left, else above/below). */
export function placeNearWord(
  rect: AnchorRect,
  w: number,
  h: number,
  vertical: boolean,
  opts: PlaceOpts = {},
): { left: number; top: number } {
  if (!vertical) return placeAnchored((rect.left + rect.right) / 2, rect.top, rect.bottom, w, h, opts)
  const gap = opts.gap ?? 12
  const base = opts.margin ?? 10
  const ins = safeInsets()
  const mTop = base + ins.top
  const mBottom = base + ins.bottom
  const mLeft = base + ins.left
  const mRight = base + ins.right
  const { w: vw, h: vh } = viewportSize()

  const fitsLeft = rect.left - gap - w >= mLeft
  const fitsRight = rect.right + gap + w <= vw - mRight
  let left: number
  if (fitsRight && (opts.prefer !== 'before' || !fitsLeft)) left = rect.right + gap
  else if (fitsLeft) left = rect.left - gap - w
  // Neither side fits (phone portrait): a clamped side would cover the word.
  else return placeAnchored((rect.left + rect.right) / 2, rect.top, rect.bottom, w, h, opts)
  left = Math.max(mLeft, Math.min(vw - w - mRight, left))

  let top = (rect.top + rect.bottom) / 2 - h / 2
  top = Math.max(mTop, Math.min(vh - h - mBottom, top))
  return { left, top }
}

/** The tallest card `placeNearWord` can place without covering the word: beside a 縦書き
 *  column that fits, the full height; else the room above / below (`prefer`) or the larger. */
export function roomNearWord(rect: AnchorRect, w: number, vertical: boolean, opts: PlaceOpts = {}): number {
  const gap = opts.gap ?? 12
  const base = opts.margin ?? 10
  const ins = safeInsets()
  const { w: vw, h: vh } = viewportSize()
  const mTop = base + ins.top
  const mBottom = base + ins.bottom
  if (vertical && (rect.left - gap - w >= base + ins.left || rect.right + gap + w <= vw - base - ins.right))
    return vh - mTop - mBottom
  const above = rect.top - mTop - gap
  const below = vh - mBottom - rect.bottom - gap
  return opts.prefer === 'before' ? above : opts.prefer === 'after' ? below : Math.max(above, below)
}
