import { getWords } from '@birchill/jpdict-idb'
import { kanaToHiragana, toNormalized } from '@birchill/normal-jp'
import { deinflect, deinflectL10NKeys, Reason, WordType, type CandidateWord } from './deinflect'
import { ensureSegmenter, segmenterReady, tokenSpanAt } from './segment'
import type { DictEntry, LookupResult, RubySpan, Sense } from './lookupTypes'

/** Longest span probed: each length costs a `getWords` (3 IndexedDB transactions) per candidate. */
const MAX_WINDOW = 12
const MAX_ENTRIES = 6
const SEGMENTER_WAIT_MS = 1200

const REASON_OVERRIDES: Record<string, string> = {
  te: '-te',
  negative_te: 'negative -te',
  eru_uru: '-eru / -uru',
  adv: 'adverb',
  humble_or_kansai_dialect: 'humble or Kansai dialect',
}
/** 10ten's l10n key as a label; a romaji suffix (tai, chau: ends a/i/o/u) gets a dash. */
function reasonLabel(r: Reason): string {
  const key = deinflectL10NKeys[r]?.slice('deinflect_'.length) ?? ''
  return REASON_OVERRIDES[key] ?? (/[aiou]$/.test(key) ? '-' : '') + key.replace(/_/g, ' ')
}

const POS_LABELS: Record<string, string> = {
  n: 'noun',
  'n-pr': 'proper noun',
  'n-pref': 'noun prefix',
  'n-suf': 'noun suffix',
  num: 'numeric',
  pn: 'pronoun',
  adv: 'adverb',
  'adv-to': 'と-adverb',
  'adj-i': 'い-adjective',
  'adj-na': 'な-adjective',
  'adj-no': 'の-adjective',
  'adj-t': 'たる-adjective',
  'adj-f': 'prenominal',
  v1: 'ichidan verb',
  vk: 'kuru verb',
  vs: 'する verb',
  'vs-i': 'する verb',
  'vs-s': 'する verb',
  vz: 'irregular する verb',
  vn: 'irregular verb',
  vr: 'irregular verb',
  vt: 'transitive',
  vi: 'intransitive',
  exp: 'expression',
  int: 'interjection',
  prt: 'particle',
  conj: 'conjunction',
  'aux-v': 'auxiliary verb',
  'aux-adj': 'auxiliary adjective',
  aux: 'auxiliary',
  cop: 'copula',
  suf: 'suffix',
  pref: 'prefix',
  ctr: 'counter',
  unc: 'unclassified',
}

function posLabel(code: string): string {
  if (POS_LABELS[code]) return POS_LABELS[code]
  if (code.startsWith('v5')) return 'godan verb'
  if (code.startsWith('adj')) return 'adjective'
  if (code.startsWith('v')) return 'verb'
  return code
}

const MISC_LABELS: Record<string, string> = {
  uk: 'usually kana',
  abbr: 'abbreviation',
  arch: 'archaic',
  col: 'colloquial',
  dated: 'dated',
  derog: 'derogatory',
  fam: 'familiar',
  fem: 'female term',
  male: 'male term',
  form: 'formal',
  hon: 'honorific',
  hum: 'humble',
  pol: 'polite',
  id: 'idiomatic',
  joc: 'jocular',
  obs: 'obsolete',
  'on-mim': 'onomatopoeia',
  poet: 'poetic',
  proverb: 'proverb',
  rare: 'rare',
  sens: 'sensitive',
  sl: 'slang',
  vulg: 'vulgar',
  yoji: 'four-character idiom',
}

/** 10ten's `entryMatchesType`: else した → ichidan しる matches godan 知る. */
function candidateMatches(word: any, cand: CandidateWord): boolean {
  if (!cand.reasonChains.length) return true
  const pos: string[] = (word.s ?? []).flatMap((s: any) => s.pos ?? [])
  const has = (test: (p: string) => boolean) => pos.some(test)
  const t = cand.type
  return (
    (!!(t & WordType.IchidanVerb) && has((p) => p.startsWith('v1'))) ||
    (!!(t & WordType.GodanVerb) && has((p) => p.startsWith('v5') || p.startsWith('v4'))) ||
    (!!(t & WordType.IAdj) && has((p) => p.startsWith('adj-i'))) ||
    (!!(t & WordType.KuruVerb) && has((p) => p === 'vk')) ||
    (!!(t & WordType.SuruVerb) && has((p) => p.startsWith('vs-'))) ||
    (!!(t & WordType.SpecialSuruVerb) && has((p) => p === 'vs-s' || p === 'vz')) ||
    (!!(t & WordType.NounVS) && has((p) => p === 'vs'))
  )
}

/** The first chain's labels; a trailing masu stem (言われ: passive) is dropped. */
function reasonsToLabels(chains: Reason[][]): string[] {
  const chain = chains[0] ?? []
  return (chain.length > 1 && chain.at(-1) === Reason.MasuStem ? chain.slice(0, -1) : chain).map(reasonLabel)
}

function readingAccent(a: unknown): number | undefined {
  if (typeof a === 'number') return a
  if (Array.isArray(a) && a.length && typeof (a[0] as any).i === 'number') return (a[0] as any).i
  return undefined
}

function toSense(s: any): Sense {
  const sense: Sense = {
    pos: (s.pos ?? []).map(posLabel),
    glosses: (s.g ?? []).map((g: any) => g.str),
  }
  if (s.misc?.length) sense.misc = s.misc.map((m: string) => MISC_LABELS[m] ?? m)
  if (typeof s.match === 'boolean') sense.matched = s.match
  return sense
}

/** A priority tag on the matched form (書 read ふみ borrows none from 文), else on any form. */
function hasPriority(w: any): boolean {
  const forms: any[] = [...(w.k ?? []), ...(w.r ?? [])]
  const hit = forms.find((f) => f.matchRange)
  return (hit ? [hit] : forms).some((f) => Array.isArray(f.p) && f.p.length > 0)
}

const RARE_KANJI = ['rK', 'sK', 'iK', 'oK']
const hasInfo = (form: any, codes: string[]) => (form?.i ?? []).some((i: string) => codes.includes(i))

const GRAMMATICAL = ['prt', 'aux', 'aux-v', 'aux-adj', 'cop', 'conj']
/** An entry whose first (primary) matched sense has one of these is `grammar`, not vocabulary. */
const NOT_VOCAB = [...GRAMMATICAL, 'suf', 'pref', 'n-suf', 'pn', 'adj-pn', 'int', 'vs-i']
const hasPos = (senses: any[], pos: string[]) => senses.some((s) => s.pos?.some((p: string) => pos.includes(p)))
function isGrammatical(senses: any[]): boolean {
  return isFunctional(senses) && senses.every((s) => s.pos?.some((p: string) => GRAMMATICAL.includes(p)))
}
/** Every matched sense is grammatical, an expression or adj-pn (のか, んだ, ような). */
const FUNCTIONAL = [...GRAMMATICAL, 'exp', 'adj-pn']
function isFunctional(senses: any[]): boolean {
  return senses.length > 0 && senses.every((s) => s.pos?.length && s.pos.every((p: string) => FUNCTIONAL.includes(p)))
}
const matchedSenses = (w: any): any[] => (w.s ?? []).filter((s: any) => s.match !== false)

/** Shouldn't lead or stretch a match: untagged (grammar excepted), a rare spelling, or archaic. */
function isRare(w: any): boolean {
  const senses = matchedSenses(w)
  if (!hasPriority(w) && !isGrammatical(senses)) return true
  if (hasInfo((w.k ?? []).find((k: any) => k.matchRange), RARE_KANJI)) return true
  if (hasInfo((w.r ?? []).find((r: any) => r.matchRange), ['rk'])) return true
  return senses.length > 0 && senses.every((s: any) => s.misc?.some((m: string) => m === 'arch' || m === 'obs'))
}

/** `getWords` record → `DictEntry` for the tapped form. A kana hit heads with the kana if usually
 *  kana, only rare/ateji kanji (の: 乃) or only the reading is common (ぼんやり); else 下 for した. */
function toEntry(w: any, reasons: string[], rubyRec?: any): DictEntry {
  const ks: any[] = w.k ?? []
  const rs: any[] = w.r ?? []
  const ss: any[] = w.s ?? []
  const kHit = ks.find((k) => k.matchRange)
  const rHit = rs.find((r) => r.matchRange)
  const readingRec = rubyRec ?? rHit ?? rs.find((r) => r.match) ?? rs[0]
  const reading: string = readingRec?.ent ?? ''

  const matched = matchedSenses(w)
  const ukCount = matched.filter((s) => s.misc?.includes('uk')).length
  const usuallyKana = matched.length > 0 && ukCount * 2 >= matched.length

  const kanaHead =
    usuallyKana ||
    ks.every((k) => hasInfo(k, [...RARE_KANJI, 'ateji'])) ||
    (!!rHit?.p?.length && !ks.some((k) => k.p?.length))

  let headword: string
  if (kHit) headword = kHit.ent
  else if (!ks.length || (rHit && kanaHead)) headword = reading
  else headword = (ks.find((k) => k.match) ?? ks[0]).ent

  const senses = [...matched, ...ss.filter((s) => s.match === false)].map(toSense)
  // Grammar: the primary sense (or a kana set phrase: かもしれない, ようになる; one with an い-adjective
  // sense is vocabulary: しょうがない), or any auxiliary-verb sense (〜ている). A kanji set phrase
  // without a verb/adjective sense is a `phrase` (目の前).
  const allExp = matched.length > 0 && matched.every((s) => s.pos?.includes('exp'))
  const kanaPhrase = !kHit && !hasPos(matched, ['adj-i'])
  const entry: DictEntry = {
    headword,
    reading,
    kanaOnly: !ks.length || headword === reading,
    senses,
    reasons,
    grammar: hasPos(matched.slice(0, 1), kanaPhrase ? [...NOT_VOCAB, 'exp'] : NOT_VOCAB) || hasPos(matched, ['aux-v']),
  }
  if (allExp && !matched.some((s) => s.pos?.some((p: string) => /^(v|adj)/.test(p)))) entry.phrase = true
  if (!isGrammatical(matched)) entry.pitch = readingAccent(readingRec?.a)
  if (typeof w.id === 'number') entry.id = w.id
  return entry
}

/** Per-tap memoised `getWords`; a failed read is `[]`, so it can't abort the tap. */
function makeQueryCache(): (term: string) => Promise<any[]> {
  const cache = new Map<string, Promise<any[]>>()
  return (term: string): Promise<any[]> => {
    let p = cache.get(term)
    if (!p) {
      // Uncapped: jpdict-idb reads and sorts every match anyway, and a cap applied before the
      // word-type filter drops the verb a kana conjugation needs (かいた: 書く is ninth).
      p = getWords(term, { matchType: 'exact', limit: Infinity }).catch(() => [])
      cache.set(term, p)
    }
    return p
  }
}

/** Deinflections, plus a re-deinflected ichidan masu stem: 言われ → 言われる → (passive) 言う. */
function candidatesFor(normalized: string): CandidateWord[] {
  const out = deinflect(normalized)
  const seen = new Set(out.map((c) => `${c.word}:${c.type}`))
  for (const stem of [...out]) {
    const chains = stem.reasonChains
    if (!(stem.type & WordType.IchidanVerb) || chains.length !== 1 || chains[0].length !== 1) continue
    if (chains[0][0] !== Reason.MasuStem) continue
    for (const inner of deinflect(stem.word)) {
      if (!inner.reasonChains.length || seen.has(`${inner.word}:${inner.type}`)) continue
      seen.add(`${inner.word}:${inner.type}`)
      out.push({ ...inner, reasonChains: inner.reasonChains.map((c) => [...c, Reason.MasuStem]) })
    }
  }
  return out
}

/** A particle running into a loanword (は|シャツ). */
const KANA_SWITCH = /[ぁ-ゟ][ァ-ヺ]/
const HIRAGANA = /[ぁ-ゟ]/

interface TokenBounds {
  len: number
  ends: Set<number>
}

/** `glued`: kana after any word character, or kanji/katakana after kanji/katakana. */
interface MatchContext {
  glued: boolean
  ruby: RubySpan[]
}

/**
 * Longest match at the start of `window` (normalize → deinflect → JMdict; reads fired up front).
 * Past the kuromoji `token` a length must end on a token boundary, not switch hiragana→katakana
 * and have an entry that `stretches` (それにすると stays に). No length cuts a ruby group (理沙).
 * Every candidate at the winning length contributes, deduped by id (した: 下 and する).
 */
async function matchAt(
  window: string,
  queryWords: (t: string) => Promise<any[]>,
  minLen: number,
  ctx: MatchContext,
  token?: TokenBounds,
): Promise<LookupResult | null> {
  const limit = Math.min(window.length, MAX_WINDOW)
  const groups = ctx.ruby.filter((r) => r.end - r.start > 1)
  if (minLen > limit || groups.some((r) => r.start < 0 && r.end > 0)) return null
  const perLen: { len: number; candidates: CandidateWord[] }[] = []
  for (let len = limit; len >= minLen; len--) {
    const pastToken = !!token && len > token.len
    if (pastToken && !token.ends.has(len)) continue
    if (groups.some((r) => r.start < len && len < r.end)) continue
    if (KANA_SWITCH.test(pastToken ? window.slice(token.len - 1, len) : window.slice(0, len))) continue
    const [normalized] = toNormalized(window.slice(0, len))
    if (!normalized) continue
    const candidates = candidatesFor(normalized)
    perLen.push({ len, candidates })
    for (const cand of candidates) void queryWords(cand.word)
  }

  let held: LookupResult | null = null
  /** The longest conjugation past the token that didn't stretch: it wins when nothing covers
   *  the token itself (まとわりつい|て|い|た, not 的 for まと). */
  let overrun: LookupResult | null = null
  for (const { len, candidates } of perLen) {
    const pastToken = !!token && len > token.len
    const surface = window.slice(0, len)
    const kanaExtension = !!token && /^[ぁ-ゟー]*$/.test(surface.slice(token.len))
    const kanaRun = token?.len === 1 && kanaExtension && /^[ぁ-ゟ]/.test(surface)
    const ruby = ctx.ruby.filter((r) => r.start >= 0 && r.end <= len).map((r) => kanaToHiragana(r.rt))
    let ranked: Ranked[] = []
    const seen = new Set<number>()
    for (const cand of candidates) {
      const deinflected = cand.reasonChains.length > 0
      for (const w of await queryWords(cand.word)) {
        if (!candidateMatches(w, cand)) continue
        if (typeof w.id === 'number') {
          if (seen.has(w.id)) continue // the least-inflected candidate wins
          seen.add(w.id)
        }
        const stem = deinflected ? conjugatedStem(cand.type) : undefined
        const rubyRec = ruby.length
          ? (w.r ?? []).find(
              (r: any) => r.match !== false && ruby.every((rt) => kanaToHiragana(r.ent).includes(rt) || !!stem?.test(rt)),
            )
          : undefined
        const entry = toEntry(w, reasonsToLabels(cand.reasonChains), rubyRec)
        const kHit = (w.k ?? []).find((k: any) => k.matchRange)
        // As written: the main spelling (書 as しょ), or kana exactly so (た, not 他 or セル).
        const primary = kHit ? kHit === w.k[0] : deinflected ? entry.kanaOnly : entry.headword === surface
        const senses = matchedSenses(w)
        // A dialect parse is a rare reading (うっとり, not 打つ's Kansai continuous).
        const common = !isRare(w) && !isDialect(cand)
        // Attaches to the word before: grammar (ます), or a suffix as written (さん; not 法 for ほう).
        const attach = ctx.glued && (hasPos(senses, GRAMMATICAL) || (hasPos(senses, ['suf', 'n-suf']) && (!!kHit || entry.kanaOnly)))
        ranked.push({
          entry,
          readsAsRuby: !!rubyRec,
          fits: attach || !isAffix(senses),
          attach,
          common,
          exact: !deinflected && !!kHit,
          preferred: deinflected === pastToken,
          primary,
          steps: cand.reasonChains[0]?.length ?? 0,
          stretches:
            !(pastToken && greetingTail(surface.slice(token.len), senses)) &&
            canStretch(
              entry,
              senses,
              cand,
              common,
              !!kHit || entry.headword === surface,
              kanaRun,
              kanaExtension,
              !w.k?.length || senses.every((s: any) => s.misc?.includes('uk')),
              !!kHit,
            ),
        })
      }
    }
    // An imperative swallowing a final な/よ (託されるな, ような) yields to a shorter match.
    const tail = window[len - 1]
    if (pastToken && (tail === 'な' || tail === 'よ') && (len - 1 === token.len || token.ends.has(len - 1))) {
      const imperative = ranked.filter((r) => r.entry.reasons?.some((x) => x.startsWith('imperative')))
      if (imperative.length) {
        ranked = ranked.filter((r) => !imperative.includes(r))
        held ??= toResult(len, sortRanked(imperative))
      }
    }
    // Furigana is the author's reading (空 read そら is not から), unless none fits (本気 read マジ).
    if (ranked.some((r) => r.readsAsRuby)) ranked = ranked.filter((r) => r.readsAsRuby)
    if (!ranked.length) continue
    if (pastToken && !ranked.some((r) => r.stretches)) {
      const conjugated = ranked.filter((r) => r.steps)
      if (conjugated.length) overrun ??= toResult(len, sortRanked(conjugated))
      continue
    }
    const result = toResult(len, sortRanked(ranked))
    if (held && result.matchLength < held.matchLength && !ranked.some((r) => r.common)) return held
    return overrun && result.matchLength < token!.len ? overrun : result
  }
  return held ?? overrun
}

/**
 * Whether an entry may carry the match past the tapped token: a conjugation of a common word or
 * an auxiliary (書か|れ|て); a word as written into kanji/katakana (半|世紀), or into kana if
 * common, on a kanji spelling not usually kana (眉をひそめる; not 彼の), or a kana functional word
 * (よう|な; not その|こと). From a one-hiragana token: only kana verbs or 来る (し|た, not と|じん),
 * and functional words (の|か, not て|き).
 */
function canStretch(
  entry: DictEntry,
  senses: any[],
  cand: CandidateWord,
  common: boolean,
  asWritten: boolean,
  kanaRun: boolean,
  kanaExtension: boolean,
  kanaWord: boolean,
  kanjiHit: boolean,
): boolean {
  if (cand.reasonChains.length) {
    if (kanaRun) {
      if (cand.reasonChains.every((c) => c.length === 1 && c[0] === Reason.MasuStem)) return false
      if (!kanaWord && !senses.some((s) => s.pos?.includes('vk'))) return false
    }
    // ない|と is the auxiliary and a particle, not 泣いとる's Kansai stem.
    if (isDialect(cand)) return false
    if (common || senses.some((s) => s.pos?.includes('aux-v'))) return true
    // Uncommon, but as written in kanji: 纏わり|付いていた, 眉|を|顰めた.
    return kanjiHit && (!kanaExtension || !kanaWord)
  }
  if (!asWritten) return false
  if (kanaRun) return isFunctional(senses)
  if (!kanaExtension || common) return true
  return kanjiHit ? !kanaWord : isFunctional(senses) && !senses.every((s) => s.pos.every((p: string) => p === 'exp'))
}

/** A particle after the token completing a set greeting (今日|は, 今晩|は): the noun and
 *  particle, not こんにちは. Kuromoji's POS isn't kept, so the tail kana stands in for it. */
const greetingTail = (tail: string, senses: any[]): boolean =>
  /^[はがをにへもでと]$/.test(tail) && senses.every((s) => s.pos?.length && s.pos.every((p: string) => p === 'int' || p === 'exp'))

/** Furigana on a conjugated 来/為 reads its stem, not the dictionary form (来(き)た is 来る). */
const conjugatedStem = (type: number): RegExp | undefined =>
  type & WordType.KuruVerb ? /^[きこく]$/ : type & WordType.SuruVerb ? /^[しさせ]$/ : undefined

const isDialect = (cand: CandidateWord) =>
  cand.reasonChains.length > 0 && cand.reasonChains.every((c) => c.includes(Reason.HumbleOrKansaiDialect))

/** A bound morpheme, not the tapped word on its own (幾 for the いく of 〜ていく). */
const AFFIX = ['pref', 'suf', 'n-pref', 'n-suf', 'ctr']
function isAffix(senses: any[]): boolean {
  return senses.length > 0 && senses.every((s) => s.pos?.length && s.pos.every((p: string) => AFFIX.includes(p)))
}

interface Ranked {
  entry: DictEntry
  readsAsRuby: boolean
  fits: boolean
  attach: boolean
  common: boolean
  /** Undeinflected, the kanji as written: the window's own entry (手に入れる, not 手に入る). */
  exact: boolean
  preferred: boolean
  primary: boolean
  /** Deinflection steps (主張|できなくて: できる, not the potential of する). */
  steps: number
  stretches: boolean
}

/** Fits, common, an exact kanji entry, the preferred kind (surface within the token, deinflected
 *  past it: 勉強|し|た → する), main spelling, fewest steps, attaches; stable, so ties keep
 *  jpdict's order. */
function sortRanked(ranked: Ranked[]): Ranked[] {
  return ranked.sort(
    (a, b) =>
      +b.fits - +a.fits ||
      +b.common - +a.common ||
      +b.exact - +a.exact ||
      +b.preferred - +a.preferred ||
      +b.primary - +a.primary ||
      a.steps - b.steps ||
      +b.attach - +a.attach,
  )
}

function toResult(len: number, ranked: { entry: DictEntry }[]): LookupResult {
  return { matchStart: 0, matchLength: len, entries: ranked.slice(0, MAX_ENTRIES).map((r) => r.entry) }
}

/** After a failed build (offline): taps stop waiting but retry it in the background. */
let segmenterUnavailable = false

/** Build kuromoji and open this worker's IndexedDB connection; `true` once built. */
export async function warmup(): Promise<boolean> {
  void getWords('の', { matchType: 'exact', limit: 1 }).catch(() => [])
  try {
    await ensureSegmenter()
    segmenterUnavailable = false
    return true
  } catch {
    return false
  }
}

/** Wait out an in-flight kuromoji build (≤ SEGMENTER_WAIT_MS): greedy spans are often wrong. */
async function settleSegmenter(): Promise<void> {
  if (segmenterReady()) return
  if (segmenterUnavailable) {
    void ensureSegmenter().then(
      () => {
        segmenterUnavailable = false
      },
      () => {},
    )
    return
  }
  // Folded to non-rejecting before the race, so a late failure isn't unhandled.
  const build = ensureSegmenter().then(
    () => {},
    () => {
      segmenterUnavailable = true
    },
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      build,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SEGMENTER_WAIT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export interface LookupReply {
  result: LookupResult | null
  /** Kuromoji was ready when the path was chosen (cacheable), captured before the reads so a
   *  build finishing mid-lookup can't promote a greedy answer. */
  ready: boolean
}

const DIGIT = /[0-9０-９]/

/**
 * The word containing `text[tapOffset]` (`ruby`: the furigana in `text`). Matches from the
 * kuromoji token under the tap, or from an earlier token of a kanji/katakana run when the
 * compound covers the tapped token (保護|者, 私|たち, 二|十|歳); the longest wins, leftmost on a
 * tie. Else greedy leftmost-covering (決 or 心 in 決心 → 決心).
 */
export async function resolveLookup(text: string, tapOffset: number, ruby: RubySpan[] = []): Promise<LookupReply> {
  if (tapOffset < 0 || tapOffset >= text.length) return { result: null, ready: segmenterReady() }

  await settleSegmenter()
  const ready = segmenterReady()
  const token = ready ? tokenSpanAt(text, tapOffset) : null

  const queryWords = makeQueryCache()
  const probe = (s: number, minLen: number, bounds?: TokenBounds) => {
    // Never mid-number: IPADIC splits ２|３|日, and JMdict's ３日 would answer a tap in 23日.
    if (s > 0 && DIGIT.test(text[s - 1]) && DIGIT.test(text[s])) return Promise.resolve(null)
    const glued = s > 0 && (!HIRAGANA.test(text[s - 1]) || HIRAGANA.test(text[s]))
    const rebased = ruby.map((r) => ({ ...r, start: r.start - s, end: r.end - s }))
    return matchAt(text.slice(s), queryWords, minLen, { glued, ruby: rebased }, bounds).then(
      (res) => res && Object.assign(res, { matchStart: s }),
      () => null,
    )
  }

  const kanaToken = !!token && /^[ぁ-ゟ]+$/.test(text.slice(token.start, token.end))
  if (token) {
    const probes = [probe(token.start, tapOffset - token.start + 1, { len: token.end - token.start, ends: token.ends })]
    for (const [i, s] of token.before.entries()) {
      if (token.end - s > MAX_WINDOW || HIRAGANA.test(text.slice(s, token.start))) break
      const len = token.end - s
      const ends = new Set([len, ...[...token.ends].map((e) => e + token.start - s)])
      probes.push(probe(s, len, { len: (token.before[i - 1] ?? token.start) - s, ends }))
    }
    let best: LookupResult | null = null
    for (let i = probes.length - 1; i >= 0; i--) {
      const res = await probes[i]
      const e = res?.entries[0]
      // A compound is a word as written (勉強|した stays する); ending in kana, a noun (私|たち, not 今日|は).
      if (!e || (i > 0 && (e.reasons?.length || (kanaToken && !isNoun(e))))) continue
      if (!best || res!.matchLength > best.matchLength) best = res
    }
    if (best) return { result: best, ready }
  }

  // Inside a hiragana token, a span starting mid-token is noise (ぽ|かんと → カント): only the
  // token start or the tapped glyph.
  const probes: Promise<LookupResult | null>[] = []
  for (let s = Math.max(0, tapOffset - MAX_WINDOW + 1); s <= tapOffset; s++)
    if (!kanaToken || s <= token!.start || s === tapOffset) probes.push(probe(s, tapOffset - s + 1))
  for (const p of probes) {
    const res = await p
    if (res) return { result: res, ready }
  }
  return { result: null, ready }
}

const isNoun = (e: DictEntry) => e.senses.some((x) => x.matched !== false && x.pos.some((p) => p === 'noun' || p === 'pronoun'))
