import {
  bookSlug,
  downloadEntry,
  downloadErrorMessage,
  fetchCatalog,
  type CatalogEntry,
  type EntryStatus,
  type Job,
} from '../services/catalog'
import { supersedeBook } from '../services/library'
import { requestPersistence } from '../services/storage/persist'
import { library, pending, refreshLibrary } from './library.svelte'
import { nav } from './nav.svelte'
import { showToast } from './toast.svelte'

/** Bundled books and their download state. An entry whose id is in the library is downloaded
 *  (not offered), so deleting the book makes it available again. A book in its Undo window
 *  counts as present (never offered, never an Update source). */
export const catalog = $state<{
  entries: CatalogEntry[]
  /** The catalog itself failed to load (offline before the SW cached it). */
  error: string | null
  jobs: Record<string, Job>
}>({ entries: [], error: null, jobs: {} })

let loading: Promise<void> | null = null

/** Idempotent; a failed load can be retried by calling again. Online, the precached catalog
 *  is then revalidated in the background, so a newer deploy's ids replace stale ones. */
export function loadCatalog(fetchImpl?: typeof fetch): Promise<void> {
  loading ??= fetchCatalog(fetchImpl)
    .then((entries) => {
      catalog.entries = entries
      catalog.error = null
      if (navigator.onLine)
        fetchCatalog(fetchImpl, { fresh: true }).then(
          (live) => {
            catalog.entries = live
          },
          () => {},
        )
    })
    .catch((err) => {
      console.warn('Could not load the book catalog', err)
      catalog.error = 'Couldn’t load the included books.'
      loading = null
    })
  return loading
}

function libraryIds(): Set<string> {
  return new Set([...library.books.map((b) => b.id), ...pending])
}

/** Library ids of older builds of `entry` (same slug) the user has. */
function outdatedCopies(entry: CatalogEntry): string[] {
  const slugs = new Set(catalog.entries.map((e) => e.slug))
  return library.books.filter((b) => b.id !== entry.id && bookSlug(b, slugs) === entry.slug).map((b) => b.id)
}

/** For an entry not in the library (the Shelf only shows those): its job, else update/available. */
export function entryStatus(entry: CatalogEntry): EntryStatus {
  return catalog.jobs[entry.id] ?? (outdatedCopies(entry).length ? { kind: 'update' } : { kind: 'available' })
}

/** Entries not yet in the library (in catalog order). */
export function availableEntries(): CatalogEntry[] {
  const ids = libraryIds()
  return catalog.entries.filter((e) => !ids.has(e.id))
}

let persistRequested = false

let reconciling = Promise.resolve()

/** Replace every older build of each downloaded catalog book (progress and highlights move to
 *  the new id), skipping the copy open in the Reader, which would keep saving under the purged
 *  id. Idempotent and derived from storage, so a skipped or failed supersede (or one cut short
 *  by the app dying) is retried on the next call: after each download and on Shelf mount. Calls
 *  queue, so two never supersede the same copy. */
export function reconcileSupersedes(): Promise<void> {
  return (reconciling = reconciling.then(async () => {
    const r = nav.route
    const open = r.name === 'reader' ? r.bookId : undefined
    const ids = new Set(library.books.map((b) => b.id))
    let changed = false
    for (const entry of catalog.entries) {
      if (!ids.has(entry.id)) continue
      for (const older of outdatedCopies(entry)) {
        if (older === open) continue
        await supersedeBook(older, entry.id).then(
          () => (changed = true),
          (err) => console.error('Update failed for', older, err),
        )
      }
    }
    if (changed) await refreshLibrary()
  }).catch((err) => console.error('Update reconcile failed', err)))
}

const inflight = new Map<string, Promise<boolean>>()

/** Returns true when the book is (now) in the library. `quiet` suppresses the toasts (batch).
 *  A second call for a book already downloading joins that download. */
export function downloadBook(id: string, opts: { quiet?: boolean; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const entry = catalog.entries.find((e) => e.id === id)
  if (!entry) return Promise.resolve(false)
  // Includes a book in its Undo window: the user's delete stands.
  if (libraryIds().has(id)) return Promise.resolve(true)
  let job = inflight.get(id)
  if (!job) {
    job = runDownload(entry, opts).finally(() => inflight.delete(id))
    inflight.set(id, job)
  }
  return job
}

async function runDownload(
  entry: CatalogEntry,
  { quiet = false, fetchImpl }: { quiet?: boolean; fetchImpl?: typeof fetch },
): Promise<boolean> {
  if (!persistRequested) {
    persistRequested = true
    void requestPersistence()
  }
  const id = entry.id
  catalog.jobs[id] = { kind: 'downloading', progress: 0 }
  const onProgress = (p: number) => {
    const job = catalog.jobs[id]
    // Whole percents only: one reactive write per percent, not per chunk.
    if (job?.kind === 'downloading' && Math.floor(p * 100) !== Math.floor(job.progress * 100)) job.progress = p
  }
  try {
    let book
    try {
      book = await downloadEntry(entry, { fetchImpl, onProgress })
    } catch (err) {
      // This app build's catalog predates the deployed EPUB: retry once against the live one.
      if ((err as Error)?.name !== 'ChecksumError') throw err
      const live = (await fetchCatalog(fetchImpl, { fresh: true }).catch(() => [])).find((e) => e.slug === entry.slug)
      if (!live || live.id === entry.id) throw err
      book = await downloadEntry(live, { fetchImpl, onProgress })
      catalog.entries = catalog.entries.map((e) => (e.slug === live.slug ? live : e))
    }
    const updated = outdatedCopies({ ...entry, id: book.id }).length > 0
    await refreshLibrary()
    await reconcileSupersedes()
    delete catalog.jobs[id]
    if (!quiet) showToast({ message: `${updated ? 'Updated' : 'Downloaded'} ${entry.title}` })
    return true
  } catch (err) {
    console.error('Download failed for', entry.file, err)
    const message = downloadErrorMessage(err)
    catalog.jobs[id] = { kind: 'error', message }
    if (!quiet) showToast({ message })
    return false
  }
}

/** Sequential (one EPUB in memory at a time), last entry first so the shelf (newest first)
 *  ends up in catalog order; one summary toast. */
export async function downloadAll(opts: { fetchImpl?: typeof fetch } = {}): Promise<{ ok: number; failed: number }> {
  const todo = availableEntries()
    .filter((e) => catalog.jobs[e.id]?.kind !== 'downloading')
    .reverse()
  let ok = 0
  let failed = 0
  let lastError: string | undefined
  for (const entry of todo) {
    if (await downloadBook(entry.id, { ...opts, quiet: true })) ok++
    else {
      failed++
      const job = catalog.jobs[entry.id]
      if (job?.kind === 'error') lastError = job.message
    }
  }
  if (failed === 0) {
    if (ok) showToast({ message: ok === 1 ? 'Downloaded 1 book' : `Downloaded ${ok} books` })
  } else {
    const why = lastError ?? 'Some downloads failed.'
    showToast({ message: ok ? `Downloaded ${ok} of ${todo.length}. ${why}` : why })
  }
  return { ok, failed }
}
