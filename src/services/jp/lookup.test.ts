/// <reference types="node" />
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import golden from './lookup.golden.json'
import type { RubySpan } from './lookupTypes'

// --- Mocks -----------------------------------------------------------------
//
// The lookup pipeline talks to two collaborators we replace here:
//  * `@birchill/jpdict-idb`'s `getWords` — the IndexedDB JMdict reader. We back it
//    with an in-memory dictionary keyed by the *deinflected* term `lookup.ts` queries.
//  * `./segment` — kuromoji. We control `segmenterReady`/`tokenSpanAt` so we can
//    exercise both the morphological (kuromoji) path and the greedy fallback, and
//    `ensureSegmenter` is a no-op so no ~11 MB dict load is attempted.
//
// `deinflect` and `@birchill/normal-jp`'s `toNormalized` stay REAL, so the tests use
// genuine Japanese surface forms and the real candidate generation.

const getWords = vi.fn<(term: string, opts: unknown) => Promise<any[]>>()
vi.mock('@birchill/jpdict-idb', () => ({
  getWords: (term: string, opts: unknown) => getWords(term, opts),
}))

let segmenterReadyValue = false
type Span = { start: number; end: number; ends?: Set<number>; before?: number[] }
let tokenSpanImpl: (text: string, tapOffset: number) => Span | null = () => null
const ensureSegmenter = vi.fn(async () => undefined)
vi.mock('./segment', () => ({
  ensureSegmenter: () => ensureSegmenter(),
  segmenterReady: () => segmenterReadyValue,
  tokenSpanAt: (text: string, tapOffset: number) => {
    const span = tokenSpanImpl(text, tapOffset)
    return span && { ends: new Set<number>(), before: [], ...span }
  },
}))

import { posLabel, resolveLookup, warmup } from './lookup'

const resolveAt = async (text: string, tapOffset: number, ruby?: RubySpan[]) => (await resolveLookup(text, tapOffset, ruby)).result
const lookupAt = resolveAt

/** Forward-only match from the head of `text` (greedy path, tap on the first char). */
const lookup = (text: string) => lookupAt(text, 0)

// --- Dictionary builders ---------------------------------------------------

/** A JMdict word as `getWords` would return it (jpdict-idb internal shape). */
function word(opts: {
  id?: number
  k?: string
  r: string
  pos: string[]
  glosses: string[]
  accent?: number
}): any {
  return {
    id: opts.id,
    k: opts.k ? [{ ent: opts.k }] : undefined,
    r: [{ ent: opts.r, a: opts.accent }],
    s: [{ pos: opts.pos, g: opts.glosses.map((str) => ({ str })) }],
  }
}

/** Install an in-memory dictionary; `getWords(term)` returns `dict[term] ?? []`. */
function setDict(dict: Record<string, any[]>): void {
  getWords.mockImplementation(async (term: string) => dict[term] ?? [])
}

/** A fresh copy of the module, so the remembered "kuromoji build failed" flag starts
 *  clean — needed by the tests that assert *first-tap* behaviour (the state a worker is
 *  in right after being rebuilt). */
async function freshLookup(): Promise<typeof import('./lookup')> {
  vi.resetModules()
  return import('./lookup')
}

beforeEach(() => {
  getWords.mockReset()
  ensureSegmenter.mockClear()
  // Restore the default (resolves immediately); individual tests override it to model a
  // slow, stalled or failing kuromoji build.
  ensureSegmenter.mockImplementation(async () => undefined)
  segmenterReadyValue = false
  tokenSpanImpl = () => null
})

afterEach(() => {
  vi.useRealTimers()
})

// --- lookupAt --------------------------------------------------------------

describe('lookupAt', () => {
  it('returns null for an out-of-bounds tapOffset (negative or >= length)', async () => {
    setDict({})
    expect(await lookupAt('猫', -1)).toBeNull()
    expect(await lookupAt('猫', 5)).toBeNull()
    expect(await lookupAt('', 0)).toBeNull()
    // Out-of-bounds short-circuits before any dictionary read.
    expect(getWords).not.toHaveBeenCalled()
  })

  it('resolves the whole word from a mid-word tap via the kuromoji token path', async () => {
    // kuromoji says the token "決心" starts at index 0; a tap on the 2nd char (心)
    // must still resolve 決心 because matchAt runs from the token start.
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 0, end: 2 })
    setDict({ 決心: [word({ k: '決心', r: 'けっしん', pos: ['n'], glosses: ['determination'] })] })

    const res = await lookupAt('決心', 1)
    expect(res).not.toBeNull()
    expect(res!.matchStart).toBe(0)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('決心')
    expect(res!.entries[0].reasons).toEqual([])
  })

  it('falls back to greedy leftmost-covering when kuromoji is not ready', async () => {
    // segmenterReady is false and tokenStartAt returns null -> greedy scan from start.
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    setDict({ 決心: [word({ k: '決心', r: 'けっしん', pos: ['n'], glosses: ['determination'] })] })

    // Tap the 2nd char; greedy scan starts at 0, finds 決心 spanning the tap.
    const res = await lookupAt('決心', 1)
    expect(res).not.toBeNull()
    expect(res!.matchStart).toBe(0)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('決心')
  })

  it('never cuts an astral kanji in half (に + the high surrogate of 𠮟 is not に)', async () => {
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    setDict({ に: [word({ r: 'に', pos: ['prt'], glosses: ['at'] })] })
    // 𠮟 is two UTF-16 units; a tap on it (offset 1, its high half) has no entry of its own.
    expect(await lookupAt('に𠮟', 1)).toBeNull()
    expect(await lookupAt('𠮟に', 2)).toMatchObject({ matchStart: 2, matchLength: 1 })
  })

  it('prefers the longest covering match in the greedy fallback', async () => {
    // Both 決 and 決心 are in the dict; a tap at offset 0 should take the longest
    // match that still covers the tap (決心), not the 1-char 決.
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    setDict({
      決: [word({ k: '決', r: 'けつ', pos: ['n'], glosses: ['decision'] })],
      決心: [word({ k: '決心', r: 'けっしん', pos: ['n'], glosses: ['determination'] })],
    })

    const res = await lookupAt('決心', 0)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('決心')
  })

  it('returns null when nothing in the dictionary covers the tap', async () => {
    segmenterReadyValue = false
    setDict({}) // empty dictionary
    expect(await lookupAt('猫犬', 0)).toBeNull()
  })

  it('falls back to greedy when the kuromoji token start yields no covering match', async () => {
    // kuromoji split 早起き and reports a token starting at 2 (き). Only a match that
    // *spans* the tap is usable, and nothing in the dictionary starts at き, so lookupAt
    // drops the token path and the greedy scan resolves the whole compound from 0.
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 3 })
    setDict({
      早: [word({ k: '早', r: 'はや', pos: ['pref'], glosses: ['early'] })],
      早起き: [word({ k: '早起き', r: 'はやおき', pos: ['n', 'vs'], glosses: ['early rising'] })],
    })

    const res = await lookupAt('早起き', 2)
    expect(res).not.toBeNull()
    expect(res!.matchStart).toBe(0)
    expect(res!.matchLength).toBe(3)
    expect(res!.entries[0].headword).toBe('早起き')
  })

  it('prefers the leftmost covering start over a longer match further right', async () => {
    // Both 決心 (start 0, len 2) and 心配性 (start 1, len 3) cover a tap on 心 (offset 1).
    // Across starts the *leftmost* wins — the tie-break that makes tapping any character
    // of a word resolve the word it begins, not the one it merely continues into.
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    setDict({
      決心: [word({ k: '決心', r: 'けっしん', pos: ['n'], glosses: ['determination'] })],
      心配性: [word({ k: '心配性', r: 'しんぱいしょう', pos: ['n'], glosses: ['worrier'] })],
    })

    const res = await lookupAt('決心配性', 1)
    expect(res!.matchStart).toBe(0)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('決心')
  })

  // IPADIC splits multi-digit numbers per digit (２|３|日), and JMdict has single-digit forms
  // (３日 みっか, ２歳, ４年): a probe never starts mid-number, so the counter alone answers.
  it.each([
    ['２３日に', 2, '３日', '日'],
    ['３２歳', 2, '２歳', '歳'],
    ['２０２４年', 4, '４年', '年'],
  ])('a counter after a multi-digit number is never a single-digit entry (%s)', async (text, at, wrong, counter) => {
    setDict({
      [wrong]: [word({ k: wrong, r: 'x', pos: ['n'], glosses: ['single-digit form'] })],
      [counter]: [word({ k: counter, r: 'y', pos: ['ctr'], glosses: ['counter'] })],
    })
    const digits = [...Array(at).keys()]
    for (const ready of [true, false]) {
      segmenterReadyValue = ready
      tokenSpanImpl = () => (ready ? { start: at, end: at + 1, before: digits.slice().reverse() } : null)
      const res = await lookupAt(text, at)
      expect([res!.matchStart, res!.entries[0].headword], `ready=${ready}`).toEqual([at, counter])
    }
  })

  it('a single-digit number still matches its counter form (３日)', async () => {
    setDict({ '３日': [word({ k: '３日', r: 'みっか', pos: ['n'], glosses: ['3rd day'] })] })
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    const res = await lookupAt('３日に', 1)
    expect([res!.matchStart, res!.entries[0].headword]).toEqual([0, '３日'])
  })
})

// --- Waiting for kuromoji before deciding the path -------------------------
//
// The tokenizer is *not* built for the first taps after the lookup worker is created,
// and the worker is recreated on every foreground (Reader.svelte sheds it when the PWA
// is backgrounded). Racing that build silently downgrades those taps to the greedy
// fallback, which returns a plausible-but-wrong span — so lookupAt waits for it, with a
// ceiling.
//
// 今日本 is the discriminating case: a tap on 日 (offset 1) is answered 今日 by greedy
// leftmost-covering (start 0) but 日本 by kuromoji (which tokenises 今 | 日本).

describe('lookupAt — kuromoji readiness', () => {
  const AMBIGUOUS = {
    今日: [word({ k: '今日', r: 'きょう', pos: ['n'], glosses: ['today'] })],
    日本: [word({ k: '日本', r: 'にほん', pos: ['n'], glosses: ['Japan'] })],
  }

  it('waits for a build that is still in flight, so the tap takes the morphological path', async () => {
    segmenterReadyValue = false
    tokenSpanImpl = () => (segmenterReadyValue ? { start: 1, end: 3 } : null)
    // The build completes a tick after the tap arrives — the post-foreground window.
    ensureSegmenter.mockImplementation(async () => {
      await Promise.resolve()
      segmenterReadyValue = true
      return undefined
    })
    setDict(AMBIGUOUS)

    const { resolveLookup: r } = await freshLookup()
    const fresh = async (t: string, o: number) => (await r(t, o)).result
    const res = await fresh('今日本', 1)
    expect(res!.matchStart).toBe(1)
    expect(res!.entries[0].headword).toBe('日本')
  })

  it('answers greedily when the build never completes, without hanging the tap', async () => {
    vi.useFakeTimers()
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    ensureSegmenter.mockImplementation(() => new Promise<undefined>(() => {})) // never settles
    setDict(AMBIGUOUS)

    const { resolveLookup: r } = await freshLookup()
    const fresh = async (t: string, o: number) => (await r(t, o)).result
    let settled = false
    const p = fresh('今日本', 1).then((r) => {
      settled = true
      return r
    })
    // Still waiting on the segmenter: nothing has been decided yet.
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    // Past the ceiling it degrades to greedy leftmost-covering rather than hanging.
    await vi.advanceTimersByTimeAsync(1200)
    const res = await p
    expect(settled).toBe(true)
    expect(res!.matchStart).toBe(0)
    expect(res!.entries[0].headword).toBe('今日')
  })

  it('stops waiting on the build once it has failed (offline, IPADIC not cached)', async () => {
    vi.useFakeTimers()
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    // A build that fails after 500 ms — i.e. inside the wait window, so the first tap
    // learns about the failure.
    ensureSegmenter.mockImplementation(
      () =>
        new Promise<undefined>((_resolve, reject) => {
          setTimeout(() => reject(new Error('IPADIC fetch failed')), 500)
        }),
    )
    setDict({
      今日: AMBIGUOUS.今日,
      日本: AMBIGUOUS.日本,
      猫: [word({ k: '猫', r: 'ねこ', pos: ['n'], glosses: ['cat'] })],
    })

    const { resolveLookup: r } = await freshLookup()
    const fresh = async (t: string, o: number) => (await r(t, o)).result
    const first = fresh('今日本', 1)
    await vi.advanceTimersByTimeAsync(500)
    expect((await first)!.entries[0].headword).toBe('今日') // greedy

    // The failure is remembered: this tap must resolve with NO timers advanced (a second
    // 1200 ms wait per tap on a fetch that cannot succeed would be pure latency), so
    // awaiting it directly under fake timers would deadlock if it re-waited.
    const res = await fresh('猫', 0)
    expect(res!.entries[0].headword).toBe('猫')
  })
})

// --- Query fan-out bounds (MAX_WINDOW + the covering-span prune) -----------
//
// Every extra (start, length) pair is a deinflection pass plus one `getWords` per
// candidate, and each `getWords` opens three IndexedDB transactions — the dominant cost
// of a tap on iOS. Two bounds keep it in check, both asserted here as behaviour:
// MAX_WINDOW = 12, and "never probe a span that can't cover the tap".

describe('lookupAt / lookup — query fan-out bounds', () => {
  const TWELVE = 'あいうえおかきくけこさし' // 12 chars
  const THIRTEEN = TWELVE + 'す' // 13 chars

  it('matches a 12-character surface form (the window cap is inclusive)', async () => {
    setDict({ [TWELVE]: [word({ r: TWELVE, pos: ['n'], glosses: ['twelve'] })] })
    const res = await lookup(THIRTEEN)
    expect(res!.matchLength).toBe(12)
  })

  it('never probes past 12 characters', async () => {
    setDict({ [THIRTEEN]: [word({ r: THIRTEEN, pos: ['n'], glosses: ['thirteen'] })] })
    // The only entry is 13 chars long, so the capped window can't reach it.
    expect(await lookup(THIRTEEN)).toBeNull()
    expect(getWords.mock.calls.map(([t]) => t)).not.toContain(THIRTEEN)
  })

  it('skips greedy starts and lengths that cannot reach the tap', async () => {
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    setDict({}) // force the full scan — nothing matches, so no early exit
    // 20 distinct kanji (no kana, so deinflection adds nothing), tap on 万 at offset 12.
    const text = '一二三四五六七八九十百千万億兆京垓子丑寅'
    expect(await lookupAt(text, 12)).toBeNull()

    const terms = getWords.mock.calls.map(([t]) => t as string)
    expect(terms.length).toBeGreaterThan(0)
    // No span of length <= 12 starting at offset 0 can reach offset 12, so start 0 is
    // never probed at all.
    expect(terms.some((t) => t.startsWith('一'))).toBe(false)
    // And within a start, only lengths that reach the tap are probed — so the single
    // 1-character probe is the tapped character itself.
    expect(terms.filter((t) => t.length === 1)).toEqual(['万'])
  })
})

// --- matchAt (exercised via the forward-only `lookup` wrapper) -------------

describe('matchAt (via lookup)', () => {
  it('returns the longest match starting at the window head', async () => {
    setDict({
      日: [word({ k: '日', r: 'ひ', pos: ['n'], glosses: ['day'] })],
      日本: [word({ k: '日本', r: 'にほん', pos: ['n'], glosses: ['Japan'] })],
      日本語: [word({ k: '日本語', r: 'にほんご', pos: ['n'], glosses: ['Japanese language'] })],
    })

    const res = await lookup('日本語')
    expect(res!.matchLength).toBe(3)
    expect(res!.entries[0].headword).toBe('日本語')
    expect(res!.matchStart).toBe(0)
  })

  it('rejects a deinflected candidate whose dictionary entry is not inflectable', async () => {
    // 食べた deinflects to 食べる (past). If the only entry for 食べる is tagged as a
    // plain noun (not inflectable), the deinflected candidate must be rejected by the
    // INFLECTABLE filter — so no past-tense verb match is produced for 食べた.
    setDict({
      食べた: [], // no surface-form entry
      食べる: [word({ k: '食べる', r: 'たべる', pos: ['n'], glosses: ['bogus noun'] })],
    })

    const res = await lookup('食べた')
    expect(res).toBeNull()
  })

  it('accepts a deinflected candidate when the entry IS inflectable (v1)', async () => {
    // Same input, but now 食べる is a real ichidan verb (v1, inflectable). The
    // deinflection 食べた -> 食べる (past) is accepted and the reason chain surfaces.
    setDict({
      食べた: [],
      食べる: [word({ k: '食べる', r: 'たべる', pos: ['v1', 'vt'], glosses: ['to eat'] })],
    })

    const res = await lookup('食べた')
    expect(res).not.toBeNull()
    expect(res!.entries[0].headword).toBe('食べる')
    expect(res!.entries[0].reasons).toContain('past')
  })

  it('always accepts the original surface form even with a non-inflectable POS', async () => {
    // 猫 is a plain noun with no deinflection (reasonChains empty) -> always valid.
    setDict({ 猫: [word({ k: '猫', r: 'ねこ', pos: ['n'], glosses: ['cat'] })] })

    const res = await lookup('猫')
    expect(res).not.toBeNull()
    expect(res!.matchLength).toBe(1)
    expect(res!.entries[0].reasons).toEqual([])
    expect(res!.entries[0].senses[0].pos).toContain('noun')
  })

  it('degrades a transient getWords rejection to "no match" (does not propagate)', async () => {
    // The query cache wraps getWords with .catch(() => []), so one failed read is an
    // empty result for that candidate rather than a rejected lookup.
    getWords.mockRejectedValue(new Error('IndexedDB hiccup'))
    await expect(lookup('猫')).resolves.toBeNull()
  })

  it('still resolves matches when only SOME probes reject (rejection is per-term)', async () => {
    getWords.mockImplementation(async (term: string) => {
      if (term === '犬') return [word({ k: '犬', r: 'いぬ', pos: ['n'], glosses: ['dog'] })]
      throw new Error('IndexedDB hiccup')
    })
    const res = await lookup('犬')
    expect(res).not.toBeNull()
    expect(res!.entries[0].headword).toBe('犬')
  })
})

// --- POS label rendering (incl. newly-added vz / vn / vr) ------------------

describe('POS label rendering', () => {
  const cases: { code: string; label: string }[] = [
    { code: 'vz', label: 'irregular する verb' },
    { code: 'vn', label: 'irregular verb' },
    { code: 'vr', label: 'irregular verb' },
    { code: 'n', label: 'noun' },
    { code: 'v1', label: 'ichidan verb' },
    { code: 'v5u', label: 'godan verb' }, // v5* prefix fallback
    { code: 'adj-na', label: 'な-adjective' },
  ]

  for (const { code, label } of cases) {
    it(`renders POS code "${code}" as "${label}"`, async () => {
      // Surface-form lookup (no deinflection) so the entry is always kept; the
      // rendered sense.pos is posLabel(code), asserted indirectly via lookup output.
      setDict({ テスト: [word({ k: 'テスト', r: 'てすと', pos: [code], glosses: ['test'] })] })
      const res = await lookup('テスト')
      expect(res!.entries[0].senses[0].pos).toEqual([label])
    })
  }
})

// --- Merging candidates at the winning length (kana verbs) -------------------------
//
// した is the surface of 下/舌 *and* the past of する; the surface form is always the
// first deinflection candidate, so taking only the first candidate with a hit answered
// 下 for 勉強した. All candidates at the winning length are merged, and when the matched
// span runs past the kuromoji token it started in (勉強|し|た), the deinflected entries
// lead.

/** A jpdict-idb record as returned for a *kana* search, with match metadata. */
function kanaHit(opts: { id: number; k?: string; r: string; pos: string[]; glosses: string[]; uk?: boolean; common?: boolean }): any {
  return {
    id: opts.id,
    k: opts.k ? [{ ent: opts.k, match: true, ...(opts.common ? { p: ['ichi1'] } : {}) }] : [],
    r: [{ ent: opts.r, match: true, matchRange: [0, opts.r.length], ...(opts.common ? { p: ['ichi1'] } : {}) }],
    s: [{ pos: opts.pos, g: opts.glosses.map((str) => ({ str })), match: true, ...(opts.uk ? { misc: ['uk'] } : {}) }],
  }
}

describe('matchAt — every candidate at the winning length', () => {
  const SHITA = [
    kanaHit({ id: 1, k: '下', r: 'した', pos: ['n'], glosses: ['below'], common: true }),
    kanaHit({ id: 2, k: '舌', r: 'した', pos: ['n'], glosses: ['tongue'], common: true }),
  ]
  const SURU = [kanaHit({ id: 3, k: '為る', r: 'する', pos: ['vs-i'], glosses: ['to do'], uk: true, common: true })]

  it('勉強した (tap し): the verb する leads, with its reasons; the nouns follow', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 3, ends: new Set([2]) }) // 勉強 | し | た
    setDict({ した: SHITA, する: SURU })
    const res = await lookupAt('勉強した', 2)
    expect(res!.matchStart).toBe(2)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries.map((e) => e.headword)).toEqual(['する', '下', '舌'])
    expect(res!.entries[0].reasons).toEqual(['past'])
    expect(res!.entries[0].kanaOnly).toBe(true) // usually kana ⇒ shown as する, not 為る
    expect(res!.entries[1].reasons).toEqual([])
  })

  it('したように (tap し): an uncommon conjugation parse (したる) yields to common する', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 0, end: 1, ends: new Set([2, 4, 5]) }) // し | た | よう | に
    const SHITARU = [kanaHit({ id: 9, r: 'したる', pos: ['v1'], glosses: ['(obscure)'] })]
    const COMMON_SURU = SURU.map((w) => ({ ...w, r: w.r.map((r: any) => ({ ...r, p: ['s1'] })) }))
    setDict({ したる: SHITARU, した: SHITA, する: COMMON_SURU })
    const res = await lookupAt('したように', 0)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('する')
  })

  it('しれないと (tap な): the auxiliary ない, not 泣く via a Kansai 〜とる stem', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 4, ends: new Set([3]) }) // しれ | ない | と
    setDict({
      ない: [kanaHit({ id: 20, r: 'ない', pos: ['aux-adj'], glosses: ['not'], common: true })],
      なく: [kanaHit({ id: 21, k: '泣く', r: 'なく', pos: ['v5k'], glosses: ['to cry'], common: true })],
    })
    const res = await lookupAt('しれないと', 2)
    expect(res!.matchLength).toBe(2)
    expect(res!.entries[0].headword).toBe('ない')
  })

  it('した never deinflects to godan 知る (its past is 知った) via the ichidan rule', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 3, ends: new Set([2]) })
    const SHIRU = [kanaHit({ id: 7, k: '知る', r: 'しる', pos: ['v5r'], glosses: ['to know'] })]
    setDict({ した: SHITA, しる: SHIRU, する: SURU })
    const res = await lookupAt('勉強した', 2)
    expect(res!.entries.map((e) => e.headword)).toEqual(['する', '下', '舌'])
  })

  it('keeps an uncommon conjugation parse when nothing shorter is common', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 0, end: 1 })
    const SHITARU = [kanaHit({ id: 9, r: 'したる', pos: ['v1'], glosses: ['(obscure)'] })]
    setDict({ したる: SHITARU })
    const res = await lookupAt('したように', 0)
    expect(res!.matchLength).toBe(4)
    expect(res!.entries[0].headword).toBe('したる')
  })

  it('机の下 (tap 下): a one-token surface noun stays first', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 3 })
    setDict({ 下: [word({ id: 1, k: '下', r: 'した', pos: ['n'], glosses: ['below'] })], した: SHITA, する: SURU })
    const res = await lookupAt('机の下', 2)
    expect(res!.matchLength).toBe(1)
    expect(res!.entries[0].headword).toBe('下')
  })

  it('机のした (one IPADIC token): the noun leads, the verb reading is still offered', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 2, end: 4 }) // した is a single noun token
    setDict({ した: SHITA, する: SURU })
    const res = await lookupAt('机のした', 3)
    expect(res!.entries.map((e) => e.headword)).toEqual(['下', '舌', 'する'])
  })

  it('いた → いる over 板, きた → 来る over 北', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = (text) => ({ start: text.length - 2, end: text.length - 1, ends: new Set([2]) }) // …|い|た
    setDict({
      いた: [kanaHit({ id: 10, k: '板', r: 'いた', pos: ['n'], glosses: ['board'], common: true })],
      いる: [kanaHit({ id: 11, k: '居る', r: 'いる', pos: ['v1'], glosses: ['to be'], uk: true, common: true })],
      きた: [kanaHit({ id: 12, k: '北', r: 'きた', pos: ['n'], glosses: ['north'], common: true })],
      くる: [kanaHit({ id: 13, k: '来る', r: 'くる', pos: ['vk'], glosses: ['to come'], common: true })],
    })
    const ita = await lookupAt('ここにいた', 3)
    expect(ita!.entries[0].headword).toBe('いる')
    expect(ita!.entries[1].headword).toBe('板')
    const kita = await lookupAt('家にきた', 2)
    expect(kita!.entries[0].headword).toBe('来る') // not usually kana ⇒ the kanji it's a reading of
    expect(kita!.entries[0].reading).toBe('くる')
    expect(kita!.entries[0].reasons).toEqual(['past'])
  })

  it('a bare prefix ranks after a free word (〜ていく: 行く over 幾)', async () => {
    setDict({
      いく: [
        kanaHit({ id: 20, k: '幾', r: 'いく', pos: ['pref'], glosses: ['some'], common: true }),
        kanaHit({ id: 21, k: '行く', r: 'いく', pos: ['v5k-s'], glosses: ['to go'], common: true }),
      ],
    })
    const res = await lookup('いく')
    expect(res!.entries.map((e) => e.headword)).toEqual(['行く', '幾'])
  })

  it('dedupes an entry reached by several candidates, keeping the least-inflected', async () => {
    const same = kanaHit({ id: 42, k: '為る', r: 'する', pos: ['vs-i'], glosses: ['to do'], uk: true })
    setDict({ した: [same], する: [same] })
    const res = await lookup('した')
    expect(res!.entries.length).toBe(1)
    expect(res!.entries[0].reasons).toEqual([]) // from the surface candidate, listed first
  })
})

// --- toEntry: honour jpdict-idb match metadata -----------------------------------

describe('toEntry — matched form, reading and senses', () => {
  it('shows the matched kanji spelling and its reading, matched senses first', async () => {
    setDict({
      想う: [
        {
          id: 7,
          k: [{ ent: '思う', match: false }, { ent: '想う', match: true, matchRange: [0, 2] }],
          r: [{ ent: 'おもう', match: true, a: 2 }],
          s: [
            { pos: ['v5u'], g: [{ str: 'to think' }], match: false },
            { pos: ['v5u'], g: [{ str: 'to yearn for' }], misc: ['arch'], match: true },
          ],
        },
      ],
    })
    const res = await lookup('想う')
    const e = res!.entries[0]
    expect(e.id).toBe(7)
    expect(e.headword).toBe('想う')
    expect(e.reading).toBe('おもう')
    expect(e.pitch).toBe(2)
    expect(e.kanaOnly).toBe(false)
    expect(e.senses.map((s) => s.glosses[0])).toEqual(['to yearn for', 'to think'])
    expect(e.senses[0]).toMatchObject({ matched: true, misc: ['archaic'] })
    expect(e.senses[1].matched).toBe(false)
  })

  it('a kana hit on a kanji word shows the kanji that reading belongs to', async () => {
    setDict({
      した: [
        {
          id: 1,
          k: [{ ent: '舌', match: false }, { ent: '下', match: true }],
          r: [{ ent: 'した', match: true, matchRange: [0, 2] }],
          s: [{ pos: ['n'], g: [{ str: 'below' }], match: true }],
        },
      ],
    })
    const e = (await lookup('した'))!.entries[0]
    expect(e.headword).toBe('下')
    expect(e.reading).toBe('した')
    expect(e.kanaOnly).toBe(false)
  })
})

describe('part-of-speech labels', () => {
  it.each([
    ['adv-to', 'と-adverb'],
    ['num', 'numeric'],
    ['n-suf', 'noun suffix'],
    ['n-pref', 'noun prefix'],
    ['n-pr', 'proper noun'],
    ['unc', 'unclassified'],
    ['adj-t', 'たる-adjective'],
    ['adj-f', 'prenominal'],
  ])('%s → %s', async (code, label) => {
    setDict({ 猫: [word({ k: '猫', r: 'ねこ', pos: [code], glosses: ['x'] })] })
    expect((await lookup('猫'))!.entries[0].senses[0].pos).toEqual([label])
  })
})

// --- Readiness is captured when the path is chosen --------------------------------

describe('resolveLookup — ready flag', () => {
  it('a greedy answer stays ready:false even if kuromoji finishes during its queries', async () => {
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    ensureSegmenter.mockImplementation(async () => {
      throw new Error('not yet') // settle immediately ⇒ greedy path
    })
    getWords.mockImplementation(async (term: string) => {
      segmenterReadyValue = true // the build lands while the IndexedDB reads are in flight
      return term === '猫' ? [word({ k: '猫', r: 'ねこ', pos: ['n'], glosses: ['cat'] })] : []
    })
    const { resolveLookup: fresh } = await freshLookup()
    const reply = await fresh('猫', 0)
    expect(reply.result!.entries[0].headword).toBe('猫')
    expect(reply.ready).toBe(false)
  })

  it('reports ready:true for a morphological answer', async () => {
    segmenterReadyValue = true
    tokenSpanImpl = () => ({ start: 0, end: 1 })
    setDict({ 犬: [word({ k: '犬', r: 'いぬ', pos: ['n'], glosses: ['dog'] })] })
    expect((await resolveLookup('犬', 0)).ready).toBe(true)
  })
})

// --- Greedy fallback runs its starts concurrently, leftmost still wins -------------

describe('greedy fallback concurrency', () => {
  it('probes later starts before earlier ones resolve, yet returns the leftmost match', async () => {
    segmenterReadyValue = false
    tokenSpanImpl = () => null
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const queried: string[] = []
    getWords.mockImplementation(async (term: string) => {
      queried.push(term)
      if (term === '決心') {
        await gate // the leftmost start's hit is slow…
        return [word({ k: '決心', r: 'けっしん', pos: ['n'], glosses: ['determination'] })]
      }
      if (term === '心') return [word({ k: '心', r: 'こころ', pos: ['n'], glosses: ['heart'] })] // …the next start's is instant
      return []
    })
    const p = lookupAt('決心', 1)
    await new Promise((r) => setTimeout(r, 0))
    expect(queried).toContain('心') // start 1 was probed while start 0 was still pending
    release()
    const res = await p
    expect(res!.matchStart).toBe(0)
    expect(res!.entries[0].headword).toBe('決心')
  })
})

describe('posLabel', () => {
  it.each([
    ['adj-pn', 'pre-noun adjectival'], // この, 大きな
    ['v1-s', 'ichidan verb'], // くれる
    ['v5k-s', 'godan verb'],
    ['adj-ix', 'adjective'],
    ['vs-c', 'verb'],
    ['n-adv', 'n-adv'], // unlisted: the code itself
  ])('%s → %s', (code, label) => expect(posLabel(code)).toBe(label))
})

describe('warmup', () => {
  it('opens the worker IndexedDB connection alongside the kuromoji build', async () => {
    setDict({})
    expect(await warmup()).toBe(true)
    expect(getWords).toHaveBeenCalled()
    expect(ensureSegmenter).toHaveBeenCalled()
  })
})

// --- Golden: real kuromoji boundaries + real JMdict records ------------------------
//
// lookup.golden.json holds the raw `getWords(term, { matchType: 'exact' })` records for every
// term these cases query, dumped from the real JMdict by scripts/e2e/dump-golden.mjs (a browser
// profile with the dictionary downloaded); a term JMdict lacks is an explicit []. Records are
// trimmed to the fields lookup.ts reads: { id, k: [{ ent, p?, i?, match, matchRange? }],
// r: [{ ent, p?, i?, a?, match, matchRange? }], s: [{ pos, misc?, match, g: [{ str }] }] }.
// Token spans come from stock kuromoji over the package IPADIC — the same boundaries as the
// app's lean path (segment.golden.test.ts). A term absent from the JSON fails the case and is
// listed: dump those (`node scripts/e2e/dump-golden.mjs --profile <name> term…`) and repeat
// until the case queries nothing new.

describe('golden — real tokenization and dictionary data', () => {
  let tok: any
  let real: typeof import('./segment')

  beforeAll(async () => {
    real = await vi.importActual<typeof import('./segment')>('./segment')
    const require = createRequire(import.meta.url)
    const dicPath = join(dirname(require.resolve('@sglkc/kuromoji/package.json')), 'dict')
    tok = await new Promise((resolve, reject) =>
      require('@sglkc/kuromoji').builder({ dicPath }).build((err: unknown, t: unknown) => (err ? reject(err) : resolve(t))),
    )
  }, 60_000)

  it('every golden record has the trimmed shape lookup.ts reads', () => {
    const forms = (fs: any[]) => fs.every((f) => typeof f.ent === 'string' && typeof f.match === 'boolean')
    for (const [term, records] of Object.entries(golden as Record<string, any[]>))
      for (const w of records)
        expect(
          typeof w.id === 'number' && forms(w.k) && forms(w.r) && w.s.every((s: any) => Array.isArray(s.pos) && typeof s.match === 'boolean' && s.g.every((g: any) => typeof g.str === 'string')),
          term,
        ).toBe(true)
  })

  // lookup.ts folds a failed read to [], so a missing term is also recorded and fails the case.
  let missing: string[] = []
  beforeEach(() => {
    segmenterReadyValue = true
    tokenSpanImpl = (text, tapOffset) => real.spanAt(real.tokenSpans(tok, text), tapOffset)
    missing = []
    getWords.mockImplementation(async (term: string, opts: any) => {
      const records = (golden as Record<string, any[]>)[term]
      if (!records) {
        missing.push(term)
        throw new Error(`missing golden term: ${term}`)
      }
      return structuredClone(records.slice(0, opts?.limit))
    })
  })
  afterEach(() => {
    expect(missing, 'terms absent from lookup.golden.json').toEqual([])
  })

  /** `[matched surface, headwords in order, reasons of entries[0]]`. */
  async function look(text: string, tapOffset: number, ruby?: RubySpan[]) {
    const res = (await lookupAt(text, tapOffset, ruby))!
    return {
      span: text.slice(res.matchStart, res.matchStart + res.matchLength),
      heads: res.entries.map((e) => e.headword),
      readings: res.entries.map((e) => e.reading),
      reasons: res.entries[0].reasons,
      entries: res.entries,
    }
  }

  it.each([
    // A particle stays a particle: the match may only run past its token onto a later
    // token boundary with a common entry (was にす / はシャ / たま).
    ['それにすると', 2, 'に', 'に'],
    ['私はシャツ', 1, 'は', 'は'],
    ['したまま', 1, 'た', 'た'], // the auxiliary, not 他 read た
    ['そうだったんだ', 6, 'だ', 'だ'],
  ])('%s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect(r.span).toBe(span)
    expect(r.heads[0]).toBe(head)
  })

  // From the 600-tap survey of a real novel: spans that used to run into the next word.
  it.each([
    ['贅沢なことに', 4, 'こと'], // not 殊に (a reading-only match)
    ['アルバイトのほうがいいの', 6, 'ほう'], // not 邦画
    ['見えてきた', 2, 'て'], // not テキ (katakana) from a one-kana token
    ['入ったからだ', 3, 'から'], // not 体
    ['彼女がいた', 2, 'が'], // not ガイ
    ['飲んでみるとじんわり', 5, 'と'], // not 閉じる (と|じん) // not 閉じる (と|じん)
    ['ココアさんのような若い', 6, 'ような'], // a functional word may run into kana
    ['夢だったんだよね', 4, 'んだ'],
    ['半世紀ロマンス', 0, '半世紀'], // into kanji: no priority tag needed
    ['テーブル席が', 3, 'テーブル席'],
    ['書かれている', 2, 'れている'], // the auxiliary れる conjugates past its token
  ])('survey: %s @%i → %s', async (text, at, span) => {
    expect((await look(text, at)).span).toBe(span)
  })

  it('そうだったんだ @だっ → the expression だった (was だったん 韃靼)', async () => {
    const r = await look('そうだったんだ', 2)
    expect(r.span).toBe('だった')
    expect(r.heads[0]).toBe('だった')
  })

  it('そのことを @の → その: kuromoji tokenises その as one pre-noun word (was そのこと)', async () => {
    const r = await look('そのことを', 1)
    expect(r.span).toBe('その')
    expect(r.heads[0]).toBe('その')
  })

  it('勉強した @し → する (past) first', async () => {
    const r = await look('勉強した', 2)
    expect(r.span).toBe('した')
    expect(r.heads[0]).toBe('する')
    expect(r.reasons).toEqual(['past'])
    expect(r.heads).toContain('下')
  })

  it.each([
    ['言われ', '言う', ['passive']],
    ['書かれ', '書く', ['passive']],
    ['置かれ', '置く', ['passive']],
    ['食べさせ', '食べる', ['causative']],
  ])('masu-stem %s → %s %j', async (text, head, reasons) => {
    const r = await look(text, 0)
    expect(r.span).toBe(text)
    expect(r.heads).toEqual([head])
    expect(r.reasons).toEqual(reasons)
  })

  it('食べ → 食べる with no junk; 見せ → 見せる first', async () => {
    expect((await look('食べ', 0)).heads).toEqual(['食べる'])
    expect((await look('見せ', 0)).heads[0]).toBe('見せる')
  })

  it('お茶 / ご飯: a kana prefix still joins the kanji after it', async () => {
    expect((await look('お茶', 0)).span).toBe('お茶')
    expect((await look('お茶', 1)).heads[0]).toBe('お茶')
    expect((await look('ご飯', 0)).heads[0]).toBe('ご飯')
  })

  it('だろう: the expression before the rare deinflection だる', async () => {
    const r = await look('だろう', 0)
    expect(r.heads.slice(0, 2)).toEqual(['だろう', 'だる'])
  })

  it('書 → しょ first (ふみ is a reading of the spelling 文)', async () => {
    expect((await look('書', 0)).readings[0]).toBe('しょ')
  })

  it('kana headwords: の (乃/之 are sK), ぼんやり (only the reading is common)', async () => {
    expect((await look('の', 0)).heads[0]).toBe('の')
    expect((await look('ぼんやり', 0)).heads[0]).toBe('ぼんやり')
  })

  it('an imperative reading does not swallow sentence-final な/よ', async () => {
    const a = await look('託されるな', 0)
    expect(a.span).toBe('託される')
    expect(a.reasons).toEqual(['passive'])
    const b = await look('くれてよ', 0)
    expect(b.span).toBe('くれて')
    expect(b.heads[0]).toBe('くれる')
  })

  it('したように @し → する (an uncommon したる parse never stretches the match)', async () => {
    const r = await look('したように', 0)
    expect(r.span).toBe('した')
    expect(r.heads[0]).toBe('する')
  })

  // KNOWN BAD: kuromoji splits 昨|日本, so a tap on 日 answers 日本 rather than 昨日.
  it('昨日本 @日 → 日本 (known-bad: should be 昨日)', async () => {
    expect((await look('昨日本', 1)).span).toBe('日本')
  })

  // Real kuromoji always splits し|た, so the single-token 机のした case is covered by the
  // stubbed test above; with real tokens the verb leads and 下 is still offered.
  it('机のした @し (real tokens) → する first, 下 offered', async () => {
    const r = await look('机のした', 2)
    expect(r.heads[0]).toBe('する')
    expect(r.heads).toContain('下')
  })

  it('furigana picks the reading: 空 read そら (not から), 月 read つき', async () => {
    const sora = await look('空には', 0, [{ start: 0, end: 1, rt: 'そら' }])
    expect(sora.readings.every((r) => r === 'そら')).toBe(true)
    expect((await look('空には', 0)).readings).toContain('から')
    expect((await look('月が出た', 0, [{ start: 0, end: 1, rt: 'つき' }])).readings[0]).toBe('つき')
  })

  it('gloss ruby that fits no reading (本気 read マジ) leaves the entries unchanged', async () => {
    const plain = await look('本気で', 0)
    expect(await look('本気で', 0, [{ start: 0, end: 2, rt: 'マジ' }])).toEqual(plain)
  })

  it('a multi-character ruby group is atomic (理沙 read りさ is not 理 + 沙)', async () => {
    expect(await lookupAt('理沙は', 0, [{ start: 0, end: 2, rt: 'りさ' }])).toBeNull()
    expect(await lookupAt('理沙は', 1, [{ start: 0, end: 2, rt: 'りさ' }])).toBeNull()
  })

  it.each([
    ['泰子さんが', 3, 'さん', 'さん'],
    ['ダイエット中らしい', 5, '中', 'ちゅう'],
    ['彼女達は', 2, '達', 'たち'],
    ['お茶をご', 3, 'ご', 'ご'], // 御 (pref/suf) before 五 and 碁
    ['猫が中に', 2, '中', 'なか'], // after a particle nothing attaches
  ])('a glued suffix attaches: %s @%i → %s【%s】', async (text, at, span, reading) => {
    const r = await look(text, at)
    expect(r.span).toBe(span)
    expect(r.readings[0]).toBe(reading)
  })

  it('compound lookback: 私|たち, 何|度|も, 保護|者 cover the tapped token', async () => {
    expect((await look('私たちは', 1)).span).toBe('私たち')
    expect((await look('私たちは', 2)).span).toBe('私たち')
    // A lookback probe runs to the same later boundaries as a tap on its first glyph (何度も @何).
    expect((await look('何度も', 1)).span).toBe('何度も')
    expect((await look('保護者さん', 2)).span).toBe('保護者')
  })

  it('lookback never takes a conjugation or a kana-ending non-noun', async () => {
    const r = await look('勉強した', 2)
    expect([r.span, r.heads[0]]).toEqual(['した', 'する'])
    expect((await look('今日は', 2)).heads[0]).toBe('は') // not こんにちは
  })

  it('彼の: a rare kanji spelling (彼の read あの) never stretches past 彼', async () => {
    const r = await look('彼のことが', 0)
    expect([r.span, r.heads[0]]).toEqual(['彼', '彼'])
  })

  it('できる (fewest deinflection steps), not the potential of する, even glued', async () => {
    const r = await look('できた', 0)
    expect([r.heads[0], r.reasons]).toEqual(['できる', ['past']])
    expect((await look('主張できなくて', 2)).heads[0]).toBe('できる')
  })

  it('a kanji spelling not usually kana runs into kana (ひとり暮らし is sK, 眉をひそめる)', async () => {
    expect((await look('ひとり暮らしだ', 0)).span).toBe('ひとり暮らし')
    expect((await look('眉をひそめる', 0)).span).toBe('眉をひそめる')
  })

  it('conjugated set phrases and kana verbs run past the token (novels conjugate them)', async () => {
    expect((await look('眉をひそめて言った', 0)).span).toBe('眉をひそめて')
    expect((await look('眉を顰めた', 0)).span).toBe('眉を顰めた')
    expect((await look('纏わり付いていた', 0)).heads[0]).toBe('纏わり付く')
    const r = await look('まとわりついていた', 0) // not 的 (まと): nothing covers the token
    expect([r.span, r.heads[0]]).toEqual(['まとわりついていた', 'まとわりつく'])
  })

  it('a hiragana token: no dialect parse, no span starting mid-token', async () => {
    expect((await look('うっとりする', 2)).heads[0]).toBe('うっとり') // not 打つ (Kansai)
    expect((await look('ぽかんと口を', 3)).heads[0]).toBe('と') // not カント
    expect((await look('ぺりぺりとはがした', 4)).span).toBe('とは') // not 吏読 (りと)
  })

  it('flags grammar entries and drops their pitch', async () => {
    const top = async (text: string, at: number) => (await look(text, at)).entries[0]
    for (const [text, at] of [['猫の', 1], ['思います', 2], ['彼女達は', 2], ['私たちは', 0], ['するんだ', 2], ['その本', 0], ['する', 0], ['だろうね', 0], ['ていた', 1]] as const)
      expect((await top(text, at)).grammar, text).toBe(true)
    expect((await top('ちょっと待って', 0)).grammar).toBe(false) // adverb first; its interjection sense doesn't count
    expect((await top('猫の', 1)).pitch).toBeUndefined() // particle の
    const neko = await top('猫が', 0)
    expect([neko.grammar, neko.pitch]).toEqual([false, 1])
    expect((await top('目の前に', 0)).phrase).toBe(true) // exp + n only
    expect((await top('眉をひそめる', 0)).phrase).toBeUndefined()
  })

  // 書く is ninth of jpdict's かく records (掻く, 欠く and 書く all carry only i1, so jpdict's
  // order stands); a getWords limit of 8 dropped it before the word-type filter.
  it('a kana conjugation reaches every matching verb (かいた → 書く, 描く)', async () => {
    const r = await look('かいた', 0)
    expect([r.span, r.reasons]).toEqual(['かいた', ['past']])
    expect(r.heads).toEqual(expect.arrayContaining(['書く', '描く']))
  })

  it('furigana on 来 reads as the conjugated 来る (き/こ), not an exact homograph', async () => {
    const kita = await look('来た', 0, [{ start: 0, end: 1, rt: 'き' }])
    expect([kita.heads[0], kita.readings[0], kita.reasons]).toEqual(['来る', 'くる', ['past']])
    expect((await look('来て', 0, [{ start: 0, end: 1, rt: 'き' }])).heads[0]).toBe('来る')
    expect((await look('来ない', 0, [{ start: 0, end: 1, rt: 'こ' }])).heads[0]).toBe('来る')
  })

  it('a topic-marked 今日/今晩 is the noun, not the greeting', async () => {
    expect((await look('今日は晴れだ', 0)).span).toBe('今日')
    expect((await look('今日は晴れだ', 1)).span).toBe('今日')
    expect((await look('今晩は雨が降る', 0)).span).toBe('今晩')
    expect((await look('今日は晴れだ', 0, [{ start: 0, end: 2, rt: 'きょう' }])).span).toBe('今日')
    expect((await look('こんにちは', 0)).heads[0]).toBe('こんにちは')
  })

  it('an exact entry for the whole window beats a deinflection that overruns the token', async () => {
    expect((await look('手に入れる', 0)).heads[0]).toBe('手に入れる')
    expect((await look('間に合わせる', 0)).heads[0]).toBe('間に合わせる')
    // JMdict has no 耳に入れる record (getWords returns []), so the potential of 耳に入る is the
    // only full-span match; not a ranking or filter loss.
    expect((await look('耳に入れる', 0)).heads[0]).toBe('耳に入る')
    expect((await look('手に入れた', 0)).heads[0]).toBe('手に入れる')
  })

  it('compound lookback takes the longest compound covering the tap (二十歳)', async () => {
    expect((await look('二十歳', 0)).span).toBe('二十歳')
    expect((await look('二十歳', 1)).span).toBe('二十歳')
    expect((await look('二十歳', 2)).span).toBe('二十歳')
  })

  it('a kana expression with an adjective sense is vocabulary; grammar phrases stay grammar', async () => {
    const top = async (text: string) => {
      const r = await look(text, 0)
      expect([r.span, r.heads[0]]).toEqual([text, text])
      return r.entries[0]
    }
    for (const t of ['しょうがない', 'たまらない', 'どうしようもない']) expect((await top(t)).grammar, t).toBe(false)
    for (const t of ['かもしれない', 'ようになる']) expect((await top(t)).grammar, t).toBe(true)
  })

  it.each([
    ['何を見たの', 3, 'た', 'た'], // not たの (uncommon exp)
    ['仕事をしている', 2, 'を', 'を'], // not をして
    ['読んだのだ', 2, 'だ', 'だ'], // not だの: the copula/auxiliary だ is no particle
    ['そうなのか', 2, 'な', 'な'], // not なの (uncommon exp)
    ['そうなのか', 3, 'のか', 'のか'], // a grammatical word from a particle token still stretches
  ])('one-kana functional stretch: %s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, head])
  })

  it('respectful お〜になる only after お/ご (ためになった is ためになる, not 溜める)', async () => {
    expect((await look('勉強がためになった', 3)).heads[0]).toBe('ためになる')
    const plain = await look('勉強がためになる', 3) // the dictionary form too, not ために
    expect([plain.span, plain.heads[0]]).toEqual(['ためになる', 'ためになる'])
    expect((await look('はめになった', 0)).heads[0]).toBe('羽目になる')
    const yasumi = await look('休みになった', 0)
    expect(yasumi.entries.some((e) => e.headword === '休む' && e.reasons?.includes('respectful'))).toBe(false)
    const yomi = await look('お読みになった', 1)
    expect([yomi.heads[0], yomi.reasons]).toEqual(['読む', ['respectful', 'past']])
  })

  it.each([
    ['外にでた', 2, '出る'], // not the colloquial auxiliary でる
    ['お茶をいれた', 3, '入れる'], // not the potential of いる
    ['学校へいった', 3, '行く'], // i1 ties 言う: context would decide, and kuromoji's lean dict has no base forms
  ])('kana conjugation ranks by the reading’s priority: %s @%i → %s', async (text, at, head) => {
    expect((await look(text, at)).heads[0]).toBe(head)
  })

  it('いった: 要る (best tag nf27) trails 言う and 行く (i1)', async () => {
    const heads = (await look('学校へいった', 3)).heads
    expect(heads.slice(0, 2)).toEqual(expect.arrayContaining(['言う', '行く']))
  })

  it.each([
    ['映画をみた', 3, 'みた', '見る'],
    ['テレビをみた', 4, 'みた', '見る'],
    ['夢をみていた', 2, 'みていた', '見る'],
    ['ご飯をにた', 3, 'にた', '煮る'],
  ])('a one-kana ichidan stem conjugates past its token: %s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, head])
  })

  it.each([
    ['おばあちゃんが来た', 0, 'おばあちゃん', 'おばあちゃん'], // お婆ちゃん, usually kana
    ['おとうとが', 0, 'おとうと', '弟'],
    ['きょうだいがいる', 1, 'きょうだい', '兄弟'],
    ['ぼくはひとりぼっちだった', 5, 'ひとりぼっち', '一人ぼっち'], // 独りぼっち's record
    ['まっくらだった', 0, 'まっくら', '真っ暗'],
    ['けっきょく自分の', 0, 'けっきょく', '結局'],
    ['けっきょく自分の', 4, 'けっきょく', '結局'],
  ])('a kana spelling of a kanji word crosses kuromoji splits: %s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, head])
  })

  it.each([
    ['けっきょくわたしがとった', [0, 1, 2, 3, 4], 'けっきょく', '結局'],
    ['けっきょくわたしがとった', [5, 6, 7], 'わたし', '私'],
  ])('a token starting with a small kana is garbage: %s', async (text, taps, span, head) => {
    for (const at of taps as number[]) {
      const r = await look(text, at)
      expect([r.span, r.heads[0]], `@${at}`).toEqual([span, head])
    }
  })

  it.each([
    ['彼は三十歳になった', 4, '歳', 'さい'],
    ['十五歳', 2, '歳', 'さい'],
    ['二百歳', 2, '歳', 'さい'], // not 百歳 read ももとせ
    ['三十人', 2, '人', 'にん'], // the suffix じん attaches too; jpdict lists it first
    ['３０人', 2, '人', 'にん'], // Arabic digits behave like a kanji numeral
  ])('a number is never cut in half; its counter attaches: %s @%i → %s【%s】', async (text, at, span, reading) => {
    const r = await look(text, at)
    expect(r.span).toBe(span)
    expect(r.readings.slice(0, 2)).toContain(reading)
  })

  it.each([
    ['２５歳', 2, 'さい'], // not 歳 read とし
    ['彼は25歳だ', 4, 'さい'],
    ['５年前', 1, 'ねん'],
    ['2023年', 4, 'ねん'],
  ])('a counter after Arabic digits reads as the counter: %s @%i → %s', async (text, at, reading) => {
    const r = await look(text, at)
    expect([r.span, r.readings[0]]).toEqual([text[at], reading])
  })

  it.each([
    ['行かなきゃ', 0, '行かなきゃ', '行く', ['negative', '-ba', 'colloquial']],
    ['行かなけりゃ', 0, '行かなけりゃ', '行く', ['negative', '-ba', 'colloquial']],
    ['見なくちゃ', 0, '見なくちゃ', '見る', ['negative', '-ba', 'colloquial']],
    ['勉強しなきゃ', 2, 'しなきゃ', 'する', ['negative', '-ba', 'colloquial']],
    ['行かねば', 0, '行かねば', '行く', ['negative', '-ba', 'colloquial']],
    ['知らねえ', 0, '知らねえ', '知る', ['negative', 'colloquial']],
    ['知らねぇ', 0, '知らねぇ', '知る', ['negative', 'colloquial']],
    ['わかんない', 0, 'わかんない', 'わかる', ['negative', 'colloquial']], // 分かる, usually kana
    ['食べちゃだめ', 0, '食べちゃ', '食べる', ['-te', 'colloquial']],
    ['読んじゃだめ', 0, '読んじゃ', '読む', ['-te', 'colloquial']],
  ])('a colloquial contraction deinflects: %s @%i → %s (%s)', async (text, at, span, head, reasons) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0], r.reasons]).toEqual([span, head, reasons])
  })

  it.each([
    ['いいねえ', 0, 'いい', 'いい'], // sentence-final ねえ: no verb いいる
    ['したねえ', 0, 'した', 'する'],
    ['おばあちゃんが', 0, 'おばあちゃん', 'おばあちゃん'],
    ['おもちゃが', 0, 'おもちゃ', 'おもちゃ'],
    ['本じゃない', 1, 'じゃない', 'じゃない'], // the copula, not a te-form
  ])('a look-alike is no contraction: %s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, head])
    expect(r.reasons ?? []).not.toContain('colloquial')
  })

  it.each([
    ['𠮟る', 0, '𠮟る', []],
    ['𠮟った', 0, '𠮟った', ['past']],
    ['母に𠮟られた', 2, '𠮟られた', ['passive', 'past']],
  ])('an astral kanji (unknown to IPADIC) carries its okurigana: %s @%i → 叱る', async (text, at, span, reasons) => {
    const r = await look(text, at)
    // The 2010 jōyō spelling 𠮟る of 叱る's record (untagged, usually kana): not the interjection 𠮟 (しっ).
    expect([r.span, r.heads[0], r.readings[0], r.reasons]).toEqual([span, '𠮟る', 'しかる', reasons])
  })

  it('a tap on the お of お〜になる is the respectful verb; お/ご nouns are unchanged', async () => {
    const yomi = await look('お読みになった', 0)
    expect([yomi.span, yomi.heads[0], yomi.reasons]).toEqual(['お読みになった', '読む', ['respectful', 'past']])
    const kaeri = await look('お帰りになる', 0)
    expect([kaeri.span, kaeri.heads[0], kaeri.reasons]).toEqual(['お帰りになる', '帰る', ['respectful']])
    expect((await look('お世話になった', 0)).heads).toEqual(['お世話になる']) // a set phrase, not 世話
    for (const [text, head] of [['お茶', 'お茶'], ['お帰り', 'お帰り'], ['お帰りなさい', 'お帰りなさい'], ['ご飯', 'ご飯']]) {
      const r = await look(text, 0)
      expect([r.span, r.heads[0]], text).toEqual([text, head])
    }
  })

  it.each([
    ['お兄ちゃん', 1, 'お兄ちゃん'],
    ['お兄ちゃん', 2, 'お兄ちゃん'],
    ['お手洗い', 1, 'お手洗い'],
    ['お手洗い', 3, 'お手洗い'],
  ])('compound lookback steps onto a split お/ご prefix: %s @%i → %s', async (text, at, span) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, span])
  })

  it.each([
    ['片想いでいいんだ', 4, 'いい', 'いい'], // not 委員 (いい|ん)
    ['関わりを持たないように', 7, 'ない', 'ない'], // not 内容 (ない|よう): a grammatical token
    ['唐突にそう言った', 2, 'に', 'に'], // not 煮る "-sou": a particle is a verb stem only before た/て
    ['狙っていそうにない', 6, 'に', 'に'], // not 似る negative
    ['来てみたかった', 3, 'たかった', 'たい'], // the attached auxiliary, not 集る
    ['読んでた', 2, 'でた', 'でる'], // the attached auxiliary ている, not 出る
    ['はいどうもー', 2, 'どうも', 'どうも'], // a trailing ー is no fragment
    ['インテリアがやさしげで', 8, 'やさしげ', '優しげ'], // greedy stays leftmost outside a fragment
  ])('guards: %s @%i → %s', async (text, at, span, head) => {
    const r = await look(text, at)
    expect([r.span, r.heads[0]]).toEqual([span, head])
  })

  it('ruby without small kana (ちよう, ちよつと) still picks the reading', async () => {
    expect((await look('町の', 0, [{ start: 0, end: 1, rt: 'ちよう' }])).readings[0]).toBe('ちょう')
    const r = await look('一寸待って', 0, [{ start: 0, end: 2, rt: 'ちよつと' }])
    expect(r.readings[0]).toBe('ちょっと')
  })
})
