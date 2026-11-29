import { JpdictIdb, updateWithRetry } from '@birchill/jpdict-idb'
import { clearLookupCache } from './lookupClient'
import { IPADIC_CACHE, ipadicUrls } from './ipadic'

/** The shared jpdict-idb instance and offline readiness: JMdict (IndexedDB) and the IPADIC
 *  files kuromoji needs (Cache API). The reactive copy of the status is stores/dict.svelte.ts. */

export interface DictStatus {
  /** 'ok' arrives early in a first download: gate lookups on `dict.ready`. */
  state: 'init' | 'empty' | 'ok' | 'unavailable'
  updating: boolean
  progress: number
  /** IPADIC being cached after the JMdict download. */
  warming: boolean
  /** A permanent failure, or — while `updating` — the transient retry message. */
  error?: string
  /** While retrying: the wait is for the network (OfflineError), not a scheduled retry that
   *  `downloadDictionary` can force. */
  offline?: boolean
}

const status: DictStatus = { state: 'init', updating: false, progress: 0, warming: false }
const listeners = new Set<(s: DictStatus) => void>()

function setStatus(patch: Partial<DictStatus>): void {
  Object.assign(status, patch)
  const snapshot = getDictStatus()
  for (const cb of listeners) cb(snapshot)
}

export function getDictStatus(): DictStatus {
  return { ...status }
}

export function onDictStatus(cb: (s: DictStatus) => void): () => void {
  listeners.add(cb)
  cb(getDictStatus())
  return () => listeners.delete(cb)
}

let db: JpdictIdb | null = null
let initPromise: Promise<JpdictIdb> | null = null

let download: Promise<void> | null = null
/** jpdict-idb has a retry queued for a transient failure (offline / network). */
let retrying = false

/** jpdict-idb reports 'ok' once any part is in; a `partInfo` left on the version means an
 *  interrupted multi-part download (it is deleted with the last part): not installed. */
function wordsState(d: JpdictIdb): DictStatus['state'] {
  const w = d.words
  return w.state === 'ok' && w.version?.partInfo ? 'empty' : w.state
}

function syncState(): void {
  if (!db) return
  const words = db.words
  const patch: Partial<DictStatus> = { state: wordsState(db) }
  const u = words.updateState
  if (u.type !== 'idle' && retrying) {
    retrying = false
    patch.error = undefined
  }
  if (u.type === 'updating') {
    patch.updating = true
    patch.progress = u.totalProgress ?? 0
  } else {
    // jpdict-idb reports 'idle' between a failed attempt and its scheduled retry.
    patch.updating = u.type === 'checking' || retrying
  }
  setStatus(patch)
}

export async function getDb(): Promise<JpdictIdb> {
  if (!initPromise) {
    initPromise = (async () => {
      const d = new JpdictIdb()
      await d.ready
      d.addChangeListener(syncState)
      db = d
      status.error = undefined // a failed earlier open's; syncState publishes
      syncState()
      return d
    })().catch((err) => {
      // Memoise success only: a failed open (iOS storage pressure, Private Browsing) is retried
      // next call, whose syncState replaces this 'unavailable'.
      setStatus({ state: 'unavailable', error: err instanceof Error ? err.message : String(err) })
      initPromise = null
      throw err
    })
  }
  return initPromise
}

/** True once the words series is downloaded and queryable. Never throws. */
export async function isDictReady(): Promise<boolean> {
  if (status.state === 'ok') return true
  try {
    const d = await getDb()
    return wordsState(d) === 'ok'
  } catch {
    // Callers treat this as a plain readiness probe.
    return false
  }
}

/** A failure jpdict-idb retries on its own (offline, or a scheduled backoff). */
function isTransient(error: Error, nextRetry?: Date): boolean {
  return error.name === 'OfflineError' || nextRetry !== undefined
}

function retryMessage(error: Error, nextRetry?: Date): string {
  if (error.name === 'OfflineError') return 'Offline — the download will resume when you reconnect.'
  const secs = nextRetry ? Math.max(1, Math.round((nextRetry.getTime() - Date.now()) / 1000)) : 0
  return secs ? `Connection problem — retrying in ${secs}s…` : 'Connection problem — retrying…'
}

/** Download (or resume) JMdict; a no-op once installed (so "Try again" after a failed open can't
 *  start an update, which offline would gate every lookup). One shared download: jpdict-idb
 *  ignores an overlapping `updateWithRetry`. A call during a queued retry runs it now; only
 *  permanent failures reject. */
export function downloadDictionary(lang = 'en'): Promise<void> {
  if (download) {
    if (retrying && db) start(db, lang, true)
    return download
  }
  setStatus({ error: undefined, progress: 0 })
  let resolveDl!: () => void
  let rejectDl!: (e: unknown) => void
  const p = new Promise<void>((resolve, reject) => {
    resolveDl = resolve
    rejectDl = reject
  })
  const settle = (err?: unknown) => {
    download = null
    retrying = false
    if (err === undefined) resolveDl()
    else rejectDl(err)
  }
  download = p
  getDb().then(
    (d) => (wordsState(d) === 'ok' ? settle() : start(d, lang, false, settle)),
    (err) => {
      setStatus({ error: err instanceof Error ? err.message : String(err) })
      settle(err ?? new Error('Dictionary database unavailable'))
    },
  )
  return p
}

/** Callbacks of the live download, reused when a queued retry is forced. */
let callbacks: Parameters<typeof updateWithRetry>[0] | null = null

function start(d: JpdictIdb, lang: string, updateNow: boolean, settle?: (err?: unknown) => void): void {
  if (settle) {
    callbacks = {
      db: d,
      lang,
      series: 'words',
      onUpdateComplete: () => {
        // A "no match" cached before the download may have an answer now.
        clearLookupCache()
        status.error = undefined
        retrying = false
        syncState()
        settle()
      },
      onUpdateError: ({ error, nextRetry }) => {
        if (error.name === 'AbortError') {
          retrying = false
          setStatus({ updating: false })
          settle(error)
          return
        }
        if (isTransient(error, nextRetry)) {
          retrying = true
          setStatus({ updating: true, error: retryMessage(error, nextRetry), offline: error.name === 'OfflineError' })
          return
        }
        retrying = false
        setStatus({ error: error.message, updating: false })
        settle(error)
      },
    }
  }
  if (!callbacks) return
  setStatus({ updating: true })
  updateWithRetry({ ...callbacks, updateNow })
}

/** Pre-fill the SW's IPADIC cache so segmentation works offline; `false` if any file failed
 *  or there is no Cache API (a non-secure LAN origin). */
export async function cacheIpadic(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(IPADIC_CACHE)
    const results = await Promise.all(
      ipadicUrls().map(async (url) => {
        if (await cache.match(url)) return true
        try {
          await cache.add(url) // rejects on a non-2xx response, so nothing bad is stored
          return true
        } catch {
          return false
        }
      }),
    )
    return results.every(Boolean)
  } catch {
    return false
  }
}

/** "Download": JMdict, then the IPADIC cache so segmentation works offline. Warming the
 *  lookup worker is the open Reader's job (on `dict.ready`), never the Shelf's. */
export async function downloadAndCacheDictionary(lang = 'en'): Promise<void> {
  await downloadDictionary(lang)
  setStatus({ warming: true })
  try {
    await cacheIpadic()
  } finally {
    setStatus({ warming: false })
  }
}

/** One status value for UI copy. 'missing' offers Download; 'retrying' (see `error`) doesn't. */
export type DictPhase = 'checking' | 'missing' | 'downloading' | 'retrying' | 'preparing' | 'ready' | 'unavailable'


export function phaseOf(s: DictStatus): DictPhase {
  if (s.updating) return s.error ? 'retrying' : 'downloading'
  if (s.warming) return 'preparing'
  switch (s.state) {
    case 'ok':
      return 'ready'
    case 'init':
      return 'checking'
    case 'unavailable':
      return 'unavailable'
    default:
      return 'missing'
  }
}
