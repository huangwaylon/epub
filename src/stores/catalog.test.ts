import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'

vi.mock('../vendor/foliate-js/view.js', () => ({ makeBook: vi.fn() }))

const epubA = new Uint8Array(Array.from({ length: 3000 }, (_, i) => i % 7))
const epubB = new Uint8Array(Array.from({ length: 2000 }, (_, i) => i % 11))
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const entries = [
  { slug: 'a', id: sha(epubA), title: 'A', author: '', file: 'a.epub', size: epubA.length },
  { slug: 'b', id: sha(epubB), title: 'B', author: '', file: 'b.epub', size: epubB.length },
]

function fakeFetch({ corruptB = false, offline = false } = {}) {
  return vi.fn(async (url: string) => {
    if (offline) throw new TypeError('Failed to fetch')
    if (url.endsWith('catalog.json')) return new Response(JSON.stringify(entries))
    if (url.endsWith('a.epub')) return new Response(epubA, { headers: { 'content-length': String(epubA.length) } })
    if (url.endsWith('b.epub')) return new Response(corruptB ? epubA : epubB)
    return new Response('', { status: 404 })
  }) as unknown as typeof fetch
}

async function fresh() {
  const { IDBFactory } = await import('fake-indexeddb')
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal('navigator', { onLine: true })
  vi.resetModules()
  const store = await import('./catalog.svelte')
  const lib = await import('./library.svelte')
  const toast = await import('./toast.svelte')
  const nav = await import('./nav.svelte')
  return { store, lib, toast, nav }
}

beforeEach(() => vi.unstubAllGlobals())
const settle = () => new Promise((r) => setTimeout(r, 20))

describe('catalog store', () => {
  it('offers a book until downloaded, and again once its delete expires', async () => {
    const { store, lib, toast } = await fresh()
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    expect(store.entryStatus(a).kind).toBe('available')

    const p = store.downloadBook(a.id, { fetchImpl: fakeFetch() })
    expect(store.entryStatus(a).kind).toBe('downloading')
    expect(await p).toBe(true)
    expect(store.availableEntries().map((e) => e.slug)).toEqual(['b'])

    lib.trashBook(a.id)
    toast.dismissToast() // the Undo window expires
    await settle()
    expect(store.availableEntries().map((e) => e.slug)).toEqual(['a', 'b'])
    expect(store.entryStatus(a).kind).toBe('available')
    // Nothing re-imports it behind the user's back.
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    expect(lib.library.books).toEqual([])
  })

  it('records a checksum failure as an error status and toasts it', async () => {
    const { store, lib, toast } = await fresh()
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const b = store.catalog.entries[1]
    expect(await store.downloadBook(b.id, { fetchImpl: fakeFetch({ corruptB: true }) })).toBe(false)
    expect(store.entryStatus(b)).toEqual({ kind: 'error', message: expect.stringMatching(/corrupted/) })
    expect(toast.toast.current?.message).toMatch(/corrupted/)
    expect(lib.library.books).toEqual([])
  })

  it('downloadAll imports every available book and reports partial failure once', async () => {
    const { store, lib, toast } = await fresh()
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    expect(await store.downloadAll({ fetchImpl: fakeFetch({ corruptB: true }) })).toEqual({ ok: 1, failed: 1 })
    expect(toast.toast.current?.message).toMatch(/Downloaded 1 of 2/)
    // Retry fixes the failed one only.
    expect(await store.downloadAll({ fetchImpl: fakeFetch() })).toEqual({ ok: 1, failed: 0 })
    expect(lib.library.books.map((x) => x.title).sort()).toEqual(['A', 'B'])
  })

  it('offline: catalog load failure is surfaced and retryable; downloads say offline', async () => {
    const { store, lib } = await fresh()
    await store.loadCatalog(fakeFetch({ offline: true }))
    expect(store.catalog.error).toBeTruthy()
    await store.loadCatalog(fakeFetch())
    expect(store.catalog.error).toBeNull()
    await lib.refreshLibrary()
    await store.downloadBook(store.catalog.entries[0].id, { fetchImpl: fakeFetch({ offline: true }) })
    expect(store.entryStatus(store.catalog.entries[0])).toMatchObject({ kind: 'error', message: expect.stringMatching(/offline/) })
  })

  it('a second tap joins the in-flight download instead of failing', async () => {
    const { store, lib } = await fresh()
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    const f = fakeFetch()
    const first = store.downloadBook(a.id, { fetchImpl: f })
    expect(store.downloadBook(a.id, { fetchImpl: f })).toBe(first)
    expect(await first).toBe(true)
  })

  it('retries a checksum mismatch once against the live catalog (stale precache)', async () => {
    const { store, lib } = await fresh()
    vi.stubGlobal('navigator', { onLine: false }) // no background revalidation pre-empts the retry
    const stale = entries.map((e) => (e.slug === 'b' ? { ...e, id: sha(epubA).replace(/^./, '0') } : e))
    const f = vi.fn(async (url: string) => {
      if (url.includes('catalog.json?v=')) return new Response(JSON.stringify(entries))
      if (url.endsWith('catalog.json')) return new Response(JSON.stringify(stale))
      return (fakeFetch() as any)(url)
    }) as unknown as typeof fetch
    await store.loadCatalog(f)
    await lib.refreshLibrary()
    const b = store.catalog.entries[1]
    expect(b.id).not.toBe(sha(epubB))
    expect(await store.downloadBook(b.id, { fetchImpl: f })).toBe(true)
    expect(lib.library.books.map((x) => x.id)).toEqual([sha(epubB)])
    // The entry now carries the live id, so it reads as downloaded rather than "update".
    expect(store.availableEntries().map((e) => e.slug)).toEqual(['a'])
  })

  it('an older build of a book shows as an update and hands over its progress', async () => {
    const { store, lib } = await fresh()
    const { importEpub } = await import('../services/library')
    const db = await import('../services/storage/db')
    const oldBytes = new Uint8Array([1, 2, 3, 4])
    const { book: old } = await importEpub(new File([oldBytes], 'a.epub'), {
      meta: { title: 'A', author: '', language: 'ja', dir: 'rtl' },
    })
    await db.putProgress({ bookId: old.id, cfi: 'epubcfi(/6/4!/4/2)', fraction: 0.3, updatedAt: 1 })
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    // Recognised by file name (downloaded before slugs were recorded).
    expect(store.entryStatus(a).kind).toBe('update')
    expect(await store.downloadBook(a.id, { fetchImpl: fakeFetch() })).toBe(true)
    expect(lib.library.books.map((x) => x.id)).toEqual([a.id])
    expect((await db.getProgress(a.id))?.cfi).toBe('epubcfi(/6/4!/4/2)')
    expect(await db.getBookMeta(old.id)).toBeUndefined()
  })

  it('a book in its Undo window is not offered; downloading it does not cancel the delete', async () => {
    const { store, lib, toast } = await fresh()
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    await store.downloadBook(a.id, { fetchImpl: fakeFetch() })
    lib.trashBook(a.id)
    expect(lib.library.books).toEqual([])
    expect(store.availableEntries().map((e) => e.slug)).toEqual(['b'])
    // Download all (or a stale tap) reaching it during the window leaves the delete standing.
    expect(await store.downloadBook(a.id)).toBe(true)
    expect(lib.pending.has(a.id)).toBe(true)
    toast.dismissToast()
    await settle()
    expect(lib.library.books).toEqual([])
    expect(store.availableEntries().map((e) => e.slug)).toEqual(['a', 'b'])
  })

  it('an older build in its Undo window is never offered as an Update', async () => {
    const { store, lib } = await fresh()
    const { importEpub } = await import('../services/library')
    const meta = { title: 'A', author: '', language: 'ja', dir: 'rtl' as const }
    const { book: old } = await importEpub(new File([new Uint8Array([1, 2])], 'a.epub'), { meta })
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    expect(store.entryStatus(a).kind).toBe('update')
    lib.trashBook(old.id)
    expect(store.entryStatus(a).kind).toBe('available')
  })

  it('revalidates the precached catalog in the background when online', async () => {
    const { store } = await fresh()
    const stale = entries.map((e) => (e.slug === 'b' ? { ...e, id: '0'.repeat(64) } : e))
    const f = vi.fn(async (url: string) =>
      new Response(JSON.stringify(url.includes('catalog.json?v=') ? entries : stale)),
    ) as unknown as typeof fetch
    await store.loadCatalog(f)
    await settle()
    expect(store.catalog.entries[1].id).toBe(sha(epubB))
  })

  it('offline: the precached catalog is used without a fresh fetch', async () => {
    const { store } = await fresh()
    vi.stubGlobal('navigator', { onLine: false })
    const f = fakeFetch()
    await store.loadCatalog(f)
    await settle()
    expect((f as any).mock.calls.map(([u]: [string]) => u)).toEqual([expect.stringMatching(/catalog\.json$/)])
    expect(store.catalog.entries).toHaveLength(2)
  })

  it('defers replacing an older build while it is open in the Reader; a later reconcile finishes it', async () => {
    const { store, lib, nav } = await fresh()
    const libSvc = await import('../services/library')
    const db = await import('../services/storage/db')
    const meta = { title: 'A', author: '', language: 'ja', dir: 'rtl' as const }
    const { book: old } = await libSvc.importEpub(new File([new Uint8Array([1, 2, 3])], 'a.epub'), { meta })
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    const supersede = vi.spyOn(libSvc, 'supersedeBook')
    nav.openReader(old.id)
    expect(await store.downloadBook(a.id, { fetchImpl: fakeFetch() })).toBe(true)
    await store.reconcileSupersedes()
    expect(supersede).not.toHaveBeenCalled()
    expect(await db.getBookMeta(old.id)).toBeDefined()
    await db.putProgress({ bookId: old.id, cfi: 'epubcfi(/6/4!/4/2)', fraction: 0.5, updatedAt: 2 })

    // Nothing is queued in memory: a relaunch (fresh modules) still finds the work.
    vi.resetModules()
    const store2 = await import('./catalog.svelte')
    const lib2 = await import('./library.svelte')
    const libSvc2 = await import('../services/library')
    const supersede2 = vi.spyOn(libSvc2, 'supersedeBook')
    await Promise.all([lib2.refreshLibrary(), store2.loadCatalog(fakeFetch())])
    await store2.reconcileSupersedes()
    expect(supersede2).toHaveBeenCalledExactlyOnceWith(old.id, a.id)
    expect(await db.getBookMeta(old.id)).toBeUndefined()
    expect((await db.getProgress(a.id))?.fraction).toBe(0.5)
    expect(lib2.library.books.map((x) => x.id)).toEqual([a.id])
    await store2.reconcileSupersedes() // idempotent
    expect(supersede2).toHaveBeenCalledTimes(1)
  })

  it('a supersede that throws is retried on the next reconcile', async () => {
    const { store, lib } = await fresh()
    const libSvc = await import('../services/library')
    const db = await import('../services/storage/db')
    const meta = { title: 'A', author: '', language: 'ja', dir: 'rtl' as const }
    const { book: old } = await libSvc.importEpub(new File([new Uint8Array([1, 2, 3])], 'a.epub'), { meta })
    await store.loadCatalog(fakeFetch())
    await lib.refreshLibrary()
    const [a] = store.catalog.entries
    const supersede = vi.spyOn(libSvc, 'supersedeBook').mockRejectedValueOnce(new Error('quota'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await store.downloadBook(a.id, { fetchImpl: fakeFetch() })).toBe(true)
    expect(await db.getBookMeta(old.id)).toBeDefined()
    await store.reconcileSupersedes()
    expect(supersede).toHaveBeenCalledTimes(2)
    expect(await db.getBookMeta(old.id)).toBeUndefined()
    expect(lib.library.books.map((x) => x.id)).toEqual([a.id])
  })
})
