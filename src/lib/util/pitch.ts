const SMALL = /[ゃゅょぁぃぅぇぉゎャュョァィゥェォヮヵヶ]/

/** A reading split into morae (しゃ is one; っ and ー are their own). */
export function morae(reading: string): string[] {
  const out: string[] = []
  for (const ch of reading) {
    if (SMALL.test(ch) && out.length) out[out.length - 1] += ch
    else out.push(ch)
  }
  return out
}

/** Tokyo pitch pattern for downstep `n`: 0 flat, 1 first mora, last mora odaka, else nakadaka. */
export function pitchKind(reading: string, n: number): '平板' | '頭高' | '中高' | '尾高' {
  if (n === 0) return '平板'
  if (n === 1) return '頭高'
  return n >= morae(reading).length ? '尾高' : '中高'
}

export function pitchLabel(accent: number): string {
  return accent === 0 ? 'pitch: flat (heiban)' : `pitch: drop after mora ${accent}`
}
