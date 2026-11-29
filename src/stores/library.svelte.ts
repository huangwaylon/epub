import type { BookMeta, ReadingProgress } from '../services/types'
import { importEpub, importFailure, listBooks, pendingDelete, purgeBook, touchBook } from '../services/library'
import { getAllProgress } from '../services/storage/db'
import { showToast, showUndo } from './toast.svelte'

export { putProgress as saveProgress, getProgress as loadProgress } from '../services/storage/db'
/** Ids behind a live Undo. Not reactive itself: every change is followed by a `books` change. */
export { touchBook as markOpened, pendingDelete as pending }

export const library = $state<{
  books: BookMeta[]
  progress: Record<string, ReadingProgress | undefined>
  loading: boolean
  importing: number
  /** Storage is unreadable (Private Browsing, Lockdown Mode): the shelf says so. */
  error: string | null
}>({ books: [], progress: {}, loading: true, importing: 0, error: null })

/** Display fields only. Covers never change after import, so presence is enough. */
const bookMetaEqual = (a: BookMeta, b: BookMeta) =>
  a.title === b.title && a.author === b.author && a.lastOpenedAt === b.lastOpenedAt &&
  a.fileSize === b.fileSize && a.dir === b.dir && !!a.cover === !!b.cover

const progressEqual = (a?: ReadingProgress, b?: ReadingProgress) =>
  a === b || (!!a && !!b && a.cfi === b.cfi && a.fraction === b.fraction && a.updatedAt === b.updatedAt)

let refreshGen = 0

/** Never rejects: a storage failure lands in `library.error`. */
export async function refreshLibrary(): Promise<void> {
  const gen = ++refreshGen
  const res = await Promise.all([listBooks(), getAllProgress()]).catch((err) => {
    console.error('Library unavailable', err)
  })
  if (gen !== refreshGen) return
  library.loading = false
  library.error = res ? null : 'Storage is blocked (Private Browsing or Lockdown Mode).'
  if (!res) return
  const [books, all] = res
  // Keep unchanged books' identity so BookCover doesn't re-create object URLs (re-decoding covers).
  const prev = new Map(library.books.map((b) => [b.id, b]))
  library.books = books.map((b) => {
    const old = prev.get(b.id)
    return old && bookMetaEqual(old, b) ? old : b
  })
  // Per key, so one changed book doesn't invalidate the whole map.
  const stored = new Map(all.map((p) => [p.bookId, p]))
  const next = library.progress
  for (const id of Object.keys(next)) if (!books.some((b) => b.id === id)) delete next[id]
  for (const { id } of books) if (!progressEqual(next[id], stored.get(id))) next[id] = stored.get(id)
}

const isEpub = (f: File) => /\.epub$/i.test(f.name) || f.type === 'application/epub+zip'
const quoted = (names: string[]) =>
  names.slice(0, 3).map((n) => `“${n}”`).join(', ') + (names.length > 3 ? ` +${names.length - 3} more` : '')

export async function importFiles(files: FileList | File[]): Promise<void> {
  const all = Array.from(files)
  const list = all.filter(isEpub)
  const skipped = all.filter((f) => !isEpub(f)).map((f) => f.name)
  const failed = new Map<string, string[]>() // sentence → file names
  const restored: string[] = []
  let dupes = 0
  library.importing += list.length
  try {
    for (const file of list) {
      try {
        const res = await importEpub(file)
        if (res.restored) restored.push(res.book.title)
        else if (res.existed) dupes += 1
        if (list.length > 1) void refreshLibrary()
      } catch (err) {
        const why = importFailure(err)
        failed.set(why, [...(failed.get(why) ?? []), file.name])
        console.error('Import failed for', file.name, err)
      } finally {
        library.importing -= 1
      }
    }
  } finally {
    if (library.importing < 0) library.importing = 0
    await refreshLibrary()
  }
  // One toast for the whole selection: a standalone iOS PWA has no visible console.
  const msg: string[] = []
  for (const [why, names] of failed) msg.push(why.replace('{}', () => quoted(names)))
  if (skipped.length) msg.push(`${quoted(skipped)} ${skipped.length === 1 ? 'isn’t an EPUB' : 'aren’t EPUBs'}.`)
  if (msg.length) showToast({ message: msg.join(' '), duration: 6000 })
  else if (restored.length) showToast({ message: `Restored ${quoted(restored)}` })
  else if (dupes) showToast({ message: dupes === 1 ? 'Already in your library' : `${dupes} books already in your library` })
}

/** Remove a book behind a coalescing Undo toast: hidden at once, hard-deleted when the toast
 *  expires. A reload or kill inside the window keeps the book (no pagehide flush: an unload
 *  could cut the purge between bytes and rows). */
export function trashBook(id: string): void {
  pendingDelete.add(id)
  library.books = library.books.filter((b) => b.id !== id)
  showUndo({
    noun: 'book',
    restore: () => {
      pendingDelete.delete(id)
      return refreshLibrary()
    },
    // Refresh either way: a purged book's catalog entry becomes available again.
    onexpire: () =>
      void purgeBook(id)
        .catch((err) => console.warn('Could not remove book', err))
        .then(refreshLibrary),
  })
}
