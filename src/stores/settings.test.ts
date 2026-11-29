import { describe, it, expect, vi, beforeEach } from 'vitest'

const db = vi.hoisted(() => ({ saved: null as object | null, writes: [] as object[] }))
vi.mock('../services/storage/db', () => ({
  loadSettings: async () => db.saved,
  saveSettings: async (s: object) => void db.writes.push(s),
}))

let mirror: Record<string, string> = {}
beforeEach(() => {
  db.saved = null
  db.writes = []
  mirror = {}
  vi.resetModules()
  vi.stubGlobal('localStorage', { getItem: (k: string) => mirror[k] ?? null, setItem: (k: string, v: string) => (mirror[k] = v) })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }))
  vi.stubGlobal('document', {
    documentElement: { dataset: {} },
    querySelector: () => ({ content: '' }),
  })
})

const load = async () => {
  const store = await import('./settings.svelte')
  await store.initSettings()
  return store
}

describe('settings migration', () => {
  it('carries showTranslations over to showEnglish and drops the old key', async () => {
    db.saved = { showTranslations: false, fontScale: 1.2 }
    const { settings } = await load()
    expect(settings.showEnglish).toBe(false)
    expect(settings.fontScale).toBe(1.2)
    expect('showTranslations' in JSON.parse(mirror['tsuzuri:settings'])).toBe(false)
  })

  it('keeps an explicit showEnglish over the old key, and defaults when neither is set', async () => {
    db.saved = { showTranslations: false, showEnglish: true }
    expect((await load()).settings.showEnglish).toBe(true)
    db.saved = {}
    const { settings } = await load()
    expect(settings.showEnglish).toBe(true)
    expect(settings.highlightLookups).toBe(true)
  })

  it('migrates the localStorage mirror too', async () => {
    mirror['tsuzuri:settings'] = JSON.stringify({ showTranslations: false })
    expect((await load()).settings.showEnglish).toBe(false)
  })
})

describe('hydration', () => {
  it('a change made before the stored settings load wins over them, and is persisted', async () => {
    db.saved = { fontScale: 1.4, showEnglish: false }
    const store = await import('./settings.svelte')
    const init = store.initSettings()
    store.updateSettings({ fontScale: 0.9 })
    await init
    expect(store.settings.fontScale).toBe(0.9)
    expect(store.settings.showEnglish).toBe(false) // untouched keys still hydrate
    expect(db.writes.at(-1)).toMatchObject({ fontScale: 0.9 })
  })
})
