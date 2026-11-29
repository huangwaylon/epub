# Bundled books and translations

The app ships a small library of Japanese novels with an English translation aligned to
each paragraph. Everything is reproducible from the repo:

```
books/catalog.json              shelf order (slugs)
books/<slug>/source.epub        the original Japanese EPUB — the source of truth
books/<slug>/en/<chapter>.json  English, one entry per unit (see below)
books/<slug>/glossary.md        names, terms, voice — the translator's reference
scripts/books/                  lib.mjs · extract.mjs · build.mjs
public/books/                   build output (committed): <slug>.epub, <slug>.webp, catalog.json
                                (downloaded on request from the shelf; see storage-pwa-ios.md §4a)
```

```sh
npm --prefix scripts install     # once: sharp (covers), outside the root lockfile
npm run books:extract -- <slug>   # (re)write en/*.json units from source.epub, keeping existing English
npm run books:build               # all books → public/books/ (deterministic for a given sharp version; ids are SHA-256)
npm run books:build -- <slug>     # one book
```

## Units

A **unit** is one leaf block (`<p>`, `<h2>`, …) of a spine document, or one
`<br/>`-separated line of it (森崎書店の日々 writes whole scenes as one `<p>`). Units are
numbered per chapter in document order after Kobo markup is stripped.

```json
{ "id": 12, "ja": "「島崎《しまざき》、わたしはこの夏を西武に捧げようと思う」", "en": "\"Shimazaki, I'm going to devote this summer to Seibu.\"" }
```

- `ja` is the unit's text with ruby as `base《reading》`. It guards the numbering: the
  build fails if the source no longer matches (re-run extract).
- `en` empty = untranslated; nothing is inserted.

## Built markup (the reader's contract)

`build.mjs` inserts, directly after each translated unit's last node (before its `<br/>`):

```html
<span class="tsuzuri-en" lang="en" xml:lang="en" data-tz="12">…</span>
```

and `<meta name="tsuzuri-translated" content="en"/>` into the head of every chapter that
has one. A book with any English also gets `<meta property="tsuzuri:translation">en</meta>`
in its package metadata (EPUB 3, with the `tsuzuri:` prefix declared on `<package>`; EPUB 2
books get `<meta name="tsuzuri:translation" content="en"/>`), so the reader knows at open.
The Japanese is never wrapped or modified, so CFIs (which skip `.tsuzuri-en`) are the
same in every build. It also strips Kobo sync markup (`koboSpan`, `kobo.js`), and re-encodes
JPEGs over 400 KB (mozjpeg q80). A rebuild that changes the bytes changes the book's id (its
SHA-256); a user holding the old build sees **Update**, which carries progress and annotations over
([storage-pwa-ios.md §4a](storage-pwa-ios.md#4a-bundled-books--srcservicescatalogts-srcstorescatalogsveltets)). The
reader shows the English inline (`settings.showEnglish`) or, with that off, as the define
card's per-unit Translation: [reader-engine.md §4a](reader-engine.md#4a-english-translations).

## Translation standard

The Japanese is the source of truth. The English must be a correct, complete translation
that carries the meaning, nuance, intention and tone of the original — readable as
literary English, used by a learner reading alongside the Japanese.

- **Faithful:** nothing added, nothing dropped, no explanations or glosses. Keep
  sentence-level emphasis, hedging, irony, understatement, and humor. Don't flatten a
  deadpan narrator into neutral prose, or brighten a flat one.
- **Aligned:** each unit's English translates that unit only — a reader can read one
  unit at a time in the card. Don't pull content from the next unit to smooth a sentence.
- **Register and voice:** match each speaker (polite/casual, dialect, age, gender
  markers expressed through word choice rather than stereotype). Keep a narrator's
  person and tense consistent with the glossary.
- **Names:** Hepburn romanization without macrons (Otsu, Shimazaki). A name as it appears
  (surname alone, given name alone); full names in Japanese order (Naruse Akari).
  Honorifics are kept: -san, -kun, -chan, -sensei, -senpai. Kinship terms are translated
  (叔父さん → Uncle / Uncle Satoru, per glossary).
- **Punctuation:** 「」 → "…", 『』 → '…' inside dialogue, titles in italics are not
  marked (plain text). ASCII quotes and apostrophes (`"` `'`). ……/… → "...", ——/― → "—".
  No Japanese characters in the English.
- **Headings, TOC, front/back matter:** translate. A unit with nothing translatable
  (an ISBN, a lone number) may be translated as-is or left empty.
- **Titles:** use an established English title only where certain (コンビニ人間 →
  *Convenience Store Woman*; 森崎書店の日々 → *Days at the Morisaki Bookshop*);
  otherwise translate.
