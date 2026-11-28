// @ts-ignore — vendored JS module, no type declarations
import { parse, collapse, compare } from '../vendor/foliate-js/epubcfi.js'

type Point = unknown

function startPoint(cfi: string): Point | null {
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

/** Whether `cfi`'s start lies in the page range `pageCfi` (end exclusive); survives reflow. */
export function cfiWithinPage(cfi: string, pageCfi: string): boolean {
  if (!cfi || !pageCfi) return false
  if (cfi === pageCfi) return true
  try {
    const page = parse(pageCfi)
    const p = startPoint(cfi)
    if (!p) return false
    if (!page.parent) return cmp(p, collapse(page)) === 0
    return cmp(p, collapse(page)) >= 0 && cmp(p, collapse(page, true)) < 0
  } catch {
    return false
  }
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

/** Spine index from a CFI's `/6/N[id]!` step. */
export function spineIndexOf(cfi: string): number | undefined {
  const m = /^epubcfi\(\/6\/(\d+)(?:\[[^\]]*\])?!/.exec(cfi)
  const n = m ? Number(m[1]) : NaN
  return n >= 2 && n % 2 === 0 ? n / 2 - 1 : undefined
}
