import type { DictEntry } from './lookupTypes'

const KANA = /^[ぁ-ゟ゠-ヿ]+$/
const KANJI = /^[\u3400-\u9FFF\uF900-\uFAFF\u3005]$/
/** A number before or after a counter binds like a kanji numeral (2023年, 100円). */
const BINDS = /^[0-9０-９\u3400-\u9FFF\uF900-\uFAFF\u3005]$/

/** Whether a looked-up word is vocabulary worth auto-saving: kana only if longer than one
 *  character, kana-only (not ちゃ → 茶) and no entry of that reading is grammar (した → する,
 *  こと); never a single kanji glued to a kanji or digit (理 of 理沙, 年 of 2023年) or a
 *  `phrase` (目の前). */
export function autoSaveable(word: string, entries: DictEntry[], before: string, after: string): boolean {
  const e = entries[0]
  if (!e) return false
  if (KANA.test(word)) return word.length > 1 && e.kanaOnly && !entries.some((x) => x.grammar && x.reading === e.reading)
  if (KANJI.test(word) && (BINDS.test(before) || BINDS.test(after))) return false
  return !e.phrase
}
