import 'fake-indexeddb/auto'
import { describe, it, expect, vi } from 'vitest'

// library.ts imports the vendored foliate view (which touches browser globals at
// load) and the storage layer. We only exercise the pure metadata helper here, so
// stub the vendor module; idb-backed storage imports are inert until called.
vi.mock('../vendor/foliate-js/view.js', () => ({ makeBook: vi.fn() }))

import { flattenLangMap } from './library'

// EPUB title/author metadata arrives from foliate as either a plain string or a
// `{lang: value}` map; flattenLangMap normalises it, preferring Japanese.
describe('flattenLangMap', () => {
  it('passes a plain string through', () => {
    expect(flattenLangMap('成瀬は天下を取りにいく')).toBe('成瀬は天下を取りにいく')
  })
  it('prefers the ja entry of a lang map', () => {
    expect(flattenLangMap({ en: 'Naruse', ja: '成瀬' })).toBe('成瀬')
  })
  it('accepts ja_JP as the Japanese key', () => {
    expect(flattenLangMap({ ja_JP: '住野よる', en: 'Yoru Sumino' })).toBe('住野よる')
  })
  it('falls back to the first value when no Japanese key is present', () => {
    expect(flattenLangMap({ en: 'Sayaka Murata' })).toBe('Sayaka Murata')
  })
  it('returns empty string for null/undefined/empty', () => {
    expect(flattenLangMap(undefined)).toBe('')
    expect(flattenLangMap(null)).toBe('')
    expect(flattenLangMap('')).toBe('')
    expect(flattenLangMap({})).toBe('')
  })
})

describe('importEpub', () => {
  async function fresh() {
    const { IDBFactory } = await import('fake-indexeddb')
    globalThis.indexedDB = new IDBFactory()
    vi.stubGlobal('navigator', {}) // no OPFS → bytes go to the IndexedDB fallback
    vi.resetModules()
    const view = await import('../vendor/foliate-js/view.js')
    ;(view.makeBook as any).mockResolvedValue({
      metadata: { title: { ja: '月と猫' } },
      dir: 'rtl',
      sections: [{ linear: 'no' }, {}],
    })
    return {
      makeBook: view.makeBook as any,
      lib: await import('./library'),
      blobs: await import('./storage/blobs'),
      db: await import('./storage/db'),
    }
  }
  const epub = () => new File([new Uint8Array([1, 2, 3])], 'tsuki.epub', { type: 'application/epub+zip' })

  it('stores bytes and parsed metadata', async () => {
    const { lib, blobs } = await fresh()
    const { book: meta, existed } = await lib.importEpub(epub())
    expect(existed).toBe(false)
    expect(meta.title).toBe('月と猫')
    expect(meta.dir).toBe('rtl')
    expect(await blobs.hasBook(meta.id)).toBe(true)
  })

  it('keeps no cover for a non-image or an undecodable image (the shelf draws a placeholder); SVG is kept', async () => {
    const { lib, makeBook } = await fresh()
    const coverOf = async (type: string, n: number) => {
      makeBook.mockResolvedValue({
        metadata: { title: 'x' },
        sections: [{}],
        getCover: async () => new Blob(['<x/>'], { type }),
      })
      return (await lib.importEpub(new File([new Uint8Array([n])], 'x.epub'))).book.cover
    }
    expect(await coverOf('application/xhtml+xml', 1)).toBeUndefined() // EPUB 2 guide cover.xhtml
    vi.stubGlobal('OffscreenCanvas', class {})
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('undecodable')))
    expect(await coverOf('image/jpeg', 2)).toBeUndefined()
    expect((await coverOf('image/svg+xml', 3))?.type).toBe('image/svg+xml')
    vi.unstubAllGlobals()
  })

  it('re-importing a book whose bytes are missing restores them', async () => {
    const { lib, blobs } = await fresh()
    const { book: meta } = await lib.importEpub(epub())
    await blobs.deleteBook(meta.id)
    expect(await blobs.hasBook(meta.id)).toBe(false)
    const put = vi.spyOn(blobs, 'putBook')
    const again = await lib.importEpub(epub())
    expect(again.restored).toBe(true)
    expect(put).toHaveBeenCalledTimes(1)
    expect(again.book.id).toBe(meta.id)
    expect(await blobs.hasBook(meta.id)).toBe(true)
    put.mockRestore()
    // Bytes present: a plain duplicate.
    expect(await lib.importEpub(epub())).toMatchObject({ existed: true, restored: false })
  })

  it('rolls the bytes back when the metadata write fails', async () => {
    const { lib, db } = await fresh()
    const handle = await db.db()
    const put = handle.put.bind(handle)
    let blobWritten = false
    vi.spyOn(handle, 'put').mockImplementation((async (store: string, ...rest: unknown[]) => {
      if (store === 'books') throw new DOMException('quota', 'QuotaExceededError')
      if (store === 'bookBlobs') blobWritten = true
      return (put as any)(store, ...rest)
    }) as any)
    await expect(lib.importEpub(epub())).rejects.toBeDefined()
    vi.restoreAllMocks()
    expect(blobWritten).toBe(true)
    expect(await handle.getAll('bookBlobs')).toEqual([])
  })

  it('rejects random bytes as not-epub and rolls the bytes back', async () => {
    const { lib, db, makeBook } = await fresh()
    makeBook.mockRejectedValueOnce(new Error('End of central directory record signature not found'))
    const err = await lib.importEpub(epub()).catch((e) => e)
    expect(err).toBeInstanceOf(lib.ImportError)
    expect(err.code).toBe('not-epub')
    expect(lib.friendlyOpenError(err).title).toMatch(/can’t be opened/)
    const handle = await db.db()
    expect(await handle.getAll('bookBlobs')).toEqual([])
    expect(await handle.getAll('books')).toEqual([])
  })

  it('rejects an EPUB without linear spine items as empty', async () => {
    const { lib, db, makeBook } = await fresh()
    makeBook.mockClear().mockResolvedValueOnce({ metadata: {}, sections: [{ linear: 'no' }] })
    await expect(lib.importEpub(epub())).rejects.toMatchObject({ code: 'empty' })
    expect(makeBook).toHaveBeenCalledTimes(1) // not retried
    expect(await (await db.db()).getAll('bookBlobs')).toEqual([])
  })

  const encryption = (uri: string, algorithm: string) => `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/>
    <enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData>
</encryption>`
  const bookWith = (xml: string | null) => ({
    metadata: { title: 'D' },
    sections: [{ id: 'OEBPS/Text/ch 1.xhtml' }],
    resources: {
      manifest: [
        { href: 'OEBPS/Text/ch 1.xhtml', mediaType: 'application/xhtml+xml' },
        { href: 'OEBPS/Fonts/a.otf', mediaType: 'font/otf' },
      ],
    },
    loadText: async (name: string) => (name === 'META-INF/encryption.xml' ? xml : null),
  })

  it('rejects an EPUB whose chapters are encrypted as drm; font obfuscation still imports', async () => {
    const { lib, db, makeBook } = await fresh()
    makeBook.mockResolvedValueOnce(bookWith(encryption('OEBPS/Text/ch%201.xhtml', 'http://www.w3.org/2001/04/xmlenc#aes128-cbc')))
    const err = await lib.importEpub(epub()).catch((e) => e)
    expect(err).toMatchObject({ code: 'drm' })
    expect(lib.importFailure(err)).toBe('{} can’t be opened: DRM-protected.')
    expect(await (await db.db()).getAll('bookBlobs')).toEqual([])
    // A vendor algorithm on a font only: not DRM on the text.
    makeBook.mockResolvedValueOnce(bookWith(encryption('OEBPS/Fonts/a.otf', 'http://vendor.example/obfuscation')))
    expect((await lib.importEpub(epub())).book.title).toBe('D')
  })

  it('a checksum mismatch stores nothing; known metadata skips the parse', async () => {
    const { lib, db, makeBook } = await fresh()
    makeBook.mockClear()
    const err = await lib.importEpub(epub(), { expectedId: '0'.repeat(64) }).catch((e) => e)
    expect(err).toBeInstanceOf(lib.ChecksumError)
    expect(await (await db.db()).getAll('books')).toEqual([])
    const { book } = await lib.importEpub(epub(), { meta: { title: 'K', author: '', language: 'ja', dir: 'rtl' } })
    expect(book.title).toBe('K')
    expect(makeBook).not.toHaveBeenCalled()
  })

  it('supersedeBook moves progress and highlights, then purges the old copy at once', async () => {
    const { lib, db, blobs } = await fresh()
    const meta = { title: 'A', author: '', language: 'ja', dir: 'rtl' as const }
    const old = (await lib.importEpub(epub(), { meta })).book
    const neu = (await lib.importEpub(new File([new Uint8Array([4])], 'a.epub'), { meta })).book
    await db.putProgress({ bookId: old.id, cfi: 'c', fraction: 0.4, updatedAt: 1 })
    await db.putAnnotation({ id: 'h', bookId: old.id, kind: 'highlight', cfi: 'x', text: 't', createdAt: 1 })
    await lib.supersedeBook(old.id, neu.id)
    expect(await db.getBookMeta(old.id)).toBeUndefined()
    expect(await blobs.hasBook(old.id)).toBe(false)
    expect((await db.getProgress(neu.id))?.fraction).toBe(0.4)
    expect((await db.getAnnotations(neu.id)).map((a) => a.id)).toEqual(['h'])
    expect(lib.pendingDelete.size).toBe(0)
  })
})

describe('deferred delete', () => {
  async function fresh() {
    const { IDBFactory } = await import('fake-indexeddb')
    globalThis.indexedDB = new IDBFactory()
    vi.stubGlobal('navigator', {})
    vi.resetModules()
    const view = await import('../vendor/foliate-js/view.js')
    ;(view.makeBook as any).mockResolvedValue({ metadata: { title: 'Cat' }, sections: [{}] })
    const store = await import('../stores/library.svelte')
    const toast = await import('../stores/toast.svelte')
    const db = await import('./storage/db')
    const blobs = await import('./storage/blobs')
    await store.importFiles([cat()])
    const id = store.library.books[0].id
    await db.putProgress({ bookId: id, cfi: 'c', fraction: 0.5, updatedAt: 1 })
    await db.putAnnotation({ id: 'a1', bookId: id, kind: 'highlight', cfi: 'x', text: 't', createdAt: 1 })
    return { store, toast, db, blobs, id }
  }
  const cat = () => new File([new Uint8Array([9, 8, 7])], 'cat.epub')
  const ids = (store: { library: { books: { id: string }[] } }) => store.library.books.map((b) => b.id)
  const settle = () => new Promise((r) => setTimeout(r, 20))

  it('hides the book at once and keeps it through refreshes in the window', async () => {
    const { store, toast, id } = await fresh()
    store.trashBook(id)
    expect(ids(store)).toEqual([])
    expect(toast.toast.current?.message).toBe('Book removed')
    await store.refreshLibrary()
    expect(ids(store)).toEqual([])
  })

  it('Undo restores the book with its progress', async () => {
    const { store, toast, db, id } = await fresh()
    store.trashBook(id)
    toast.actOnToast()
    await settle()
    expect(ids(store)).toEqual([id])
    expect(store.library.progress[id]?.fraction).toBe(0.5)
    expect(await db.getAnnotations(id)).toHaveLength(1)
  })

  it('expiry removes bytes, rows, progress and annotations', async () => {
    const { store, toast, db, blobs, id } = await fresh()
    store.trashBook(id)
    toast.dismissToast()
    await settle()
    expect(await blobs.hasBook(id)).toBe(false)
    expect(await db.getBookMeta(id)).toBeUndefined()
    expect(await db.getProgress(id)).toBeUndefined()
    expect(await db.getAnnotations(id)).toEqual([])
    expect(await (await db.db()).getAll('bookBlobs')).toEqual([])
  })

  it('re-importing in the window cancels the delete', async () => {
    const { store, toast, db, blobs, id } = await fresh()
    store.trashBook(id)
    await store.importFiles([cat()])
    expect(ids(store)).toEqual([id])
    toast.dismissToast()
    await settle()
    expect(await blobs.hasBook(id)).toBe(true)
    expect(await db.getAnnotations(id)).toHaveLength(1)
    expect(ids(store)).toEqual([id])
  })

  it('re-importing a book whose bytes were evicted says Restored, not Already in your library', async () => {
    const { store, toast, blobs, id } = await fresh()
    await blobs.deleteBook(id)
    await store.importFiles([cat()])
    expect(toast.toast.current?.message).toBe('Restored “Cat”')
    await store.importFiles([cat()])
    expect(toast.toast.current?.message).toBe('Already in your library')
  })

  it('a re-import racing an in-flight purge waits it out and keeps the book', async () => {
    const { store, blobs, id } = await fresh()
    const lib = await import('./library')
    store.trashBook(id)
    const purge = lib.purgeBook(id)
    const again = await lib.importEpub(cat())
    await purge
    expect(again.existed).toBe(false)
    expect(await blobs.hasBook(id)).toBe(true)
    expect((await lib.listBooks()).map((b) => b.id)).toEqual([id])
  })
})

describe('importFailure', () => {
  it('keeps ImportError copy, names a full disk, and is generic otherwise', async () => {
    const lib = await import('./library')
    expect(lib.importFailure(new lib.ImportError('empty'))).toBe('{} can’t be opened: no readable pages.')
    expect(lib.importFailure(new DOMException('q', 'QuotaExceededError'))).toMatch(/^Not enough storage to import \{\}\. Free up space/)
    expect(lib.importFailure(new Error('Failed to fetch dynamically imported module'))).toBe('Couldn’t import {}.')
  })
})

describe('friendlyOpenError', () => {
  it('sorts a shelved non-EPUB (makeBook PATCH 14) as unopenable, not retryable', async () => {
    const lib = await import('./library')
    // makeBook's message is pinned in vendor/foliate-js/view.test.ts.
    expect(lib.friendlyOpenError(new Error('Not an EPUB')).title).toBe('This book can’t be opened')
    expect(lib.friendlyOpenError(new Error('End of central directory record not found')).title).toBe('This book can’t be opened')
    expect(lib.friendlyOpenError(new Error('boom')).title).toBe('Couldn’t open this book')
  })
})

describe('import toasts', () => {
  it('names up to three failed files, then +N more', async () => {
    vi.stubGlobal('navigator', {})
    vi.resetModules()
    const view = await import('../vendor/foliate-js/view.js')
    ;(view.makeBook as any).mockRejectedValue(new Error('bad zip'))
    const store = await import('../stores/library.svelte')
    const toast = await import('../stores/toast.svelte')
    const files = ['a', 'b', 'c', 'd'].map((n, i) => new File([new Uint8Array([i])], `${n}.epub`))
    await store.importFiles(files)
    expect(toast.toast.current?.message).toMatch(/^“a.epub”, “b.epub”, “c.epub” \+1 more can’t be opened: damaged or not an EPUB\./)
  })
})
