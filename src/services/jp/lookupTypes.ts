/** Dependency-free, so the main thread can import them without the worker-only engine. */

export interface Sense {
  pos: string[]
  glosses: string[]
  misc?: string[]
  matched?: boolean
}

export interface DictEntry {
  id?: number
  headword: string
  reading: string
  /** Downstep mora of `reading`; omitted when every matched sense is a particle, auxiliary, copula or conjunction. */
  pitch?: number
  kanaOnly: boolean
  senses: Sense[]
  /** Deinflection reasons, outermost first (["past"] for した → する). */
  reasons?: string[]
  /** A function word (particle, auxiliary, affix, pronoun, interjection…), not vocabulary. */
  grammar: boolean
  /** A set phrase with no verb/adjective sense (目の前), not vocabulary either. */
  phrase?: boolean
}

export interface LookupResult {
  matchStart: number
  matchLength: number
  entries: DictEntry[]
}

/** 'unavailable': the engine couldn't answer (no worker, it died, timed out or threw). */
export type LookupOutcome = { kind: 'hit'; result: LookupResult } | { kind: 'miss' } | { kind: 'unavailable' }

/** Furigana: `text[start, end)` is read `rt`. */
export interface RubySpan {
  start: number
  end: number
  rt: string
}
