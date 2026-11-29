// @ts-ignore — vendored JS module, no type declarations
import { parse, collapse, compare } from '../vendor/foliate-js/epubcfi.js'

export type Point = unknown

export function startPoint(cfi: string): Point | null {
  if (!cfi) return null
  try {
    const p = collapse(parse(cfi))
    // The parser is lenient: junk parses to `[[]]` (no steps).
    return Array.isArray(p) && p[0]?.length ? p : null
  } catch {
    return null
  }
}

function cmp(a: Point, b: Point): number {
  try {
    return compare(a, b)
  } catch {
    return 0
  }
}

/** `cfis` nearest-first around `here` (document order, alternating outward); bad CFIs last. */
export function nearestFirst(cfis: readonly string[], here: string): string[] {
  const h = startPoint(here)
  if (!h) return [...cfis]
  const ok: { cfi: string; p: Point }[] = []
  const bad: string[] = []
  for (const cfi of cfis) {
    const p = startPoint(cfi)
    if (p) ok.push({ cfi, p })
    else bad.push(cfi)
  }
  ok.sort((a, b) => cmp(a.p, b.p))
  const at = ok.findIndex((o) => cmp(o.p, h) >= 0)
  const out: string[] = []
  let after = at < 0 ? ok.length : at
  let before = after - 1
  while (after < ok.length || before >= 0) {
    if (after < ok.length) out.push(ok[after++].cfi)
    if (before >= 0) out.push(ok[before--].cfi)
  }
  return out.concat(bad)
}

/** A range CFI's start and (exclusive) end, or a point CFI (`end` null); parsed once for
 *  repeated `spanContains` checks. Null if unparseable. */
export type CfiSpan = { start: Point; end: Point | null }

export function cfiSpan(cfi: string): CfiSpan | null {
  try {
    const page = parse(cfi)
    const start = collapse(page)
    if (!Array.isArray(start) || !start[0]?.length) return null
    return { start, end: page.parent ? collapse(page, true) : null }
  } catch {
    return null
  }
}

export function spanContains(span: CfiSpan, p: Point): boolean {
  return span.end ? cmp(p, span.start) >= 0 && cmp(p, span.end) < 0 : cmp(p, span.start) === 0
}

/** Whether `cfi`'s start lies in the page range `pageCfi` (end exclusive); survives reflow. */
export function cfiWithinPage(cfi: string, pageCfi: string): boolean {
  if (!cfi || !pageCfi) return false
  if (cfi === pageCfi) return true
  const span = cfiSpan(pageCfi)
  const p = span && startPoint(cfi)
  return !!p && spanContains(span, p)
}

/** A copy of `items` in reading order by `cfi`, each parsed once; bad CFIs last. */
export function byReadingOrder<T extends { cfi: string }>(items: readonly T[]): T[] {
  const pts = new Map(items.map((a) => [a.cfi, startPoint(a.cfi)]))
  return [...items].sort((x, y) => {
    const a = pts.get(x.cfi)
    const b = pts.get(y.cfi)
    return !a || !b ? (a ? -1 : b ? 1 : 0) : cmp(a, b)
  })
}
