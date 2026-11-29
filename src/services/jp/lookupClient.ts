/** Main-thread client: a lazy, disposable worker (iOS may kill it silently) plus a result
 *  cache that outlives it. Without a worker a lookup is 'unavailable'. */
import type { LookupOutcome, LookupResult, RubySpan } from './lookupTypes'
import { getDictStatus } from './dictdb'

export type { LookupOutcome, LookupResult } from './lookupTypes'

interface Reply {
  result: unknown
  ready?: boolean
  error?: string
}

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, (reply: Reply | null) => void>()

/** LRU of kuromoji-path hits only (greedy ones are provisional, a miss may be a transient
 *  IDB failure), never mid-download. */
const RESULT_CACHE = new Map<string, LookupResult>()
const RESULT_CACHE_MAX = 200

function cacheGet(key: string): LookupResult | undefined {
  const v = RESULT_CACHE.get(key)
  if (!v) return undefined
  RESULT_CACHE.delete(key) // re-insert as most-recently-used
  RESULT_CACHE.set(key, v)
  return v
}

export function clearLookupCache(): void {
  RESULT_CACHE.clear()
}

function cacheSet(key: string, value: LookupResult): void {
  RESULT_CACHE.set(key, value)
  if (RESULT_CACHE.size > RESULT_CACHE_MAX) RESULT_CACHE.delete(RESULT_CACHE.keys().next().value!)
}

/** Ceilings that only fire for a dead worker (iOS can kill one without `onerror`). */
const LOOKUP_TIMEOUT_MS = 8000
const WARMUP_TIMEOUT_MS = 30000

const PING_TIMEOUT_MS = 2000

function dropWorker(): void {
  const w = worker
  worker = null
  try {
    w?.terminate()
  } catch {
    /* ignore */
  }
  const waiting = [...pending.values()]
  pending.clear()
  for (const resolve of waiting) resolve(null)
}

function getWorker(): Worker | null {
  if (worker) return worker
  // Only a synchronous constructor throw means no worker; an async error (script load
  // failure, iOS OOM kill) drops it and the next call builds a fresh one.
  try {
    const w = new Worker(new URL('./lookup.worker.ts', import.meta.url), { type: 'module' })
    worker = w
    w.onmessage = (e: MessageEvent<{ id: number } & Reply>) => {
      const resolve = pending.get(e.data.id)
      if (resolve) {
        pending.delete(e.data.id)
        resolve(e.data)
      }
    }
    w.onerror = () => {
      if (worker === w) dropWorker()
    }
  } catch {
    worker = null
  }
  return worker
}

/** One request; `null` if unsendable, the worker died, or it timed out (then it is dropped). */
function request(w: Worker, msg: Record<string, unknown>, timeoutMs: number): Promise<Reply | null> {
  return new Promise<Reply | null>((resolve) => {
    const id = ++seq
    const timer = setTimeout(() => {
      if (pending.delete(id)) {
        dropWorker()
        resolve(null)
      }
    }, timeoutMs)
    pending.set(id, (reply) => {
      clearTimeout(timer)
      resolve(reply)
    })
    try {
      w.postMessage({ ...msg, id })
    } catch {
      pending.delete(id)
      clearTimeout(timer)
      resolve(null)
    }
  })
}

export async function warmupLookup(): Promise<boolean> {
  const w = getWorker()
  if (!w) return false
  const reply = await request(w, { type: 'warmup' }, WARMUP_TIMEOUT_MS)
  return reply?.result === true
}

/** Liveness probe for resume; never constructs a worker, drops one that doesn't answer. */
export async function pingLookup(timeoutMs = PING_TIMEOUT_MS): Promise<boolean> {
  const w = worker
  if (!w) return false
  const reply = await request(w, { type: 'ping' }, timeoutMs)
  return reply?.result === true
}

/** Terminate the worker (~30 MB of kuromoji); `RESULT_CACHE` survives. */
export function disposeLookup(): void {
  dropWorker()
}

/** Half-width digits as full-width — JMdict writes １２月, normal-jp leaves 12月 alone. 1:1, so
 *  offsets into `text` are unchanged. */
const toWideDigits = (text: string): string => text.replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0))

const UNAVAILABLE: LookupOutcome = { kind: 'unavailable' }
const toOutcome = (result: LookupResult | null): LookupOutcome => (result ? { kind: 'hit', result } : { kind: 'miss' })

/** The word covering `text[tapOffset]` (`ruby`: the furigana in `text`). Never throws. */
export async function lookupOutcome(text: string, tapOffset: number, ruby: RubySpan[] = []): Promise<LookupOutcome> {
  text = toWideDigits(text) // every lookup (tap or saved highlight) passes here
  const key = `${tapOffset} ${text} ${ruby.length ? JSON.stringify(ruby) : ''}`
  const cached = cacheGet(key)
  if (cached) return toOutcome(cached)
  const w = getWorker()
  if (!w) return UNAVAILABLE
  const settled = !getDictStatus().updating
  const reply = await request(w, { type: 'lookup', text, tapOffset, ruby }, LOOKUP_TIMEOUT_MS)
  if (!reply || reply.error) return UNAVAILABLE
  const result = (reply.result as LookupResult | null) ?? null
  // A download in progress may change the answer (and clears the cache when it lands).
  if (result && reply.ready === true && settled && !getDictStatus().updating) cacheSet(key, result)
  return toOutcome(result)
}
