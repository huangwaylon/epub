import type { BookMeta } from './types'
import { putBook, getBookFile, deleteBook, hasBook } from './storage/blobs'
import { getAllBooks, getBookMeta, moveBookData, purgeBookRows, putBookMeta } from './storage/db'

export class ImportError extends Error {
  constructor(readonly code: 'not-epub' | 'empty') {
    super(code === 'empty' ? 'The EPUB has no readable pages.' : 'Not a readable EPUB.')
    this.name = 'ImportError'
  }
}

export function friendlyOpenError(err: unknown): { title: string; body: string } {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  const [title, body] =
    err instanceof ImportError && err.code === 'empty'
      ? ['This book has no pages', 'The EPUB doesn’t contain any readable chapters.']
      : err instanceof ImportError || /End of central directory|File type not supported/i.test(msg)
        ? ['This book can’t be opened', 'The file may be damaged or DRM-protected. Try importing it again from the original source.']
        : /no longer on this device|not found/i.test(msg)
          ? ['This book’s file is missing', 'Its data may have been cleared from this device. Import the EPUB again to keep reading.']
          : ['Couldn’t open this book', 'Something went wrong while opening it. Please try again.']
  return { title, body }
}

/** EPUB title/author are a string or a `{lang: value}` map; prefer Japanese. */
export function flattenLangMap(x: unknown): string {
  if (typeof x === 'string') return x
  if (!x || typeof x !== 'object') return ''
  const map = x as Record<string, string>
  return map.ja ?? map.ja_JP ?? Object.values(map)[0] ?? ''
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

const COVER_THUMB_WIDTH = 320

/** Downscale a cover to a WebP thumbnail; returns the original on any failure. */
async function thumbnailCover(blob: Blob | undefined): Promise<Blob | undefined> {
  if (!blob || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return blob
  let bmp: ImageBitmap | undefined
  try {
    bmp = await createImageBitmap(blob)
    const w = COVER_THUMB_WIDTH
    if (bmp.width <= w) return blob
    const h = Math.max(1, Math.round((bmp.height * w) / bmp.width))
    const canvas = new OffscreenCanvas(w, h)
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
    const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })
    return out.size < blob.size ? out : blob
  } catch {
    return blob
  } finally {
    bmp?.close()
  }
}

/** Throws `ImportError` for an unreadable EPUB or no linear spine; bad metadata falls back. */
async function parseMeta(file: File) {
  const title = file.name.replace(/\.epub$/i, '')
  const out = { title, author: '', language: '', dir: 'ltr' as 'ltr' | 'rtl', cover: undefined as Blob | undefined }
  // Dynamic so foliate stays off the shelf's cold-start path.
  // @ts-ignore — vendored JS module, no type declarations
  const { makeBook } = await import('../vendor/foliate-js/view.js')
  const book: any = await makeBook(file).catch((err: unknown) => {
    console.warn('Not a readable EPUB.', err)
    throw new ImportError('not-epub')
  })
  if (!book?.sections?.some((s: any) => s?.linear !== 'no')) throw new ImportError('empty')
  try {
    const meta = book.metadata ?? {}
    out.title = flattenLangMap(meta.title) || out.title
    out.author = [meta.author].flat().map((a: any) => flattenLangMap(a?.name ?? a)).filter(Boolean).join('、')
    out.language = [meta.language].flat()[0] ?? ''
    out.dir = book.dir === 'rtl' ? 'rtl' : 'ltr'
    out.cover = await thumbnailCover((await book.getCover?.()) ?? undefined)
  } catch (err) {
    console.warn('Could not parse EPUB metadata; using fallbacks.', err)
  }
  return out
}

/** Display metadata known ahead of time (the bundled-book catalog), used instead of parsing. */
export type KnownMeta = Pick<BookMeta, 'title' | 'author' | 'language' | 'dir' | 'cover' | 'slug'>

/** The bytes' SHA-256 isn't the id the caller expected (a corrupt or stale download). */
export class ChecksumError extends Error {
  name = 'ChecksumError'
}

/** Books hidden behind a live Undo toast: purged when it expires, kept on Undo or re-import. */
export const pendingDelete = new Set<string>()
const purging = new Map<string, Promise<void>>()

/** Import an EPUB, deduped by content hash. `existed` is true when it was already on the shelf;
 *  `restored` when its evicted bytes were put back. `expectedId` rejects (storing nothing) bytes that hash otherwise; `meta` skips the parse. */
export async function importEpub(file: File, opts: { expectedId?: string; meta?: KnownMeta } = {}) {
  // Don't bind the ArrayBuffer: keeps peak heap near 1× the file (large EPUBs can OOM an iPad tab).
  const id = await sha256Hex(await file.arrayBuffer())
  if (opts.expectedId && id !== opts.expectedId) throw new ChecksumError(`expected ${opts.expectedId}, got ${id}`)
  const wasPending = pendingDelete.delete(id)
  await purging.get(id)?.catch(() => {})
  const existing = await getBookMeta(id)
  if (existing) {
    const restored = !(await hasBook(id))
    if (restored) await putBook(id, file)
    existing.lastOpenedAt = Date.now()
    await putBookMeta(existing)
    return { book: existing, existed: !wasPending, restored }
  }

  // Roll the bytes back on failure (allSettled: never while the write is still running).
  try {
    const [put, parse] = await Promise.allSettled([putBook(id, file), opts.meta ?? parseMeta(file)])
    if (put.status === 'rejected') throw put.reason
    if (parse.status === 'rejected') throw parse.reason
    const now = Date.now()
    const meta: BookMeta = { id, ...parse.value, fileName: file.name, fileSize: file.size, addedAt: now, lastOpenedAt: now }
    await putBookMeta(meta)
    return { book: meta, existed: false, restored: false }
  } catch (err) {
    await deleteBook(id).catch(() => {})
    throw err
  }
}

export async function listBooks(): Promise<BookMeta[]> {
  const books = (await getAllBooks()).filter((b) => !pendingDelete.has(b.id))
  return books.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
}

export async function touchBook(id: string): Promise<void> {
  const meta = await getBookMeta(id)
  if (meta) {
    meta.lastOpenedAt = Date.now()
    await putBookMeta(meta)
  }
}

/** Hard-delete a pending book: bytes first, then its rows (meta last), so a crash midway
 *  never leaves rows without a way back — re-importing restores the bytes. */
export function purgeBook(id: string): Promise<void> {
  if (!purging.has(id) && pendingDelete.has(id)) {
    const done = () => (pendingDelete.delete(id), purging.delete(id))
    purging.set(id, deleteBook(id).then(() => purgeBookRows(id)).finally(done))
  }
  return purging.get(id) ?? Promise.resolve()
}

/** Replace an older copy of a book: its progress and annotations move to `newId`, then the
 *  old copy is purged at once (no Undo: nothing the user made is lost). */
export async function supersedeBook(oldId: string, newId: string): Promise<void> {
  await moveBookData(oldId, newId)
  pendingDelete.add(oldId)
  await purgeBook(oldId)
}

export { getBookFile }
