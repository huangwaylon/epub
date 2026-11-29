import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Annotation } from '../services/types'

const db = vi.hoisted(() => ({ rows: new Map<string, Annotation>() }))
vi.mock('../services/storage/db', () => ({
  getAnnotations: vi.fn(async (bookId: string) => [...db.rows.values()].filter((a) => a.bookId === bookId)),
  putAnnotation: vi.fn(async (a: Annotation) => void db.rows.set(a.id, a)),
  deleteAnnotation: vi.fn(async (id: string) => void db.rows.delete(id)),
}))

const dbMod = await import('../services/storage/db')
const store = await import('./annotations.svelte')
const { annotations, addHighlightRecord, removeHighlightRecord, restoreAnnotations, highlightGroups } = store

const cfi = (spine: number, para: number) => `epubcfi(/6/${spine * 2}!/4/${para * 2},/1:0,/1:2)`
const flush = () => new Promise((r) => setTimeout(r))

beforeEach(async () => {
  db.rows.clear()
  store.setHighlightPainter('book', null)
  await store.loadAnnotations('book')
})

describe('annotations store', () => {
  it('add → remove → restore at the same CFI leaves exactly one record', async () => {
    const a = addHighlightRecord({ bookId: 'book', cfi: cfi(1, 1), text: '猫', headword: '猫' })
    expect(addHighlightRecord({ bookId: 'book', cfi: cfi(1, 1), text: 'x' })).toBe(a) // dedupe
    expect(removeHighlightRecord(cfi(1, 1))).toBe(a)
    await restoreAnnotations([a])
    await restoreAnnotations([a]) // a double Undo is a no-op
    await flush()
    expect(annotations.items).toEqual([a])
    expect([...db.rows.values()]).toEqual([a])
    expect(!!store.highlightAt(a.cfi)).toBe(true)
  })

  it('keeps a headword', () => {
    const a = addHighlightRecord({ bookId: 'book', cfi: cfi(1, 2), text: '食べた', headword: '食べる' })
    expect(a).toMatchObject({ headword: '食べる', kind: 'highlight' })
    expect('headword' in addHighlightRecord({ bookId: 'book', cfi: cfi(1, 3), text: 'a passage' })).toBe(false)
  })

  it('restores with no painter registered, and for a book that is not open', async () => {
    const other: Annotation = { id: 'o1', bookId: 'other', kind: 'highlight', cfi: cfi(1, 1), text: 't', createdAt: 1 }
    const mine: Annotation = { ...other, id: 'm1', bookId: 'book' }
    await restoreAnnotations([other, mine])
    expect(db.rows.get('o1')).toEqual(other)
    expect(db.rows.get('m1')).toEqual(mine)
    expect(annotations.items).toEqual([mine]) // only the open book's record goes into memory
  })

  it('paints restored highlights only through the open book’s painter', async () => {
    const paint = vi.fn()
    store.setHighlightPainter('elsewhere', paint)
    const a: Annotation = { id: 'p1', bookId: 'book', kind: 'highlight', cfi: cfi(2, 1), text: 't', createdAt: 1 }
    await restoreAnnotations([a])
    expect(paint).not.toHaveBeenCalled()
    removeHighlightRecord(a.cfi)
    store.setHighlightPainter('book', paint)
    await restoreAnnotations([a])
    expect(paint).toHaveBeenCalledWith(a.cfi)
  })

  it('a slower, older load never overwrites the newer book', async () => {
    const rec = (bookId: string): Annotation => ({ id: bookId, bookId, kind: 'highlight', cfi: cfi(1, 1), text: 't', createdAt: 1 })
    const deferred = () => {
      let resolve!: (v: Annotation[]) => void
      return { promise: new Promise<Annotation[]>((r) => (resolve = r)), resolve }
    }
    const older = deferred()
    const newer = deferred()
    vi.mocked(dbMod.getAnnotations).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const first = store.loadAnnotations('a')
    const second = store.loadAnnotations('b')
    newer.resolve([rec('b')])
    await second
    older.resolve([rec('a')])
    await first
    expect(annotations.items.map((a) => a.bookId)).toEqual(['b'])
  })

  it('removes every duplicate record at a CFI', async () => {
    for (const id of ['d1', 'd2']) db.rows.set(id, { id, bookId: 'book', kind: 'highlight', cfi: cfi(3, 3), text: 't', createdAt: 1 })
    await store.loadAnnotations('book')
    expect(removeHighlightRecord(cfi(3, 3))?.id).toBe('d1')
    await flush()
    expect(annotations.items).toEqual([])
    expect(store.highlightAt(cfi(3, 3))).toBeUndefined()
    expect([...db.rows.keys()]).toEqual([])
  })

  it('restoring a bookmark twice keeps one copy', async () => {
    const b: Annotation = { id: 'bm', bookId: 'book', kind: 'bookmark', cfi: cfi(1, 1), text: 's', createdAt: 1 }
    await restoreAnnotations([b])
    await restoreAnnotations([b])
    expect(annotations.bookmarks).toEqual([b])
    expect(annotations.items).toEqual([b])
  })

  it('indexes bookmarks', async () => {
    await store.saveAnnotation({ id: 'b1', bookId: 'book', kind: 'bookmark', cfi: cfi(1, 1), text: 's', createdAt: 1 })
    addHighlightRecord({ bookId: 'book', cfi: cfi(1, 4), text: 't' })
    expect(annotations.bookmarks.map((a) => a.id)).toEqual(['b1'])
    store.clearAnnotations()
    expect(annotations.bookmarks).toEqual([])
  })
})

describe('highlightGroups', () => {
  it('groups consecutive reading-order runs by label, memoised on items', () => {
    addHighlightRecord({ bookId: 'book', cfi: cfi(2, 5), text: 'c', sectionLabel: '二' })
    addHighlightRecord({ bookId: 'book', cfi: cfi(1, 9), text: 'b', sectionLabel: '一' })
    addHighlightRecord({ bookId: 'book', cfi: cfi(2, 1), text: 'd', sectionLabel: '二' })
    addHighlightRecord({ bookId: 'book', cfi: cfi(1, 2), text: 'a', sectionLabel: '一' })
    addHighlightRecord({ bookId: 'book', cfi: cfi(0, 1), text: 'front' })
    const g = highlightGroups()
    expect(g.map((x) => [x.label, x.items.map((a) => a.text).join('')])).toEqual([
      ['Untitled section', 'front'],
      ['一', 'ab'],
      ['二', 'dc'],
    ])
    expect(highlightGroups()).toBe(g)
    addHighlightRecord({ bookId: 'book', cfi: cfi(3, 1), text: 'e' })
    expect(highlightGroups()).not.toBe(g)
  })
})

describe('savedRecord', () => {
  const word = (c: string, headword?: string) => addHighlightRecord({ bookId: 'book', cfi: c, text: headword ?? 'p', headword })
  const point = (para: number, from: number, to: number) => `epubcfi(/6/2!/4/${para * 2},/1:${from},/1:${to})`

  it('returns the exact, then a containing, then a same-headword record', () => {
    const passage = word(point(1, 0, 20))
    const neko = word(point(2, 3, 4), '猫')
    expect(store.savedRecord(point(2, 3, 4), '犬')).toBe(neko) // exact CFI first
    expect(store.savedRecord(point(1, 5, 6), '猫')).toBe(passage) // inside a passage
    expect(store.savedRecord(point(3, 0, 1), '猫')).toBe(neko) // the headword elsewhere
    expect(store.savedRecord(point(3, 0, 1), '犬')).toBeUndefined()
    expect(store.savedRecord(point(3, 0, 1))).toBeUndefined()
  })

  it('a containing highlight: hit, end-exclusive miss, other section, after removal', () => {
    const passage = word(point(1, 0, 20))
    expect(store.savedRecord(point(1, 19, 20))).toBe(passage)
    expect(store.savedRecord(point(1, 20, 21))).toBeUndefined() // end exclusive
    expect(store.savedRecord(point(2, 0, 1))).toBeUndefined()
    expect(store.savedRecord(point(1, 5, 6).replace('/6/2!', '/6/4!'))).toBeUndefined() // other section
    expect(store.savedRecord('junk')).toBeUndefined()
    store.removeHighlightRecord(point(1, 0, 20))
    expect(store.savedRecord(point(1, 5, 6))).toBeUndefined()
    word(point(1, 0, 20)) // re-added: the cached span is reused
    expect(store.savedRecord(point(1, 5, 6))?.cfi).toBe(point(1, 0, 20))
  })

  it('three taps on 猫 in different places produce one record', () => {
    for (const c of [point(4, 0, 1), point(5, 2, 3), point(6, 7, 8)]) if (!store.savedRecord(c, '猫')) word(c, '猫')
    expect(annotations.items.filter((a) => a.headword === '猫')).toHaveLength(1)
  })
})
