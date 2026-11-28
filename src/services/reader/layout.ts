// Paginator geometry from settings, not the viewport: foliate's grid handles resizes.
import type { ReaderSettings } from '../types'

export interface Layout {
  /** foliate `margin` (px): the header/footer band above and below the text. */
  margin: number
  /** foliate `gap` (%): the column gap and side padding. */
  gap: number
  /** foliate `max-inline-size` (px): line length; in 縦書き the column height. */
  inline: number
  /** foliate `max-block-size` (px): in 縦書き the page width (≈ lines per page). */
  block: number
  /** foliate `max-column-count`: 2-up spread in landscape (its container query drops to 1). */
  columns: number
}

const clamp = (lo: number, x: number, hi: number) => Math.min(hi, Math.max(lo, x))
/** Stable across rotation, so turning the device changes no layout attribute. */
export const screenMin = (s = globalThis.screen) => (s?.width && s?.height ? Math.min(s.width, s.height) : Math.min(innerWidth, innerHeight))

/** Lines per 縦書き page: a centred page instead of a spread (a true vertical spread
 *  would need two iframes; deliberately not done). */
export const VERTICAL_MAX_LINES = 36

/**
 * `screenMin` is `min(screen.width, screen.height)`, stable across rotation, so turning the
 * device changes no attribute and costs foliate exactly one render.
 */
export function layoutFor(
  s: Pick<ReaderSettings, 'fontScale' | 'lineHeight' | 'marginScale'>,
  screenMin: number,
  { vertical, imageOnly = false }: { vertical: boolean; imageOnly?: boolean },
): Layout {
  const em = 16 * s.fontScale
  const line = em * s.lineHeight
  const margin = Math.round(clamp(44, 0.06 * screenMin, 72) * s.marginScale)
  const gap = clamp(3, 6 * s.marginScale, 12)
  // Image-only pages (always horizontal): one uncapped column, so the image gets the page.
  if (imageOnly) return { margin, gap, inline: 100000, block: 100000, columns: 1 }
  if (vertical) {
    // 64em is a deliberate cap on column height (line length), not a page fill.
    return { margin, gap, inline: Math.round(64 * em), block: Math.round(VERTICAL_MAX_LINES * line), columns: 1 }
  }
  return { margin, gap, inline: Math.round(40 * em), block: 100000, columns: 2 }
}
