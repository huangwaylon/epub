import * as kuromoji from '@sglkc/kuromoji'
import { IPADIC_DIR } from './ipadic'

/** Word boundaries from kuromoji's Viterbi path, never `tokenize()`: `tid_pos` isn't shipped. */

interface LatticeNode {
  /** 1-based start within the sentence, in code points (an astral 𠮟 is one). */
  start_pos: number
  surface_form: string
}

export interface LatticeTokenizer {
  getLattice(sentence: string): unknown
  viterbi_searcher: { search(lattice: unknown): LatticeNode[] }
}

export interface TokenSpan {
  start: number
  end: number
}

/** The tapped token; `ends` of the tokens after it, rebased to its start. */
export interface TappedToken extends TokenSpan {
  ends: Set<number>
  /** Starts of the tokens before it, nearest first. */
  before: number[]
}

let tokenizer: LatticeTokenizer | null = null
let buildPromise: Promise<LatticeTokenizer> | null = null

/** Build the tokenizer once (idempotent). A failed build is cleared so a later call retries. */
export function ensureSegmenter(): Promise<LatticeTokenizer> {
  if (!buildPromise) {
    buildPromise = new Promise<LatticeTokenizer>((resolve, reject) => {
      kuromoji.builder({ dicPath: IPADIC_DIR }).build((err, tok) => {
        if (err || !tok) reject(err ?? new Error('kuromoji build failed'))
        else resolve(tok as unknown as LatticeTokenizer)
      })
    }).then(
      (tok) => {
        tokenizer = tok
        return tok
      },
      (err) => {
        buildPromise = null
        throw err
      },
    )
  }
  return buildPromise
}

export function segmenterReady(): boolean {
  return tokenizer !== null
}

const PUNCTUATION = /、|。/

/** The same boundaries as `tokenize()` (segment.golden.test.ts), split after each 、/。, but
 *  offset by each sentence's real position. */
export function tokenSpans(tok: LatticeTokenizer, text: string): TokenSpan[] {
  const spans: TokenSpan[] = []
  let offset = 0
  let tail = text
  while (tail) {
    const cut = tail.search(PUNCTUATION)
    const sentence = cut < 0 ? tail : tail.slice(0, cut + 1)
    tail = cut < 0 ? '' : tail.slice(cut + 1)
    const path = tok.viterbi_searcher.search(tok.getLattice(sentence))
    // Code-point index → UTF-16 offset (they differ after an astral character). Kuromoji itself
    // truncates consecutive unknown astral characters (𠮟𠮟られた → '𠮟𠮟'@1, 'た'@5), leaving a gap
    // whose taps fall back to greedy; rare, and stock tokenize() does the same.
    const units = [0]
    for (const ch of sentence) units.push(units[units.length - 1] + ch.length)
    for (const node of path) {
      const start = offset + units[node.start_pos - 1]
      spans.push({ start, end: start + node.surface_form.length })
    }
    offset += sentence.length
  }
  return spans
}

export function spanAt(spans: TokenSpan[], tapOffset: number): TappedToken | null {
  const i = spans.findIndex((s) => tapOffset >= s.start && tapOffset < s.end)
  if (i < 0) return null
  const { start, end } = spans[i]
  return {
    start,
    end,
    ends: new Set(spans.slice(i + 1).map((s) => s.end - start)),
    before: spans.slice(0, i).map((s) => s.start).reverse(),
  }
}

/** The token containing `tapOffset`, or `null` (not built, segmentation threw, no cover). */
export function tokenSpanAt(text: string, tapOffset: number): TappedToken | null {
  if (!tokenizer) return null
  try {
    return spanAt(tokenSpans(tokenizer, text), tapOffset)
  } catch {
    return null
  }
}
