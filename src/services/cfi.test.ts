import { describe, it, expect } from 'vitest'
import { nearestFirst, cfiWithinPage, byReadingOrder } from './cfi'

// Spine item /6/4 (section 1), text node /4/2/N — offsets within paragraph N.
const at = (para: number, off: number) => `epubcfi(/6/4!/4/${para * 2}/1:${off})`
const page = (fromPara: number, fromOff: number, toPara: number, toOff: number) =>
  `epubcfi(/6/4!/4,/${fromPara * 2}/1:${fromOff},/${toPara * 2}/1:${toOff})`

describe('nearestFirst', () => {
  it('walks outward from the current position in document order', () => {
    const cfis = [at(1, 0), at(9, 0), at(5, 0), at(3, 0), at(7, 0)]
    // "here" sits between paragraph 5 and 7.
    const out = nearestFirst(cfis, page(6, 0, 6, 50))
    expect(out).toEqual([at(7, 0), at(5, 0), at(9, 0), at(3, 0), at(1, 0)])
  })

  it('puts everything after when here precedes all, and before when it follows all', () => {
    const cfis = [at(3, 0), at(1, 0), at(2, 0)]
    expect(nearestFirst(cfis, at(0, 0))).toEqual([at(1, 0), at(2, 0), at(3, 0)])
    expect(nearestFirst(cfis, at(8, 0))).toEqual([at(3, 0), at(2, 0), at(1, 0)])
  })

  it('orders across sections, a CFI at the page start first, a malformed CFI last', () => {
    const later = 'epubcfi(/6/8!/4/2/1:0)' // a later spine item
    const earlier = 'epubcfi(/6/2!/4/2/1:0)' // an earlier one
    const cfis = ['garbage', later, at(4, 3), earlier, at(4, 1)]
    expect(nearestFirst(cfis, at(4, 3))).toEqual([at(4, 3), at(4, 1), later, earlier, 'garbage'])
  })

  it('returns the input order when here is unparseable, and keeps every CFI', () => {
    const cfis = [at(2, 0), at(1, 0)]
    expect(nearestFirst(cfis, '')).toEqual(cfis)
    expect(nearestFirst(cfis, at(1, 5)).sort()).toEqual([...cfis].sort())
  })
})

describe('cfiWithinPage', () => {
  const p = page(2, 0, 4, 10)
  it('is start-inclusive, end-exclusive', () => {
    expect(cfiWithinPage(at(2, 0), p)).toBe(true)
    expect(cfiWithinPage(at(3, 7), p)).toBe(true)
    expect(cfiWithinPage(at(4, 10), p)).toBe(false)
    expect(cfiWithinPage(at(1, 99), p)).toBe(false)
  })
  it('uses the start of a range bookmark (the page it was saved on)', () => {
    expect(cfiWithinPage(page(3, 0, 5, 0), p)).toBe(true)
    expect(cfiWithinPage(page(4, 10, 6, 0), p)).toBe(false)
  })
  it('matches exact equality and rejects empty input', () => {
    expect(cfiWithinPage(p, p)).toBe(true)
    expect(cfiWithinPage('', p)).toBe(false)
    expect(cfiWithinPage(at(2, 0), '')).toBe(false)
  })
})

// Highlight CFIs as foliate writes them for test-books/tsuki-to-neko.epub (spine ch1..ch3).
const ch1a = 'epubcfi(/6/2[ch1]!/4/2,/1:0,/1:2)'
const ch1b = 'epubcfi(/6/2[ch1]!/4/6,/1:3,/1:7)'
const ch2a = 'epubcfi(/6/4[ch2]!/4/4,/1:1,/1:4)'
const ch2b = 'epubcfi(/6/4[ch2]!/4/4,/1:9,/1:12)'
const ch3a = 'epubcfi(/6/6[ch3]!/4/2/1:5)'

describe('byReadingOrder', () => {
  it('returns a new array in reading order, bad CFIs last in input order', () => {
    const items = [ch3a, 'bad', ch2b, ch1b, '', ch2a, ch1a].map((cfi, i) => ({ cfi, i }))
    const out = byReadingOrder(items)
    expect(out.map((x) => x.cfi)).toEqual([ch1a, ch1b, ch2a, ch2b, ch3a, 'bad', ''])
    expect(out).not.toBe(items)
    expect(items[0].cfi).toBe(ch3a)
  })
})
