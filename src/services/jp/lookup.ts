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
  if (r === COLLOQUIAL) return 'colloquial'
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
  'adj-pn': 'pre-noun adjectival',
  v1: 'ichidan verb',
  'v1-s': 'ichidan verb',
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

/** A JMdict POS code as card text; unlisted verb/adjective subtypes fall back by prefix. */
export function posLabel(code: string): string {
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

/** 問う/請う (v5u-s) conjugate 問うた, never 問った (とった is 取る). */
const isUSpecial = (w: any) => (w.s ?? []).every((s: any) => s.pos?.includes('v5u-s'))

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

/** The matched form's best priority tag, on 10ten's weights (行く i1 > 要る nf27). Only the best:
 *  summing the rest would rank 暮れる (i1 n1 nf12) over the usually-kana くれる (i1). */
const PRIORITY: Record<string, number> = { i1: 50, i2: 20, n1: 40, n2: 20, s1: 32, s2: 20, g1: 30, g2: 15 }
function priorityScore(w: any): number {
  const hit = [...(w.k ?? []), ...(w.r ?? [])].find((f: any) => f.matchRange)
  return Math.max(0, ...((hit?.p ?? []) as string[]).map((p) => PRIORITY[p] ?? (/^nf\d\d$/.test(p) ? 48 - +p.slice(2) / 2 : 0)))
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
const isParticle = (senses: any[]) => senses.every((s) => s.pos?.includes('prt'))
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

/** A reason 10ten's deinflector lacks (outside its enum): a colloquial contraction, last in a chain. */
const COLLOQUIAL = -1 as Reason

/** Verb irrealis stems: a godan あ-row kana, an ichidan い/え-row kana or kanji, こ (来ない). */
const IRREALIS = '[\\p{sc=Han}あかがさざただなはばぱまやらわいきぎしじちにひびぴみりえけげせぜてでねへべぺめれこ]'
/** Colloquial endings 10ten doesn't deinflect, as [ending after its stem, standard form, the reason
 *  a reading must carry]. Only after a stem in the same string (never a bare なきゃ, ちゃ or ねえ), and
 *  only a deinflection through `need` is kept, so いいねえ (no verb いいる) stays いい + ねえ. */
const COLLOQUIAL_ENDINGS: [RegExp, string, Reason][] = [
  [new RegExp(`(${IRREALIS})(?:なきゃ|なくちゃ|なけりゃ|ねば)$`, 'u'), '$1なければ', Reason.Negative],
  [new RegExp(`(${IRREALIS})ね[えぇ]$`, 'u'), '$1ない', Reason.Negative],
  [/(.)んない$/u, '$1らない', Reason.Negative], // わかんない
  // 〜ては / 〜では: the te-form; じゃ only after a voiced te-stem (読ん, 泳い), so 本じゃ stays the copula.
  [/([^ん])ちゃ$/u, '$1て', Reason.Te],
  [/([んい])じゃ$/u, '$1で', Reason.Te],
]

/** Deinflections, plus a re-deinflected ichidan masu stem: 言われ → 言われる → (passive) 言う, and a
 *  colloquial contraction rewritten: 行かなきゃ → 行かなければ → 行く. */
function candidatesFor(normalized: string): CandidateWord[] {
  const out = deinflect(normalized)
  const seen = new Set(out.map((c) => `${c.word}:${c.type}`))
  const add = (words: CandidateWord[], extra: Reason, need?: Reason) => {
    for (const w of words) {
      if (!w.reasonChains.length || seen.has(`${w.word}:${w.type}`)) continue
      const chains = need === undefined ? w.reasonChains : w.reasonChains.filter((c) => c.includes(need))
      if (!chains.length) continue
      seen.add(`${w.word}:${w.type}`)
      out.push({ ...w, reasonChains: chains.map((c) => [...c, extra]) })
    }
  }
  for (const stem of [...out]) {
    const chains = stem.reasonChains
    if (!(stem.type & WordType.IchidanVerb) || chains.length !== 1 || chains[0].length !== 1) continue
    if (chains[0][0] === Reason.MasuStem) add(deinflect(stem.word), Reason.MasuStem)
  }
  const rule = COLLOQUIAL_ENDINGS.find(([re]) => re.test(normalized))
  if (rule) add(deinflect(normalized.replace(rule[0], rule[1])), COLLOQUIAL, rule[2])
  return out
}

/** A particle running into a loanword (は|シャツ). */
const KANA_SWITCH = /[ぁ-ゟ][ァ-ヺ]/
const HIRAGANA = /[ぁ-ゟ]/

interface TokenBounds {
  len: number
  ends: Set<number>
}

/** `glued`: kana after any word character, or kanji/katakana after kanji/katakana; `prev`: the
 *  character before the window; `afterParticle`: the token before is a particle. */
interface MatchContext {
  glued: boolean
  prev: string
  afterParticle: boolean
  ruby: RubySpan[]
}

/** A one-kana tapped token, or the last token a stretch covers, that is a particle or copula /
 *  auxiliary form (こと|に, から|だ, ほう|が). Kuromoji's POS isn't kept, so the kana stand in. */
const PARTICLE = /^(?:[はがをにへもでとのやかよねなぞさわだたん]|から|まで|より|だけ|しか|など|ので|のに|けど|です|だっ|でし)$/
/** Small kana never start a word: a token beginning with one is a kuromoji unknown-word
 *  fragment (けっき|ょくわたし…). っ starts real particles (って, っけ); ー after kana is a long
 *  vowel (どうも|ー). */
const FRAGMENT_START = /^[ぁぃぅぇぉゃゅょゎゕゖ]/
const NUMERAL = /[〇一二三四五六七八九十百千万億]/
const DIGIT = /[0-9０-９]/
const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff
const SMALL_KANA = 'ぁぃぅぇぉっゃゅょゎゕゖ'
/** Old-style ruby has no small kana (ちよつと for ちょっと). */
const foldSmallKana = (s: string) => s.replace(/[ぁぃぅぇぉっゃゅょゎゕゖ]/g, (c) => 'あいうえおつやゆよわかけ'[SMALL_KANA.indexOf(c)])
const readingKey = (s: string) => foldSmallKana(kanaToHiragana(s))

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
    if (isHighSurrogate(window.charCodeAt(len - 1))) continue // never half of 𠮟
    if (groups.some((r) => r.start < len && len < r.end)) continue
    if (KANA_SWITCH.test(pastToken ? window.slice(token.len - 1, len) : window.slice(0, len))) continue
    const [normalized] = toNormalized(window.slice(0, len))
    if (!normalized) continue
    // 〜になる is respectful only as お/ご〜になる (お読みになる; ためになった is ためになる).
    const honorific = /^[おご御]$/.test(ctx.prev) || !/にな/.test(normalized)
    const candidates = candidatesFor(normalized).filter(
      (c) => honorific || !c.reasonChains.length || !c.reasonChains.every((ch) => ch.includes(Reason.Respectful)),
    )
    // The window's own お/ご makes it respectful (お|読み|に|なっ|た tapped on お → 読む, not 尾):
    // a verb's お〜になる only (お世話になった is not 世話 + する + respectful).
    if (/^[おご御].*にな/.test(normalized))
      for (const c of candidatesFor(normalized.slice(1))) {
        const chains = c.reasonChains.filter((ch) => ch[0] === Reason.Respectful)
        if (chains.length) candidates.push({ ...c, reasonChains: chains })
      }
    perLen.push({ len, candidates })
    for (const cand of candidates) void queryWords(cand.word)
  }

  // IPADIC is EUC-JP, so an astral kanji (𠮟) is always an unknown word kuromoji never joins to its
  // okurigana (𠮟|られ|た, where 叱られた is one token): its kanji entries may run past it.
  const unknownKanji = token?.len === 2 && /^\p{sc=Han}$/u.test(window.slice(0, 2))
  // The tapped token's own entries (kana only: they gate stretching it into kana).
  const tokenWords = token && /^[ぁ-ゟ]+$/.test(window.slice(0, token.len)) ? await queryWords(window.slice(0, token.len)) : []
  let held: LookupResult | null = null
  /** The longest conjugation past the token that didn't stretch: it wins when nothing covers
   *  the token itself (まとわりつい|て|い|た, not 的 for まと). */
  let overrun: LookupResult | null = null
  for (const { len, candidates } of perLen) {
    const pastToken = !!token && len > token.len
    const surface = window.slice(0, len)
    const kanaExtension = !!token && /^[ぁ-ゟー]*$/.test(surface.slice(token.len))
    const kanaRun = token?.len === 1 && kanaExtension && /^[ぁ-ゟ]/.test(surface)
    const particleToken = kanaRun && tokenWords.some((w) => hasPos(matchedSenses(w), ['prt']))
    const lastEnd = pastToken ? Math.max(token.len, ...[...token.ends].filter((e) => e < len)) : 0
    const span: SpanFacts = {
      unknownKanji,
      kanaRun,
      kanaExtension,
      // From a one-kana token: a particle (の|か, not だ|の), or the お/ご prefix.
      particleToken,
      prefix: kanaRun && /^[おご]$/.test(surface[0]),
      // A particle as a verb stem only before た/て (に|た → 煮る, not に|ない or に|そう).
      stemTail: kanaRun && (!particleToken || /^[たて]/.test(surface.slice(1))),
      // All hiragana, from a non-grammatical token to one that isn't a particle/copula (きょう|だい;
      // not こと|に, ない|せい).
      kanaSpelling:
        pastToken &&
        /^[ぁ-ゟ]+$/.test(surface) &&
        !PARTICLE.test(surface.slice(lastEnd)) &&
        !tokenWords.some((w) => hasPos(matchedSenses(w), GRAMMATICAL)),
    }
    const ruby = ctx.ruby.filter((r) => r.start >= 0 && r.end <= len).map((r) => readingKey(r.rt))
    let ranked: Ranked[] = []
    const seen = new Set<number>()
    for (const cand of candidates) {
      const deinflected = cand.reasonChains.length > 0
      for (const w of await queryWords(cand.word)) {
        if (!candidateMatches(w, cand) || (deinflected && surface.includes('っ') && isUSpecial(w))) continue
        if (typeof w.id === 'number') {
          if (seen.has(w.id)) continue // the least-inflected candidate wins
          seen.add(w.id)
        }
        const stem = deinflected ? conjugatedStem(cand.type) : undefined
        const rubyRec = ruby.length
          ? (w.r ?? []).find(
              (r: any) => r.match !== false && ruby.every((rt) => readingKey(r.ent).includes(rt) || !!stem?.test(rt)),
            )
          : undefined
        const entry = toEntry(w, reasonsToLabels(cand.reasonChains), rubyRec)
        const kHit = (w.k ?? []).find((k: any) => k.matchRange)
        // As written: the main spelling (書 as しょ), or kana exactly so (た, not 他 or セル). A kana
        // conjugation ranks by its reading's priority instead (でた → 出る, not the colloquial でる).
        const kanaConjugation = !kHit && deinflected
        const primary = kHit ? kHit === w.k[0] : kanaConjugation || entry.headword === surface
        const senses = matchedSenses(w)
        // A dialect parse is a rare reading (うっとり, not 打つ's Kansai continuous).
        const common = !isRare(w) && !isDialect(cand)
        // Attaches to the word before: grammar (ます), a suffix as written (さん; not 法 for ほう), or
        // a counter to a number (三十|歳, ２５|歳 read さい).
        const affix = NUMERAL.test(ctx.prev) || DIGIT.test(ctx.prev) ? ['suf', 'n-suf', 'ctr'] : ['suf', 'n-suf']
        const attach = ctx.glued && (hasPos(senses, GRAMMATICAL) || (hasPos(senses, affix) && (!!kHit || entry.kanaOnly)))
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
          // Grammar attached to a word (見|たかっ|た → たい, 読ん|で|た → でる) leads; after a particle
          // (外に|で|た → 出る) it doesn't. On a tie usually kana wins (くれて → くれる, not 暮れる).
          score: kanaConjugation ? (attach && !ctx.afterParticle ? 100 : 0) + priorityScore(w) + (entry.kanaOnly ? 0.1 : 0) : 0,
          stretches:
            !pastToken ||
            (!greetingTail(surface.slice(token.len), senses) &&
              canStretch(
                entry,
                senses,
                cand,
                common,
                hasPriority(w),
                !!kHit || entry.headword === surface,
                !w.k?.length || senses.every((s: any) => s.misc?.includes('uk')),
                !!kHit,
                span,
              )),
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

interface SpanFacts {
  /** The tapped token is one astral kanji (𠮟): kuromoji's segmentation says nothing past it. */
  unknownKanji: boolean
  /** The tapped token is one hiragana and the rest of the span is hiragana. */
  kanaRun: boolean
  kanaExtension: boolean
  particleToken: boolean
  /** The tapped token is お/ご. */
  prefix: boolean
  stemTail: boolean
  kanaSpelling: boolean
}

/**
 * Whether an entry may carry the match past the tapped token: a conjugation of a common word or
 * an auxiliary (書か|れ|て); a word as written into kanji/katakana (半|世紀), or into kana if
 * common, on a kanji spelling not usually kana (眉をひそめる; not 彼の), or a kana functional word
 * (よう|な; not その|こと); a priority-tagged reading spelled in kana up to a non-particle token
 * (きょう|だい → 兄弟; not から|だ → 体). From a one-hiragana token: only kana verbs, 来る or a
 * common ichidan verb on that one-kana stem (し|た, み|た → 見る; not と|じん), common functional
 * words from a particle (の|か; not て|き, だ|の, た|の), and お/ご + a tagged reading (お|とうと).
 * From an astral kanji: any kanji spelling (𠮟|られ|た → 𠮟る, an untagged usually-kana spelling).
 */
function canStretch(
  entry: DictEntry,
  senses: any[],
  cand: CandidateWord,
  common: boolean,
  tagged: boolean,
  asWritten: boolean,
  kanaWord: boolean,
  kanjiHit: boolean,
  { unknownKanji, kanaRun, kanaExtension, particleToken, prefix, stemTail, kanaSpelling }: SpanFacts,
): boolean {
  if (unknownKanji && kanjiHit && !isDialect(cand)) return true
  if (cand.reasonChains.length) {
    if (kanaRun) {
      if (cand.reasonChains.every((c) => c.length === 1 && c[0] === Reason.MasuStem)) return false
      const oneKanaStem = stemTail && tagged && !!(cand.type & WordType.IchidanVerb) && cand.word.length === 2
      if (!kanaWord && !oneKanaStem && !senses.some((s) => s.pos?.includes('vk'))) return false
    }
    // ない|と is the auxiliary and a particle, not 泣いとる's Kansai stem.
    if (isDialect(cand)) return false
    if (common || senses.some((s) => s.pos?.includes('aux-v'))) return true
    // Uncommon, but as written in kanji (纏わり|付いていた, 眉|を|顰めた) or a set phrase usually
    // in kana (ため|に|なっ|た → ためになる).
    return kanjiHit ? !kanaExtension || !kanaWord : hasPos(senses, ['exp'])
  }
  if (kanaRun)
    return (
      (asWritten && common && isFunctional(senses) && (particleToken || !isParticle(senses))) ||
      (prefix && kanaSpelling && tagged && !hasPos(senses, ['exp']))
    )
  if (!asWritten) return kanaSpelling && tagged && !hasPos(senses, ['exp'])
  if (!kanaExtension || common) return true
  if (kanjiHit) return !kanaWord
  // A kana functional word (not a bare expression), or a set phrase usually in kana ending in a
  // verb (ため|に|なる → ためになる, as its conjugations do).
  return (
    (isFunctional(senses) && !senses.every((s) => s.pos.every((p: string) => p === 'exp'))) ||
    (kanaWord && hasPos(senses, ['exp']) && senses.some((s) => s.pos?.some((p: string) => /^v/.test(p))))
  )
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
  /** A kana conjugation's reading `priorityScore` (いった → 言う, 行く before 要る), else 0. */
  score: number
  /** Past the token: may carry the match there (した → する before 下). */
  stretches: boolean
}

/** Fits, common, an exact kanji entry, stretches past the token (お|かん: 悪寒, not 置く), the
 *  preferred kind (surface within the token, deinflected past it: 勉強|し|た → する), main spelling, fewest steps, priority score, attaches;
 *  stable, so ties keep jpdict's order. */
function sortRanked(ranked: Ranked[]): Ranked[] {
  return ranked.sort(
    (a, b) =>
      +b.fits - +a.fits ||
      +b.common - +a.common ||
      +b.exact - +a.exact ||
      +b.stretches - +a.stretches ||
      +b.preferred - +a.preferred ||
      +b.primary - +a.primary ||
      a.steps - b.steps ||
      b.score - a.score ||
      +b.attach - +a.attach,
  )
}

/** Results whose first entry is common: the greedy fallback prefers them. */
const commonResults = new WeakSet<LookupResult>()

function toResult(len: number, ranked: Ranked[]): LookupResult {
  const result = { matchStart: 0, matchLength: len, entries: ranked.slice(0, MAX_ENTRIES).map((r) => r.entry) }
  if (ranked[0]?.common) commonResults.add(result)
  return result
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
  let token = ready ? tokenSpanAt(text, tapOffset) : null
  const kana = (t: string) => /^[ぁ-ゟ]+$/.test(t)
  // A hiragana token that is or precedes an unknown-word fragment (けっき|ょくわたしがとった) is noise.
  const fragment =
    !!token &&
    kana(text.slice(token.start, token.end)) &&
    (FRAGMENT_START.test(text[token.start]) || FRAGMENT_START.test(text[token.end] ?? ''))
  if (fragment) token = null

  const queryWords = makeQueryCache()
  const probe = (s: number, minLen: number, bounds?: TokenBounds, prevToken = '') => {
    // Never mid-number: IPADIC splits ２|３|日, and JMdict's ３日 would answer a tap in 23日.
    if (s > 0 && DIGIT.test(text[s - 1]) && DIGIT.test(text[s])) return Promise.resolve(null)
    if (s > 0 && isHighSurrogate(text.charCodeAt(s - 1))) return Promise.resolve(null) // nor mid-glyph
    const glued = s > 0 && (!HIRAGANA.test(text[s - 1]) || HIRAGANA.test(text[s]))
    const rebased = ruby.map((r) => ({ ...r, start: r.start - s, end: r.end - s }))
    const ctx = { glued, prev: text[s - 1] ?? '', afterParticle: PARTICLE.test(prevToken), ruby: rebased }
    return matchAt(text.slice(s), queryWords, minLen, ctx, bounds).then(
      (res) => res && Object.assign(res, { matchStart: s }),
      () => null,
    )
  }
  // No compound starts right after a kanji numeral (三|十|歳 is 歳, not 十歳).
  const afterNumeral = (s: number) => s > 0 && NUMERAL.test(text[s - 1]) && /\p{sc=Han}/u.test(text[s])

  const kanaToken = !!token && kana(text.slice(token.start, token.end))
  if (token) {
    const { start, end } = token
    const ends = new Set([...token.ends].filter((e) => !FRAGMENT_START.test(text[start + e] ?? '')))
    const probes = [probe(start, tapOffset - start + 1, { len: end - start, ends }, text.slice(token.before[0] ?? start, start))]
    // Back through kanji/katakana, and one step onto an お/ご prefix token (お|兄ちゃん); from a
    // hiragana non-particle token also through hiragana up to a particle (ひとり|ぼっ|ち).
    const throughKana = kanaToken && !PARTICLE.test(text.slice(start, end))
    for (const [i, s] of token.before.entries()) {
      const next = token.before[i - 1] ?? start
      const between = text.slice(s, start)
      const prefix = i === 0 && /^[おご]$/.test(between)
      if (end - s > MAX_WINDOW || (HIRAGANA.test(between) && !prefix && !(throughKana && kana(between) && !PARTICLE.test(text.slice(s, next))))) break
      if (afterNumeral(s)) continue
      const len = end - s
      probes.push(probe(s, len, { len: next - s, ends: new Set([len, ...[...ends].map((e) => e + start - s)]) }))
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
    if (s === tapOffset || ((!kanaToken || s <= token!.start) && !afterNumeral(s))) probes.push(probe(s, tapOffset - s + 1))
  // The leftmost match; amid a fragment, the leftmost leading with a common entry (…わたし: 私, not
  // 曲窪 for きょくわ).
  let first: LookupResult | null = null
  for (const p of probes) {
    const res = await p
    if (res && (!fragment || commonResults.has(res))) return { result: res, ready }
    first ??= res
  }
  return { result: first, ready }
}

const isNoun = (e: DictEntry) => e.senses.some((x) => x.matched !== false && x.pos.some((p) => p === 'noun' || p === 'pronoun'))
