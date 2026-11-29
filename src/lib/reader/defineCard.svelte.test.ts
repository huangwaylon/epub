// `.svelte.test.ts` so the runes compile. Vitest runs the server build, where the session's
// `$effect`s are inert: this covers its synchronous logic, not the effects.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { LookupOutcome } from '../../services/jp/lookupClient'

// Fakes for everything DOM / worker / IndexedDB the session touches.
const lookup = vi.hoisted(() => ({ calls: [] as { text: string; resolve: (o: LookupOutcome) => void }[] }))
vi.mock('../../services/jp/lookupClient', () => ({
  lookupOutcome: (text: string) => new Promise<LookupOutcome>((resolve) => lookup.calls.push({ text, resolve })),
  disposeLookup: () => {},
}))
vi.mock('../../services/jp/extract', () => ({
  extractTextAt: (doc: { text: string }) => ({ text: doc.text, tapOffset: 0, positions: [] }),
  rangeForSpan: () => null,
  rubyReadings: () => [],
}))
vi.mock('../../stores/dict.svelte', () => ({ dict: { ready: true } }))
vi.mock('../../stores/settings.svelte', () => ({ settings: { highlightLookups: false } }))
vi.mock('../../stores/annotations.svelte', () => ({ annotations: { items: [] }, highlightAt: () => undefined, savedRecord: () => undefined }))
vi.mock('../util/anchoredPosition', () => ({ wordAnchor: (_: unknown, g: unknown) => g }))

const { DefineSession } = await import('./defineCard.svelte')

const english = { textContent: 'It rains.', ownerDocument: { defaultView: null } }
const controller: any = { vertical: false, englishFor: () => english, markLookup: () => {} }
const tap = (text: string): any => ({ doc: { text, defaultView: null }, ix: 0, iy: 0, px: 5, py: 5, pointerType: 'touch' })
const hit = (headword: string): LookupOutcome => ({ kind: 'hit', result: { entries: [{ headword }], matchStart: 0, matchLength: 1 } as any })

let session: InstanceType<typeof DefineSession>
beforeEach(() => {
  lookup.calls.length = 0
  session = new DefineSession({ controller: () => controller, addHighlight: () => {} })
})

describe('DefineSession', () => {
  it('a define opens a keyed card and looks up the tapped text', () => {
    expect(session.define(tap('雨だ'))).toBe(true)
    expect(session.open).toBe(true)
    expect(session.key).toBe(1)
    expect(lookup.calls.map((c) => c.text)).toEqual(['雨だ'])
    expect(session.translation).toBe('It rains.')
  })

  it('a tap on no document defines nothing', () => {
    expect(session.define({ ...tap('x'), doc: null })).toBe(false)
    expect(session.open).toBe(false)
  })

  it('a lookup that lands after a newer card is dropped', async () => {
    session.define(tap('雨'))
    session.define(tap('猫'))
    lookup.calls[1].resolve(hit('猫'))
    await Promise.resolve()
    lookup.calls[0].resolve(hit('雨')) // the older lookup lands last
    await Promise.resolve()
    expect(session.headword).toBe('猫')
  })

  it('a lookup that lands after close is dropped', async () => {
    session.define(tap('雨'))
    session.close()
    lookup.calls[0].resolve(hit('雨'))
    await Promise.resolve()
    expect(session.outcome).toBe('loading')
    expect(session.headword).toBe('')
  })

  it('placed() with too little room collapses an open Translation', () => {
    session.define(tap('雨'))
    session.toggleTranslation()
    expect(session.translationOpen).toBe(true)
    session.placed(300)
    expect(session.translationOpen).toBe(true)
    session.placed(150)
    expect(session.translationOpen).toBe(false)
  })
})
