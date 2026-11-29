import { describe, it, expect } from 'vitest'
import { chapterStarts, chapterAt, sectionAt, previewLabel } from './chapters'
import type { TocItem } from './reader/types'

const TOC: TocItem[] = [
  { label: 'Cover', href: 'cover.xhtml' },
  {
    label: ' Part One ',
    href: 'p1.xhtml',
    subitems: [
      { label: 'Chapter 1', href: 'p1.xhtml#c1' }, // same section as Part One
      { label: 'Chapter 2', href: 'c2.xhtml' },
    ],
  },
  { label: '', href: 'blank.xhtml' },
  { label: 'Broken', href: 'missing.xhtml' },
  { label: 'Afterword', href: 'after.xhtml' },
]
const SECTIONS = ['cover.xhtml', 'p1.xhtml', 'c2.xhtml', 'blank.xhtml', 'after.xhtml']
const FRACTIONS = [0, 0.1, 0.5, 0.8, 0.9, 1]
const resolve = (href: string) => {
  const i = SECTIONS.indexOf(href.split('#')[0])
  if (href === 'missing.xhtml') throw new Error('no such item')
  return { index: i }
}

describe('chapterStarts', () => {
  it('maps labelled entries to section starts, first of a shared start, ascending', () => {
    expect(chapterStarts(TOC, FRACTIONS, resolve)).toEqual([
      { start: 0, label: 'Cover' },
      { start: 0.1, label: 'Part One' },
      { start: 0.5, label: 'Chapter 2' },
      { start: 0.9, label: 'Afterword' },
    ])
  })
  it('is empty without fractions', () => {
    expect(chapterStarts(TOC, [], resolve)).toEqual([])
  })
  it('walks nested entries out of order and skips unlabelled, unresolvable and out-of-range ones', () => {
    const r = (href: string) => {
      if (href === 'bad.xhtml') throw new Error('unresolvable')
      const m = /^s(\d+)/.exec(href)
      return m ? { index: Number(m[1]) } : null
    }
    const toc = [
      { label: 'Two', href: 's2.xhtml', subitems: [{ label: 'Two-a', href: 's2.xhtml#a' }] },
      { label: ' One ', href: 's1.xhtml' },
      { label: '', href: 's3.xhtml' },
      { label: 'Bad', href: 'bad.xhtml' },
      { label: 'Far', href: 's9.xhtml' },
      { label: 'None' },
    ]
    expect(chapterStarts(toc, [0, 0.1, 0.4, 0.7], r)).toEqual([
      { start: 0.1, label: 'One' },
      { start: 0.4, label: 'Two' },
    ])
  })
})

describe('chapterAt', () => {
  const starts = chapterStarts(TOC, FRACTIONS, resolve)
  it('returns the chapter containing the fraction', () => {
    expect(chapterAt(starts, 0.05)).toBe('Cover')
    expect(chapterAt(starts, 0.1)).toBe('Part One')
    expect(chapterAt(starts, 0.0999999)).toBe('Part One') // within 1e-6 of the start
    expect(chapterAt(starts, 0.95)).toBe('Afterword')
    expect(chapterAt([], 0.5)).toBe('')
    expect(chapterAt([{ start: 0.1, label: 'One' }], 0)).toBe('') // before the first chapter
  })
})

describe('previewLabel', () => {
  const starts = chapterStarts(TOC, FRACTIONS, resolve)
  it('sectionAt maps a fraction to its section, the end to the last', () => {
    expect([0, 0.05, 0.1, 0.49, 0.5, 0.95, 1].map((f) => sectionAt(FRACTIONS, f))).toEqual([0, 0, 1, 1, 2, 4, 4])
  })
  it('inside the current section, the live label (Chapter 1 shares Part One’s section)', () => {
    expect(previewLabel(starts, FRACTIONS, 0.4, 0.3, 'Chapter 1')).toBe('Chapter 1')
  })
  it('elsewhere, the first entry of that section', () => {
    expect(previewLabel(starts, FRACTIONS, 0.6, 0.3, 'Chapter 1')).toBe('Chapter 2')
    expect(previewLabel(starts, FRACTIONS, 0.2, 0.6, 'Chapter 2')).toBe('Part One')
  })
  it('no live label falls back to the chapter starts', () => {
    expect(previewLabel(starts, FRACTIONS, 0.4, 0.3, '')).toBe('Part One')
  })
})
