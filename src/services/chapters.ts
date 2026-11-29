/** Chapter starts over the book's TOC, for the scrubber preview and the reader's chapter label. Pure. */
import type { TocItem } from './reader/types'

export interface ChapterStart {
  /** The chapter's section start as a whole-book fraction (0..1). */
  start: number
  label: string
}

/** Each labelled TOC entry's section start as a book fraction, ascending (first per start). */
export function chapterStarts(
  toc: TocItem[],
  fractions: number[],
  resolveHref: (href: string) => { index: number } | null | undefined,
): ChapterStart[] {
  const out: ChapterStart[] = []
  const walk = (items: TocItem[]) => {
    for (const it of items) {
      const label = it.label?.trim()
      let index = -1
      try {
        if (it.href && label) index = resolveHref(it.href)?.index ?? -1
      } catch {
        /* unresolvable href */
      }
      if (label && fractions[index] !== undefined) out.push({ start: fractions[index], label })
      if (it.subitems?.length) walk(it.subitems)
    }
  }
  walk(toc)
  out.sort((a, b) => a.start - b.start) // stable: the first of a shared start stays first
  return out.filter((c, i) => i === 0 || c.start > out[i - 1].start)
}

/** The chapter containing book fraction `f`, else ''. */
export function chapterAt(starts: ChapterStart[], f: number): string {
  let label = ''
  for (const c of starts) if (c.start <= f + 1e-6) label = c.label
  return label
}

/** The spine section containing book fraction `f` (`fractions`: section starts, then 1). */
export function sectionAt(fractions: number[], f: number): number {
  let i = 0
  while (i < fractions.length - 2 && fractions[i + 1] <= f + 1e-6) i++
  return i
}

/** The scrubber preview's chapter at `f`. In the current section, the live label (foliate's
 *  `tocItem`, which tells apart entries inside one section); elsewhere the section's first
 *  entry: `chapterStarts` has no position within a section (a known limitation). */
export function previewLabel(starts: ChapterStart[], fractions: number[], f: number, here: number, hereLabel: string): string {
  if (hereLabel && fractions.length > 1 && sectionAt(fractions, f) === sectionAt(fractions, here)) return hereLabel
  return chapterAt(starts, f)
}
