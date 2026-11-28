/** Whether top-window `py` is in the top/bottom chrome-toggle band: 12% of `vh`, clamped 112–160px. */
export function inChromeToggleBand(py: number, vh: number): boolean {
  const band = Math.min(160, Math.max(112, vh * 0.12))
  return py <= band || py >= vh - band
}

/** A click synthesised from a routed tap, or on a bar that appeared under the finger (iOS). */
export function isGhostClick(o: {
  now: number
  chromeShownAt: number
  tapAt: number
  tapX: number
  tapY: number
  x: number
  y: number
  inBar: boolean
}): boolean {
  return (
    (o.now - o.chromeShownAt < 450 && o.inBar) ||
    (o.now - o.tapAt < 400 && Math.hypot(o.x - o.tapX, o.y - o.tapY) < 30)
  )
}
