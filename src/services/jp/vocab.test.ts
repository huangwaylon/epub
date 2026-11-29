import { describe, it, expect } from 'vitest'
import { autoSaveable } from './vocab'
import type { DictEntry } from './lookupTypes'

/** An entry as the worker builds it: `kana` = kanaOnly; flags as computed in toEntry. */
const e = (headword: string, o: { kana?: boolean; grammar?: boolean; phrase?: boolean; reading?: string } = {}): DictEntry => ({
  headword,
  reading: o.reading ?? headword,
  kanaOnly: !!o.kana,
  senses: [],
  grammar: !!o.grammar,
  ...(o.phrase && { phrase: true }),
})
const kana = (h: string, grammar = false) => e(h, { kana: true, grammar })

// [word, entries, before, after, saves]
const TABLE: [string, DictEntry[], string, string, boolean][] = [
  ['理', [e('理')], '', '沙', false], // a name split by kuromoji (理|沙)
  ['沙', [e('沙')], '理', 'は', false],
  ['私', [e('私', { grammar: true })], '', 'は', true], // pronoun: grammar only gates kana
  ['した', [e('する', { kana: true, grammar: true }), e('下', { reading: 'した' })], '強', 'の', false], // vs-i
  ['んだ', [kana('んだ', true)], 'る', 'よ', false],
  ['たい', [kana('たい', true), e('鯛')], 'べ', '', false], // aux-adj たい among the readings
  ['たい', [e('鯛'), kana('たい', true)], 'の', 'を', false], // kana surface on a kanji entry
  ['眉をひそめる', [e('眉をひそめる')], '', '', true], // exp + v1
  ['猫の目', [e('猫の目', { phrase: true })], '', 'は', false], // exp + n only
  ['猫', [e('猫')], '', 'が', true],
  ['猫', [e('猫')], '黒', 'が', false], // single kanji glued to a kanji
  ['年', [e('年')], '3', 'に', false], // a counter on a number (2023年), as after 三
  ['年', [e('年')], '３', 'に', false],
  ['円', [e('円')], '0', 'の', false],
  ['決心', [e('決心')], 'を', 'し', true],
  ['その', [kana('その', true)], '', '本', false], // adj-pn
  ['この', [kana('この', true)], '', '本', false],
  ['はい', [kana('はい', true), e('灰')], '', '', false], // int
  ['ええ', [kana('ええ', true)], '', '', false],
  ['的', [e('的', { grammar: true })], '実', 'な', false], // 現実的
  ['ゆっくり', [kana('ゆっくり')], '', 'と', true],
  ['ちょっと', [kana('ちょっと'), kana('ちょる', true)], '', '待', true], // adverb first; ちょる is another reading
  ['こと', [kana('こと'), kana('こと', true)], 'た', 'が', false], // the particle こと shares the reading
  ['を', [kana('を', true)], '本', '読', false],
  ['ね', [kana('ね', true)], 'だ', '', false], // single kana
  ['ア', [kana('ア')], '', '', false],
  ['ちゃ', [e('茶', { reading: 'ちゃ' })], 'ち', 'ん', false], // kanji word matched from kana
  ['いた', [kana('いる', true), e('板')], 'て', '', false], // aux-v 〜ている
  ['たち', [kana('たち', true)], '私', 'は', false], // suffix
  ['ココア', [kana('ココア')], '', 'を', true],
  ['ぼんやり', [kana('ぼんやり')], '', 'と', true],
  ['食べた', [e('食べる')], '', '', true],
  ['美しかった', [e('美しい')], '', '', true],
  ['目の前', [e('目の前', { phrase: true })], '', 'に', false],
  ['気の毒', [e('気の毒')], '', 'だ', true],
  ['何', [e('何', { grammar: true })], '', 'か', true],
  ['度', [e('度')], '何', 'も', false], // a lookback miss leaves the bare kanji unsaved
  ['日', [e('日')], '', 'の', true],
  ['テーブル席', [e('テーブル席')], '', 'が', true],
  ['猫', [], '', '', false], // no entries
]

describe('autoSaveable', () => {
  it.each(TABLE)('%s %#', (word, entries, before, after, saves) => {
    expect(autoSaveable(word, entries, before, after)).toBe(saves)
  })
})
