// Dump real JMdict records into src/services/jp/lookup.golden.json (the golden lookup suite's
// dictionary). Reads `getWords(term, { matchType: 'exact' })` from the browser's jpdict-idb, so
// the profile must already hold the downloaded dictionary for that origin:
//
//   npm run dev   # then download the dictionary in that browser profile once
//   node scripts/e2e/dump-golden.mjs [--url http://localhost:5173/] [--profile NAME] 歳 年 叱る
//
// A term JMdict lacks is stored as an explicit []. Existing terms are replaced in place; new ones
// are appended. The golden suite lists the terms a case queried but the JSON lacks.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as h from './lib.mjs'

const OUT = fileURLToPath(new URL('../../src/services/jp/lookup.golden.json', import.meta.url))

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i < 0 ? fallback : args.splice(i, 2)[1]
}
const url = opt('--url', 'http://localhost:5173/')
const profile = opt('--profile', undefined)
const terms = [...new Set(args)]
if (!terms.length) {
  console.error('usage: node scripts/e2e/dump-golden.mjs [--url URL] [--profile NAME] term…')
  process.exit(1)
}

// Only the fields lookup.ts reads (keeps the JSON small: 555 KB for ~1.8k terms). Forms keep the
// record's key order and senses this order, so a re-dump of an unchanged term is byte-identical.
const KEYS = {
  word: ['id', 'k', 'r', 's'],
  // ent: the spelling; p: priority tags (common / priorityScore); i: kanji info (rK, sK, iK, oK,
  // ateji); match: matches the query; matchRange: the queried form itself.
  k: ['ent', 'p', 'i', 'match', 'matchRange'],
  // As k, plus a: pitch accent (a number, or [{ i }]); i holds rk (a rare kana reading).
  r: ['ent', 'p', 'i', 'a', 'match', 'matchRange'],
  // pos: part of speech; misc: uk, arch, obs…; match: applies to the matched form; g: glosses.
  s: ['pos', 'misc', 'match', 'g'],
}
const pick = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([key]) => keys.includes(key)))
const pickInOrder = (obj, keys) => Object.fromEntries(keys.filter((key) => key in obj).map((key) => [key, obj[key]]))
const trimAccent = (a) => (Array.isArray(a) ? a.map(({ i }) => ({ i })) : a)
const trim = (w) => ({
  ...pickInOrder(w, KEYS.word),
  k: (w.k ?? []).map((k) => pick(k, KEYS.k)),
  r: (w.r ?? []).map((r) => {
    const out = pick(r, KEYS.r)
    if ('a' in out) out.a = trimAccent(out.a)
    return out
  }),
  s: (w.s ?? []).map((s) => pickInOrder({ ...s, g: (s.g ?? []).map(({ str }) => ({ str })) }, KEYS.s)),
})

const { browser, page } = await h.launch('desktop', url, { profile })
try {
  const raw = await page.evaluate(async (terms) => {
    // Vite dev resolves the bare package for a dynamic import from the page.
    const { getWords } = await import('/@id/@birchill/jpdict-idb')
    if (!(await getWords('の', { matchType: 'exact', limit: 1 })).length) throw new Error('no dictionary in this profile')
    const out = {}
    for (const t of terms) out[t] = await getWords(t, { matchType: 'exact', limit: Infinity })
    return out
  }, terms)

  const golden = JSON.parse(fs.readFileSync(OUT, 'utf8'))
  for (const t of terms) {
    golden[t] = raw[t].map(trim)
    console.log(`${t}: ${golden[t].length} record(s)`)
  }
  fs.writeFileSync(OUT, JSON.stringify(golden))
} finally {
  await browser.close()
}
