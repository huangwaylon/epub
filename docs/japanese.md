# Japanese dictionary & text parsing

Tap a word → an offline JMdict entry with deinflection. The main thread extracts the
Japanese run around the tap; a Web Worker segments it with **kuromoji** (IPADIC word
boundaries), deinflects candidates with the vendored **10ten** engine and queries JMdict via
**jpdict-idb**. After the one-time download everything is offline.

Code: `src/services/jp/`; status in `src/stores/dict.svelte.ts`; the card is
`src/lib/reader/DictionaryPopup.svelte` over the `DefineSession` in `defineCard.svelte.ts`.
Tap routing, the session and card placement: [reader-engine.md](reader-engine.md) §8;
highlight painting: §9.

## 1. Files

| File | Thread | Role |
| --- | --- | --- |
| `extract.ts` | main | Glyph under the tap (geometry), the Japanese run around it; `rangeForSpan`, `rubyReadings`. |
| `lookupClient.ts` | main | Owns the worker: `lookupOutcome`, `warmupLookup`, `pingLookup`, `disposeLookup`, `clearLookupCache`; the result cache. |
| `vocab.ts` | main | `autoSaveable`: which matches "Highlight looked-up words" may save (§8a). |
| `dictdb.ts` | main | JMdict download lifecycle, IPADIC pre-cache, `DictStatus` (`getDictStatus`, `onDictStatus`), `phaseOf`. |
| `lookup.worker.ts` | worker | Message protocol over `lookup.ts`. |
| `lookup.ts` | worker | `resolveLookup`: segment → `matchAt` (normalize → deinflect → `getWords`) → ranking → `toEntry`. |
| `segment.ts` | worker | kuromoji build; token spans from the Viterbi path. |
| `kuromojiLoader.cjs` | worker | Replacement kuromoji dictionary loader (aliased in `vite.config.ts`). |
| `deinflect.ts` | worker | Vendored 10ten deinflector (**GPL-3.0-or-later**, `LICENSE-10ten`). |
| `ipadic.ts` | both | `IPADIC_DIR`, `IPADIC_FILES`, `IPADIC_CACHE`, `ipadicUrls()`. |
| `lookupTypes.ts` | both | `Sense`, `DictEntry`, `LookupResult`, `LookupOutcome`, `RubySpan` (dependency-free). |
| `src/lib/util/pitch.ts` | main | `morae`, `pitchKind`, `pitchLabel` for the pitch chip. |
| `scripts/copy-kuromoji-dict.mjs` | build | Stages the trimmed IPADIC into `public/kuromoji/dict/` (`predev`/`prebuild`). |

## 2. Packages & licensing

| Package | Role |
| --- | --- |
| `@birchill/jpdict-idb` | JMdict download into IndexedDB (`JpdictIdb`, `updateWithRetry`) and queries (`getWords`). Data from `data.10ten.life`. |
| `@birchill/normal-jp` | `toNormalized` (returns a **tuple** `[string, number[]]`); `kanaToHiragana`. |
| `@sglkc/kuromoji` | MeCab/IPADIC analyzer (Apache-2.0). Only `builder`, `getLattice` and `viterbi_searcher` are used. |

`deinflect.ts` is copied from 10ten-ja-reader (`src/background/deinflect.ts`); its only edit
is `const enum` → `enum` so `Reason` / `WordType` survive esbuild's isolated-modules
transpilation. Because it is bundled, **the whole app is GPL-3.0-or-later**; relicensing
means reimplementing it. Don't edit it — adapt its output in `lookup.ts` (`candidatesFor`,
`candidateMatches`, `reasonLabel`).

## 3. Extraction (`extract.ts`, main thread)

```ts
extractTextAt(doc, x, y): { text, tapOffset, positions: CharPosition[] } | null
rangeForSpan(doc, positions, start, end): Range | null
rubyReadings(positions): RubySpan[]
```

`x, y` are iframe-local. `null` (blank space or a non-word glyph) sends the tap on down the
reader's pipeline (a highlight under the point, else chrome/dismiss).

### Glyph resolution (`resolveGlyph`)

`caretRangeFromPoint` / `caretPositionFromPoint` return the nearest caret **boundary**, which
moves to the next character past a glyph's mid-advance; trusting it picks the next character
over the far half of every glyph. So the caret is only a seed:

1. `caretPosition` tries `caretRangeFromPoint`, then `caretPositionFromPoint`, each in
   `try/catch`. A non-Text seed returns `null`.
2. A seed inside English (`.tsuzuri-en`, [translation.md](translation.md)) is re-seeded at the
   end of the Japanese before it (else the start of the Japanese after it), so the glyphs on
   either side are candidates; a tap on the English itself hits no glyph.
3. A seed inside `<rt>`/`<rp>` goes to `rubyBaseHit`: if the point is within slack of any
   glyph of the enclosing `<ruby>`, the nearest **base** character wins, else `null` (a blank
   tap past a short page can seed the caret in its last `<rt>`). Furigana is never looked up.
4. Candidates: the seed offset, `offset − 1`, and at a node boundary the adjacent text node's
   last/first character (`siblingText`, furigana and English skipped).
5. Each candidate's `charRect` (the **largest-area** client rect; WebKit adds a degenerate
   rect on the previous line for a line-start range) goes through `hitDistance`. Containment
   wins at once, else the nearest candidate within slack, else `null`.

`glyphSlack` reads the parent's computed style:

| Axis | Slack | Why |
| --- | --- | --- |
| Cross (x in vertical modes, y in horizontal) | `(lineHeight − fontSize)/2 + MIN_HIT_SLACK` | Half the leading: adjacent lines' targets meet at the midpoint. |
| Reading | `MIN_HIT_SLACK + fontSize × READING_SLACK_EM` | Glyphs are contiguous; only forgive a near-miss. |

`MIN_HIT_SLACK = 6` px, `READING_SLACK_EM = 0.15`; `line-height: normal` counts as
`1.5 × fontSize`; any non-`horizontal-*` mode is vertical. Keep the slack small: blank-tap
handling depends on some taps missing every glyph.

### Run gathering

- The tapped character must match `WORD_CHAR`: kana (U+3040–30FA, U+30FC–30FF, so not ・
  U+30FB, which separates words), 々〆〇 (U+3005–3007), CJK Ext-A + Unified (U+3400–9FFF),
  CJK Compatibility (U+F900–FAFF), astral CJK (U+20000–3FFFF, `u` flag). Keep the `\u` escapes
  (U+F900 looks like U+8C48). Glyphs step by code point (`glyphAt`): an astral 𠮟 is one glyph
  for the tap test and rects, but both UTF-16 units go into `text`/`positions` (1:1), and
  `segment.ts` maps kuromoji's code-point `start_pos` to UTF-16 offsets.
- The run itself matches `RUN_CHAR` = `WORD_CHAR` + digits (0-9, ０-９), so a counter keeps its
  number (１２月, a `tcy` 25歳); a tap on a digit still returns `null`. `lookupOutcome`
  widens half-width digits (1:1) to match JMdict's ３日/１２月 — at the lookup boundary, so a
  saved highlight's DOM-text `12月` reopens too. `resolveLookup` never starts a probe
  mid-number (IPADIC splits ２|３|日, and ３日 would answer a tap in 23日).
- A tap on an opening bracket (`OPENING`: 「『（〈《【〔“) followed by a word char resolves to
  the word it opens, also when that word starts the next text node with no line break
  between (「<ruby>私<rt>わたし</rt></ruby>」).
- The run takes up to `MAX_BEFORE = 12` word chars before the tap and `MAX_AFTER = 16` from
  it, over a text-only TreeWalker that rejects `<rt>`/`<rp>` and English (`textWalker`).
- It stops at any non-word character and at a line break (`breakBetween`): different nearest
  block ancestors, or a block element, `<br>`, `<img>` (inline gaiji) or `.tsuzuri-en` between
  the nodes. Blocks are matched by tag name (`BLOCK_TAGS`), not computed `display`; tag names
  are compared upper-cased (EPUB XHTML tags are lowercase).
- `positions[i]` is the DOM location of `text[i]`. The session builds ranges with
  `rangeForSpan` and spells the word from `positions`. **Never `range.toString()` a word with
  ruby**: the `<rt>` gets spliced in (決けっ心).
- `rubyReadings` pairs each ruby base in the run (consecutive positions in one text node, so a
  group base like 理沙 is one span) with its `<rt>` (next sibling past `<rp>`, tolerating
  `<rb>`); the session passes them to `lookupOutcome` as the author's reading.

## 4. Lookup (`lookup.ts`, worker)

### `resolveLookup(text, tapOffset, ruby = []) → { result, ready }`

1. An out-of-range `tapOffset` returns `result: null`.
2. `settleSegmenter()` gives an in-flight kuromoji build up to `SEGMENTER_WAIT_MS = 1200`
   (greedy spans are often wrong). After a failed build taps stop waiting but kick a
   background retry; `warmup()` or a successful retry clears the flag.
3. `ready = segmenterReady()` and `tokenSpanAt` are read **before any IndexedDB await**:
   `ready` tags the reply and decides cacheability, so a build finishing mid-lookup can't
   promote a greedy answer.
4. **Fragments:** a hiragana token that starts with a small kana, or is followed by one, is a
   kuromoji unknown-word fragment (けっき|ょくわたしがとった): the token path is skipped. A later
   token end before a fragment is dropped from `ends`. っ is exempt (って, っけ are real
   particles), and so is ー (どうも|ー is a long vowel).
5. **Token path:** `matchAt` from the tapped token's start, spanning the tap, with the
   token's length and the following token ends as bounds. **Compound lookback:** each earlier
   token start (nearest first) is probed too while the window stays ≤ `MAX_WINDOW = 12` and no
   hiragana lies between it and the tapped token, reaching at least the tapped token's end and
   bounded by the same later token ends as the main probe (保護|者, 私|たち, 何|度|も, 二|十|歳).
   From a hiragana token that isn't a particle the lookback also runs back over hiragana tokens,
   stopping at a particle (ひとり|ぼっ|ち → 独りぼっち; `PARTICLE` is a kana list because kuromoji POS
   isn't shipped). No lookback start sits right after a kanji numeral (三|十|歳 is 歳, not 十歳;
   百|二|十|二 never yields 二十). An earlier start counts only with an undeinflected entry
   (勉強|した stays する) that, when the tapped token is all hiragana, is a noun or pronoun
   (私|たち; not 今日|は read こんにちは). Of the token-path matches the longest wins, the leftmost
   on a tie (二十歳 tapped on 十 is 二十歳, not 二十).
6. **Greedy fallback** (not ready, a fragment, or the token path found nothing): every start up
   to `MAX_WINDOW` back is probed concurrently; the leftmost match spanning the tap wins (決 or 心
   in 決心 → 決心). Amid a fragment the leftmost match whose first entry is common wins instead
   (…わたし: 私, not 曲窪 for きょくわ). Inside an all-hiragana token only the token start or
   earlier and the tapped glyph are tried (ぽかん|と's と is the particle, not カント). No start
   but the tapped glyph sits right after a kanji numeral.

Each probe gets a context: `ruby` rebased onto its window, `glued` (false at the text
start and for a kanji/katakana char right after hiragana, i.e. a word after a particle), `prev`
(the char before the window) and `afterParticle` (the token before is a particle). One
query cache per tap memoises `getWords(term, {matchType: 'exact', limit: Infinity})`
promises, so parallel probes share reads; a rejected read is `[]`. Never cap `getWords`:
jpdict-idb reads and sorts every match regardless, and a cap applied before `candidateMatches`
drops the verb a kana conjugation needs (かいた: 書く is ninth of the かく records).

### `matchAt`

- Lengths run longest first (≤ `MAX_WINDOW`) down to the "must span the tap" bound; every
  candidate's read fires before the first await.
- Per length: `toNormalized` (a **tuple**) → `candidatesFor`: `deinflect` plus a masu-stem
  pass (an ichidan candidate whose only chain is `[MasuStem]` is deinflected again: 言われ →
  言われる → 言う "passive").
- `candidateMatches` (10ten's `entryMatchesType`): a deinflection is kept only if an entry's
  POS matches its word type (した → ichidan しる never matches godan 知る). A `v5u-s` verb never
  matches a っ form (問う conjugates 問うた: とった is 取る).
- **Respectful 〜になる** needs お/ご/御 before the window: otherwise a candidate whose every
  chain is respectful is dropped when the span holds になる (お読みになった keeps 読む; ためになった
  is ためになる, 休みになった is not 休む). なさる/いらっしゃる are untouched. `deinflect.ts` is
  not edited.
- No length cuts a multi-character ruby group, and a window starting inside one matches
  nothing (理沙 read りさ is never 理). No length spans a hiragana→katakana switch (は|シャツ).
- **The first eligible length wins**, every candidate at it merged (deduped by entry id, the
  least-inflected candidate keeping it; each entry has its own `reasons`; cap
  `MAX_ENTRIES = 6`).
- **Ruby filter:** an entry fits if a matched reading contains (in hiragana) every `rt` inside
  the match (that reading is shown); non-fitting entries drop only if one fits (空 read そら
  drops から; 本気 read マジ fits nothing and changes nothing). Both sides fold small kana first
  (`readingKey`): old-style ruby writes ちよつと for ちょっと and ちよう for ちょう. On a deinflected kuru/suru
  candidate an `rt` of き/こ/く (し/さ/せ) also fits: it reads the conjugated stem (来(き)た is
  来る "past", not the interjection 来た).

**Boundary rule** (token path): a length past the tapped token must end on a token boundary
and some entry must `canStretch`:

- **Conjugated:** a common word or an auxiliary (書か|れ|て → れる); an uncommon one only on a
  kanji spelling (眉|を|顰めた, 纏わり|付いていた) or as a set phrase (`exp`) read in kana
  (はめ|に|なっ|た → 羽目になる, ため|に|なっ|た → ためになる); never a Kansai/humble contraction
  (ない|と stays ない). From a one-hiragana token into hiragana: a verb usually written in kana,
  来る, or a priority-tagged ichidan verb whose stem is that one kana (み|た → 見る, に|た → 煮る,
  で|た → 出る); a token that is a particle counts as a stem only before た/て (not に|そう, に|ない).
  Never a bare masu stem (し|た → する; not 閉じる for と|じん).
- **Surface** words must be spelled as in the text: into kanji/katakana always (半|世紀); into
  kana if common, on a kanji spelling not usually kana (眉をひそめる; not 彼の), or a kana
  functional word that is not a bare `exp` (よう|な; not その|こと), or a usually-kana `exp`
  ending in a verb, as its conjugations do (ため|に|なる → ためになる).
- **Kana spellings** of kanji words: an all-hiragana span may reach a priority-tagged reading of a
  non-`exp` entry when the tapped token has no grammatical entry and the last covered token isn't
  in `PARTICLE` (particles, copula and auxiliary forms): きょう|だい → 兄弟, まっ|くら → 真っ暗,
  けっきょ|く → 結局, いつも|どおり; not から|だ → 体, こと|に → 殊に, ほう|が → 邦画, ない|せい → 内政,
  いい|ん → 委員.
- **From a one-hiragana token:** a common functional word (の|か, ん|だ; not た|の, を|して, な|の:
  JMdict leaves those `exp` untagged); a pure particle entry only from a particle token (not
  だ|の, where だ is the copula); and お/ご + a kana spelling as above (お|ばあちゃん, お|とうと → 弟).
- **Greeting tail:** never stretches when the part past the token is one particle
  (は が を に へ も で と) and every matched sense is `int`/`exp` (今日|は → 今日, not
  こんにちは; 今晩|は). Kuromoji POS isn't shipped, so the tail kana stands in for it.

**Overrun:** the longest conjugation past the token that failed `canStretch` still wins if the
match found doesn't cover the token, or nothing is found (まとわりつい|て → まとわりつく, not 的).
**Imperative + な/よ:** an imperative parse whose last char is a separate な/よ token
(託されるな, ような) is set aside; the shorter match wins unless it has no common entry.

**Rarity** (`isRare`): no priority tag on the matched form (grammatical words exempt: the
auxiliary た has none), a `rK`/`sK`/`iK`/`oK` kanji or `rk` kana hit, or every matched sense
`arch`/`obs`. A Kansai/humble parse is never common. Rare entries rank lower; never dropped.

**Ranking** (`sortRanked`), one stable comparator; ties keep jpdict's order: fits (not a bare
affix unless it attaches: 〜ていく → 行く before 幾) → common before rare → an undeinflected
kanji hit, the window as written (手\|に\|入れる → 手に入れる, not the potential of 手に入る) →
past the token, an entry that stretches (お\|かん: 悪寒 before 置く, which can't) → surface
within the token, deinflected past it (勉強\|し\|た → する "past") → main spelling (書 → しょ
before ふみ; the auxiliary た before 他) → fewest deinflection steps (主張\|できなくて → できる)
→ priority score → attaches (`glued` and grammatical, a suffix as written: 泰子\|さん → さん,
彼女達 → 達, or a counter after a kanji numeral: 三十\|歳 → さい).

A **kana conjugation** (deinflected, no kanji hit) has no main spelling: usually-kana no longer
leads (いった was 要る, いれた the potential of いる, でた the colloquial でる). Its score is the
matched reading's best priority tag on 10ten's weights (i1 50, n1 40, s1 32, g1 30, nfXX
48 − XX/2, i2/n2/s2 20, g2 15); only the best tag counts, since summing would put 暮れる over
the usually-kana くれる. +100 for grammar glued to the word before unless that token is a
particle (見\|たかっ\|た → たい, 読ん\|で\|た → でる; 外に\|で\|た → 出る); +0.1 if usually kana, a
tie-break (くれて → くれる; かいた → 掻く, as 掻く/欠く/書く all carry only i1). 言う and 行く tie
on i1 for いった (行く first by candidate order): telling them apart needs context, and the lean
kuromoji dictionary ships no base forms. Pinned by
`lookup.test.ts` + `lookup.golden.json` (real kuromoji boundaries over real JMdict records);
add a golden case for every rule.

### `toEntry` (raw `getWords` record → `DictEntry`)

jpdict-idb marks the searched form with `matchRange` and the forms/senses that go with it
with `match`.

- **Kanji hit:** headword = that spelling. **Kana hit:** the kana if the entry has no kanji, is
  *usually kana* (≥ half the matched senses `uk`), has only rare/`ateji` kanji (の: 乃), or only
  the reading is common (ぼんやり); else the first matched kanji (した → 下).
- Reading: the ruby-fitting one, else the hit, else the first matched. `kanaOnly = !k.length ||
  headword === reading`; `pitch` = that reading's downstep (omitted when every matched sense is
  prt/aux/aux-v/aux-adj/cop/conj).
- `grammar`: the primary (first matched) sense has a `NOT_VOCAB` code (prt, aux, aux-v,
  aux-adj, cop, conj, suf, pref, n-suf, pn, adj-pn, int, vs-i; plus `exp` on a kana hit with
  no `adj-i` matched sense: かもしれない, ようになる, but しょうがない and たまらない are
  vocabulary), or any matched sense is `aux-v` (居る for 〜ている). `phrase`: every matched
  sense `exp` with no verb/adjective code (目の前).
- Senses: matched first (stable). POS via `POS_LABELS` (prefix fallbacks `v5*`, `adj*`,
  `v*`), `misc` via `MISC_LABELS` (unlisted codes pass through), reasons via `reasonLabel`
  from 10ten's `deinflectL10NKeys` (first chain only; a trailing masu stem dropped).

`LookupResult { matchStart, matchLength, entries }`; `DictEntry { id?, headword, reading,
pitch?, kanaOnly, senses, reasons?, grammar, phrase? }`. Render `reasons` per entry: one result
can mix した → する (past) with the noun 下. `LookupOutcome = {kind:'hit', result} | {kind:'miss'}
| {kind:'unavailable'}`: an honest "no match" is distinct from "the engine couldn't answer".

## 5. Segmentation & kuromoji memory

- `ensureSegmenter()` runs `kuromoji.builder({ dicPath: IPADIC_DIR }).build()` once; a failure
  clears the promise so the next call retries. `segmenterReady()` is synchronous.
- `tokenSpans(tok, text)` splits after each 、/。 like kuromoji, then maps
  `viterbi_searcher.search(getLattice(sentence))` nodes to `[start, end)`: the same boundaries
  as `tokenize()`, offset by each sentence's real position.
- `tokenSpanAt(text, tapOffset)` → `{ start, end, ends, before }` (following token ends rebased
  to its start; earlier token starts, nearest first), or `null`.

**Never call `tokenize()` / `getFeatures`**: `tid_pos` isn't shipped. For POS, use JMdict's.

Resident memory is ≈30–33 MB (stock kuromoji: ~175 MB; measured in desktop Chromium), from
three lossless changes:

| Where | What |
| --- | --- |
| `copy-kuromoji-dict.mjs` | Cuts `tid`, `unk`, `unk_pos`, `unk_map`, `unk_invoke` to their structural length (computed bounds; the cut tail must be all zeros; costs spot-checked), re-gzips at level 9, copies the rest byte-for-byte, doesn't stage `tid_pos` (and deletes a stale copy). A `.staged.json` stamp (source sizes + `TRIM_VERSION`) skips regeneration. `node scripts/copy-kuromoji-dict.mjs [destDir]`. |
| `kuromojiLoader.cjs` | Gunzips with `DecompressionStream` only when the bytes start `1f 8b` (Vite dev sends them inflated via `Content-Encoding`). Answers `tid_pos.dat.gz` with an empty buffer, unfetched. Replaces `loadTargetMap` with flat `Int32Array`s behind a `Proxy`. Falls back to `caches.match(url)` if `fetch` fails. Calls kuromoji's callback outside the promise chain, so a throw becomes a worker `error` instead of a hang. |
| `segment.ts` | Boundaries from the lattice, which makes dropping `tid_pos` safe. |

Stock: 12 files, 17.0 MiB gzipped, 95.6 MiB inflated; staged: 11 (`IPADIC_FILES`), 11.3 /
27.4 MiB. Never trim without a structural bound (`ByteBuffer` reads 0 past the end, so cutting
"trailing zeros" corrupts the last entry); `segment.golden.test.ts` pins boundaries to stock
kuromoji.

## 6. Worker & client (`lookupClient.ts`, `lookup.worker.ts`)

Replies are `{ id, result, ready?, error? }`.

| Message | Reply |
| --- | --- |
| `warmup` | `result: boolean`: opens the worker's IndexedDB (a one-row `getWords('の')`) and builds kuromoji. |
| `ping` | `result: true`. |
| `lookup {text, tapOffset, ruby}` | `result: LookupResult \| null, ready` (§4); a throw replies `result: null, error`. |

| Client API | Behaviour |
| --- | --- |
| `lookupOutcome(text, tapOffset, ruby = [])` | Serves a `RESULT_CACHE` hit without the worker; else requests (8 s timeout). `unavailable` with no worker, on timeout/death or an `error` reply, never cached. A hit (never a miss: a transient IDB failure reads as one) is cached only if `ready` and no download ran (checked before and after). Never throws. |
| `warmupLookup()` | Builds kuromoji (30 s timeout); `true` once built. |
| `pingLookup(timeoutMs = 2000)` | `false` if there is no worker or it didn't answer (then it is dropped). Never constructs one. |
| `disposeLookup()` | Terminates the worker; in-flight lookups resolve `unavailable`. The cache survives. |
| `clearLookupCache()` | Called by `dictdb` when a JMdict download completes. |

- `RESULT_CACHE`: LRU of 200 on the main thread, keyed on offset, text and ruby; outlives the
  worker, so a re-tap answers without a rebuild.
- A timeout drops the worker (iOS can kill one without `onerror`); `onerror` also drops it;
  the next call builds a new one. Only a synchronous constructor throw leaves no worker.
- kuromoji, `getWords` and deinflect run only in the worker; the main thread uses jpdict-idb
  only for the download.

Lifecycle (`Reader.svelte`): warmed whenever `dict.ready` turns true (the Reader calls
`getDb()` at mount to publish it); disposed after 60 s of continuous backgrounding; on return
`pingLookup()`, and a dead one is re-warmed (reader alive, page visible, `dict.ready`);
disposed on reader exit. The card's **Try again** disposes it and re-runs the lookup.

## 7. Dictionary lifecycle (`dictdb.ts`, main thread)

Only the jpdict-idb `words` series is used; glosses are English (`lang` defaults to `'en'`).

| API | Behaviour |
| --- | --- |
| `getDb()` | Creates `JpdictIdb`, awaits `ready`, subscribes `syncState`. Memoises success only, so a failed open (iOS storage pressure) retries next call. |
| `isDictReady()` | `state === 'ok'`, else `getDb()` + `words.state`. Never throws; not the lookup gate (`dict.ready`). |
| `downloadDictionary(lang)` | Every caller shares one promise, because jpdict-idb silently ignores an overlapping `updateWithRetry`. A call while a retry is queued re-issues it with `updateNow: true`. `OfflineError` or a scheduled retry keeps the promise pending with `error` set; a permanent error or `AbortError` rejects. Completion calls `clearLookupCache()`. |
| `cacheIpadic()` | `cache.add`s each `ipadicUrls()` entry missing from `IPADIC_CACHE`. `false` if any failed or there is no Cache API (non-secure LAN origin). |
| `downloadAndCacheDictionary(lang)` | The UI's download entry: download → `cacheIpadic`, `warming` (the `'preparing'` phase) set while IPADIC is cached. It never warms the lookup worker: the open Reader's `$effect` does on `dict.ready` (never the Shelf). |

`DictStatus { state: 'init'|'empty'|'ok'|'unavailable', updating, progress, warming, error? }`;
a module `retrying` flag keeps `updating` true through the `'idle'` jpdict-idb reports between
a failed attempt and its retry. The `dict` store mirrors it and adds **`ready = state === 'ok'
&& !updating`**, the single lookup gate (jpdict-idb reports `'ok'` early in a first download).

`dictPhase()` (store; `phaseOf` in `dictdb`) → `'retrying'` (`updating && error`),
`'downloading'`, `'preparing'` (`warming`), `'ready'`, `'checking'` (`'init'`),
`'unavailable'`, else `'missing'`; first match wins. `DictProgress` (`lib/components`;
`compact` in the card) renders every phase (meter, **Download** / **Try again** / **Retry
now**, `dict.error`) and is the only download button: the shelf Settings row (`ShelfSettings`
calls `getDb()` on mount) and the card (`DictProgress compact`); the card's `DefineSession` re-runs
a pending lookup once `dict.ready` turns true.
`main.ts` deletes the obsolete `kuromoji-ipadic` cache and, 4 s after start when online, calls
`cacheIpadic()` if `isDictReady()`.

**IPADIC offline caching.** The workbox route `/kuromoji/dict/*.dat.gz` is `CacheFirst` into
`kuromoji-ipadic-v2` with **no `expiration`**: the dict is all-or-nothing and a partial cache
builds no trie. `**/kuromoji/**` is excluded from the precache. `IPADIC_CACHE` must equal that
`cacheName`, and `IPADIC_FILES` must equal `STAGED` in the staging script. A staging-transform
change bumps `TRIM_VERSION`; if the shard bytes change, rename the cache (`vite.config.ts` +
`IPADIC_CACHE`) and delete the old name in `main.ts`. SW config:
[storage-pwa-ios.md](storage-pwa-ios.md).

## 8. Card (`DictionaryPopup.svelte`)

Props `{session, onsave, onremove}`; the `DefineSession` (lookup, CFI, auto-save,
Translation) is [reader-engine.md §8](reader-engine.md), placement §11. Hidden until
placed; a polite live line.

| State | Renders |
| --- | --- |
| `needsDownload` (`!dict.ready`) | `DictProgress compact` (the Translation, if any, leads, expanded). |
| loading | Skeleton, only after 150 ms (re-armed per card). |
| `unavailable` | "Couldn't look this up." + **Try again** (`session.retry`). |
| hit | Entry 0: reason chips, `h3` headword, reading (unless `kanaOnly`), pitch chip, up to 5 senses (POS only when it changes); **More meanings (+n senses · m more entries)** expands the rest and the other entries as one-line rows (keyed `entry.id ?? headword + reading + ':' + i`: homographs share both). |
| miss | "No dictionary match." |

**Pitch chip:** `pitchKind(reading, pitch)` + the downstep (平板 0, 頭高 1, 中高, 尾高 n ≥ morae;
`morae` folds small kana into the previous mora, ー and っ count), `aria-label` from
`pitchLabel`.

**Action strip** (44pt): leading, the **Translation** disclosure when the unit has English;
its text (`.tr-text`, selectable, horizontal in 縦書き) expands above the strip. Trailing, the
save action (not while `needsDownload`): **Save word**; **Saved · Remove** (a word record of
this headword here); **Saved elsewhere · Remove** (that record is at another occurrence;
tooltip: its chapter); **Remove highlight** (any other containing highlight, also on a miss).
DOM order: `.body` (tabindex -1; Tab focuses it, keys scroll it) → `.tr-text` → strip → Close;
in the download state the translation leads visually (`order: -1`) while the Download button
stays first for Tab.

## 8a. Saved words (`vocab.ts`)

On a hit the session takes the match's CFI and, with **Highlight looked-up words** on
(default), saves a word record (a highlight with `headword`) unless the match is in a
heading/TOC/link, `savedRecord(cfi, headword)` already finds one (at this CFI, containing it,
or the same headword anywhere), or `autoSaveable(word, entries, before, after)` rejects it:
no entries; a kana word of one character, or whose top entry isn't `kanaOnly` (ちゃ → 茶), or
whose top reading has a `grammar` entry (した → する, こと); a single kanji next to a kanji (理 of
理沙, 的 of 現実的); a `phrase` (目の前).

## 9. Tests (`npm test`)

| File | Covers |
| --- | --- |
| `deinflect.test.ts`, `segment.test.ts` | Plain forms among candidates (美しかった → 美しい); build gating/retry, `tokenSpanAt` offsets. |
| `extract.test.ts` | Fake DOM with per-character rects: caret-boundary correction, node crossing, furigana → base, blank ⇒ `null`, `WORD_CHAR`, brackets, run caps, slack, block / `<br>` / ・ breaks, English, `rangeForSpan`, `rubyReadings`. |
| `segment.golden.test.ts` | Runs the staging script into a temp dir; stock `tokenize()` and the lean loader + `tokenSpans` give identical boundaries over `__fixtures__/corpus-ja.txt` and 5,000 seeded random strings; no `tid_pos`; 11 character classes. |
| `lookup.test.ts` | Token vs. greedy paths, waiting on / giving up on the build, window bounds, `candidateMatches`, merging and ranking, `toEntry`, `ready` at decision time, `warmup`; golden cases over real records (a term missing from `lookup.golden.json` fails the case; the comment above the golden suite: how to add one), POS labels. |
| `lookupClient.test.ts`, `lookup.worker.test.ts` | Protocol (`ready`, `ping`, `warmup`, thrown ⇒ `error`); lazy construction, ready-only cache (survives dispose, nothing mid-download), ping, timeouts, `unavailable`, ruby in the key. |
| `vocab.test.ts`, `stores/annotations.test.ts`, `lib/util/pitch.test.ts` | `autoSaveable` table; `savedRecord` order; morae and the four pitch patterns. |
| `dictdb.test.ts` | Status publishing (early `'ok'` while updating), shared download, transient ⇒ `'retrying'`, `updateNow`, permanent rejection, `cacheIpadic`, download + prepare flows. |

## 10. Extending

- **Kanji / names:** `getKanji` / `getNames`, plus the `'kanji'` / `'names'` series in the
  download flow and new render paths.
- **Stricter deinflection gating:** extend `candidateMatches` toward 10ten's full WordType ↔
  POS map.
- **Self-hosted data:** mirror `data.10ten.life` and point jpdict-idb at it.

Don't reintroduce `tokenize()`, `tid_pos` (+40 MB resident) or a JS inflate library. Don't put
a NUL byte in these sources: git then treats the file as binary.
