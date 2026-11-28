import { describe, it, expect } from 'vitest'
import { morae, pitchKind, pitchLabel } from './pitch'

describe('morae', () => {
  it('folds small kana into the previous mora; っ, ん and ー stand alone', () => {
    expect(morae('しゃしん')).toEqual(['しゃ', 'し', 'ん'])
    expect(morae('コーヒー')).toEqual(['コ', 'ー', 'ヒ', 'ー'])
    expect(morae('きって')).toEqual(['き', 'っ', 'て'])
    expect(morae('ヴァイオリン')).toEqual(['ヴァ', 'イ', 'オ', 'リ', 'ン'])
  })
})

describe('pitchKind', () => {
  it('names the four Tokyo patterns', () => {
    expect(pitchKind('しゃしん', 0)).toBe('平板')
    expect(pitchKind('ねこ', 1)).toBe('頭高')
    expect(pitchKind('コーヒー', 3)).toBe('中高')
    expect(pitchKind('はな', 2)).toBe('尾高')
  })

  it('counts morae, not characters (しゃしん has 3)', () => {
    expect(pitchKind('しゃしん', 2)).toBe('中高')
    expect(pitchKind('しゃしん', 3)).toBe('尾高')
  })
})

describe('pitchLabel', () => {
  it('reads the downstep for screen readers', () => {
    expect(pitchLabel(0)).toBe('pitch: flat (heiban)')
    expect(pitchLabel(3)).toBe('pitch: drop after mora 3')
  })
})
