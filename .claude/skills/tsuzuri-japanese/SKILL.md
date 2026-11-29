---
name: tsuzuri-japanese
description: >-
  Use when working on Tsuzuri's Japanese language features — anything under
  src/services/jp/* (dictionary download, deinflection, lookup, word extraction)
  or the dictionary card. Triggers: tap-to-define behavior, wrong/missing
  dictionary results, deinflection of conjugated verbs/adjectives, ruby/furigana
  handling in lookups, which looked-up words get auto-saved, pitch accent or
  part-of-speech display, downloading/updating the JMdict data, or adding
  kanji/name lookups. Also for "lookup returns the wrong word", "furigana leaks
  into the search", "grammar words get highlighted", or "dictionary won't download".
---

# Working on Tsuzuri's Japanese pipeline

Read [`docs/japanese.md`](../../../docs/japanese.md) first (the reference); this is the procedure.

## 1. Locate the stage
| Symptom | Stage | File |
| --- | --- | --- |
| Wrong character / dead tap / furigana or English looked up | glyph resolution, run gathering | `extract.ts` (main thread) |
| Right character, wrong word span | token path, compound lookback, greedy fallback, `canStretch` | `lookup.ts` `resolveLookup` / `matchAt`, `segment.ts` |
| Right span, wrong entry order / headword / reading | `sortRanked`, ruby filter, `candidateMatches`, `toEntry` | `lookup.ts` |
| Conjugation not recognised | `candidatesFor` (deinflect itself is vendored GPL: don't edit) | `lookup.ts`, `deinflect.ts` |
| Wrong words auto-saved / not saved, duplicates | `autoSaveable`, `grammar`/`phrase`, `#markMatch`, `savedRecord` | `vocab.ts`, `lookup.ts` `toEntry`, `defineCard.svelte.ts`, `stores/annotations.svelte.ts` |
| Stale / slow answers, worker dies | worker lifecycle, `RESULT_CACHE` | `lookupClient.ts`, `lookup.worker.ts` |
| Download / offline / "Preparing…" stuck | `downloadAndCacheDictionary`, `cacheIpadic`, `dict.ready` | `dictdb.ts`, `stores/dict.svelte.ts`, `DictProgress.svelte` |
| Card content / states / pitch chip / action strip | `LookupOutcome` states, Translation + save | `src/lib/reader/DictionaryPopup.svelte`, `defineCard.svelte.ts`, `src/lib/util/pitch.ts` |
| Tap routing, card placement, tint/highlight paint | reader | the **tsuzuri-reader** skill |

## 2. Invariants to preserve
- The caret APIs are only a **seed**; resolve the glyph geometrically (`resolveGlyph`).
- Furigana (`<rt>`/`<rp>`) and English (`.tsuzuri-en`) never enter the run. Don't
  `range.toString()` ruby text; spell words from `positions`. Compare tag names upper-cased
  (XHTML). Ruby groups are atomic in `matchAt`; furigana picks the reading (`rubyReadings`).
- Taps are a hot path: no new awaits or guards on the main thread before the card opens.
- `ready` is captured **before** the IndexedDB awaits; only ready results are cached, never
  mid-download (`RESULT_CACHE`: main thread, keyed with ruby, survives the worker).
  `dict.ready` is the lookup gate; `unavailable` is never cached.
- kuromoji is boundaries-only: no `tokenize()`, no `tid_pos`, no JS inflate library (≈30–33 MB
  resident, measured in desktop Chromium).
- Keep in sync: `STAGED` (staging script) = `IPADIC_FILES` (`ipadic.ts`); `IPADIC_CACHE` =
  workbox `cacheName` (`kuromoji-ipadic-v2`, no `expiration`).
- `downloadDictionary` is the only path to `updateWithRetry` (the UI calls
  `downloadAndCacheDictionary`, which never warms the worker: the Reader's `$effect` does on
  `dict.ready`). `isDictReady()` never throws.
- `toNormalized` returns a tuple. Glosses are English only (`'en'`).
- `deinflect.ts` stays verbatim; the app is GPL-3.0-or-later because of it.

## 3. Change it
1. Write a failing test first in the matching `src/services/jp/*.test.ts`. A ranking change
   needs a `lookup.test.ts` case, preferably **golden** (real kuromoji + `lookup.golden.json`;
   add records for any new term `getWords` receives — see the comment above the golden
   suite). Auto-save rules go in `vocab.test.ts`, DOM cases in `extract.test.ts` (fake DOM).
2. Make the change. Ranking rules interact: run the whole golden suite, not just the new case.
   Keep comments to a line of *why*.
3. If you touched the staging script, the loader or `segment.ts`: run
   `node scripts/copy-kuromoji-dict.mjs` (11 files) and keep `segment.golden.test.ts` green.
   A staging-transform change bumps `TRIM_VERSION`; changed shard bytes rename the cache
   ([docs/japanese.md §7](../../../docs/japanese.md#7-dictionary-lifecycle-dictdbts-main-thread)).
4. Update `docs/japanese.md` where behaviour, names or constants changed (current state only).

## 4. Verify
- `npm run check` and `npm test`.
- Then in the app (the **tsuzuri-verify** skill, or `scripts/e2e/lib.mjs` — `visibleGlyphs` +
  `tap` on the test book 月と猫):
  1. Download the dictionary (shelf Settings → Japanese dictionary, or Download in the card).
  2. Tap 美しかった (chapter 2): 美しい with reason "past".
  3. Tap 決心 in 決心したように (chapter 1): one word 決心, no furigana; reading けっしん.
  4. Tap a particle (の, を): it defines but is not auto-saved.
  5. Tap the first and last glyph of a column; a blank tap past a short page defines nothing.
  6. In a bundled English book, a tap on shown English defines nothing; the card's
     **Translation** shows the unit's English.
- To test a lookup without coordinates, use the DEV hook
  (`window.__tsuzuri.lookupAt(text, offset)`, `extractTextAt(doc, x, y)`, `dictState`;
  [docs/development.md §5](../../../docs/development.md#dev-hook-window__tsuzuri)).
