import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * dictdb.ts against a fake jpdict-idb (the real one needs IndexedDB). Covers the download
 * contract — one shared download, transient failures as a waiting state rather than a
 * rejection — the published status, and `cacheIpadic`'s Cache API writes.
 */

const warmupLookup = vi.fn(async () => true)
vi.mock('./lookupClient', () => ({ warmupLookup: () => warmupLookup(), clearLookupCache: () => {} }))

type UpdateArgs = {
  onUpdateComplete: () => void
  onUpdateError: (p: { error: Error; nextRetry?: Date }) => void
  updateNow?: boolean
}
const updateCalls: UpdateArgs[] = []
const fakeDb = {
  ready: Promise.resolve(),
  words: { state: 'empty', updateState: { type: 'idle' } as any, version: null as any },
  listener: null as null | (() => void),
  addChangeListener(cb: () => void) {
    this.listener = cb
  },
}
vi.mock('@birchill/jpdict-idb', () => ({
  JpdictIdb: function () {
    return fakeDb
  },
  updateWithRetry: (args: UpdateArgs) => updateCalls.push(args),
}))

function named(name: string, message = name): Error {
  const e = new Error(message)
  e.name = name
  return e
}

let mod: typeof import('./dictdb')
async function fresh() {
  vi.resetModules()
  mod = await import('./dictdb')
  return mod
}
/** The freshly imported module's published status. */
const store = { get dict() { return mod.getDictStatus() } }
const phase = () => mod.phaseOf(mod.getDictStatus())

const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  fakeDb.ready = Promise.resolve()
  fakeDb.words.state = 'empty'
  fakeDb.words.updateState = { type: 'idle' }
  fakeDb.words.version = null
  updateCalls.length = 0
  warmupLookup.mockClear()
})

afterEach(() => vi.unstubAllGlobals())

describe('downloadDictionary', () => {
  it('shares one in-flight download between callers (jpdict-idb ignores overlapping calls)', async () => {
    const { downloadDictionary } = await fresh()
    const a = downloadDictionary()
    const b = downloadDictionary()
    expect(b).toBe(a)
    await flush()
    expect(updateCalls.length).toBe(1)
    fakeDb.words.state = 'ok'
    updateCalls[0].onUpdateComplete()
    await expect(a).resolves.toBeUndefined()
    expect(store.dict.state).toBe('ok')
  })

  it('treats OfflineError as a waiting state, then resolves when the retry succeeds', async () => {
    const { downloadDictionary } = await fresh()
    let settled = false
    const p = downloadDictionary().finally(() => (settled = true))
    await flush()
    updateCalls[0].onUpdateError({ error: named('OfflineError') })
    await flush()
    expect(settled).toBe(false)
    expect(phase()).toBe('retrying')
    expect(store.dict.error).toMatch(/offline/i)
    expect(store.dict.offline).toBe(true) // nothing to force: no 'Retry now'

    // Back online: jpdict-idb re-runs the update itself; progress clears the message.
    fakeDb.words.updateState = { type: 'updating', totalProgress: 0.5 }
    fakeDb.listener!()
    expect(phase()).toBe('downloading')
    expect(store.dict.error).toBeUndefined()

    fakeDb.words.state = 'ok'
    fakeDb.words.updateState = { type: 'idle' }
    updateCalls[0].onUpdateComplete()
    await p
    expect(phase()).toBe('ready')
  })

  it('treats a DownloadError with a scheduled retry as waiting; a repeat call forces it', async () => {
    const { downloadDictionary } = await fresh()
    const p = downloadDictionary()
    await flush()
    updateCalls[0].onUpdateError({ error: named('DownloadError', 'timeout'), nextRetry: new Date(Date.now() + 5000) })
    fakeDb.listener!() // jpdict-idb reports idle between attempts
    expect(phase()).toBe('retrying')
    expect(store.dict.updating).toBe(true)
    expect(store.dict.offline).toBe(false) // a scheduled retry 'Retry now' can force

    expect(downloadDictionary()).toBe(p)
    expect(updateCalls.length).toBe(2)
    expect(updateCalls[1].updateNow).toBe(true)
    expect(updateCalls[1].onUpdateComplete).toBe(updateCalls[0].onUpdateComplete) // same settle path
  })

  it('is a no-op once installed, so "Try again" offline starts no update that gates lookups', async () => {
    const { downloadDictionary } = await fresh()
    vi.stubGlobal('navigator', { onLine: false })
    fakeDb.words.state = 'ok'
    await downloadDictionary()
    expect(updateCalls.length).toBe(0)
    expect(store.dict).toMatchObject({ state: 'ok', updating: false })
    expect(phase()).toBe('ready')
  })

  it("'Try again' after a failed open re-opens; an installed dictionary is ready without a download", async () => {
    const { getDb, downloadDictionary } = await fresh()
    fakeDb.ready = Promise.reject(new Error('IDB blocked'))
    fakeDb.ready.catch(() => {})
    await expect(getDb()).rejects.toThrow('IDB blocked')
    expect(phase()).toBe('unavailable')

    fakeDb.ready = Promise.resolve()
    fakeDb.words.state = 'ok'
    await downloadDictionary()
    expect(updateCalls.length).toBe(0)
    expect(phase()).toBe('ready')
  })

  it('rejects on a permanent failure and lets a later call start afresh', async () => {
    const { downloadDictionary } = await fresh()
    const p = downloadDictionary()
    await flush()
    updateCalls[0].onUpdateError({ error: named('DownloadError', 'Version file invalid') })
    await expect(p).rejects.toThrow('Version file invalid')
    expect(store.dict.error).toBe('Version file invalid')
    expect(phase()).toBe('missing')

    const again = downloadDictionary()
    expect(again).not.toBe(p)
    await flush()
    expect(updateCalls.length).toBe(2)
  })
})

describe('status publishing', () => {
  it('onDictStatus delivers the current status now and every change until unsubscribed', async () => {
    const { onDictStatus, downloadDictionary } = await fresh()
    const seen: string[] = []
    const off = onDictStatus((s) => seen.push(`${s.state}:${s.updating}`))
    expect(seen).toEqual(['init:false'])
    void downloadDictionary()
    await flush()
    expect(seen.at(-1)).toBe('empty:true')
    off()
    const n = seen.length
    fakeDb.words.state = 'ok'
    updateCalls[0].onUpdateComplete()
    expect(seen.length).toBe(n)
    expect(store.dict.state).toBe('ok')
  })

  it("reports a first download's early 'ok' together with updating (not ready yet)", async () => {
    const { downloadDictionary } = await fresh()
    void downloadDictionary()
    await flush()
    fakeDb.words.state = 'ok' // jpdict-idb writes the version before the data
    fakeDb.words.updateState = { type: 'updating', totalProgress: 0.1 }
    fakeDb.listener!()
    expect(store.dict).toMatchObject({ state: 'ok', updating: true, progress: 0.1 })
    expect(phase()).toBe('downloading')
  })

  it("treats an interrupted multi-part download ('ok' with partInfo) as not installed", async () => {
    const { getDb, isDictReady } = await fresh()
    fakeDb.words.state = 'ok'
    fakeDb.words.version = { major: 2, partInfo: { part: 15, parts: 43 } }
    await getDb()
    expect(store.dict.state).toBe('empty')
    expect(phase()).toBe('missing')
    expect(await isDictReady()).toBe(false)

    fakeDb.words.version = { major: 2 } // the last part deletes partInfo
    fakeDb.listener!()
    expect(phase()).toBe('ready')
    expect(await isDictReady()).toBe(true)
  })
})

describe('an IndexedDB that will not open', () => {
  it("reports 'unavailable' (not 'checking' forever), and a later successful open recovers", async () => {
    const { getDb, isDictReady } = await fresh()
    fakeDb.ready = Promise.reject(new Error('IDB blocked'))
    fakeDb.ready.catch(() => {})
    await expect(getDb()).rejects.toThrow('IDB blocked')
    expect(store.dict).toMatchObject({ state: 'unavailable', error: 'IDB blocked' })
    expect(phase()).toBe('unavailable')
    expect(await isDictReady()).toBe(false)

    fakeDb.ready = Promise.resolve()
    await getDb()
    expect(store.dict.state).toBe('empty')
    expect(store.dict.error).toBeUndefined()
    expect(phase()).toBe('missing')
  })
})

describe('cacheIpadic', () => {
  function fakeCaches(have: string[], failing: string[] = []) {
    const stored = new Set(have)
    const opened: string[] = []
    const cache = {
      match: async (url: string) => (stored.has(url) ? new Response('x') : undefined),
      add: async (url: string) => {
        if (failing.some((f) => url.endsWith(f))) throw new TypeError('offline')
        stored.add(url)
      },
    }
    vi.stubGlobal('caches', { open: async (name: string) => (opened.push(name), cache) })
    return { stored, opened }
  }

  it('writes every staged file (base-aware URLs) into the SW runtime cache, skipping cached ones', async () => {
    const { cacheIpadic } = await fresh()
    const { ipadicUrls, IPADIC_FILES } = await import('./ipadic')
    const urls = ipadicUrls()
    expect(urls[0]).toMatch(/\/kuromoji\/dict\/base\.dat\.gz$/)
    expect(IPADIC_FILES).not.toContain('tid_pos.dat.gz')
    const { stored, opened } = fakeCaches([urls[0]])
    expect(await cacheIpadic()).toBe(true)
    expect(opened[0]).toBe('kuromoji-ipadic-v2')
    expect(stored.size).toBe(IPADIC_FILES.length)
  })

  it('reports false when a file cannot be fetched, or there is no Cache API', async () => {
    const { cacheIpadic } = await fresh()
    fakeCaches([], ['cc.dat.gz'])
    expect(await cacheIpadic()).toBe(false)
    vi.stubGlobal('caches', undefined)
    expect(await cacheIpadic()).toBe(false)
  })
})

describe('download + prepare flows', () => {
  it('downloadAndCacheDictionary caches IPADIC after the download and never warms the worker', async () => {
    const { downloadAndCacheDictionary } = await fresh()
    const add = vi.fn(async () => {})
    vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, add }) })
    const p = downloadAndCacheDictionary()
    await flush()
    expect(add).not.toHaveBeenCalled()
    updateCalls[0].onUpdateComplete()
    await p
    expect(add).toHaveBeenCalled()
    expect(warmupLookup).not.toHaveBeenCalled()
    expect(store.dict.warming).toBe(false)
  })

  it('downloadAndCacheDictionary keeps `warming` (preparing) up while IPADIC is cached', async () => {
    const { downloadAndCacheDictionary } = await fresh()
    const pending: (() => void)[] = []
    const add = vi.fn(() => new Promise<void>((r) => pending.push(r)))
    vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, add }) })
    const p = downloadAndCacheDictionary()
    await flush()
    fakeDb.words.state = 'ok'
    updateCalls[0].onUpdateComplete()
    await flush()
    expect(phase()).toBe('preparing')
    pending.forEach((r) => r())
    await p
    expect(phase()).toBe('ready')
  })
})
